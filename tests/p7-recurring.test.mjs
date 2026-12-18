/* P7 recurring-problem report. Evidence: [simulated] T0, hand-made tickets. Counts only; says nothing about real causes. */
import test from "node:test"; import assert from "node:assert/strict";
import { recurringReport } from "../lib/platform/sd-recurring.mjs";
const DAY = 86_400_000, NOW = Date.parse("2026-12-18T12:00:00Z"), at = (d) => new Date(NOW - d * DAY).toISOString();
let n = 0; const t = (deviceId, category, d) => ({ id: ++n, deviceId, category, createdAt: at(d), summary: "free text <x>" });
test("P7-R1 same device + category >= 3 in the window is recurring; 2 is not; other category / other device do not mix", () => {
  const r = recurringReport([t("dv1", "Hardware/Endpoint", 1), t("dv1", "Hardware/Endpoint", 5), t("dv1", "Hardware/Endpoint", 20), t("dv1", "General", 2), t("dv2", "Hardware/Endpoint", 3), t("dv2", "Hardware/Endpoint", 4)], { now: NOW });
  assert.equal(r.ok, true); assert.equal(r.device_recurring.length, 1); assert.deepEqual([r.device_recurring[0].deviceId, r.device_recurring[0].count], ["dv1", 3]); assert.equal(r.device_recurring[0].ticketIds.length, 3);
});
test("P7-R2 the window is respected (old tickets and future-dated tickets are ignored)", () => {
  const r = recurringReport([t("dv1", "General", 1), t("dv1", "General", 2), t("dv1", "General", 45), t("dv1", "General", -3)], { now: NOW }); assert.equal(r.device_recurring.length, 0); assert.equal(r.ticketsInWindow, 2);
  assert.equal(recurringReport([t("dv1", "General", 1), t("dv1", "General", 2), t("dv1", "General", 45)], { now: NOW, windowDays: 60 }).device_recurring.length, 1);
});
test("P7-R3 widespread: one category on >= 5 DIFFERENT devices; five tickets on one device is NOT widespread", () => {
  const many = ["a", "b", "c", "d", "e"].map((d) => t("dv-" + d, "Network/Connectivity", 2)), one = Array.from({ length: 6 }, () => t("dv-x", "Security", 2));
  const r = recurringReport([...many, ...one], { now: NOW }); assert.deepEqual(r.widespread, [{ category: "Network/Connectivity", devices: 5, tickets: 5 }]); assert.equal(r.device_recurring[0].category, "Security");
});
test("P7-R4 tickets without a device are counted as unattributed only; output has no free text; deviceRef is accepted as the device", () => {
  const r = recurringReport([{ id: 1, category: "General", createdAt: at(1), summary: "secret" }, { id: 2, deviceRef: "PC-01", category: "General", createdAt: at(1) }, { id: 3, deviceRef: "PC-01", category: "General", createdAt: at(2) }, { id: 4, deviceRef: "PC-01", category: "General", createdAt: at(3) }], { now: NOW });
  assert.equal(r.unattributed, 1); assert.equal(r.device_recurring[0].deviceId, "PC-01"); assert.doesNotMatch(JSON.stringify(r), /secret/); assert.match(r.note, /no cause/);
});
test("P7-R5 deterministic order and hostile input: bad parameters refused, junk rows ignored", () => {
  const rows = [t("dv-b", "General", 1), t("dv-b", "General", 2), t("dv-b", "General", 3), t("dv-a", "General", 1), t("dv-a", "General", 2), t("dv-a", "General", 3)];
  assert.deepEqual(recurringReport(rows, { now: NOW }).device_recurring.map((x) => x.deviceId), ["dv-a", "dv-b"]); assert.deepEqual(recurringReport([...rows].reverse(), { now: NOW }), recurringReport(rows, { now: NOW }));
  assert.equal(recurringReport(null).ok, false); assert.equal(recurringReport([], { now: NOW, deviceMin: 1 }).ok, false); assert.equal(recurringReport([null, {}, { createdAt: "x", category: 1 }, { createdAt: at(1) }], { now: NOW }).ticketsInWindow, 0);
});
test("P7-R6 works on real desk records (native desk shape) including closed tickets: recurrence counts history, not only open ones", async () => {
  const { createMemoryStore } = await import("../lib/store/cas-store.mjs"), { createNativeDesk } = await import("../lib/platform/native-desk.mjs"); let clock = NOW - 5 * DAY;
  const d = createNativeDesk({ store: createMemoryStore(), tenantId: "acme-corp", now: () => clock, policy: undefined, classify: () => ({ allowed: false }) }); const dev = "dv_" + "f".repeat(32);
  for (let i = 0; i < 3; i++) { const o = await d.openRaw({ description: "écran noir encore", category: "Hardware/Endpoint", deviceId: dev }); await d.rejectResolution(o.ticketId); await d.takeL2(o.ticketId); await d.resolveL2(o.ticketId); await d.close(o.ticketId); clock += DAY; }
  const r = recurringReport(await d.list(), { now: NOW }); assert.equal(r.device_recurring.length, 1); assert.equal(r.device_recurring[0].count, 3);
});
