/* P7 SLA sweep through the REAL reconcile scheduler. Evidence: [simulated] T0, memory store, fake clock. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createNativeDesk } from "../lib/platform/native-desk.mjs"; import { createReconcileScheduler } from "../lib/platform/reconcile-scheduler.mjs";
import { createSlaSweep } from "../lib/platform/sd-sla-sweep.mjs"; import { createAlertTickets } from "../lib/platform/mon-alert-tickets.mjs";
const T = "acme-corp", D = "dv_" + "c".repeat(32), MIN = 60_000;
const mk = (o = {}) => {
  let t = 50_000_000; const store = createMemoryStore(), now = () => t, audit = []; let down = false;
  const desk = createNativeDesk({ store, tenantId: T, now, policy: undefined, classify: () => ({ allowed: false }) });
  const at = createAlertTickets({ store, tenantId: T, desk, now });
  const auditStrict = async (e) => { if (down) throw new Error("down"); audit.push(e); };
  const sweep = createSlaSweep({ store, deskFor: (x) => (x === T ? desk : null), priorityFor: async (_, r) => (await at.priorityOf(r.id)) || "P3", auditStrict, now, ...o });
  const sched = createReconcileScheduler({ store, core: sweep, listTenants: async () => [T], auditStrict, now });
  return { store, desk, at, sweep, sched, audit, adv: (m) => { t += m * MIN; }, setDown: (v) => { down = v; } };
};
const raise = (w, sev = "crit") => w.at.open({ deviceId: D, alerts: [{ metric: "cpu_pct", severity: sev, value: 99 }] }).then((r) => r.tickets[0].ticketId);
test("P7-W1 no breach, no action; breach of a P1 L1 ticket -> escalated to L2 with reason sla_breach, lead notified once", async () => {
  const w = mk(); const id = await raise(w); await w.sched.runOnce(); assert.equal((await w.desk.get(id)).record.state, "NEW");
  w.adv(16); const r = await w.sched.runOnce(); assert.equal((await w.desk.get(id)).record.state, "ESCALATED_L2"); assert.ok(r.results[0].status);
  assert.deepEqual((await w.desk.get(id)).record.handoff.escalationReasons, ["sla_breach"]);
  assert.equal((await w.sweep.outbox(T)).filter((n) => n.action === "notify_lead").length, 1);
});
test("P7-W2 idempotent: running the sweep again later does not escalate twice or notify twice", async () => {
  const w = mk(); const id = await raise(w); w.adv(16); await w.sweep.reconcile({ tenantId: T }); w.adv(10); const r2 = await w.sweep.reconcile({ tenantId: T });
  assert.equal((await w.sweep.outbox(T)).length, 1); assert.equal((await w.desk.get(id)).record.events.filter((e) => e.to === "ESCALATED_L2").length, 1); assert.equal(r2.failed, 0);
});
test("P7-W3 fail closed: audit down -> NO escalation, NO notice, failure counted; back up -> acts", async () => {
  const w = mk(); const id = await raise(w); w.adv(16); w.setDown(true); const r = await w.sweep.reconcile({ tenantId: T });
  assert.equal(r.ok, false); assert.ok(r.failed >= 1); assert.equal((await w.desk.get(id)).record.state, "NEW"); assert.equal((await w.sweep.outbox(T)).length, 0);
  w.setDown(false); const r2 = await w.sweep.reconcile({ tenantId: T }); assert.equal(r2.ok, true); assert.equal((await w.desk.get(id)).record.state, "ESCALATED_L2");
});
test("P7-W4 at-risk P1 -> warn_assignee only (no escalation); closed tickets are never touched", async () => {
  const w = mk(); const id = await raise(w); w.adv(12); await w.sweep.reconcile({ tenantId: T }); assert.equal((await w.desk.get(id)).record.state, "NEW"); assert.deepEqual((await w.sweep.outbox(T)).map((n) => n.action), ["warn_assignee"]);
  await w.desk.rejectResolution(id); await w.desk.takeL2(id); await w.desk.resolveL2(id); await w.desk.close(id); w.adv(999); const r = await w.sweep.reconcile({ tenantId: T }); assert.equal(r.applied, 0);
});
test("P7-W5 notify callback failure is counted (not swallowed) and the notice stays undelivered", async () => {
  const w = mk({ notify: async () => { throw new Error("smtp down"); } }); await raise(w); w.adv(16); const r = await w.sweep.reconcile({ tenantId: T });
  assert.ok(r.failed >= 1); assert.ok((await w.sweep.outbox(T)).every((n) => n.delivered === false));
});
test("P7-W5b an undelivered notice is retried on the next sweep and then marked delivered once", async () => {
  let fail = true, sent = 0; const w = mk({ notify: async () => { if (fail) throw new Error("x"); sent++; } }); await raise(w); w.adv(16); await w.sweep.reconcile({ tenantId: T });
  fail = false; await w.sweep.reconcile({ tenantId: T }); const first = sent; await w.sweep.reconcile({ tenantId: T }); assert.ok(first >= 1); assert.equal(sent, first); assert.ok((await w.sweep.outbox(T)).every((n) => n.delivered === true));
});
test("P7-W6 tenant isolation + bad tenant: unknown company has no desk; malformed id refused", async () => {
  const w = mk(); assert.deepEqual(await w.sweep.reconcile({ tenantId: "other-co" }), { ok: false, error: "no_desk" }); assert.equal((await w.sweep.reconcile({ tenantId: "x" })).ok, false);
});
