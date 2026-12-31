/* P7 Patch management. [simulated T0: the executor is a simulation; nothing is installed on any machine].
   Flow (contract S4-S6): plan -> Dry Run -> approval by a LEAD who is not the requester -> apply with Before/After -> verify -> rollback on failed verification.
   Only patch ids from the injected catalog (shape KB + digits) can be planned: no free text ever reaches an executor. Approval is valid 24 h and covers exactly the devices in the plan.
   Every state change is audited STRICTLY first (audit down = nothing happens) and stored with an etag (a second writer loses). Evidence kind is always carried: "simulated" until a real executor exists. */
import { scopedStore } from "../store/tenant-store.mjs";
export const STATES = Object.freeze(["planned", "dry_run_ok", "dry_run_failed", "approved", "applied", "partial", "expired", "cancelled"]);
const PATCH = /^KB[0-9]{6,8}$/, DEV = /^dv_[0-9a-f]{32}$/, PID = /^[A-Za-z0-9_-]{3,64}$/, MAXDEV = 50, APPROVAL_MS = 24 * 3600_000, SEV = ["critical", "important", "moderate", "low"];
export function createSimExecutor({ failApply = [], failDryRun = [], failVerify = [], pending = {} } = {}) {
  const state = new Map(Object.entries(pending).map(([d, l]) => [d, new Set(l)])), log = [];
  return { kind: "simulated", log, state,
    async dryRun(deviceId, patchId) { log.push(["dryRun", deviceId, patchId]); return failDryRun.includes(deviceId) ? { ok: false, reason: "sim_precondition" } : { ok: true, pendingBefore: (state.get(deviceId) || new Set()).has(patchId) }; },
    async apply(deviceId, patchId) { log.push(["apply", deviceId, patchId]); if (failApply.includes(deviceId)) return { ok: false, reason: "sim_install_failed" }; (state.get(deviceId) || state.set(deviceId, new Set()).get(deviceId)).delete(patchId); return { ok: true }; },
    async verify(deviceId, patchId) { log.push(["verify", deviceId, patchId]); return { ok: !failVerify.includes(deviceId) && !(state.get(deviceId) || new Set()).has(patchId) }; },
    async rollback(deviceId, patchId) { log.push(["rollback", deviceId, patchId]); (state.get(deviceId) || state.set(deviceId, new Set()).get(deviceId)).add(patchId); return { ok: true }; } };
}
export function createPatchManager({ store, tenantId, auditStrict, executor, catalog, deviceOk = async () => true, now = () => Date.now() } = {}) {
  for (const [k, v] of Object.entries({ store, auditStrict, executor, catalog })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), jkey = (id) => "patch/job/" + id, no = (error) => ({ ok: false, error });
  const strict = async (e) => { try { await auditStrict({ ts: now(), tenantId, ...e }); return true; } catch { return false; } };
  const role = (a) => (a && PID.test(a.personId || "") && ["technician", "lead"].includes(a.role) ? a.role : null);
  let seq = 0; const newId = () => "pj" + now().toString(36) + (seq++).toString(36);
  async function save(e, rec) { return e ? s.putIfMatch(jkey(rec.id), rec, e.etag) : s.putIfNew(jkey(rec.id), rec); }
  async function load(id) { if (typeof id !== "string" || !/^pj[a-z0-9]{3,30}$/.test(id)) return null; return s.get(jkey(id)); }
  return {
    /* agent-reported (or synthetic) patch state of a device; bounded lists of catalog-shaped ids */
    async report({ deviceId, installed = [], pending = [], source = "agent" }) {
      if (!DEV.test(deviceId || "") || !["agent", "synthetic"].includes(source)) return no("bad_request");
      const clean = (l) => [...new Set((Array.isArray(l) ? l : []).filter((x) => PATCH.test(x)))].slice(0, 200);
      const v = { deviceId, source, at: now(), installed: clean(installed), pending: clean(pending) }, k = "patch/dev/" + deviceId;
      for (let i = 0; i < 5; i++) { const e = await s.get(k); if (e ? await s.putIfMatch(k, v, e.etag) : await s.putIfNew(k, v)) return { ok: true }; } return no("unavailable");
    },
    /* compliance: % of reported devices with zero missing critical/important patches; devices that never reported are counted separately, never as compliant */
    async compliance() {
      const cat = new Map((await catalog()).map((p) => [p.patchId, p])), rows = [];
      for (const e of await s.list("patch/dev/")) { const miss = e.value.pending.map((id) => cat.get(id)).filter(Boolean); rows.push({ deviceId: e.value.deviceId, source: e.value.source, missingCritical: miss.filter((p) => p.severity === "critical").length, missingImportant: miss.filter((p) => p.severity === "important").length, missingTotal: e.value.pending.length }); }
      const good = rows.filter((r) => r.missingCritical === 0 && r.missingImportant === 0).length;
      return { ok: true, devices: rows.sort((a, b) => b.missingCritical - a.missingCritical || b.missingImportant - a.missingImportant || a.deviceId.localeCompare(b.deviceId)), reported: rows.length, compliantPct: rows.length ? Math.round((good / rows.length) * 100) : null, simulated: rows.some((r) => r.source === "synthetic") };
    },
    async plan({ actor, patchId, deviceIds }) {
      if (!role(actor)) return no("forbidden"); if (!PATCH.test(patchId || "")) return no("bad_patch");
      const p = (await catalog()).find((x) => x.patchId === patchId); if (!p || !SEV.includes(p.severity)) return no("unknown_patch");
      const ids = [...new Set(Array.isArray(deviceIds) ? deviceIds : [])]; if (!ids.length || ids.length > MAXDEV || !ids.every((d) => DEV.test(d))) return no("bad_devices");
      for (const d of ids) if (!(await deviceOk(d))) return no("device_not_eligible");
      const id = newId(), rec = { id, patchId, severity: p.severity, rebootRequired: p.rebootRequired === true, requestedBy: actor.personId, state: "planned", createdAt: now(), kind: executor.kind || "simulated", items: ids.map((d) => ({ deviceId: d, dryRun: null, before: null, after: null, result: null })) };
      if (!(await strict({ type: "patch_planned", jobId: id, patchId, devices: ids.length, by: actor.personId }))) return no("unavailable");
      return (await save(null, rec)) ? { ok: true, jobId: id } : no("conflict");
    },
    async dryRun(jobId, actor) {
      if (!role(actor)) return no("forbidden"); const e = await load(jobId); if (!e) return no("not_found"); const j = structuredClone(e.value);
      if (j.state !== "planned") return no("bad_state");
      if (!(await strict({ type: "patch_dry_run", jobId, by: actor.personId }))) return no("unavailable");
      for (const it of j.items) { const r = await executor.dryRun(it.deviceId, j.patchId); it.dryRun = r.ok ? "ok" : "failed"; it.before = r.ok ? { pending: r.pendingBefore === true } : null; }
      j.state = j.items.every((i) => i.dryRun === "ok") ? "dry_run_ok" : "dry_run_failed"; j.dryRunAt = now();
      return (await save(e, j)) ? { ok: true, state: j.state, failed: j.items.filter((i) => i.dryRun !== "ok").map((i) => i.deviceId) } : no("conflict");
    },
    async approve(jobId, actor) {
      if (!actor || actor.role !== "lead" || !PID.test(actor.personId || "")) return no("forbidden"); const e = await load(jobId); if (!e) return no("not_found"); const j = structuredClone(e.value);
      if (j.requestedBy === actor.personId) return no("self_approval"); if (j.state !== "dry_run_ok") return no("bad_state");
      if (!(await strict({ type: "patch_approved", jobId, by: actor.personId }))) return no("unavailable");
      j.state = "approved"; j.approvedBy = actor.personId; j.approvedAt = now();
      return (await save(e, j)) ? { ok: true } : no("conflict");
    },
    async apply(jobId, actor) {
      if (!role(actor)) return no("forbidden"); const e = await load(jobId); if (!e) return no("not_found"); const j = structuredClone(e.value);
      if (j.state !== "approved") return no("bad_state");
      if (now() - j.approvedAt > APPROVAL_MS) { if (!(await strict({ type: "patch_expired", jobId }))) return no("unavailable"); j.state = "expired"; await save(e, j); return no("approval_expired"); }
      if (!(await strict({ type: "patch_apply_started", jobId, by: actor.personId, devices: j.items.length }))) return no("unavailable");
      for (const it of j.items) {
        const a = await executor.apply(it.deviceId, j.patchId);
        if (!a.ok) { it.result = "install_failed"; it.after = { installed: false }; continue; }
        const v = await executor.verify(it.deviceId, j.patchId);
        if (v.ok) { it.result = "verified"; it.after = { installed: true }; } else { const r = await executor.rollback(it.deviceId, j.patchId); it.result = r.ok ? "rolled_back" : "rollback_failed"; it.after = { installed: false }; }
      }
      j.state = j.items.every((i) => i.result === "verified") ? "applied" : "partial"; j.appliedAt = now();
      return (await save(e, j)) ? { ok: true, state: j.state, results: j.items.map((i) => ({ deviceId: i.deviceId, result: i.result })) } : no("conflict");
    },
    async cancel(jobId, actor) {
      if (!role(actor)) return no("forbidden"); const e = await load(jobId); if (!e) return no("not_found"); const j = structuredClone(e.value);
      if (["applied", "partial", "cancelled", "expired"].includes(j.state)) return no("bad_state");
      if (!(await strict({ type: "patch_cancelled", jobId, by: actor.personId }))) return no("unavailable"); j.state = "cancelled";
      return (await save(e, j)) ? { ok: true } : no("conflict");
    },
    async get(jobId) { const e = await load(jobId); return e ? { ok: true, job: e.value } : no("not_found"); },
    async list() { return (await s.list("patch/job/")).map((e) => e.value).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)); },
  };
}
