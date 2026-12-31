/* P7 offboarding executor on the SIMULATED directory. Evidence: [simulated] T0. Says nothing about real Entra/AD behaviour; it proves OUR logic against the failure modes we chose to simulate. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createSimDirectory } from "../lib/identity/directory-sim.mjs"; import { createOffboardExecutor } from "../lib/platform/id-offboard-executor.mjs";
const T = "acme-corp", P = (personId, role, o = {}) => ({ personId, role, tenantId: T, active: true, ...o });
const RQ = P("tech-1", "technician"), AP = P("lead-1", "lead"), SUB = (o = {}) => P("emp-9", "employee", { email: "emp9@acme.tn", directoryId: "u-9", synced: false, ...o });
const mk = ({ lag = 0, allow = true, synced = false } = {}) => { let t = 1e9; const clock = { now: () => t, adv: (ms) => { t += ms; } }, store = createMemoryStore(), audit = []; let down = false;
  const dir = createSimDirectory({ now: clock.now, readLagMs: lag }); dir.seed({ id: "u-9", email: "emp9@acme.tn", synced, groups: ["g1", "g2"], roles: ["r1"], ownedItems: 3 }); dir.seed({ id: "u-boss", email: "boss@acme.tn" });
  const ex = createOffboardExecutor({ store, tenantId: T, directory: dir, authorize: async () => (allow ? { ok: true } : { ok: false }), auditStrict: async (e) => { if (down) throw new Error("d"); audit.push(e); }, now: clock.now, wait: async () => clock.adv(1000) });
  return { ex, dir, audit, clock, setDown: (v) => { down = v; } }; };
const start = (w, o = {}) => w.ex.start({ runId: "off_abcdefgh1", requester: RQ, approver: AP, subject: SUB(o.sub), activeLeadCount: 2, handoverTo: "u-boss", permit: "p1", ...o });
test("P7-X1 cloud account: all five steps recorded from read-back, complete, residual shown, directory really changed", async () => {
  const w = mk(); assert.equal((await start(w)).ok, true); const r = await w.ex.runToEnd("off_abcdefgh1");
  assert.equal(r.status, "complete"); assert.equal(r.done.length, 5); assert.ok(r.residual.accessTokensValidUntil > 0); assert.equal(r.residual.openAccessItems, 0);
  const u = await w.dir.getUser("u-9"); assert.deepEqual([u.enabled, u.refreshTokensRevoked, u.groups, u.roles, u.ownedItems], [false, true, 0, 0, 0]); assert.ok(w.audit.filter((e) => e.type === "offboard_step").length === 4);
});
test("P7-X2 nothing runs without authorization, approval rules, or a handover target; the directory is untouched", async () => {
  const w = mk({ allow: false }); assert.equal((await start(w)).error, "not_authorized"); const v = mk();
  assert.equal((await start(v, { approver: P("lead-1", "technician") })).error, "approver_must_be_lead"); assert.equal((await start(v, { approver: P("tech-1", "lead") })).error, "self_approval"); assert.equal((await start(v, { handoverTo: "no way!" })).error, "handover_target_required");
  assert.equal((await start(v, { runId: "bad" })).error, "bad_run_id"); assert.equal((await v.dir.getUser("u-9")).enabled, true); assert.equal((await w.dir.getUser("u-9")).enabled, true);
});
test("P7-X3 synced account is disabled in AD (not Entra); an Entra-side disable would be reverted by the sync, so the executor never uses it", async () => {
  const w = mk({ synced: true }); await start(w, { sub: { synced: true } }); await w.ex.advance("off_abcdefgh1"); assert.equal(w.dir.raw("u-9").disabledWhere, "on_prem_ad"); w.dir.syncCycle(); assert.equal((await w.dir.getUser("u-9")).enabled, false);
  const rec = await w.ex.get("off_abcdefgh1"); assert.equal(rec.run.evidence.disable_account.where, "on_prem_ad");
  const w2 = mk({ synced: true }); await w2.dir.disableAccount({ id: "u-9", where: "entra" }); w2.dir.syncCycle(); assert.equal((await w2.dir.getUser("u-9")).enabled, true); // the trap the rule avoids
});
test("P7-X4 read-after-write lag: the executor re-reads; a step is recorded only once the source shows it", async () => {
  const w = mk({ lag: 1500 }); await start(w); const r = await w.ex.advance("off_abcdefgh1"); assert.equal(r.ok, true); assert.equal(r.step, "disable_account");
  const w2 = mk({ lag: 60_000 }); await start(w2); const r2 = await w2.ex.advance("off_abcdefgh1"); assert.equal(r2.ok, false); assert.equal(r2.error, "readback_still_enabled"); assert.deepEqual((await w2.ex.get("off_abcdefgh1")).run.done, ["verify_request"]);
  assert.equal((await w2.ex.get("off_abcdefgh1")).errors.length, 1);
});
test("P7-X5 outage / throttling in the middle: the run stays open and resumes; finished steps are not repeated", async () => {
  const w = mk(); await start(w); await w.ex.advance("off_abcdefgh1"); w.dir.faults.down.add("entra"); const r = await w.ex.advance("off_abcdefgh1"); assert.equal(r.ok, false); assert.match(r.error, /directory_unavailable/);
  w.dir.faults.down.clear(); w.dir.faults.throttleNext = 1; assert.equal((await w.ex.advance("off_abcdefgh1")).ok, false); const end = await w.ex.runToEnd("off_abcdefgh1"); assert.equal(end.status, "complete");
  assert.equal(w.audit.filter((e) => e.type === "offboard_step" && e.step === "disable_account").length, 1);
});
test("P7-X6 leftover access is never 'complete': memberships that do not go away give incomplete_handover with the count", async () => {
  const w = mk(); await start(w); w.dir.removeMemberships = async () => ({ ok: true }); const r = await w.ex.runToEnd("off_abcdefgh1");
  assert.equal(r.status, "incomplete_handover"); assert.equal(r.residual.openAccessItems, 3);
});
test("P7-X7 fail closed on audit: audit down -> no start, no step; finished runs are not re-run; second start with the same id refused", async () => {
  const w = mk(); w.setDown(true); assert.equal((await start(w)).error, "unavailable"); w.setDown(false); await start(w); w.setDown(true); const r = await w.ex.advance("off_abcdefgh1"); assert.equal(r.error, "unavailable"); assert.equal((await w.dir.getUser("u-9")).enabled, true);
  w.setDown(false); assert.equal((await start(w)).error, "run_exists"); await w.ex.runToEnd("off_abcdefgh1"); const n = w.audit.length; const again = await w.ex.advance("off_abcdefgh1"); assert.equal(again.status, "complete"); assert.equal(w.audit.length, n);
});
