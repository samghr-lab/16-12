/* P7 S11 forecast behind a data gate. Evidence: [simulated] T0, synthetic histories. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createTelemetryService } from "../lib/platform/mon-telemetry.mjs";
import { forecastMetric, describe, createForecast, GATE, fit } from "../lib/platform/mon-forecast.mjs";
const T = "acme-corp", MIN = 60000;
const hist = (n, stepMin, f, m = "disk_used_pct") => Array.from({ length: n }, (_, i) => ({ at: 1e12 + i * stepMin * MIN, [m]: f(i) }));
test("P7-F1 not enough points or span -> threshold alert, and the text never says predict/forecast", () => {
  for (const h of [hist(10, 30, (i) => 50 + i), hist(60, 5, (i) => 50 + i * 0.1)]) { const r = forecastMetric(h, "disk_used_pct"); assert.equal(r.kind, "threshold_alert"); assert.equal(r.forecasts, false); assert.ok(!/predict|forecast may/i.test(describe(r))); assert.match(describe(r), /Threshold alert only/); }
});
test("P7-F2 a clean rising series with enough data gives a forecast with the basis stated", () => {
  const r = forecastMetric(hist(100, 30, (i) => 40 + i * 0.3), "disk_used_pct"); assert.equal(r.kind, "forecast"); assert.equal(r.forecasts, true);
  assert.ok(r.etaHours > 0 && Number.isInteger(r.etaHours)); assert.ok(r.r2Pct >= 99); assert.equal(r.basis.points, 100); assert.ok(r.basis.spanMinutes >= GATE.MIN_SPAN_MINUTES); assert.match(describe(r), /Trend forecast/); assert.match(describe(r), /100 samples/);
  assert.ok(Math.abs(r.etaHours - Math.round((100 - (40 + 99 * 0.3)) / (0.3 * 2))) <= 1, "eta matches the line: 0.6%/h");
});
test("P7-F3 noise, flat and falling series produce no trend, never a forecast", () => {
  let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  assert.equal(forecastMetric(hist(100, 30, () => 20 + rnd() * 60), "disk_used_pct").kind, "no_trend");
  assert.equal(forecastMetric(hist(100, 30, () => 40), "disk_used_pct").kind, "no_trend");
  const down = forecastMetric(hist(100, 30, (i) => 90 - i * 0.2), "disk_used_pct"); assert.equal(down.kind, "no_trend"); assert.equal(down.reason, "flat_or_falling");
});
test("P7-F4 already at the limit is an alert; a very slow rise beyond the horizon is not claimed", () => {
  const lim = forecastMetric(hist(100, 30, (i) => 75 + i * 0.3), "disk_used_pct"); assert.equal(lim.kind, "threshold_alert"); assert.equal(lim.reason, "already_at_limit");
  assert.equal(forecastMetric(hist(100, 30, () => 100), "disk_used_pct").kind, "no_trend");
  const slow = forecastMetric(hist(100, 30, (i) => 10 + i * 0.002), "disk_used_pct"); assert.notEqual(slow.kind, "forecast");
});
test("P7-F5 garbage input is tolerated: missing metric, NaN, non-array, unordered samples", () => {
  assert.equal(forecastMetric(null, "disk_used_pct").kind, "threshold_alert"); assert.equal(forecastMetric([{ at: NaN, disk_used_pct: 1 }, {}], "disk_used_pct").basis.points, 0);
  const h = hist(100, 30, (i) => 40 + i * 0.3).reverse(); assert.equal(forecastMetric(h, "disk_used_pct").kind, "forecast", "sorted internally");
  assert.equal(fit([{ t: 1, v: 5 }, { t: 1, v: 6 }]).slope, 0);
});
test("P7-F6 synthetic data is labelled in the result and in the sentence", async () => {
  const store = createMemoryStore(); let t = 1e12; const tel = createTelemetryService({ store, now: () => t });
  for (let i = 0; i < 100; i++) { t = 1e12 + i * 30 * MIN; await tel.ingest({ tenantId: T, deviceId: "dv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", source: "synthetic", facts: { cpu_pct: 20, mem_pct: 30, disk_used_pct: Math.min(99, 40 + Math.floor(i * 0.5)) } }); }
  const f = createForecast({ store, now: () => t }); const r = await f.forDevice(T, "dv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"); assert.equal(r.ok, true);
  const d = r.results.find((x) => x.metric === "disk_used_pct"); assert.equal(d.simulated, true); assert.match(describe(d), /^\[SIMULATED\]/);
  const fr = await f.fleetRisks(T); assert.ok(fr.risks.every((x) => x.simulated === true));
});
test("P7-F7 tenant and device inputs are validated; another tenant sees nothing", async () => {
  const store = createMemoryStore(); const f = createForecast({ store });
  assert.equal((await f.forDevice("x", "dv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).error, "bad_tenant"); assert.equal((await f.forDevice(T, "../x")).error, "bad_device"); assert.equal((await f.forDevice(T, "dv_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")).error, "not_found"); assert.equal((await f.fleetRisks("b")).error, "bad_tenant");
  assert.deepEqual((await f.fleetRisks("other-tenant")).risks, []);
});
