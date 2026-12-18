/* P7 SLA + alert->ticket. Evidence: [simulated] T0, memory store, native desk in-process. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { slaStatus, nextActions, SLA_DEFAULTS } from "../lib/platform/sd-sla.mjs"; import { createAlertTickets } from "../lib/platform/mon-alert-tickets.mjs";
const T = "acme-corp", D = "dv_" + "b".repeat(32), MIN = 60_000;
const mk = () => { let t = 10_000_000; const store = createMemoryStore(), now = () => t; const desk = createNativeDesk({ store, tenantId: T, now, policy: undefined, classify: () => ({ allowed: false }) }); const audit = []; return { store, desk, at: createAlertTickets({ store, tenantId: T, desk, now, audit: (e) => audit.push(e) }), audit, adv: (m) => { t += m * MIN; }, now }; };
test("P7-S1 SLA clock: ok -> at_risk at 75% -> breached; response met once handled; terminal stops the clock", () => {
  const c = 0, p = (min, state = "NEW") => slaStatus({ priority: "P1", createdAt: c, state, now: min * MIN });
  assert.equal(p(5).response, "ok"); assert.equal(p(12).response, "at_risk"); assert.equal(p(15).response, "breached"); assert.equal(p(300).resolution, "breached");
  assert.equal(p(100, "IN_PROGRESS_L2").response, "met"); assert.equal(p(900, "CLOSED").resolution, "met"); assert.equal(p(900, "CLOSED").terminal, true);
  assert.equal(slaStatus({ priority: "P9", createdAt: 0, state: "NEW", now: 1 }).ok, false); assert.equal(slaStatus({ priority: "P1", createdAt: NaN, state: "NEW", now: 1 }).ok, false);
});
test("P7-S2 next actions: breach on L1 -> escalate (+ notify lead for P1/P2); risk -> warn; terminal/bad -> nothing", () => {
  const s = (priority, min, state = "NEW") => slaStatus({ priority, createdAt: 0, state, now: min * MIN });
  assert.deepEqual(nextActions(s("P1", 20)), ["escalate_l2", "notify_lead"]); assert.deepEqual(nextActions(s("P3", 300)), ["escalate_l2"]); assert.deepEqual(nextActions(s("P1", 12)), ["warn_assignee"]);
  assert.deepEqual(nextActions(s("P1", 300, "ESCALATED_L2"), { level: "L2" }), ["notify_lead"]); assert.deepEqual(nextActions(s("P1", 900, "CLOSED")), []); assert.deepEqual(nextActions({ ok: false }), []);
  assert.ok(Object.isFrozen(SLA_DEFAULTS));
});
test("P7-S3 alert opens ONE ticket per device+metric; crit=P1, warn=P3; channel Monitoring alert; synthetic labelled", async () => {
  const { at, desk, audit } = mk(); const r = await at.open({ deviceId: D, source: "synthetic", alerts: [{ metric: "cpu_pct", severity: "crit", value: 97 }, { metric: "mem_pct", severity: "warn", value: 88 }] });
  assert.equal(r.tickets.length, 2); assert.ok(r.tickets.every((x) => x.created)); assert.equal(await at.priorityOf(r.tickets[0].ticketId), "P1"); assert.equal(await at.priorityOf(r.tickets[1].ticketId), "P3");
  const g = await desk.get(r.tickets[0].ticketId); assert.equal(g.record.channel, "Monitoring alert"); assert.match(g.record.summary, /\[SYNTHETIC\]/); assert.equal(g.record.openedBy, "monitoring"); assert.equal(audit.filter((e) => e.type === "alert_ticket_opened").length, 2);
});
test("P7-S4 no storm: the same alert 50 times -> still one ticket; warn then crit raises priority to P1 without a second ticket", async () => {
  const { at, desk } = mk(); let id; for (let i = 0; i < 50; i++) { const r = await at.open({ deviceId: D, alerts: [{ metric: "disk_used_pct", severity: "warn", value: 90 }] }); id ??= r.tickets[0].ticketId; assert.equal(r.tickets[0].ticketId, id); }
  assert.equal((await desk.list()).length, 1); await at.open({ deviceId: D, alerts: [{ metric: "disk_used_pct", severity: "crit", value: 97 }] }); assert.equal((await desk.list()).length, 1); assert.equal(await at.priorityOf(id), "P1");
});
test("P7-S5 after the ticket is closed, a new alert opens a new ticket (not swallowed forever)", async () => {
  const { at, desk } = mk(); const a = (await at.open({ deviceId: D, alerts: [{ metric: "cpu_pct", severity: "crit", value: 99 }] })).tickets[0].ticketId;
  assert.equal((await desk.takeL2(a)).ok, false); // a NEW ticket cannot jump to L2: the state machine is respected, not bypassed
  const e = await desk.rejectResolution(a); assert.equal(e.ok, true); await desk.takeL2(a); await desk.resolveL2(a); assert.equal((await desk.close(a)).ok, true);
  const b = (await at.open({ deviceId: D, alerts: [{ metric: "cpu_pct", severity: "crit", value: 99 }] })).tickets[0]; assert.equal(b.created, true); assert.notEqual(b.ticketId, a);
});
test("P7-S6 hostile input: bad device id / metric / severity / non-array are ignored or refused; no device text reaches the ticket", async () => {
  const { at, desk } = mk(); assert.equal((await at.open({ deviceId: "x", alerts: [] })).ok, false); assert.equal((await at.open({ deviceId: D, alerts: "no" })).ok, false);
  const r = await at.open({ deviceId: D, alerts: [{ metric: "a b;rm -rf", severity: "crit", value: 1 }, { metric: "cpu_pct", severity: "boom", value: 1 }, null, { metric: "service:Spooler", severity: "crit", value: "<script>alert(1)</script>" }] });
  assert.equal(r.tickets.length, 1); const g = await desk.get(r.tickets[0].ticketId); assert.match(g.record.summary, /= n\/a/); assert.doesNotMatch(g.record.summary, /script/);
});
