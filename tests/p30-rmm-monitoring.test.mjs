/* [SIMULATED] RMM monitoring -> ticket: server profiles, offline, recovery, maintenance, network checks, system events, inventory changes, discovery findings.
   Success AND failure paths. Nothing here touches a real network or a real Windows machine. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs";
import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createTelemetryService } from "../lib/platform/mon-telemetry.mjs";
import { createAlertTickets } from "../lib/platform/mon-alert-tickets.mjs";
import { createMonitorWatch } from "../lib/platform/mon-watch.mjs";
import { createSignals, hardwareAlerts } from "../lib/platform/mon-signals.mjs";
import { createHardwareInventory } from "../lib/platform/asset-hw.mjs";
import { createDeviceApi } from "../lib/platform/device-http.mjs";

const T = "acme-corp", D1 = "dv_" + "1".repeat(32), D2 = "dv_" + "2".repeat(32), GONE = "dv_" + "9".repeat(32), MIN = 60_000;
const LEAD = { personId: "lead1", role: "lead" }, TECH = { personId: "tech1", role: "technician" };
function world({ auditFails = false } = {}) {
  let clock = 1_800_000_000_000; const now = () => clock, skip = (ms) => { clock += ms; };
  const store = createMemoryStore(), audit = [];
  const desk = createNativeDesk({ store, tenantId: T, now, classify: () => ({ allowed: false }) });
  const telemetry = createTelemetryService({ store, now });
  const alertTickets = createAlertTickets({ store, tenantId: T, desk, now, audit: (e) => audit.push(e) });
  const auditStrict = async (e) => { if (auditFails) throw new Error("audit down"); audit.push(e); };
  const deps = { store, tenantId: T, alertTickets, deviceOk: async (id) => [D1, D2].includes(id), auditStrict, now };
  const watch = createMonitorWatch(deps), signals = createSignals(deps);
  /* the same wiring as the device route: every reading reaches the alert tickets, with what was measured */
  const read = async (deviceId, facts) => { const r = await telemetry.ingest({ tenantId: T, deviceId, source: "synthetic", facts }); if (!r.ok) return r; const a = await alertTickets.open({ deviceId, source: "synthetic", alerts: r.alerts, observed: r.observed }); return { ...r, ...a }; };
  const notes = async (id) => ((await desk.get(id)).record.comments || []).map((c) => c.text);
  const close = async (id) => { await desk.escalate(id, ["test"]); await desk.takeL2(id); await desk.resolveL2(id); await desk.close(id); };
  return { store, desk, telemetry, alertTickets, watch, signals, read, notes, close, now, skip, audit };
}

