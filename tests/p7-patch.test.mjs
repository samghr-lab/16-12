/* P7 patch management. Evidence: [simulated] T0, simulated executor, memory store. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createPatchManager, createSimExecutor } from "../lib/platform/pm-patch.mjs";
const T = "acme-corp", D = (c) => "dv_" + c.repeat(32), D1 = D("a"), D2 = D("b"), D3 = D("c");
const tech = { personId: "tech-a", role: "technician" }, lead = { personId: "lead-z", role: "lead" }, lead2 = { personId: "lead-y", role: "lead" };
const CAT = [{ patchId: "KB5000001", title: "x", severity: "critical", rebootRequired: true }, { patchId: "KB5000002", title: "y", severity: "low" }];
const mk = (ex = {}, o = {}) => { const store = createMemoryStore(), audit = []; let down = false, t = 1e12; const executor = createSimExecutor({ pending: { [D1]: ["KB5000001"], [D2]: ["KB5000001"], [D3]: ["KB5000001"] }, ...ex });
  const m = createPatchManager({ store, tenantId: T, auditStrict: async (e) => { if (down) throw new Error("d"); audit.push(e); }, executor, catalog: async () => CAT, now: () => t, ...o }); return { m, audit, executor, setDown: (v) => { down = v; }, adv: (ms) => { t += ms; } }; };
const ready = async (w, ids = [D1, D2]) => { const p = await w.m.plan({ actor: tech, patchId: "KB5000001", deviceIds: ids }); await w.m.dryRun(p.jobId, tech); await w.m.approve(p.jobId, lead); return p.jobId; };
test("P7-P1 happy path: plan -> dry run -> lead approves -> apply -> verified, with Before/After and an audit line per step", async () => {
  const w = mk(); const id = await ready(w); const r = await w.m.apply(id, tech); assert.equal(r.state, "applied"); assert.ok(r.results.every((x) => x.result === "verified"));
  const j = (await w.m.get(id)).job; assert.equal(j.kind, "simulated"); assert.deepEqual(j.items[0].before, { pending: true }); assert.deepEqual(j.items[0].after, { installed: true });
  assert.deepEqual(w.audit.map((a) => a.type), ["patch_planned", "patch_dry_run", "patch_approved", "patch_apply_started"]);
});
test("P7-P2 order is enforced: no approval before dry run, no apply before approval, no re-apply", async () => {
  const w = mk(); const p = await w.m.plan({ actor: tech, patchId: "KB5000001", deviceIds: [D1] });
  assert.equal((await w.m.approve(p.jobId, lead)).error, "bad_state"); assert.equal((await w.m.apply(p.jobId, tech)).error, "bad_state");
  await w.m.dryRun(p.jobId, tech); assert.equal((await w.m.apply(p.jobId, tech)).error, "bad_state"); await w.m.approve(p.jobId, lead); await w.m.apply(p.jobId, tech); assert.equal((await w.m.apply(p.jobId, tech)).error, "bad_state");
  assert.equal(w.executor.log.filter((l) => l[0] === "apply").length, 1);
});
test("P7-P3 approval: only a lead, never the requester; an employee/technician cannot approve", async () => {
  const w = mk(); const p = await w.m.plan({ actor: lead, patchId: "KB5000001", deviceIds: [D1] }); await w.m.dryRun(p.jobId, lead);
  assert.equal((await w.m.approve(p.jobId, lead)).error, "self_approval"); assert.equal((await w.m.approve(p.jobId, tech)).error, "forbidden"); assert.equal((await w.m.approve(p.jobId, { personId: "emp-1", role: "employee" })).error, "forbidden");
  assert.equal((await w.m.approve(p.jobId, lead2)).ok, true);
});
test("P7-P4 failed dry run blocks the job; failed install and failed verification are recorded per device, verification failure triggers rollback", async () => {
  const w = mk({ failDryRun: [D2] }); const p = await w.m.plan({ actor: tech, patchId: "KB5000001", deviceIds: [D1, D2] }); const d = await w.m.dryRun(p.jobId, tech); assert.equal(d.state, "dry_run_failed"); assert.deepEqual(d.failed, [D2]); assert.equal((await w.m.approve(p.jobId, lead)).error, "bad_state");
  const w2 = mk({ failApply: [D1], failVerify: [D2] }); const id = await ready(w2, [D1, D2, D3]); const r = await w2.m.apply(id, tech); assert.equal(r.state, "partial");
  assert.deepEqual(Object.fromEntries(r.results.map((x) => [x.deviceId, x.result])), { [D1]: "install_failed", [D2]: "rolled_back", [D3]: "verified" }); assert.ok(w2.executor.log.some((l) => l[0] === "rollback" && l[1] === D2));
});
test("P7-P5 fail closed: audit down at each step -> nothing changes and the executor is never called", async () => {
  const w = mk(); w.setDown(true); assert.equal((await w.m.plan({ actor: tech, patchId: "KB5000001", deviceIds: [D1] })).error, "unavailable"); w.setDown(false);
  const p = await w.m.plan({ actor: tech, patchId: "KB5000001", deviceIds: [D1] }); w.setDown(true); assert.equal((await w.m.dryRun(p.jobId, tech)).error, "unavailable"); assert.equal((await w.m.get(p.jobId)).job.state, "planned"); assert.equal(w.executor.log.length, 0);
  w.setDown(false); await w.m.dryRun(p.jobId, tech); await w.m.approve(p.jobId, lead); w.setDown(true); assert.equal((await w.m.apply(p.jobId, tech)).error, "unavailable"); assert.equal(w.executor.log.filter((l) => l[0] === "apply").length, 0); assert.equal((await w.m.get(p.jobId)).job.state, "approved");
});
test("P7-P6 input is closed: only catalog patch ids, device-id shapes, at most 50 devices, eligible devices; free text never reaches the executor", async () => {
  const w = mk(); const bad = [["KB5000001; rm -rf /", [D1]], ["KB9999999", [D1]], ["KB5000001", []], ["KB5000001", ["x"]], ["KB5000001", Array.from({ length: 51 }, (_, i) => "dv_" + i.toString(16).padStart(32, "0"))]];
  for (const [patchId, deviceIds] of bad) assert.equal((await w.m.plan({ actor: tech, patchId, deviceIds })).ok, false);
  assert.equal((await w.m.plan({ actor: { personId: "emp", role: "employee" }, patchId: "KB5000001", deviceIds: [D1] })).error, "forbidden");
  const w2 = mk({}, { deviceOk: async (d) => d !== D2 }); assert.equal((await w2.m.plan({ actor: tech, patchId: "KB5000001", deviceIds: [D1, D2] })).error, "device_not_eligible"); assert.equal(w.executor.log.length, 0);
});
test("P7-P7 approval expires after 24 h; cancel works before apply and not after", async () => {
  const w = mk(); const id = await ready(w); w.adv(25 * 3600_000); assert.equal((await w.m.apply(id, tech)).error, "approval_expired"); assert.equal((await w.m.get(id)).job.state, "expired"); assert.equal(w.executor.log.filter((l) => l[0] === "apply").length, 0);
  const w2 = mk(); const p = await w2.m.plan({ actor: tech, patchId: "KB5000001", deviceIds: [D1] }); assert.equal((await w2.m.cancel(p.jobId, tech)).ok, true); assert.equal((await w2.m.dryRun(p.jobId, tech)).error, "bad_state");
});
test("P7-P8 compliance counts only reported devices, never treats silence as compliant, labels synthetic data", async () => {
  const w = mk(); assert.equal((await w.m.compliance()).compliantPct, null);
  await w.m.report({ deviceId: D1, pending: ["KB5000001", "KB5000002", "bad id"], installed: [], source: "synthetic" }); await w.m.report({ deviceId: D2, pending: ["KB5000002"], source: "synthetic" });
  const c = await w.m.compliance(); assert.equal(c.reported, 2); assert.equal(c.compliantPct, 50); assert.equal(c.simulated, true); assert.equal(c.devices[0].deviceId, D1); assert.equal(c.devices[0].missingTotal, 2);
  assert.equal((await w.m.report({ deviceId: "x", pending: [] })).ok, false); assert.equal((await w.m.report({ deviceId: D1, source: "real" })).ok, false);
});
test("P7-P9 tenant isolation: a manager for another tenant sees none of these jobs", async () => {
  const store = createMemoryStore(); const mkT = (t) => createPatchManager({ store, tenantId: t, auditStrict: async () => {}, executor: createSimExecutor(), catalog: async () => CAT });
  const a = mkT("acme-corp"), b = mkT("other-corp"); const p = await a.plan({ actor: tech, patchId: "KB5000001", deviceIds: [D1] }); assert.equal((await b.get(p.jobId)).error, "not_found"); assert.deepEqual(await b.list(), []);
});
