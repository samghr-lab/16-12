/* P7 Service Desk end to end. Evidence: [simulated] T0: telemetry -> alert -> ticket -> SLA breach -> escalation -> assignment, on a fake clock and a memory store. No real device, mail or person. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createServiceDesk } from "../lib/servicedesk/desk-service.mjs"; import { createTelemetryService } from "../lib/monitoring/telemetry.mjs"; import { createReconcileScheduler } from "../lib/platform/reconcile-scheduler.mjs";
import { feed } from "../lib/monitoring/synthetic-fleet.mjs";
const T = "acme-corp", D = "dv_" + "e".repeat(32), MIN = 60_000, P = (id, o = {}) => ({ personId: id, role: "technician", active: true, onLeave: false, skills: [], ...o });
const mk = (roster) => { let t = 2e9; const store = createMemoryStore(), audit = [], sent = []; let down = false; const auditStrict = async (e) => { if (down) throw new Error("d"); audit.push(e); };
  const sd = createServiceDesk({ store, tenantId: T, roster: async () => roster, auditStrict, notify: async (n) => { sent.push(n); }, now: () => t });
  const tele = createTelemetryService({ store, now: () => t, audit: () => {} }); return { sd, tele, store, audit, sent, auditStrict, adv: (m) => { t += m * MIN; }, now: () => t, setDown: (v) => { down = v; } }; };
test("P7-E1 chain: CPU 99% on a device -> alert -> P1 ticket -> 16 min unhandled -> escalated L2 -> lead notified -> assigned to the skilled technician", async () => {
  const w = mk([P("tech-a"), P("tech-hw", { skills: ["Hardware/Endpoint"] }), P("lead-1", { role: "lead" })]);
  const ing = await w.tele.ingest({ tenantId: T, deviceId: D, facts: { cpu_pct: 99, mem_pct: 40 } }); const tk = await w.sd.ingestAlerts({ deviceId: D, alerts: ing.alerts }); const id = tk.tickets[0].ticketId;
  assert.deepEqual(await w.sd.status(id), { state: "NEW", level: "L1", assignee: null, priority: "P1", channel: "Monitoring alert" });
  w.adv(5); assert.equal((await w.sd.tick()).assigned, 0); w.adv(11); const r = await w.sd.tick(); assert.equal(r.ok, true); assert.equal(r.assigned, 1);
  const st = await w.sd.status(id); assert.equal(st.state, "ESCALATED_L2"); assert.equal(st.assignee, "tech-hw"); assert.ok(w.sent.some((n) => n.action === "notify_lead" && n.ticketId === id));
  const types = w.audit.map((e) => e.type); assert.ok(["sla_action", "ticket_assigned"].every((x) => types.includes(x)));
});
test("P7-E2 repeated ticks are stable: no second escalation, no second assignment, no second notice", async () => {
  const w = mk([P("tech-a", { skills: ["Hardware/Endpoint"] })]); const id = (await w.sd.ingestAlerts({ deviceId: D, alerts: [{ metric: "cpu_pct", severity: "crit", value: 99 }] })).tickets[0].ticketId; w.adv(16); await w.sd.tick(); const n = w.audit.length, sent = w.sent.length;
  w.adv(5); const r = await w.sd.tick(); assert.equal(r.assigned, 0); assert.equal(w.audit.length, n); assert.equal(w.sent.length, sent); assert.equal((await w.sd.status(id)).assignee, "tech-a");
});
test("P7-E3 assignee on leave -> next tick reassigns; nobody available -> counted as unassigned, ticket stays visible", async () => {
  const HW = { skills: ["Hardware/Endpoint"] }, roster = [P("tech-a", HW), P("tech-b", HW)]; const w = mk(roster); const id = (await w.sd.ingestAlerts({ deviceId: D, alerts: [{ metric: "mem_pct", severity: "crit", value: 99 }] })).tickets[0].ticketId; w.adv(16); await w.sd.tick();
  assert.equal((await w.sd.status(id)).assignee, "tech-a"); roster[0].onLeave = true; assert.equal((await w.sd.tick()).assigned, 1); assert.equal((await w.sd.status(id)).assignee, "tech-b");
  roster[1].active = false; const r = await w.sd.tick(); assert.equal(r.unassigned, 1); assert.equal((await w.sd.status(id)).assignee, null);
});
test("P7-E4 a human-reported ticket (employee) is P3 and is NOT assigned while still L1; it escalates only on the P3 SLA (4 h response)", async () => {
  const w = mk([P("tech-a")]); const r = await w.sd.submit({ source: "employee", actor: { kind: "person", role: "employee", personId: "emp-1" }, payload: { description: "souris ne répond plus" } });
  w.adv(30); await w.sd.tick(); assert.equal((await w.sd.status(r.ticketId)).state, "NEW"); w.adv(240); await w.sd.tick(); assert.equal((await w.sd.status(r.ticketId)).state, "ESCALATED_L2"); assert.equal((await w.sd.status(r.ticketId)).assignee, "tech-a");
});
test("P7-E5 fail closed end to end: audit down -> breached ticket is neither escalated nor assigned; tick reports not ok", async () => {
  const w = mk([P("tech-a")]); const id = (await w.sd.ingestAlerts({ deviceId: D, alerts: [{ metric: "cpu_pct", severity: "crit", value: 99 }] })).tickets[0].ticketId; w.adv(16); w.setDown(true);
  const r = await w.sd.tick(); assert.equal(r.ok, false); assert.equal((await w.sd.status(id)).state, "NEW"); assert.equal((await w.sd.status(id)).assignee, null);
});
test("P7-E6 it runs under the EXISTING reconcile scheduler (lease + strict run audit) and a 300-device synthetic fleet produces a bounded, deduplicated ticket set", async () => {
  const w = mk([P("tech-a"), P("tech-b")]); const sched = createReconcileScheduler({ store: w.store, core: w.sd.core, listTenants: async () => [T], auditStrict: w.auditStrict, now: w.now });
  await feed({ ingest: async (x) => { const r = await w.tele.ingest(x); if (r.ok && r.alerts.length) await w.sd.ingestAlerts({ deviceId: x.deviceId, source: "synthetic", alerts: r.alerts }); return r; } }, { tenantId: T, count: 300, seed: 3, sick: 0.1 });
  const n1 = (await w.sd.desk.list()).length; assert.ok(n1 > 0 && n1 < 300 * 5);
  await feed({ ingest: async (x) => { const r = await w.tele.ingest(x); if (r.ok && r.alerts.length) await w.sd.ingestAlerts({ deviceId: x.deviceId, source: "synthetic", alerts: r.alerts }); return r; } }, { tenantId: T, count: 300, seed: 3, sick: 0.1 });
  assert.equal((await w.sd.desk.list()).length, n1); w.adv(16); const run = await sched.runOnce(); assert.equal(run.results[0].tenantId, T); assert.ok(w.audit.some((e) => e.type === "reconcile_finished"));
  const open = (await w.sd.desk.list()).filter((r) => r.state === "ESCALATED_L2"); assert.ok(open.length > 0); for (const r of open) assert.ok(["tech-a", "tech-b"].includes((await w.sd.status(r.id)).assignee) || (await w.sd.status(r.id)).assignee === null);
});
test("P7-E7 rule visible end to end: a P1 with no skilled technician and no lead stays UNASSIGNED (counted), it is never given to a random technician", async () => {
  const w = mk([P("tech-a")]); const id = (await w.sd.ingestAlerts({ deviceId: D, alerts: [{ metric: "cpu_pct", severity: "crit", value: 99 }] })).tickets[0].ticketId; w.adv(16); const r = await w.sd.tick(); assert.equal(r.unassigned, 1); assert.equal((await w.sd.status(id)).assignee, null); assert.equal((await w.sd.status(id)).state, "ESCALATED_L2");
});
