/* P7: monitoring alert -> ticket in the native desk. [simulated T0]. Rules: ONE open ticket per (device or subject, metric) (no storm); severity crit -> P1 (impact high, urgency high), warn -> P3 (medium, medium), written on the desk ticket too; channel "Monitoring alert".
   The ticket text is built from typed values only (no device-supplied free text). A recovered metric closes nothing by itself: it is written on the ticket as an internal note, and a person or the verified repair path closes it.
   Recovery is only claimed for a metric that was MEASURED in this reading (`observed`): an absent value is unknown, not healthy. After 3 recurrences the ticket is flagged as flapping and notes stop.
   A device in a maintenance window (mon-watch.mjs) opens and escalates nothing while the window lasts. */
import crypto from "node:crypto";
import { scopedStore } from "../store/tenant-store.mjs";
import { casPut } from "./mon-watch.mjs";
const DEV = /^dv_[0-9a-f]{32}$/, SUBJECT = /^(net|disc):[A-Za-z0-9_.-]{1,80}$/, METRIC = /^[a-z_:A-Za-z0-9.-]{1,64}$/, FLAP = 3;
const PRIO = { crit: "P1", warn: "P3" }, LEVEL = { crit: "high", warn: "medium" }, WORDS = ["running", "stopped", "disabled", "down"];
export const safe = (x) => x.replace(/[^A-Za-z0-9_.-]/g, "_").replace(/\.\./g, "__"); // the store refuses ".." in a key
export function createAlertTickets({ store, tenantId, desk, now = () => Date.now(), audit = () => {} } = {}) {
  if (!store || !desk) throw new Error("store and desk required");
  const s = scopedStore(store, tenantId), ev = (t, d) => { try { audit({ type: t, ts: now(), tenantId, ...d }); } catch { /* never changes a decision */ } };
  const k = (d, m) => "alertticket/" + (DEV.test(d) ? d : safe(d)) + "/" + safe(m);
  const terminal = async (id) => { const g = await desk.get(id); return !g.ok || ["RESOLVED_AUTO", "RESOLVED_GUIDED", "RESOLVED_L2", "CLOSED", "CLOSED_TIMEOUT"].includes(g.record.state); };
  const note = (ticketId, text) => desk.patch(ticketId, (t) => { t.comments = t.comments || []; if (t.comments.length >= 200) return "too_many_comments"; t.comments.push({ id: "cm_" + crypto.randomBytes(8).toString("hex"), at: new Date(now()).toISOString(), by: "monitoring", byRole: "support", visibility: "internal", text }); });
  const inMaintenance = async (d) => DEV.test(d) && ((await s.get("mon/maint/" + d))?.value.until ?? 0) > now();
  /* an alert is written down BEFORE its ticket is attempted and removed once a ticket holds it, so a failed or interrupted creation is retried by the next sweep.
     One-time signals (hardware change, system event) are also kept through a maintenance window; a measured value is not (it is measured again). */
  const LATCHED = /^(hw|event):/, pk = (who, m) => "mon/pending/" + safe(who) + "/" + safe(m);
  const hold = async (x) => { const key = pk(x.deviceId ?? x.subject, x.alert.metric), e = await s.get(key); if (e) await s.putIfMatch(key, x, e.etag); else await s.putIfNew(key, x); }; // the latest measurement wins
  const release = async (who, m) => { const key = pk(who, m), e = await s.get(key); if (e) await s.deleteIfMatch(key, e.etag); };
  return {
    /* open what a state record still owes (`outbox`, written in the same write as the change itself), then clear it */
    async drain(docKey) {
      const e = await s.get(docKey), items = e?.value.outbox; if (!items?.length) return [];
      const r = await this.open({ deviceId: e.value.deviceId, source: e.value.source || "agent", alerts: items });
      await casPut(s, docKey, (cur) => ({ ...cur, outbox: (cur.outbox || []).filter((x) => !items.some((y) => y.metric === x.metric && y.ref === x.ref)) }));
      return r.tickets || [];
    },
    async flushPending() { const tickets = []; /* one broken item is counted and left for later; it never stops the others */
      const one = async (fn) => { try { tickets.push(...(await fn())); } catch { tickets.push({ error: "flush_failed" }); } };
      for (const prefix of ["mon/ev/", "hw/"]) for (const { key } of await s.list(prefix)) await one(() => this.drain(key));
      for (const { key, value: x } of await s.list("mon/pending/")) await one(async () => { if (!x?.alert?.metric) { const e = await s.get(key); if (e) await s.deleteIfMatch(key, e.etag); return []; } return (await this.open({ deviceId: x.deviceId, subject: x.subject, source: x.source, alerts: [x.alert] })).tickets || []; }); return { ok: true, tickets }; },
    async open({ deviceId = null, subject = null, source, alerts, observed = [] }) {
      const who = deviceId ?? subject;
      if (!(deviceId === null ? SUBJECT.test(subject || "") : DEV.test(deviceId)) || !Array.isArray(alerts)) return { ok: false, reason: "bad_request" };
      const out = [], recovered = [], tag = source === "synthetic" ? " [SYNTHETIC]" : "", quiet = await inMaintenance(who);
      for (const a of alerts) {
        if (!a || !METRIC.test(a.metric || "") || !PRIO[a.severity]) continue;
        const key = k(who, a.metric);
        /* a one-time signal is written down BEFORE anything can fail; `ref` names that one occurrence */
        if (LATCHED.test(a.metric)) await hold({ deviceId, subject, source, alert: a });
        let done = null;
        for (let attempt = 0; attempt < 4 && !done; attempt++) {
          const e = await s.get(key), prev = e?.value.ticketId ?? 0;
          if (prev && !(await terminal(prev))) {
            let rec = e.value, again = null;
            if (rec.recoveredAt) { const n = (rec.recurrences || 0) + 1; rec = { ...rec, recoveredAt: null, recurrences: n };
              if (n <= FLAP) again = n < FLAP ? "Monitoring: " + a.metric + " is failing again" + tag : "Monitoring: " + a.metric + " is flapping (" + n + " recurrences); further changes are not noted" + tag; }
            if (!quiet && PRIO[a.severity] === "P1" && rec.priority !== "P1" && (await desk.patch(rec.ticketId, (t) => { t.impact = "high"; t.urgency = "high"; })).ok) { rec = { ...rec, priority: "P1" }; ev("alert_ticket_raised_priority", { deviceId: who, metric: a.metric, ticketId: rec.ticketId }); }
            /* the note is written only by the caller that won the write: parallel readings say it once */
            if (rec !== e.value && (await s.putIfMatch(key, rec, e.etag)) && again) await note(rec.ticketId, again);
            await release(who, a.metric); done = { metric: a.metric, ticketId: rec.ticketId, created: false }; break;
          }
          if (quiet) { if (!LATCHED.test(a.metric)) await release(who, a.metric); ev("alert_suppressed_maintenance", { deviceId: who, metric: a.metric }); done = { metric: a.metric, suppressed: true }; break; }
          const value = typeof a.value === "number" ? String(a.value) : WORDS.includes(a.value) ? a.value : "n/a";
          /* the key is the same for every retry of this occurrence: the device/metric after ticket `prev`, or the one-time signal itself */
          const idempotencyKey = crypto.createHash("sha256").update(JSON.stringify([who, a.metric, a.ref ? "ref:" + a.ref : "after:" + prev])).digest("hex");
          if (!LATCHED.test(a.metric)) await hold({ deviceId, subject, source, alert: a });
          const r = await desk.openRaw({ description: "Monitoring alert (" + a.severity + "): " + (deviceId ? "" : subject + " ") + a.metric + " = " + value + tag, category: deviceId ? "Hardware/Endpoint" : "network", deviceId, channel: "Monitoring alert", openedBy: "monitoring", impact: LEVEL[a.severity], urgency: LEVEL[a.severity] }, { idempotencyKey });
          if (!r.ok) { done = { metric: a.metric, error: r.error }; break; }
          if (r.existing && a.ref && (await terminal(r.ticketId))) { await release(who, a.metric); done = { metric: a.metric, ticketId: r.ticketId, created: false }; break; } // that occurrence was already handled and closed
          const priority = r.existing ? ((await desk.get(r.ticketId)).record?.impact === "high" ? "P1" : "P3") : PRIO[a.severity], rec = { ticketId: r.ticketId, priority, openedAt: now() };
          if (!(e ? await s.putIfMatch(key, rec, e.etag) : await s.putIfNew(key, rec)) || r.existing) continue; // someone else linked it, or an earlier attempt made it: look again
          await release(who, a.metric); ev("alert_ticket_opened", { deviceId: who, metric: a.metric, ticketId: r.ticketId, priority }); done = { metric: a.metric, ticketId: r.ticketId, created: true };
        }
        out.push(done || { metric: a.metric, error: "conflict" });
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
    /* would opening (who, metric) do anything now? no while in maintenance, or while its ticket is open and still failing */
    async wouldOpen(who, metric) { if (await inMaintenance(who)) return false; const e = await s.get(k(who, metric)), id = e?.value.ticketId; return !id || Boolean(e.value.recoveredAt) || (await terminal(id)); },
    /* one-time signals still owed a ticket (and not held back by a maintenance window) */
    async owesSignals() {
      for (const prefix of ["mon/ev/", "hw/"]) for (const { value: v } of await s.list(prefix)) if (v.outbox?.length && !(await inMaintenance(v.deviceId))) return true;
      for (const { value: v } of await s.list("mon/pending/")) if (!(await inMaintenance(v.deviceId ?? v.subject))) return true;
      return false;
    },
    async ticketFor(deviceId, metric) { return (await s.get(k(deviceId, metric)))?.value.ticketId ?? null; },
    async priorityOf(ticketId) { for (const e of await s.list("alertticket/")) if (e.value.ticketId === ticketId) return e.value.priority; return null; },
  };
}
