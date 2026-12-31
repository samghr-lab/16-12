/* P7: monitoring alert -> ticket in the native desk. [simulated T0]. Rules: ONE open ticket per (device or subject, metric) (no storm); severity crit -> P1 (impact high, urgency high), warn -> P3 (medium, medium), written on the desk ticket too; channel "Monitoring alert".
   The ticket text is built from typed values only (no device-supplied free text). A recovered metric closes nothing by itself: it is written on the ticket as an internal note, and a person or the verified repair path closes it.
   Recovery is only claimed for a metric that was MEASURED in this reading (`observed`): an absent value is unknown, not healthy. After 3 recurrences the ticket is flagged as flapping and notes stop.
   A device in a maintenance window (mon-watch.mjs) opens and escalates nothing while the window lasts. */
import crypto from "node:crypto";
import { scopedStore } from "../store/tenant-store.mjs";
const DEV = /^dv_[0-9a-f]{32}$/, SUBJECT = /^(net|disc):[A-Za-z0-9_.-]{1,80}$/, METRIC = /^[a-z_:A-Za-z0-9.-]{1,64}$/, FLAP = 3, CLAIM_MS = 60_000;
const PRIO = { crit: "P1", warn: "P3" }, LEVEL = { crit: "high", warn: "medium" }, WORDS = ["running", "stopped", "disabled", "down"];
export const safe = (x) => x.replace(/[^A-Za-z0-9_.-]/g, "_").replace(/\.\./g, "__"); // the store refuses ".." in a key
export function createAlertTickets({ store, tenantId, desk, now = () => Date.now(), audit = () => {} } = {}) {
  if (!store || !desk) throw new Error("store and desk required");
  const s = scopedStore(store, tenantId), ev = (t, d) => { try { audit({ type: t, ts: now(), tenantId, ...d }); } catch { /* never changes a decision */ } };
  const k = (d, m) => "alertticket/" + (DEV.test(d) ? d : safe(d)) + "/" + safe(m);
  const terminal = async (id) => { const g = await desk.get(id); return !g.ok || ["RESOLVED_AUTO", "RESOLVED_GUIDED", "RESOLVED_L2", "CLOSED", "CLOSED_TIMEOUT"].includes(g.record.state); };
  const note = (ticketId, text) => desk.patch(ticketId, (t) => { t.comments = t.comments || []; if (t.comments.length >= 200) return "too_many_comments"; t.comments.push({ id: "cm_" + crypto.randomBytes(8).toString("hex"), at: new Date(now()).toISOString(), by: "monitoring", byRole: "support", visibility: "internal", text }); });
  const inMaintenance = async (d) => DEV.test(d) && ((await s.get("mon/maint/" + d))?.value.until ?? 0) > now();
  /* a one-time signal (a hardware change, a system event) is not measured again: keep it until a ticket exists */
  const LATCHED = /^(hw|event):/, pk = (who, m) => "mon/pending/" + safe(who) + "/" + safe(m);
  const hold = async (x) => { if (!LATCHED.test(x.alert.metric)) return; const key = pk(x.deviceId ?? x.subject, x.alert.metric); await s.putIfNew(key, x); };
  const release = async (who, m) => { if (!LATCHED.test(m)) return; const key = pk(who, m), e = await s.get(key); if (e) await s.deleteIfMatch(key, e.etag); };
  return {
    async flushPending() { const tickets = []; for (const { value: x } of await s.list("mon/pending/")) { const r = await this.open({ deviceId: x.deviceId, subject: x.subject, source: x.source, alerts: [x.alert] }); tickets.push(...(r.tickets || [])); } return { ok: true, tickets }; },
    async open({ deviceId = null, subject = null, source, alerts, observed = [] }) {
      const who = deviceId ?? subject;
      if (!(deviceId === null ? SUBJECT.test(subject || "") : DEV.test(deviceId)) || !Array.isArray(alerts)) return { ok: false, reason: "bad_request" };
      const out = [], recovered = [], tag = source === "synthetic" ? " [SYNTHETIC]" : "", quiet = await inMaintenance(who);
      for (const a of alerts) {
        if (!a || !METRIC.test(a.metric || "") || !PRIO[a.severity]) continue;
        const key = k(who, a.metric), e = await s.get(key);
        if (e?.value.ticketId && !(await terminal(e.value.ticketId))) {
          let rec = e.value, again = null;
          if (rec.recoveredAt) { const n = (rec.recurrences || 0) + 1; rec = { ...rec, recoveredAt: null, recurrences: n };
            if (n <= FLAP) again = n < FLAP ? "Monitoring: " + a.metric + " is failing again" + tag : "Monitoring: " + a.metric + " is flapping (" + n + " recurrences); further changes are not noted" + tag; }
          if (!quiet && PRIO[a.severity] === "P1" && rec.priority !== "P1" && (await desk.patch(rec.ticketId, (t) => { t.impact = "high"; t.urgency = "high"; })).ok) { rec = { ...rec, priority: "P1" }; ev("alert_ticket_raised_priority", { deviceId: who, metric: a.metric, ticketId: rec.ticketId }); }
          /* the note is written only by the caller that won the write: parallel readings say it once */
          if (rec !== e.value && (await s.putIfMatch(key, rec, e.etag)) && again) await note(rec.ticketId, again);
          await release(who, a.metric); out.push({ metric: a.metric, ticketId: rec.ticketId, created: false }); continue;
        }
        if (e && !e.value.ticketId && now() - e.value.claimedAt < CLAIM_MS) { out.push({ metric: a.metric, busy: true }); continue; }
        if (quiet) { await hold({ deviceId, subject, source, alert: a }); ev("alert_suppressed_maintenance", { deviceId: who, metric: a.metric }); out.push({ metric: a.metric, suppressed: true }); continue; }
        /* claim the (device, metric) slot BEFORE the ticket exists, so two parallel callers can never open two */
        const claim = { ticketId: null, claimedAt: now() };
        if (!(e ? await s.putIfMatch(key, claim, e.etag) : await s.putIfNew(key, claim))) { out.push({ metric: a.metric, busy: true }); continue; }
        const value = typeof a.value === "number" ? String(a.value) : WORDS.includes(a.value) ? a.value : "n/a";
        const r = await desk.openRaw({ description: "Monitoring alert (" + a.severity + "): " + (deviceId ? "" : subject + " ") + a.metric + " = " + value + tag, category: deviceId ? "Hardware/Endpoint" : "network", deviceId, channel: "Monitoring alert", openedBy: "monitoring", impact: LEVEL[a.severity], urgency: LEVEL[a.severity] });
        const mine = await s.get(key);
        if (!r.ok) { if (mine) await s.deleteIfMatch(key, mine.etag); await hold({ deviceId, subject, source, alert: a }); out.push({ metric: a.metric, error: r.error }); continue; }
        const rec = { ticketId: r.ticketId, priority: PRIO[a.severity], openedAt: now() };
        if (mine && (await s.putIfMatch(key, rec, mine.etag))) { await release(who, a.metric); ev("alert_ticket_opened", { deviceId: who, metric: a.metric, ticketId: r.ticketId, priority: rec.priority }); out.push({ metric: a.metric, ticketId: r.ticketId, created: true }); }
        else out.push({ metric: a.metric, error: "conflict" });
      }
      const failing = new Set(alerts.map((a) => a && a.metric));
      for (const metric of observed) {
        if (!METRIC.test(metric) || failing.has(metric)) continue;
        const key = k(who, metric), e = await s.get(key); if (!e?.value.ticketId || e.value.recoveredAt || (await terminal(e.value.ticketId))) continue;
        if (!(await s.putIfMatch(key, { ...e.value, recoveredAt: now() }, e.etag))) continue;
        if ((e.value.recurrences || 0) < FLAP) await note(e.value.ticketId, "Monitoring: " + metric + " is back to normal; the ticket stays open until a person closes it" + tag);
        ev("alert_recovered", { deviceId: who, metric, ticketId: e.value.ticketId }); recovered.push(metric);
      }
      return { ok: true, tickets: out, recovered };
    },
    async ticketFor(deviceId, metric) { return (await s.get(k(deviceId, metric)))?.value.ticketId ?? null; },
    async priorityOf(ticketId) { for (const e of await s.list("alertticket/")) if (e.value.ticketId === ticketId) return e.value.priority; return null; },
  };
}
