/* R-1: durable monitoring scheduler. [SIMULATED]: loopback server and memory store; no real machine, no Postgres, no multi-server deployment. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs";
import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createAlertTickets } from "../lib/platform/mon-alert-tickets.mjs";
import { createMonitorWatch } from "../lib/platform/mon-watch.mjs";
import { createMonitorScheduler } from "../lib/platform/mon-scheduler.mjs";
import { boot, client } from "./helpers/app-harness.mjs";

const A = "acme-corp", B = "beta-corp", D = "dv_" + "1".repeat(32), MIN = 60_000, LEAD = { personId: "lead1", role: "lead" };
function world({ tenants = [A, B] } = {}) {
  let clock = 1_800_000_000_000; const now = () => clock, store = createMemoryStore(), audit = [], broken = new Set(); let auditDown = false;
  const auditStrict = async (e) => { if (auditDown) throw new Error("down"); audit.push(e); };
  const ops = new Map(tenants.map((t) => { const real = createNativeDesk({ store, tenantId: t, now, classify: () => ({ allowed: false }) });
    const desk = { ...real, openRaw: async (x) => { if (broken.has(t)) throw new Error("desk down"); return real.openRaw(x); } };
    const alertTickets = createAlertTickets({ store, tenantId: t, desk, now });
    return [t, { desk: real, alertTickets, watch: createMonitorWatch({ store, tenantId: t, alertTickets, deviceOk: async () => true, auditStrict, now }) }]; }));
  const make = (extra = {}) => createMonitorScheduler({ store, opsFor: (t) => ops.get(t), listTenants: async () => tenants, auditStrict, now, ...extra });
  const watchAll = async () => { for (const t of tenants) await ops.get(t).watch.setProfile({ actor: LEAD, deviceId: D, role: "server" }); audit.length = 0; };
  const count = async (t) => (await ops.get(t).desk.list()).length;
  return { store, audit, broken, ops, make, watchAll, count, now, skip: (ms) => { clock += ms; }, auditOff: (v) => { auditDown = v; } };
}
const statuses = (r) => Object.fromEntries(r.results.map((x) => [x.tenantId, x.status]));

test("P33-1 nothing due: no ticket, no audit noise, but the run is visible; when due it is audited before and after", async () => {
  const w = world(); await w.watchAll(); const s = w.make();
  await s.runOnce(); assert.equal(w.audit.length, 0); assert.equal((await s.stateOf(A)).lastOk, true);
  w.skip(31 * MIN); const r = await s.runOnce(); assert.deepEqual(statuses(r), { [A]: "ok", [B]: "ok" }); assert.deepEqual([await w.count(A), await w.count(B)], [1, 1]);
  assert.deepEqual(w.audit.filter((e) => e.tenantId === A).map((e) => e.type), ["monitor_sweep_started", "monitor_sweep_finished"]);
  w.audit.length = 0; w.skip(MIN); await s.runOnce(); assert.equal(w.audit.length, 0, "an offline device with an open ticket is not new work"); assert.equal(await w.count(A), 1);
});
test("P33-2 durable and single: a second instance (restart or second server) reads the same state and never duplicates", async () => {
  const w = world(); await w.watchAll(); w.skip(31 * MIN);
  const [x, y] = [w.make({ instanceId: "one" }), w.make({ instanceId: "two" })]; await Promise.all([x.runOnce(), y.runOnce()]);
  assert.deepEqual([await w.count(A), await w.count(B)], [1, 1]);
  const fresh = w.make({ instanceId: "three" }); assert.equal((await fresh.stateOf(A)).lastOk, true); await fresh.runOnce(); assert.equal(await w.count(A), 1);
});
test("P33-3 isolation: one company's failing desk does not stop the other; it backs off, stays visible, and recovers with exactly one ticket", async () => {
  const w = world(); await w.watchAll(); w.skip(31 * MIN); w.broken.add(A); const s = w.make();
  assert.deepEqual(statuses(await s.runOnce()), { [A]: "failed", [B]: "ok" }); assert.deepEqual([await w.count(A), await w.count(B)], [0, 1]);
  assert.equal((await s.stateOf(A)).consecutiveFailures, 1); assert.equal((await s.stateOf(B)).consecutiveFailures, 0);
  assert.ok(w.audit.some((e) => e.tenantId === A && e.type === "monitor_sweep_finished" && e.ok === false));
  assert.equal(statuses(await s.runOnce())[A], "backoff");
  w.broken.delete(A); w.skip(2 * MIN); assert.equal(statuses(await s.runOnce())[A], "ok"); await s.runOnce(); assert.equal(await w.count(A), 1);
  assert.equal((await s.stateOf(A)).consecutiveFailures, 0);
  assert.ok((await w.store.list("t/" + A + "/sched/")).length > 0); assert.equal((await w.store.list("sched/")).length, 0, "scheduler state lives inside the company's own scope");
});
test("P33-4 a crashed holder blocks only until its lease expires", async () => {
  const w = world({ tenants: [A] }); await w.watchAll(); w.skip(31 * MIN);
  await w.store.putIfNew("t/" + A + "/sched/lease/" + A, { holder: "dead", runId: "x", until: w.now() + 5 * MIN });
  const s = w.make(); assert.equal(statuses(await s.runOnce())[A], "busy"); assert.equal(await w.count(A), 0);
  w.skip(6 * MIN); assert.equal(statuses(await s.runOnce())[A], "ok"); assert.equal(await w.count(A), 1);
});
test("P33-5 audit down: nothing is done and the run says so; maintenance is not work", async () => {
  const w = world({ tenants: [A] }); await w.watchAll(); w.skip(31 * MIN); w.auditOff(true); const s = w.make();
  assert.equal(statuses(await s.runOnce())[A], "audit_unavailable"); assert.equal(await w.count(A), 0);
  w.auditOff(false); await w.ops.get(A).watch.setMaintenance({ actor: LEAD, deviceId: D, minutes: 60 }); w.audit.length = 0;
  await s.runOnce(); assert.equal(w.audit.length, 0); assert.equal(await w.count(A), 0); w.skip(61 * MIN); await s.runOnce(); assert.equal(await w.count(A), 1);
});
test("P33-6 the running server opens the offline ticket BY ITSELF (no tick call), once, and stops cleanly", async () => {
  const w = await boot({ VD_OPS: "1", VD_SCHEDULER_MS: "100" }); let closed = false;
  try {
    const c = client(w); await c.activate(w.owner.activationCode, "owner1"); await c.signIn();
    assert.equal((await c.call("POST", "/api/ops/sim/seed", {})).status, 200);
    const dev = (await c.call("GET", "/api/ops/fleet")).data.devices[0].deviceId;
    assert.equal((await c.call("POST", "/api/ops/monitor/profile", { deviceId: dev, role: "server" })).status, 200);
    const offline = async () => (await w.app.services.repairs.deskFor("velodesk-owner").list()).filter((t) => / offline = /.test(t.summary)).length;
    assert.equal(await offline(), 0); w.skip(40 * MIN);
    for (let i = 0; i < 100 && !(await offline()); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(await offline(), 1); await new Promise((r) => setTimeout(r, 400)); assert.equal(await offline(), 1);
    await c.signIn(); await new Promise((r) => setTimeout(r, 300)); /* sign-in moves the fake clock: let one more run happen */
    const st = (await c.call("GET", "/api/ops/scheduler")).data;
    assert.deepEqual([st.enabled, st.lastOk, st.consecutiveFailures, st.stalled], [true, true, 0, false]);
    await w.app.close(); closed = true;
  } finally { if (!closed) await w.app.close(); }
});
test("P33-7 VD_SCHEDULER=off runs nothing and the status says so", async () => {
  const w = await boot({ VD_OPS: "1", VD_SCHEDULER: "off", VD_SCHEDULER_MS: "100" });
  try { const c = client(w); await c.activate(w.owner.activationCode, "owner1"); await c.signIn(); await new Promise((r) => setTimeout(r, 300));
    const st = (await c.call("GET", "/api/ops/scheduler")).data; assert.deepEqual([st.enabled, st.lastRunAt], [false, null]); } finally { await w.app.close(); }
});
test("P33-8 a company whose check HANGS does not stop the others, is reported failed, and shutdown does not wait forever", async () => {
  const w = world(); await w.watchAll(); w.skip(31 * MIN); w.ops.get(A).watch = { due: () => new Promise(() => {}), sweep: () => new Promise(() => {}) };
  const s = w.make({ runTimeoutMs: 100 }); const r = await s.runOnce(); assert.equal(statuses(r)[B], "ok"); assert.equal(await w.count(B), 1); assert.equal(statuses(r)[A], "failed");
});
test("P33-9 a run with one failed item still records what it did; a scheduler that never ran is reported stalled", async () => {
  const w = world({ tenants: [A] }); await w.watchAll(); w.ops.get(A).watch = { due: async () => true, sweep: async () => ({ ok: false, failed: 1, tickets: [{ created: true }], offline: [] }) };
  const s = w.make(); await s.runOnce(); assert.deepEqual((await s.stateOf(A)).lastCounts, { applied: 1, requeued: 0, failed: 1 });
  const idle = w.make({ intervalMs: 100_000 }); idle.start(); assert.equal((await idle.status(B)).stalled, false); w.skip(6 * MIN); assert.equal((await idle.status(B)).stalled, true); await idle.stop();
});

test("P33-LEASE a sweep that died with its process blocks the company for two run timeouts, not five minutes", async () => {
  const w = world({ tenants: [A] }); await w.watchAll(); w.skip(31 * MIN);
  const ops = w.ops.get(A), sweep = ops.watch.sweep; let entered; const inside = new Promise((r) => { entered = r; }); let end; const dead = new Promise((r) => { end = r; });
  ops.watch.sweep = () => { entered(); return dead; }; // the process "dies" inside the sweep: never returns, never releases
  const first = w.make({ instanceId: "i_dead" }).runOnce(); await inside; ops.watch.sweep = sweep;
  const s = w.make({ instanceId: "i_live" });
  w.skip(2 * 60_000 - 1); assert.deepEqual(statuses(await s.runOnce()), { [A]: "busy" });
  w.skip(2); assert.deepEqual(statuses(await s.runOnce()), { [A]: "ok" }); assert.equal(await w.count(A), 1);
  end({ ok: false, tickets: [], failed: 0 }); await first; // only lets the test process exit
});
