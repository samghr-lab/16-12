/* [SIMULATED] Signals other than device numbers: network checks, typed system events, discovery findings and hardware changes -> tickets.
   This module imports no socket, dns, http or process module: it never probes anything. Results come from an INJECTED source (today only the simulation routes).
   Everything is typed and bounded; free text from a source is dropped, never written on a ticket. A batch with one bad entry is rejected as a whole. */
import { scopedStore } from "../store/tenant-store.mjs";
import { casPut } from "./mon-watch.mjs";
import { safe } from "./mon-alert-tickets.mjs";
const DEV = /^dv_[0-9a-f]{32}$/, NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/, SOURCES = ["agent", "synthetic"], DOWN_AFTER = 3, UP_AFTER = 2, HOUR = 3_600_000, DAY = 24 * HOUR;
export const CHECK_KINDS = Object.freeze({ gateway: "crit", internet: "crit", dns: "crit", tcp: "warn" });
export const EVENT_RULES = Object.freeze({ disk_error: { count: 1, windowMs: DAY, severity: "crit" }, backup_failed: { count: 1, windowMs: DAY, severity: "crit" }, unexpected_reboot: { count: 1, windowMs: DAY, severity: "warn" }, service_crash: { count: 3, windowMs: HOUR, severity: "warn" }, app_crash: { count: 5, windowMs: HOUR, severity: "warn" } });
/* hardware differences (asset-hw.mjs) as alerts; software changes are only logged */
export const hardwareAlerts = (changes) => (changes || []).map((c) => ({ metric: "hw:" + c.field, severity: "warn", value: c.to }));
export function createSignals({ store, tenantId, alertTickets, deviceOk, auditStrict, now = () => Date.now() } = {}) {
  for (const [k, v] of Object.entries({ store, alertTickets, deviceOk, auditStrict })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), no = (error) => ({ ok: false, error });
  const strict = async (e) => { try { await auditStrict({ ts: now(), tenantId, ...e }); return true; } catch { return false; } };
  return {
    async reportChecks({ source, checks } = {}) {
      if (!SOURCES.includes(source) || !Array.isArray(checks) || !checks.length || checks.length > 100 || !checks.every((c) => c && typeof c.target === "string" && NAME.test(c.target) && Object.hasOwn(CHECK_KINDS, c.kind) && typeof c.up === "boolean")) return no("bad_request");
      if (!(await strict({ type: "network_checks_recorded", source, count: checks.length }))) return no("unavailable");
      const tickets = [];
      for (const c of checks) {
        const id = c.kind + "." + c.target.toLowerCase();
        const v = await casPut(s, "mon/net/" + safe(id), (p) => { const fails = c.up ? 0 : (p?.fails || 0) + 1, oks = c.up ? (p?.oks || 0) + 1 : 0, down = p?.down ? oks < UP_AFTER : fails >= DOWN_AFTER; return { kind: c.kind, target: c.target.toLowerCase(), fails, oks, down, source, at: now() }; });
        if (!v) return no("unavailable");
        if (v.down && !c.up) { const r = await alertTickets.open({ subject: "net:" + id, source, alerts: [{ metric: "link", severity: CHECK_KINDS[c.kind], value: "down" }] }); tickets.push(...(r.tickets || [])); }
        else if (!v.down && c.up) await alertTickets.open({ subject: "net:" + id, source, alerts: [], observed: ["link"] });
      }
      return { ok: true, recorded: checks.length, tickets, simulated: source === "synthetic" };
    },
    async networkState() { return (await s.list("mon/net/")).map((e) => e.value).sort((a, b) => a.kind.localeCompare(b.kind) || a.target.localeCompare(b.target)); },
    async reportEvents({ source, deviceId, events } = {}) {
      if (!SOURCES.includes(source) || !Array.isArray(events) || !events.length || events.length > 200 || !events.every((e) => e && Object.hasOwn(EVENT_RULES, e.type) && Number.isFinite(e.at))) return no("bad_request");
      if (!DEV.test(deviceId || "") || !(await deviceOk(deviceId))) return no("unknown_device");
      if (!(await strict({ type: "system_events_recorded", source, deviceId, count: events.length }))) return no("unavailable");
      const t = now(), fresh = events.filter((e) => e.at >= t - DAY && e.at <= t + 5 * 60_000).map((e) => ({ type: e.type, at: e.at }));
      const touched = new Set(), newest = new Map(); let list = [], alerts = [];
      const saved = await casPut(s, "mon/ev/" + deviceId, (p) => {
        list = (p?.events || []).filter((e) => e.at >= t - DAY); touched.clear(); newest.clear(); const have = new Set(list.map((e) => e.type + "@" + e.at));
        for (const e of fresh) if (!have.has(e.type + "@" + e.at)) { have.add(e.type + "@" + e.at); list.push(e); touched.add(e.type); newest.set(e.type, Math.max(e.at, newest.get(e.type) ?? 0)); }
        /* bounded PER TYPE, so a noisy type never evicts a rare one */
        list = Object.keys(EVENT_RULES).flatMap((type) => list.filter((e) => e.type === type).sort((a, b) => a.at - b.at).slice(-50)).sort((a, b) => a.at - b.at); /* what these events call for is saved WITH them: a crash after this write loses nothing */
        alerts = [];
        for (const type of touched) { const rule = EVENT_RULES[type], same = list.filter((e) => e.type === type && e.at >= t - rule.windowMs); if (same.length >= rule.count) alerts.push({ metric: "event:" + type, severity: rule.severity, value: same.length, ref: String(newest.get(type)) }); } /* the newest NEWLY SEEN event: a late report with an older time is its own occurrence */
        const owed = (p?.outbox || []).filter((x) => !alerts.some((y) => y.metric === x.metric));
        return { deviceId, source, events: list, outbox: [...owed, ...alerts] };
      });
      if (!saved) return no("unavailable");
      const tickets = await alertTickets.drain("mon/ev/" + deviceId);
      return { ok: true, dropped: events.length - fresh.length, tickets, simulated: source === "synthetic" };
    },
    /* discovery stays "proposals only": tickets are opened only when a lead asks */
    async fromDiscovery(report) {
      const tickets = [];
      for (const f of report?.risky || []) { const r = await alertTickets.open({ subject: "disc:" + String(f.host).toLowerCase(), source: report.simulated ? "synthetic" : "agent", alerts: [{ metric: "risky_port:" + f.port, severity: "warn", value: f.port }] }); tickets.push(...(r.tickets || [])); }
      return { ok: true, opened: tickets.filter((x) => x.created).length, tickets };
    },
  };
}
