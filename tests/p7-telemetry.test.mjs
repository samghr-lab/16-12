/* P7 telemetry. Evidence: [simulated] T0, memory store, synthetic fleet. Proves logic only; says nothing about real devices or Windows. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs";
import { createTelemetryService, sanitizeTelemetry, evaluate } from "../lib/platform/mon-telemetry.mjs";
import { scopedStore } from "../lib/store/tenant-store.mjs";
import { feed, syntheticDeviceId } from "../lib/platform/mon-synthetic-fleet.mjs";
const D1 = "dv_" + "a".repeat(32), T = "acme-corp";
const mk = (o = {}) => { let t = 1_000_000; const clock = { now: () => t, adv: (m) => { t += m * 60_000; } }; const audit = []; const s = createTelemetryService({ store: createMemoryStore(), now: clock.now, audit: (e) => audit.push(e), ...o }); return { s, clock, audit }; };
test("P7-T1 sanitize: unknown keys, out-of-range, wrong types and hostile service names are dropped", () => {
  const c = sanitizeTelemetry({ cpu_pct: 50, mem_pct: 120, disk_used_pct: "9", evil: "x", uptime_days: -1, services: [{ name: "Spooler", state: "running" }, { name: "a b;rm", state: "running" }, { name: "X", state: "weird" }] });
  assert.deepEqual(c, { cpu_pct: 50, services: [{ name: "Spooler", state: "running" }] }); assert.deepEqual(sanitizeTelemetry(null), {}); assert.deepEqual(sanitizeTelemetry([1]), {});
});
test("P7-T2 thresholds: warn and crit by metric, stopped critical service is crit, unknown metric is not guessed", () => {
  assert.deepEqual(evaluate({ cpu_pct: 90, mem_pct: 96 }).map((a) => a.metric + ":" + a.severity), ["cpu_pct:warn", "mem_pct:crit"]);
  assert.deepEqual(evaluate({ services: [{ name: "Spooler", state: "stopped" }] }, undefined, ["Spooler"]).map((a) => a.severity), ["crit"]);
  assert.deepEqual(evaluate({}), []);
});
test("P7-T3 ingest is bound to the authenticated tenant+device; bad ids / source / empty facts refused; alerts audited", async () => {
  const { s, audit } = mk();
  assert.equal((await s.ingest({ tenantId: "x", deviceId: D1, facts: { cpu_pct: 1 } })).ok, false);
  assert.equal((await s.ingest({ tenantId: T, deviceId: "dv_bad", facts: { cpu_pct: 1 } })).ok, false);
  assert.equal((await s.ingest({ tenantId: T, deviceId: D1, source: "real", facts: { cpu_pct: 1 } })).ok, false);
  assert.equal((await s.ingest({ tenantId: T, deviceId: D1, facts: { junk: 1 } })).ok, false);
  assert.equal((await s.ingest({ tenantId: T, deviceId: D1, facts: { cpu_pct: 97 } })).ok, true); assert.equal(audit[0].type, "telemetry_alert");
});
test("P7-T4 tenant isolation: another company's fleet view never contains this device", async () => {
  const { s } = mk(); await s.ingest({ tenantId: T, deviceId: D1, facts: { cpu_pct: 10 } });
  assert.equal((await s.fleet("other-co")).devices.length, 0); assert.equal((await s.fleet(T)).devices.length, 1);
});
test("P7-T5 silence is not health: a device that stops reporting becomes warn then crit (stale)", async () => {
  const { s, clock } = mk(); await s.ingest({ tenantId: T, deviceId: D1, facts: { cpu_pct: 10 } });
  assert.equal((await s.fleet(T)).devices[0].severity, "ok"); clock.adv(31); assert.equal((await s.fleet(T)).devices[0].severity, "warn"); clock.adv(100); const d = (await s.fleet(T)).devices[0]; assert.equal(d.severity, "crit"); assert.equal(d.stale, true);
});
test("P7-T6 history is bounded (288 samples)", async () => {
  const store = createMemoryStore(), s = createTelemetryService({ store }); for (let i = 0; i < 300; i++) await s.ingest({ tenantId: T, deviceId: D1, facts: { cpu_pct: i % 100 } });
  const e = await scopedStore(store, T).get("tele/" + D1); assert.equal(e.value.history.length, 288); assert.equal(e.value.history.at(-1).cpu_pct, 299 % 100);
});
test("P7-T7 synthetic fleet is labelled: 500 devices, deterministic, view counts synthetic vs real separately, worst first", async () => {
  const a = mk(), b = mk(); const ra = await feed(a.s, { tenantId: T, count: 500, seed: 7 }), rb = await feed(b.s, { tenantId: T, count: 500, seed: 7 });
  assert.deepEqual(ra, rb); const f = await a.s.fleet(T); assert.equal(f.devices.length, 500); assert.equal(f.synthetic, 500); assert.equal(f.real, 0);
  assert.ok(f.devices.every((d) => d.source === "synthetic")); assert.ok(f.devices[0].severity === "crit" && f.devices.at(-1).severity === "ok"); assert.equal(syntheticDeviceId(1), syntheticDeviceId(1));
  await a.s.ingest({ tenantId: T, deviceId: D1, source: "agent", facts: { cpu_pct: 5 } }); const g = await a.s.fleet(T); assert.equal(g.real, 1);
});
