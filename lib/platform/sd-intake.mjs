/* P7 Service Desk: one intake for the 8 ticket sources of the VeloHood vision (employee, technician, manager, ai, device monitoring, network monitoring, email, api). [simulated T0].
   Every source goes through the SAME rules: the actor is AUTHENTICATED by the caller (never read from the payload), a source accepts only the actors allowed for it, text is cleaned and bounded,
   priority is never taken from a requester, duplicates are recognised, and the strict audit is written BEFORE the ticket. Anything that cannot be trusted (email without passing authentication,
   unknown sender) goes to QUARANTINE: no ticket, visible to staff. "manager" here = a lead acting for an employee (there is no separate manager role in the code); that is a declared mapping.
   Evidence: logic only. No real mail server, no real API gateway, no real network monitor is involved. */
import crypto from "node:crypto";
import { scopedStore } from "../store/tenant-store.mjs";
export const SOURCES = Object.freeze(["employee", "technician", "manager", "ai", "device_monitoring", "network_monitoring", "email", "api"]);
export const CHANNEL = Object.freeze({ employee: "Self-service", technician: "Phone", manager: "Internal escalation", ai: "Self-service", device_monitoring: "Monitoring alert", network_monitoring: "Monitoring alert", email: "Email", api: "API" });
const CATS = ["Identity/Password", "Software/M365", "Hardware/Endpoint", "Network/Connectivity", "Security", "General", "Other"];
const clean = (x, n = 2000) => String(x ?? "").replace(/<[^>]*>/g, " ").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
const ident = (x, n = 200) => String(x ?? "").replace(/[\u0000-\u001f\u007f\s]/g, "").slice(0, n); // ids (Message-ID has <>): no HTML stripping, no whitespace/control
const h = (...p) => crypto.createHash("sha256").update(p.join("\u0001")).digest("hex").slice(0, 40);
const CHECKS = ["ping", "dns", "dhcp", "link", "wifi"], STATES = ["down", "degraded"], LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;
export function createIntake({ store, tenantId, desk, auditStrict, personByEmail = async () => null, now = () => Date.now() } = {}) {
  for (const [k, v] of Object.entries({ store, desk, auditStrict })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), no = (error) => ({ ok: false, error });
  const strict = async (e) => { try { await auditStrict({ ts: now(), tenantId, ...e }); return true; } catch { return false; } };
  const category = (c) => (CATS.includes(c) ? c : "General");
  async function quarantine(source, reason, ref) { const id = "q_" + h(source, reason, ref, now()); if (!(await strict({ type: "intake_quarantined", source, reason }))) return no("unavailable"); await s.putIfNew("intake/quarantine/" + id, { id, source, reason, ref: clean(ref, 120), at: now() }); return { ok: true, quarantined: true, reason }; }
  async function open(source, dedupe, f) {
    const dk = dedupe ? "intake/dedupe/" + h(source, dedupe) : null, ex = dk ? await s.get(dk) : null;
    if (ex) { const g = await desk.get(ex.value.ticketId); if (g.ok && !["RESOLVED_AUTO", "RESOLVED_GUIDED", "RESOLVED_L2", "CLOSED", "CLOSED_TIMEOUT"].includes(g.record.state)) return { ok: true, ticketId: ex.value.ticketId, created: false, duplicate: true }; }
    if (!(await strict({ type: "intake_ticket", source, dedupe: dedupe ? h(dedupe) : null }))) return no("unavailable");
    const r = await desk.openRaw({ description: f.description, category: category(f.category), requester: f.requester || null, channel: CHANNEL[source], openedBy: f.openedBy || source, deviceId: f.deviceId });
    if (!r.ok) return no(r.error);
    if (dk && !(ex ? await s.putIfMatch(dk, { ticketId: r.ticketId, at: now() }, ex.etag) : await s.putIfNew(dk, { ticketId: r.ticketId, at: now() }))) return no("conflict");
    return { ok: true, ticketId: r.ticketId, created: true };
  }
  const text = (p) => clean(p && p.description); const bad = (d) => d.length < 5;
  return {
    /* actor: { kind: "person"|"system"|"api"|"ai", personId?, role?, tenantId? } set by the AUTHENTICATION layer */
    async submit({ source, actor, payload }) {
      if (!SOURCES.includes(source) || !actor || typeof actor !== "object" || !payload || typeof payload !== "object") return no("bad_request");
      if (source === "employee" || source === "technician" || source === "manager") {
        const roles = { employee: ["employee", "technician", "lead", "owner"], technician: ["technician", "lead", "owner"], manager: ["lead", "owner"] }[source];
        if (actor.kind !== "person" || !roles.includes(actor.role) || !actor.personId) return no("forbidden_actor");
        const d = text(payload); if (bad(d)) return no("description_too_short");
        const onBehalf = source === "manager" ? clean(payload.onBehalfOf, 64) : "";
        if (source === "manager" && !onBehalf) return no("on_behalf_required");
        return open(source, null, { description: d, category: payload.category, requester: { name: onBehalf || actor.personId, email: null }, openedBy: actor.personId });
      }
      if (source === "ai") {
        if (actor.kind !== "ai" || !/^[A-Za-z0-9_-]{3,64}$/.test(payload.conversationRef || "")) return no("forbidden_actor");
        const d = text(payload); if (bad(d)) return no("description_too_short");
        return open(source, payload.conversationRef, { description: d, category: payload.category, openedBy: "ai" });
      }
      if (source === "device_monitoring" || source === "network_monitoring") {
        if (actor.kind !== "system") return no("forbidden_actor");
        if (source === "device_monitoring") { const d = text(payload); return /^dv_[0-9a-f]{32}$/.test(payload.deviceId || "") && !bad(d) ? open(source, payload.deviceId + "|" + clean(payload.metric, 64), { description: d, category: "Hardware/Endpoint", deviceId: payload.deviceId, openedBy: "monitoring" }) : no("bad_request"); }
        if (!CHECKS.includes(payload.check) || !STATES.includes(payload.state) || !LABEL.test(payload.target || "")) return no("bad_request");
        return open(source, payload.check + "|" + payload.target, { description: "Network monitoring (" + payload.state + "): " + payload.check + " on " + payload.target, category: "Network/Connectivity", openedBy: "monitoring" });
      }
      if (source === "api") {
        if (actor.kind !== "api" || actor.tenantId !== tenantId) return no("forbidden_actor");
        const key = ident(payload.idempotencyKey, 80); if (key.length < 8) return no("idempotency_key_required");
        const d = text(payload); if (bad(d)) return no("description_too_short");
        return open(source, key, { description: d, category: payload.category, openedBy: "api" });
      }
      /* email */
      if (actor.kind !== "system") return no("forbidden_actor");
      const mid = ident(payload.messageId, 200), from = ident(payload.from, 254).toLowerCase(); if (!mid || !from) return no("bad_request");
      if (payload.autoSubmitted && payload.autoSubmitted !== "no") return { ok: true, dropped: true, reason: "auto_submitted" }; // loop prevention: never answer machines
      const a = payload.auth || {}; if (!(a.dkim === "pass" && (a.spf === "pass" || a.dmarc === "pass"))) return quarantine("email", "sender_not_authenticated", mid);
      const person = await personByEmail(from); if (!person) return quarantine("email", "unknown_sender", mid);
      const d = clean((payload.subject ? payload.subject + ". " : "") + (payload.text || "")); if (bad(d)) return no("description_too_short");
      return open("email", mid, { description: d, category: payload.category, requester: { name: person.personId, email: from }, openedBy: "email:" + person.personId });
    },
    async quarantined() { return (await s.list("intake/quarantine/")).map((e) => e.value); },
  };
}