test("P30-1 recovery is written on the ticket (internal note), the ticket stays open; an ABSENT reading is not a recovery", async () => {
  const w = world(); const [t] = (await w.read(D1, { cpu_pct: 99 })).tickets; assert.equal(t.created, true);
  const unknown = await w.read(D1, { mem_pct: 10 }); assert.deepEqual(unknown.recovered, []); assert.equal((await w.notes(t.ticketId)).length, 0);
  const ok = await w.read(D1, { cpu_pct: 10 }); assert.deepEqual(ok.recovered, ["cpu_pct"]);
  await w.read(D1, { cpu_pct: 11 }); const n = await w.notes(t.ticketId); assert.equal(n.length, 1, "said once"); assert.match(n[0], /cpu_pct/);
  const rec = (await w.desk.get(t.ticketId)).record; assert.equal(rec.state, "NEW"); assert.equal(rec.comments[0].visibility, "internal");
});
test("P30-2 flapping: the same open ticket is reused, never a storm; flapping is flagged once and notes are bounded", async () => {
  const w = world(); const id = (await w.read(D1, { cpu_pct: 99 })).tickets[0].ticketId;
  for (let i = 0; i < 12; i++) { await w.read(D1, { cpu_pct: 10 }); await w.read(D1, { cpu_pct: 99 }); }
  assert.equal((await w.desk.list()).length, 1); const n = await w.notes(id); assert.equal(n.filter((x) => /flapping/i.test(x)).length, 1); assert.ok(n.length <= 8, "bounded, got " + n.length);
});
test("P30-3 server profile: its own critical services raise a ticket; a service the agent never reports is shown as unreported, not as healthy", async () => {
  const w = world();
  assert.equal((await w.watch.setProfile({ actor: LEAD, deviceId: D1, role: "server", criticalServices: ["W32Time", "MSSQLSERVER"] })).ok, true);
  const r = await w.read(D1, { services: [{ name: "W32Time", state: "stopped" }] }); assert.deepEqual(r.tickets.map((x) => x.metric), ["service:W32Time"]);
  const v = await w.watch.view(); assert.deepEqual(v.profiles[0].unreported, ["MSSQLSERVER"]);
  assert.deepEqual((await w.read(D2, { services: [{ name: "W32Time", state: "stopped" }] })).tickets, [], "a workstation without profile keeps the default list");
});
test("P30-4 profile refusals: not a lead, unknown device, bad role or service name, audit down -> nothing written", async () => {
  const w = world(), ok = { actor: LEAD, deviceId: D1, role: "server" };
  for (const [change, error] of [[{ actor: TECH }, "forbidden"], [{ actor: null }, "forbidden"], [{ deviceId: GONE }, "unknown_device"], [{ role: "router" }, "bad_request"], [{ criticalServices: ["a b;rm"] }, "bad_request"], [{ criticalServices: "Spooler" }, "bad_request"]])
    assert.deepEqual(await w.watch.setProfile({ ...ok, ...change }), { ok: false, error });
  assert.equal((await w.watch.view()).profiles.length, 0);
  const down = world({ auditFails: true }); assert.deepEqual(await down.watch.setProfile(ok), { ok: false, error: "unavailable" }); assert.equal((await down.watch.view()).profiles.length, 0);
});
test("P30-5 offline: a silent SERVER gets a P1 ticket once; a silent workstation gets none; when it reports again the recovery is noted", async () => {
  const w = world(); await w.watch.setProfile({ actor: LEAD, deviceId: D1, role: "server" });
  await w.read(D1, { cpu_pct: 5 }); await w.read(D2, { cpu_pct: 5 });
  w.skip(20 * MIN); assert.deepEqual((await w.watch.sweep()).offline, []);
  w.skip(20 * MIN); assert.deepEqual((await w.watch.sweep()).offline, [D1]); await w.watch.sweep();
  const all = await w.desk.list(); assert.equal(all.length, 1); assert.equal(await w.alertTickets.priorityOf(all[0].id), "P1");
  const back = await w.read(D1, { cpu_pct: 5 }); assert.deepEqual(back.recovered, ["offline"]); assert.equal((await w.notes(all[0].id)).length, 1);
});
test("P30-6 offline: a server that NEVER reported is found after the grace time; a revoked/unknown device is skipped", async () => {
  const w = world(); await w.watch.setProfile({ actor: LEAD, deviceId: D2, role: "server" });
  assert.deepEqual((await w.watch.sweep()).offline, []); w.skip(31 * MIN); assert.deepEqual((await w.watch.sweep()).offline, [D2]);
  await w.store.putIfNew("t/" + T + "/mon/profile/" + GONE, { deviceId: GONE, role: "server", watchOffline: true, criticalServices: [], setAt: 0 });
  assert.ok(!(await w.watch.sweep()).offline.includes(GONE));
});
test("P30-7 maintenance window: no new ticket while it lasts, then alerts come back; bad windows are refused", async () => {
  const w = world();
  for (const minutes of [0, 4, 10081, 1.5, "60"]) assert.equal((await w.watch.setMaintenance({ actor: LEAD, deviceId: D1, minutes })).error, "bad_request", String(minutes));
  assert.equal((await w.watch.setMaintenance({ actor: TECH, deviceId: D1, minutes: 60 })).error, "forbidden");
  assert.equal((await w.watch.setMaintenance({ actor: LEAD, deviceId: D1, minutes: 60 })).ok, true);
  const r = await w.read(D1, { disk_used_pct: 99 }); assert.deepEqual(r.tickets.map((x) => x.suppressed), [true]); assert.equal((await w.desk.list()).length, 0);
  w.skip(61 * MIN); assert.equal((await w.read(D1, { disk_used_pct: 99 })).tickets[0].created, true);
  await w.watch.setMaintenance({ actor: LEAD, deviceId: D2, minutes: 60 }); assert.equal((await w.watch.clearMaintenance({ actor: LEAD, deviceId: D2 })).ok, true);
  assert.equal((await w.read(D2, { disk_used_pct: 99 })).tickets[0].created, true);
});
test("P30-8 network checks: one blip opens nothing; 3 consecutive failures open ONE ticket; 2 good answers note the recovery", async () => {
  const w = world(), check = (up) => w.signals.reportChecks({ source: "synthetic", checks: [{ target: "gw-main", kind: "gateway", up }] });
  await check(false); await check(true); await check(false); await check(false); assert.equal((await w.desk.list()).length, 0);
  await check(false); await check(false); const all = await w.desk.list(); assert.equal(all.length, 1); assert.match(all[0].summary, /gw-main/); assert.match(all[0].summary, /SYNTHETIC/); assert.equal(await w.alertTickets.priorityOf(all[0].id), "P1");
  await check(true); assert.equal((await w.notes(all[0].id)).length, 0); await check(true); assert.equal((await w.notes(all[0].id)).length, 1);
});
test("P30-9 network checks refusals: one bad entry rejects the whole batch", async () => {
  const w = world(), good = { target: "gw", kind: "gateway", up: false };
  for (const checks of [[], "x", [good, { ...good, kind: "icmp" }], [{ ...good, target: "a b" }], [{ ...good, up: "no" }], Array(101).fill(good)])
    assert.equal((await w.signals.reportChecks({ source: "synthetic", checks })).error, "bad_request");
  assert.equal((await w.signals.reportChecks({ source: "guess", checks: [good] })).error, "bad_request");
  assert.equal((await world({ auditFails: true }).signals.reportChecks({ source: "synthetic", checks: [good] })).error, "unavailable");
});
test("P30-10 system events: thresholds per type, repeated delivery not double counted, old/future events dropped, free text never reaches the ticket", async () => {
  const w = world(), send = (events) => w.signals.reportEvents({ source: "synthetic", deviceId: D1, events });
  const at = w.now() - MIN; await send([{ type: "service_crash", at }]); await send([{ type: "service_crash", at }, { type: "service_crash", at }]); await send([{ type: "service_crash", at: at + 1 }]); assert.equal((await w.desk.list()).length, 0);
  await send([{ type: "service_crash", at: at + 2, message: "user=jane password=1" }]); let all = await w.desk.list(); assert.equal(all.length, 1); assert.doesNotMatch(all[0].summary, /jane|password/);
  const r = await send([{ type: "disk_error", at: w.now() - 25 * 60 * MIN }, { type: "disk_error", at: w.now() + 10 * MIN }]); assert.deepEqual([r.ok, r.dropped], [true, 2]); assert.equal((await w.desk.list()).length, 1);
  await send([{ type: "disk_error", at: w.now() }]); assert.equal((await w.desk.list()).length, 2);
  assert.equal((await send([{ type: "format_c", at }])).error, "bad_request"); assert.equal((await w.signals.reportEvents({ source: "synthetic", deviceId: GONE, events: [{ type: "disk_error", at }] })).error, "unknown_device");
});
test("P30-11 discovery findings become tickets only when asked, once per host and port", async () => {
  const w = world(), report = { risky: [{ host: "old-nas", port: 445, service: "smb", managed: false }], simulated: true };
  assert.equal((await w.signals.fromDiscovery(report)).opened, 1); assert.equal((await w.signals.fromDiscovery(report)).opened, 0); assert.equal((await w.desk.list()).length, 1);
});
test("P30-12 inventory changes: hardware and software differences are recorded; a partial reading is not a removal", async () => {
  const w = world(), hw = createHardwareInventory({ store: w.store, now: w.now }), send = (facts) => hw.ingest({ tenantId: T, deviceId: D1, facts });
  const base = { serial: "SN-1", ram_mb: 16384, software: [{ name: "Alpha", version: "1" }, { name: "Beta", version: "1" }] };
  assert.equal((await send(base)).changes, undefined);
  assert.equal((await send({ serial: "SN-1" })).changes, undefined);
  const r = await send({ ...base, ram_mb: 8192, software: [{ name: "Alpha", version: "2" }, { name: "Gamma" }] });
  assert.deepEqual(r.changes, [{ field: "ram_mb", from: 16384, to: 8192 }]); assert.deepEqual(r.software, { added: ["Gamma"], removed: ["Beta"], updated: ["Alpha"], total: { added: 1, removed: 1, updated: 1 } });
  const log = await hw.changes(T, D1); assert.equal(log.length, 1); assert.equal((await hw.changes("other-co", D1)).length, 0);
});
test("P30-13 device routes: a healthy reading still reaches the hook (so recovery is seen); an inventory change reaches its hook; hook failures never fail the device", async () => {
  const store = createMemoryStore(), seen = [], inv = [], audit = [];
  const api = createDeviceApi({ auth: { verify: async () => ({ ok: true, device: { tenantId: T, deviceId: D1 } }) }, orders: {}, devices: {}, limiter: { hit: async () => ({ ok: true }) }, audit: (e) => audit.push(e),
    telemetry: createTelemetryService({ store }), onTelemetry: async (x) => { seen.push(x); }, inventory: createHardwareInventory({ store }), onInventory: async (x) => { inv.push(x); throw new Error("desk down"); } });
  const post = async (path, facts) => (await api({ method: "POST", path, headers: { "content-type": "application/json" }, body: JSON.stringify({ facts }) })).status;
  assert.equal(await post("/api/device/telemetry", { cpu_pct: 5 }), 200); assert.deepEqual([seen[0].alerts, seen[0].observed], [[], ["offline", "cpu_pct"]]);
  assert.equal(await post("/api/device/inventory", { serial: "A1" }), 200); assert.equal(inv.length, 0);
  assert.equal(await post("/api/device/inventory", { serial: "B2" }), 200); assert.equal(inv[0].changes[0].field, "serial"); assert.ok(audit.some((e) => e.type === "on_inventory_failed"));
});
test("P30-14 a flood of one noisy event type cannot push another type out before it is counted", async () => {
  const w = world(), t = w.now();
  const r = await w.signals.reportEvents({ source: "synthetic", deviceId: D1, events: [{ type: "disk_error", at: t - 2 * 60 * MIN }, ...Array.from({ length: 199 }, (_, i) => ({ type: "app_crash", at: t - i }))] });
  await w.signals.reportEvents({ source: "synthetic", deviceId: D1, events: Array.from({ length: 200 }, (_, i) => ({ type: "app_crash", at: t - 1000 - i })) });
  const again = await w.signals.reportEvents({ source: "synthetic", deviceId: D1, events: [{ type: "disk_error", at: t - 2 * 60 * MIN }] });
  assert.ok(r.tickets.some((x) => x.metric === "event:disk_error")); assert.deepEqual(again.tickets, [], "still remembered: not counted twice");
});
test("P30-15 parallel sweeps and parallel failing checks still open exactly ONE ticket each", async () => {
  const w = world(); await w.watch.setProfile({ actor: LEAD, deviceId: D1, role: "server" }); w.skip(31 * MIN);
  const both = await Promise.all([w.watch.sweep(), w.watch.sweep()]); assert.deepEqual(both.map((x) => x.ok), [true, true]); assert.equal((await w.desk.list()).length, 1);
  const check = () => w.signals.reportChecks({ source: "synthetic", checks: [{ target: "gw", kind: "gateway", up: false }] }); await check(); await check();
  await Promise.all([check(), check(), check()]); assert.equal((await w.desk.list()).length, 2);
});
test("P30-16 names with '..' never throw and never drop the rest of the batch", async () => {
  const w = world(); const down = { kind: "gateway", up: false };
  for (let i = 0; i < 3; i++) assert.equal((await w.signals.reportChecks({ source: "synthetic", checks: [{ ...down, target: "ok" }, { ...down, target: "a..b" }] })).ok, true);
  await w.watch.setProfile({ actor: LEAD, deviceId: D1, role: "server", criticalServices: ["a..b"] });
  assert.equal((await w.read(D1, { cpu_pct: 99, services: [{ name: "a..b", state: "stopped" }] })).tickets.length, 2);
  assert.equal((await w.signals.fromDiscovery({ risky: [{ host: "a..b", port: 23 }, { host: "nas", port: 23 }] })).opened, 2);
});
test("P30-17 a one-time signal (hardware change, system event) inside maintenance or with the desk down is kept and ticketed later, once", async () => {
  const w = world(); await w.watch.setMaintenance({ actor: LEAD, deviceId: D1, minutes: 60 });
  await w.signals.reportEvents({ source: "synthetic", deviceId: D1, events: [{ type: "disk_error", at: w.now() }] });
  await w.alertTickets.open({ deviceId: D1, source: "agent", alerts: hardwareAlerts([{ field: "serial", from: "A", to: "B" }]) });
  await w.watch.sweep(); assert.equal((await w.desk.list()).length, 0);
  w.skip(61 * MIN); await w.watch.sweep(); await w.watch.sweep(); assert.equal((await w.desk.list()).length, 2);
  let fail = true; const flaky = createAlertTickets({ store: w.store, tenantId: T, now: w.now, desk: { ...w.desk, openRaw: async (x) => (fail ? { ok: false, error: "conflict" } : w.desk.openRaw(x)) } });
  await flaky.open({ deviceId: D2, source: "agent", alerts: hardwareAlerts([{ field: "ram_mb", from: 2, to: 1 }]) }); assert.equal((await w.desk.list()).length, 2);
  fail = false; await flaky.flushPending(); await flaky.flushPending(); assert.equal((await w.desk.list()).length, 3);
});
test("P30-18 parallel failing readings after a recovery note 'failing again' once", async () => {
  const w = world(); const id = (await w.read(D1, { cpu_pct: 99 })).tickets[0].ticketId; await w.read(D1, { cpu_pct: 5 });
  await Promise.all([w.read(D1, { cpu_pct: 99 }), w.read(D1, { cpu_pct: 99 })]); assert.equal((await w.notes(id)).filter((x) => /again/.test(x)).length, 1);
});
