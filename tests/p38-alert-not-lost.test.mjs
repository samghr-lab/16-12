/* Found by tools/validate/e2e-bench.mjs: under a burst, ticket creation failed (number contention), the device still got 200 and the alert was gone. Evidence: [simulated] memory store. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs";
import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createAlertTickets } from "../lib/platform/mon-alert-tickets.mjs";

const T = "acme-corp", dev = (i) => "dv_" + String(i).padStart(32, "0");
const mk = () => { const store = createMemoryStore(), desk = createNativeDesk({ store, tenantId: T, classify: () => ({ allowed: false }) }); return { store, desk, alerts: (d = desk) => createAlertTickets({ store, tenantId: T, desk: d }) }; };
const spike = (metric = "cpu_pct") => [{ metric, severity: "crit", value: 99 }];

test("P38-1 an alert whose ticket could not be created is kept and opened later, even if the reading recovered", async () => {
  const w = mk(), broken = { ...w.desk, openRaw: async () => ({ ok: false, error: "conflict" }) };
  const r = await w.alerts(broken).open({ deviceId: dev(1), source: "agent", alerts: spike() }); assert.equal(r.tickets[0].error, "conflict"); assert.equal((await w.desk.list()).length, 0);
  assert.equal(await w.alerts().owesSignals(), true);
  await w.alerts().open({ deviceId: dev(1), source: "agent", alerts: [], observed: ["cpu_pct"] });
  await w.alerts().flushPending(); assert.equal((await w.desk.list()).length, 1);
  await w.alerts().flushPending(); assert.equal((await w.desk.list()).length, 1); assert.equal(await w.alerts().owesSignals(), false);
});
test("P38-2 an exception while creating keeps it too", async () => {
  const w = mk(), broken = { ...w.desk, openRaw: async () => { throw new Error("db down"); } };
  await assert.rejects(() => w.alerts(broken).open({ deviceId: dev(2), source: "agent", alerts: spike() }));
  await w.alerts().flushPending(); assert.equal((await w.desk.list()).length, 1);
});
test("P38-3 200 devices alerting at the same moment each get exactly one ticket", async () => {
  const w = mk(); const all = Array.from({ length: 200 }, (_, i) => w.alerts().open({ deviceId: dev(i), source: "agent", alerts: spike() }));
  const done = await Promise.all(all); assert.deepEqual(done.flatMap((r) => r.tickets.filter((t) => t.error)), []);
  const list = await w.desk.list(); assert.equal(list.length, 200); assert.equal(new Set(list.map((t) => t.deviceId)).size, 200);
});

test("P38-4 while a signal waits, the ticket it finally makes carries the LATEST value", async () => {
  const w = mk(), broken = { ...w.desk, openRaw: async () => ({ ok: false, error: "conflict" }) };
  for (const value of [96, 99]) await w.alerts(broken).open({ deviceId: dev(1), source: "agent", alerts: [{ metric: "cpu_pct", severity: "crit", value }] });
  await w.alerts().flushPending(); const list = await w.desk.list(); assert.equal(list.length, 1); assert.match(list[0].summary, /= 99/);
});
