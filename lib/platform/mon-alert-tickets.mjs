/* P7: monitoring alert -> ticket in the native desk. [simulated T0]. Rules: ONE open ticket per (device, metric) (no storm); severity crit -> P1 (impact high, urgency high), warn -> P3 (medium, medium), written on the desk ticket too; channel "Monitoring alert".
   The ticket text is built from typed numbers only (no device-supplied free text). A recovered metric closes nothing by itself: a person or the verified repair path does. */
import { scopedStore } from "../store/tenant-store.mjs";
const DEV = /^dv_[0-9a-f]{32}$/, METRIC = /^[a-z_:A-Za-z0-9.-]{1,64}$/;
const PRIO = { crit: "P1", warn: "P3" }, LEVEL = { crit: "high", warn: "medium" }, CAT = { cpu_pct: "Hardware/Endpoint", mem_pct: "Hardware/Endpoint", disk_used_pct: "Hardware/Endpoint", uptime_days: "Hardware/Endpoint" };
export function createAlertTickets({ store, tenantId, desk, now = () => Date.now(), audit = () => {} } = {}) {
  if (!store || !desk) throw new Error("store and desk required");
  const s = scopedStore(store, tenantId), ev = (t, d) => { try { audit({ type: t, ts: now(), tenantId, ...d }); } catch { /* never changes a decision */ } };
  const k = (d, m) => "alertticket/" + d + "/" + m.replace(/[^A-Za-z0-9_.-]/g, "_");
  const terminal = async (id) => { const g = await desk.get(id); return !g.ok || ["RESOLVED_AUTO", "RESOLVED_GUIDED", "RESOLVED_L2", "CLOSED", "CLOSED_TIMEOUT"].includes(g.record.state); };
  return {
    async open({ deviceId, source, alerts }) {
      if (!DEV.test(deviceId || "") || !Array.isArray(alerts)) return { ok: false, reason: "bad_request" };
      const out = [];
      for (const a of alerts) {
        if (!a || !METRIC.test(a.metric || "") || !PRIO[a.severity]) continue;
        const key = k(deviceId, a.metric), e = await s.get(key);
        if (e && !(await terminal(e.value.ticketId))) { if (PRIO[a.severity] === "P1" && e.value.priority !== "P1" && (await desk.patch(e.value.ticketId, (t) => { t.impact = "high"; t.urgency = "high"; })).ok && await s.putIfMatch(key, { ...e.value, priority: "P1" }, e.etag)) ev("alert_ticket_raised_priority", { deviceId, metric: a.metric, ticketId: e.value.ticketId }); out.push({ metric: a.metric, ticketId: e.value.ticketId, created: false }); continue; }
        const value = typeof a.value === "number" ? String(a.value) : ["running", "stopped", "disabled"].includes(a.value) ? a.value : "n/a";
        const r = await desk.openRaw({ description: "Monitoring alert (" + a.severity + "): " + a.metric + " = " + value + (source === "synthetic" ? " [SYNTHETIC]" : ""), category: CAT[a.metric] || "Hardware/Endpoint", deviceId, channel: "Monitoring alert", openedBy: "monitoring", impact: LEVEL[a.severity], urgency: LEVEL[a.severity] });
        if (!r.ok) { out.push({ metric: a.metric, error: r.error }); continue; }
        const rec = { ticketId: r.ticketId, priority: PRIO[a.severity], openedAt: now() };
        if (e ? await s.putIfMatch(key, rec, e.etag) : await s.putIfNew(key, rec)) { ev("alert_ticket_opened", { deviceId, metric: a.metric, ticketId: r.ticketId, priority: rec.priority }); out.push({ metric: a.metric, ticketId: r.ticketId, created: true }); }
        else out.push({ metric: a.metric, error: "conflict" });
      }
      return { ok: true, tickets: out };
    },
    async ticketFor(deviceId, metric) { return (await s.get(k(deviceId, metric)))?.value.ticketId ?? null; },
    async priorityOf(ticketId) { for (const e of await s.list("alertticket/")) if (e.value.ticketId === ticketId) return e.value.priority; return null; },
  };
}
