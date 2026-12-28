/* P7 Security monitoring. [simulated T0: events come from tests or a synthetic generator; real Windows/Entra events are NOT read by anything here].
   It only DETECTS and OPENS TICKETS. It never disables an account, isolates a device or changes anything (that would be a remediation: behind S4-S6, not here).
   Rules (thresholds are defaults pending owner decision, returned with every finding): failed_signin_burst, possible_compromise (a success right after a burst),
   impossible_travel (two successes from different countries within 60 min), privileged_role_granted, defender_disabled, firewall_disabled, audit_chain_break.
   Ticket text is built ONLY from typed values (rule name, counts, ids): no free text from an event reaches a ticket. One open finding per rule+subject (dedupe).
   Audit is STRICT and first: audit down -> the event is not even stored (nothing half-done). */
import { scopedStore } from "../store/tenant-store.mjs";
export const EVENT_TYPES = Object.freeze(["failed_signin", "signin_success", "role_granted", "defender_disabled", "firewall_disabled", "audit_chain_break"]);
export const DEFAULTS = Object.freeze({ burstCount: 10, burstMinutes: 10, travelMinutes: 60, privilegedRoles: ["Global Administrator", "Privileged Role Administrator", "Domain Admins", "Enterprise Admins"], keep: 100 });
const SEVERITY = Object.freeze({ failed_signin_burst: "medium", possible_compromise: "high", impossible_travel: "high", privileged_role_granted: "medium", defender_disabled: "high", firewall_disabled: "high", audit_chain_break: "critical" });
const ID = /^[A-Za-z0-9_.@-]{3,80}$/, DEV = /^dv_[0-9a-f]{32}$/, CC = /^[A-Z]{2}$/;
export function createSecurityMonitor({ store, tenantId, desk, auditStrict, now = () => Date.now(), rules = DEFAULTS } = {}) {
  for (const [k, v] of Object.entries({ store, desk, auditStrict })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), no = (error) => ({ ok: false, error });
  const strict = async (e) => { try { await auditStrict({ ts: now(), tenantId, ...e }); return true; } catch { return false; } };
  const san = (ev) => {
    if (!ev || !EVENT_TYPES.includes(ev.type)) return null; const subject = ev.type === "audit_chain_break" ? "platform" : ev.subject; if (!ID.test(subject || "")) return null;
    if (ev.deviceId !== undefined && !DEV.test(ev.deviceId)) return null; if (ev.country !== undefined && !CC.test(ev.country)) return null;
    const role = ev.type === "role_granted" ? (typeof ev.role === "string" && rules.privilegedRoles.includes(ev.role) ? ev.role : "other") : undefined;
    return { type: ev.type, subject, deviceId: ev.deviceId || null, country: ev.country || null, role, at: Number.isFinite(ev.at) ? ev.at : now() };
  };
  const fkey = (rule, subject) => "secfinding/" + rule + "/" + subject.replace(/[^A-Za-z0-9_-]/g, "_");
  async function recent(type, subject) { const e = await s.get("secev/" + type + "/" + subject.replace(/[^A-Za-z0-9_-]/g, "_")); return e; }
  async function remember(type, subject, ev) { const k = "secev/" + type + "/" + subject.replace(/[^A-Za-z0-9_-]/g, "_");
    for (let i = 0; i < 6; i++) { const e = await s.get(k), list = [...(e ? e.value.list : []), { at: ev.at, country: ev.country }].slice(-rules.keep); if (e ? await s.putIfMatch(k, { list }, e.etag) : await s.putIfNew(k, { list })) return list; } return null; }
  async function raise(rule, subject, facts, source) {
    const k = fkey(rule, subject), e = await s.get(k); if (e && e.value.state === "open") return { rule, subject, created: false, ticketId: e.value.ticketId };
    const sev = SEVERITY[rule], text = "Security finding (" + sev + "): " + rule + " for " + subject + (facts.count ? ", count " + facts.count : "") + (facts.countries ? ", countries " + facts.countries : "") + (facts.role ? ", role " + facts.role : "") + (source === "synthetic" ? " [SYNTHETIC]" : "");
    if (!(await strict({ type: "security_finding", rule, subject, severity: sev }))) return { rule, subject, error: "unavailable" };
    const t = await desk.openRaw({ description: text, category: "Security", channel: "Security monitoring", openedBy: "security-monitor", impact: sev === "medium" ? "medium" : "high", urgency: sev === "critical" ? "high" : "medium", ...(facts.deviceId ? { deviceId: facts.deviceId } : {}) });
    const rec = { rule, subject, severity: sev, state: "open", ticketId: t.ok ? t.ticketId : null, openedAt: now(), source, thresholds: { burstCount: rules.burstCount, burstMinutes: rules.burstMinutes, travelMinutes: rules.travelMinutes } };
    if (e ? await s.putIfMatch(k, rec, e.etag) : await s.putIfNew(k, rec)) return { rule, subject, created: true, severity: sev, ticketId: rec.ticketId }; return { rule, subject, error: "conflict" };
  }
  return {
    async ingest({ source = "agent", events }) {
      if (!["agent", "identity", "synthetic"].includes(source) || !Array.isArray(events) || !events.length || events.length > 200) return no("bad_request");
      const clean = events.map(san); if (clean.some((x) => !x)) return no("bad_request");
      if (!(await strict({ type: "security_events_ingested", source, count: clean.length }))) return no("unavailable");
      const findings = [];
      for (const ev of clean) {
        const list = await remember(ev.type, ev.subject, ev); if (!list) return no("unavailable"); const within = (min) => list.filter((x) => ev.at - x.at <= min * 60_000);
        if (ev.type === "failed_signin" && within(rules.burstMinutes).length >= rules.burstCount) findings.push(await raise("failed_signin_burst", ev.subject, { count: within(rules.burstMinutes).length }, source));
        if (ev.type === "signin_success") {
          const fails = await recent("failed_signin", ev.subject); const n = fails ? fails.value.list.filter((x) => ev.at - x.at <= rules.burstMinutes * 60_000 && ev.at >= x.at).length : 0;
          if (n >= rules.burstCount) findings.push(await raise("possible_compromise", ev.subject, { count: n }, source));
          const prev = list.filter((x) => x.country && ev.country && x.country !== ev.country && ev.at - x.at <= rules.travelMinutes * 60_000 && ev.at >= x.at);
          if (prev.length) findings.push(await raise("impossible_travel", ev.subject, { countries: prev[prev.length - 1].country + "->" + ev.country }, source));
        }
        if (ev.type === "role_granted" && ev.role !== "other") findings.push(await raise("privileged_role_granted", ev.subject, { role: ev.role }, source));
        if (ev.type === "defender_disabled" || ev.type === "firewall_disabled") findings.push(await raise(ev.type, ev.subject, { deviceId: ev.deviceId }, source));
        if (ev.type === "audit_chain_break") findings.push(await raise("audit_chain_break", "platform", {}, source));
      }
      return { ok: true, findings, simulated: source === "synthetic" };
    },
    async open() { return (await s.list("secfinding/")).map((e) => e.value).filter((v) => v.state === "open").sort((a, b) => a.openedAt - b.openedAt || a.rule.localeCompare(b.rule)); },
    async resolve({ actor, rule, subject }) {
      if (!actor || !["technician", "lead"].includes(actor.role) || !ID.test(actor.personId || "") || !SEVERITY[rule] || !ID.test(subject || "")) return no("bad_request");
      const k = fkey(rule, subject), e = await s.get(k); if (!e || e.value.state !== "open") return no("not_found");
      if (!(await strict({ type: "security_finding_resolved", rule, subject, by: actor.personId }))) return no("unavailable");
      return (await s.putIfMatch(k, { ...e.value, state: "resolved", resolvedBy: actor.personId, resolvedAt: now() }, e.etag)) ? { ok: true } : no("conflict");
    },
  };
}
