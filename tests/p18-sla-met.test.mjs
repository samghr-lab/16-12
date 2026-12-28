/* P18 "SLA met %": a finished ticket counts as met only if it was answered and finished in time. [simulated] in-memory desk, injected clock. */
import test from "node:test"; import assert from "node:assert/strict";
import { createReports } from "../lib/platform/reports.mjs";
import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createMemoryStore } from "../lib/store/cas-store.mjs";

const T = "acme-corp", MIN = 60_000;
const tickets = async (list, now) => (await createReports({ tenantId: T, now: () => now, sources: { tickets: async () => list } }).build()).sections.tickets; // default priority P3: response 240, resolve 4320 min
const rec = (id, state, events, extra = {}) => ({ id, state, createdAt: 0, events: events.map(([to, min]) => ({ to, at: new Date(min * MIN).toISOString() })), ...extra });

test("P18-1 on time is met, late resolve or late response is missed, on a real desk record", async () => {
  let t = 0; const desk = createNativeDesk({ store: createMemoryStore(), tenantId: T, now: () => t, classify: () => ({ allowed: false }) });
  const open = async () => (await desk.openRaw({ description: "printer does not print" })).ticketId;
  const run = async (answerMin, resolveMin) => { t = 1_000_000_000; const t0 = t, id = await open();
    t = t0 + answerMin * MIN; assert.equal((await desk.escalate(id, ["repair_failed"], "system")).ok, true); assert.equal((await desk.takeL2(id)).ok, true);
    t = t0 + resolveMin * MIN; assert.equal((await desk.resolveL2(id)).ok, true); return id; };
  await run(10, 100); await run(10, 5000); await run(300, 400);
  const s = await tickets(await desk.list(), t + 100_000 * MIN);
  assert.deepEqual([s.sla.met, s.sla.missed, s.sla.unmeasured], [1, 2, 0]); assert.equal(s.slaMetPct, 33);
});
test("P18-2 timeout closes, merged duplicates and unrecorded times are not counted, in either direction", async () => {
  const s = await tickets([
    rec(1, "CLOSED", [["ESCALATED_L2", 1], ["RESOLVED_L2", 2], ["CLOSED", 9000]]), // judged at the resolve, not at the later close
    rec(2, "CLOSED_TIMEOUT", [["DIAGNOSING", 1], ["CLOSED_TIMEOUT", 2]]),
    rec(3, "CLOSED", [["ESCALATED_L2", 1], ["RESOLVED_L2", 2]], { closure: { kind: "duplicate" } }),
    rec(4, "CLOSED", []),
  ], 10_000 * MIN);
  assert.deepEqual([s.sla.met, s.sla.missed, s.sla.unmeasured], [1, 0, 3]); assert.equal(s.slaMetPct, 100);
  const none = await tickets([rec(4, "CLOSED", [])], MIN); assert.equal(none.slaMetPct, null, "nothing measurable is no data, not 100 or 0");
});
test("P18-3 an open ticket that was answered late stays breached", async () => {
  const s = await tickets([rec(1, "IN_PROGRESS_L2", [["ESCALATED_L2", 300]])], 400 * MIN);
  assert.deepEqual([s.sla.breached, s.sla.ok], [1, 0]); assert.equal(s.slaMetPct, 0);
});
