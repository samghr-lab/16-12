/* P7 monitoring (Block 3 of the VeloHood vision): device health telemetry. READ-ONLY by construction: it stores numbers and raises alerts; it starts NOTHING on a device.
   Evidence level of everything here: [simulated] unless a real agent sends the data. A reading carries `source`: "agent" (authenticated device) or "synthetic" (load generator);
   alerts and views always show it, so a synthetic fleet can never be mistaken for real devices.
   Facts are typed and bounded; unknown keys are dropped; "unknown" = key omitted (never a guessed value). */
import { scopedStore } from "../store/tenant-store.mjs";
const DEV = /^dv_[0-9a-f]{32}$/, HISTORY = 288, MAX_SERVICES = 30;
const pct = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100;
const SVC = /^[A-Za-z0-9_.-]{1,64}$/;
export const SOURCES = Object.freeze(["agent", "synthetic"]);
export const DEFAULT_RULES = Object.freeze({ cpu_pct: { warn: 85, crit: 95 }, mem_pct: { warn: 85, crit: 95 }, disk_used_pct: { warn: 85, crit: 95 }, uptime_days: { warn: 30, crit: 60 }, stale_minutes: { warn: 30, crit: 120 } });
const SEV = { ok: 0, warn: 1, crit: 2 };
export function sanitizeTelemetry(raw) {
  const o = {}; if (!raw || typeof raw !== "object" || Array.isArray(raw)) return o;
  for (const k of ["cpu_pct", "mem_pct", "disk_used_pct"]) if (pct(raw[k])) o[k] = Math.round(raw[k] * 10) / 10;
  if (Number.isFinite(raw.uptime_days) && raw.uptime_days >= 0 && raw.uptime_days <= 3650) o.uptime_days = Math.round(raw.uptime_days * 10) / 10;
  if (Array.isArray(raw.services)) o.services = raw.services.filter((s) => s && SVC.test(s.name || "") && ["running", "stopped", "disabled"].includes(s.state)).slice(0, MAX_SERVICES).map((s) => ({ name: s.name, state: s.state }));
  return o;
}
export function evaluate(facts, rules = DEFAULT_RULES, criticalServices = []) {
  const alerts = [];
  for (const k of ["cpu_pct", "mem_pct", "disk_used_pct", "uptime_days"]) {
    if (!(k in facts)) continue; const r = rules[k]; if (!r) continue;
    const sev = facts[k] >= r.crit ? "crit" : facts[k] >= r.warn ? "warn" : "ok"; if (sev !== "ok") alerts.push({ metric: k, severity: sev, value: facts[k] });
  }
  for (const want of criticalServices) { const s = (facts.services || []).find((x) => x.name === want); if (s && s.state !== "running") alerts.push({ metric: "service:" + want, severity: "crit", value: s.state }); }
  return alerts;
}
export function createTelemetryService({ store, now = () => Date.now(), audit = () => {}, rules = DEFAULT_RULES, criticalServices = ["Spooler", "Dnscache"] } = {}) {
  if (!store) throw new Error("store required");
  const scoped = (t) => { try { return scopedStore(store, t); } catch { return null; } };
  const no = (reason) => ({ ok: false, reason });
  const ev = (type, d) => { try { audit({ type, ts: now(), ...d }); } catch { /* never changes a decision */ } };
  return {
    /* tenant and device come from the AUTHENTICATED context (device-http), never from the body */
    async ingest({ tenantId, deviceId, source = "agent", facts }) {
      const s = scoped(tenantId); if (!s || !DEV.test(deviceId || "") || !SOURCES.includes(source)) return no("bad_request");
      const clean = sanitizeTelemetry(facts); if (!Object.keys(clean).length) return no("bad_request");
      /* a device's monitoring profile (mon-watch.mjs) may name its own critical services */
      const critical = (await s.get("mon/profile/" + deviceId))?.value.criticalServices ?? criticalServices;
      const alerts = evaluate(clean, rules, critical), key = "tele/" + deviceId;
      /* what this reading actually measured: only these can be called recovered */
      const observed = ["offline", ...["cpu_pct", "mem_pct", "disk_used_pct", "uptime_days"].filter((k) => k in clean), ...critical.filter((n) => (clean.services || []).some((x) => x.name === n)).map((n) => "service:" + n)];
      for (let i = 0; i < 10; i++) {
        const e = await s.get(key), prev = e ? e.value : { deviceId, history: [] };
        const sample = { at: now(), source, ...clean }, v = { deviceId, source, last: sample, alerts, history: [...prev.history, { at: sample.at, cpu_pct: clean.cpu_pct, mem_pct: clean.mem_pct, disk_used_pct: clean.disk_used_pct }].slice(-HISTORY) };
        if (e ? await s.putIfMatch(key, v, e.etag) : await s.putIfNew(key, v)) { if (alerts.length) ev("telemetry_alert", { tenantId, deviceId, source, alerts: alerts.map((a) => a.metric + ":" + a.severity).join(",") }); return { ok: true, alerts, observed }; }
      }
      return no("unavailable");
    },
    /* fleet view: worst severity first; a device silent for too long is 'stale' (not 'ok'): silence is not health */
    async fleet(tenantId) {
      const s = scoped(tenantId); if (!s) return no("bad_request"); const t = now(), out = [];
      for (const e of await s.list("tele/")) {
        const v = e.value, ageMin = (t - v.last.at) / 60_000, stale = ageMin >= rules.stale_minutes.warn;
        const sev = Math.max(...v.alerts.map((a) => SEV[a.severity]), stale ? (ageMin >= rules.stale_minutes.crit ? 2 : 1) : 0);
        out.push({ deviceId: v.deviceId, source: v.source, severity: ["ok", "warn", "crit"][sev], stale, ageMinutes: Math.round(ageMin), alerts: v.alerts, last: v.last });
      }
      out.sort((a, b) => SEV[b.severity] - SEV[a.severity] || a.deviceId.localeCompare(b.deviceId));
      return { ok: true, devices: out, synthetic: out.filter((d) => d.source === "synthetic").length, real: out.filter((d) => d.source === "agent").length };
    },
  };
}
