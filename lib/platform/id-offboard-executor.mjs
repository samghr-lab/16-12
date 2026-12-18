/* P7 Identity: offboarding EXECUTOR over a directory connector (the simulated one today). It meets the existing process contract in lib/business/offboarding.mjs: verifyRequest first, steps in order,
   and a step is recorded ONLY from a READ-BACK taken at the source after the action (evidence.source = "readback"), never from the executor's own claim. [simulated T0]
   Rules: no executor without an injected `authorize` (approval + single-use permit check is the platform's; absent or refusing = nothing runs); strict audit BEFORE every action; one step per call to
   `advance` (resumable, idempotent: a finished step is never repeated); a read-back that does not show the change (lag, or a hybrid account reverted) leaves the step OPEN and is reported, never recorded.
   The run record is kept in the tenant store with CAS. Access-token residual (1 h) is carried by the contract and shown in the result: "no active sessions" is never claimed. */
import { scopedStore } from "../store/tenant-store.mjs";
import { verifyRequest, recordStep, OFFBOARDING_STEPS } from "../business/offboarding.mjs";
export function createOffboardExecutor({ store, tenantId, directory, authorize, auditStrict, now = () => Date.now(), readbackTries = 3, wait = async () => {} } = {}) {
  for (const [k, v] of Object.entries({ store, directory, authorize, auditStrict })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), key = (id) => "idoff/" + id, no = (error, extra) => ({ ok: false, error, ...extra });
  const strict = async (e) => { try { await auditStrict({ ts: now(), tenantId, ...e }); return true; } catch { return false; } };
  async function readBack(id, ok) { let last = null; for (let i = 0; i < readbackTries; i++) { try { last = await directory.getUser(id); if (ok(last)) return { ok: true, user: last }; } catch (e) { last = { error: e.code || "read_failed" }; } if (i < readbackTries - 1) await wait(); } return { ok: false, user: last }; }
  async function load(runId) { const e = await s.get(key(runId)); return e ? e : null; }
  return {
    async start({ runId, requester, approver, subject, activeLeadCount, handoverTo, permit }) {
      if (!/^off_[A-Za-z0-9]{8,40}$/.test(runId || "")) return no("bad_run_id");
      const v = verifyRequest({ tenantId, requester, approver, subject, activeLeadCount }); if (!v.ok) return no(v.reason);
      let a; try { a = await authorize({ tenantId, mission: "offboarding", subjectPersonId: subject.personId, approverPersonId: approver.personId, permit }); } catch { a = null; }
      if (!a || a.ok !== true) return no("not_authorized");
      if (!/^[A-Za-z0-9_-]{3,64}$/.test(handoverTo || "")) return no("handover_target_required"); // owned items need a named new owner
      if (!(await strict({ type: "offboard_started", runId, subject: subject.personId, requester: requester.personId, approver: approver.personId }))) return no("unavailable");
      const rec = { runId, directoryId: subject.directoryId || subject.personId, handoverTo, run: v.run, errors: [] };
      return (await s.putIfNew(key(runId), rec)) ? { ok: true, runId, status: v.run.status, next: "disable_account" } : no("run_exists");
    },
    async advance(runId) {
      const e = await load(runId); if (!e) return no("not_found"); const { run, directoryId, handoverTo } = e.value;
      if (run.status !== "in_progress") return { ok: true, status: run.status, done: run.done, residual: run.residual || null };
      const step = OFFBOARDING_STEPS.find((x) => !run.done.includes(x)), id = directoryId;
      if (!(await strict({ type: "offboard_step", runId, step }))) return no("unavailable");
      let evidence = null, problem = null;
      try {
        if (step === "disable_account") {
          const where = run.synced ? "on_prem_ad" : "entra"; await directory.disableAccount({ id, where });
          const rb = await readBack(id, (u) => u.enabled === false); evidence = rb.ok ? { source: "readback", accountEnabled: false, where, at: now() } : null; if (!rb.ok) problem = "readback_still_enabled";
        } else if (step === "revoke_sessions") {
          await directory.revokeSessions({ id }); const rb = await readBack(id, (u) => u.refreshTokensRevoked === true); evidence = rb.ok ? { source: "readback", refreshTokensRevoked: true, at: now() } : null; if (!rb.ok) problem = "readback_tokens_not_revoked";
        } else if (step === "handle_access") {
          await directory.removeMemberships({ id }); await directory.reassignOwned({ id, to: handoverTo });
          const rb = await readBack(id, (u) => u.groups === 0 && u.roles === 0 && u.ownedItems === 0); const u = rb.user && !rb.user.error ? rb.user : null; // what is STILL there is recorded as observed (never assumed zero) -> incomplete_handover if not empty
          evidence = u ? { source: "readback", remainingGroups: u.groups, remainingRoles: u.roles, ownedItemsUnassigned: u.ownedItems, at: now() } : null; if (!u) problem = "readback_failed";
        } else { const rb = await readBack(id, (u) => u.enabled === false); evidence = rb.ok ? { source: "readback", accountEnabled: false, at: now() } : null; if (!rb.ok) problem = "final_check_account_enabled"; }
      } catch (x) { problem = "directory_" + (x && x.code ? x.code : "error"); }
      if (!evidence) { await recordErr(e, step, problem); return no(problem, { step, status: "in_progress" }); }
      const r = recordStep(run, step, evidence); if (!r.ok) { await recordErr(e, step, r.reason); return no(r.reason, { step }); }
      if (!(await s.putIfMatch(key(runId), { ...e.value, run: r.run }, e.etag))) return no("conflict");
      return { ok: true, step, status: r.run.status, done: r.run.done, residual: r.run.residual || null };
    },
    async runToEnd(runId) { let r; for (let i = 0; i < OFFBOARDING_STEPS.length; i++) { r = await this.advance(runId); if (!r.ok || r.status !== "in_progress") break; } return r; },
    async get(runId) { const e = await load(runId); return e ? e.value : null; },
  };
  async function recordErr(e, step, problem) { const fresh = await s.get(key(e.value.runId)); if (fresh) await s.putIfMatch(key(e.value.runId), { ...fresh.value, errors: [...fresh.value.errors, { step, problem, at: now() }].slice(-20) }, fresh.etag); }
}
