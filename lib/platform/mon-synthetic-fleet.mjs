/* [SIMULATED] load generator: produces telemetry for N pretend devices from a seed. Never real devices. Every sample it makes carries source "synthetic". */
import crypto from "node:crypto";
export function syntheticDeviceId(n) { return "dv_" + crypto.createHash("sha256").update("synthetic-" + n).digest("hex").slice(0, 32); }
export function makeRng(seed) { let x = (seed >>> 0) || 1; return () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32); }
export function syntheticFacts(rng, { sick = 0.1 } = {}) {
  const bad = rng() < sick, r = (a, b) => a + rng() * (b - a);
  return { cpu_pct: bad ? r(90, 100) : r(5, 60), mem_pct: bad ? r(88, 99) : r(20, 75), disk_used_pct: bad ? r(90, 99) : r(20, 80), uptime_days: r(0, bad ? 90 : 25), services: [{ name: "Spooler", state: bad && rng() < 0.5 ? "stopped" : "running" }, { name: "Dnscache", state: "running" }] };
}
export async function feed(service, { tenantId, count, seed = 1, sick = 0.1 }) {
  const rng = makeRng(seed); let alerts = 0;
  for (let n = 0; n < count; n++) { const r = await service.ingest({ tenantId, deviceId: syntheticDeviceId(n), source: "synthetic", facts: syntheticFacts(rng, { sick }) }); if (r.ok) alerts += r.alerts.length; }
  return { devices: count, alerts };
}
