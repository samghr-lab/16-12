/* P7 Monitoring: trend forecast behind a DATA GATE (contract S11). [simulated T0 on synthetic history; real accuracy is unmeasured].
   The product says "forecast" only when there is enough history; otherwise it says "threshold alert" and NEVER the word "predict".
   Gate: at least MIN_POINTS samples over at least MIN_SPAN_MINUTES, and a linear fit with R^2 >= MIN_R2. Anything else -> threshold_alert / no trend.
   Output numbers are integers; `basis` always states how much data stood behind the claim. Synthetic data -> simulated:true. */
import { scopedStore } from "../store/tenant-store.mjs";
export const GATE = Object.freeze({ MIN_POINTS: 48, MIN_SPAN_MINUTES: 720, MIN_R2: 0.6, HORIZON_HOURS_MAX: 24 * 30 });
const METRICS = ["disk_used_pct", "mem_pct", "cpu_pct"], LIMIT = 100;
export function fit(points) { // least squares on (minutes, value)
  const n = points.length, t0 = points[0].t; let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0;
  for (const p of points) { const x = (p.t - t0) / 60000; sx += x; sy += p.v; sxx += x * x; sxy += x * p.v; syy += p.v * p.v; }
  const den = n * sxx - sx * sx; if (den === 0) return { slope: 0, intercept: sy / n, r2: 0 };
  const slope = (n * sxy - sx * sy) / den, intercept = (sy - slope * sx) / n, ssTot = syy - (sy * sy) / n;
  let ssRes = 0; for (const p of points) { const x = (p.t - t0) / 60000, e = p.v - (slope * x + intercept); ssRes += e * e; }
  return { slope, intercept, r2: ssTot <= 1e-9 ? 0 : Math.max(0, 1 - ssRes / ssTot) };
}
export function forecastMetric(history, metric, { limit = LIMIT, gate = GATE, simulated = false } = {}) {
  const pts = (Array.isArray(history) ? history : []).filter((h) => h && Number.isFinite(h.at) && Number.isFinite(h[metric])).map((h) => ({ t: h.at, v: h[metric] })).sort((a, b) => a.t - b.t);
  const span = pts.length ? Math.round((pts[pts.length - 1].t - pts[0].t) / 60000) : 0, basis = { points: pts.length, spanMinutes: span };
  const base = { metric, simulated: simulated === true, basis };
  const cur = pts.length ? Math.round(pts[pts.length - 1].v) : null;
  if (pts.length < gate.MIN_POINTS || span < gate.MIN_SPAN_MINUTES) return { ...base, kind: "threshold_alert", forecasts: false, reason: "insufficient_history", current: cur };
  const f = fit(pts), r2 = Math.round(f.r2 * 100);
  if (f.r2 < gate.MIN_R2) return { ...base, kind: "no_trend", forecasts: false, reason: "poor_fit", r2Pct: r2, current: cur };
  const perHour = f.slope * 60;
  if (perHour <= 0.01) return { ...base, kind: "no_trend", forecasts: false, reason: "flat_or_falling", r2Pct: r2, current: cur };
  const last = pts[pts.length - 1].v, etaH = (limit - last) / perHour;
  if (etaH <= 0) return { ...base, kind: "threshold_alert", forecasts: false, reason: "already_at_limit", current: cur };
  if (etaH > gate.HORIZON_HOURS_MAX) return { ...base, kind: "no_trend", forecasts: false, reason: "beyond_horizon", r2Pct: r2, current: cur };
  return { ...base, kind: "forecast", forecasts: true, current: cur, perDayTenths: Math.round(perHour * 24 * 10), etaHours: Math.round(etaH), r2Pct: r2 };
}
/* the only place wording is produced: the word "predict" never appears unless a forecast exists */
export function describe(r) {
  const sim = r.simulated ? "[SIMULATED] " : "";
  if (r.kind === "forecast") return sim + "Trend forecast: " + r.metric + " may reach " + LIMIT + "% in about " + r.etaHours + " h (fit " + r.r2Pct + "%, " + r.basis.points + " samples over " + r.basis.spanMinutes + " min).";
  if (r.kind === "threshold_alert") return sim + "Threshold alert only: " + r.metric + (r.current === null ? "" : " is " + r.current + "%") + "; not enough history for a forecast (" + r.basis.points + " samples over " + r.basis.spanMinutes + " min).";
  return sim + "No usable trend for " + r.metric + " (" + r.reason + ").";
}
export function createForecast({ store, now = () => Date.now() } = {}) {
  if (!store) throw new Error("store required");
  return {
    async forDevice(tenantId, deviceId) {
      let s; try { s = scopedStore(store, tenantId); } catch { return { ok: false, error: "bad_tenant" }; }
      if (typeof deviceId !== "string" || !/^dv_[0-9a-f]{32}$/.test(deviceId)) return { ok: false, error: "bad_device" };
      const e = await s.get("tele/" + deviceId); if (!e) return { ok: false, error: "not_found" };
      const sim = e.value.source === "synthetic";
      return { ok: true, deviceId, results: METRICS.map((m) => forecastMetric(e.value.history, m, { simulated: sim })), at: now() };
    },
    async fleetRisks(tenantId) {
      let s; try { s = scopedStore(store, tenantId); } catch { return { ok: false, error: "bad_tenant" }; }
      const out = []; for (const e of await s.list("tele/")) { const sim = e.value.source === "synthetic"; for (const m of METRICS) { const r = forecastMetric(e.value.history, m, { simulated: sim }); if (r.kind === "forecast") out.push({ deviceId: e.value.deviceId, ...r }); } }
      return { ok: true, risks: out.sort((a, b) => a.etaHours - b.etaHours || a.deviceId.localeCompare(b.deviceId)) };
    },
  };
}
