/* P7 Remote assistance sessions. [simulated T0: the transport is a stub that returns an opaque simulated ticket; no connection is ever opened].
   This module has NO command channel: a session record carries who, which device, why (cleaned text), scope, and time. It cannot carry or run a command, a script or a file.
   Rules: requested by a technician/lead; approved by a LEAD who is not the requester; scope "assist" (user's screen can be controlled) ALSO needs the device owner's consent; approval valid 15 min;
   session max 60 min, one active session per device and per technician; starts only if the device is enrolled and not revoked (injected check); ends or expires on its own; every transition is audited STRICTLY first (ids only, never the reason text). */
import { scopedStore } from "../store/tenant-store.mjs";
export const SCOPES = Object.freeze(["view", "assist"]);
const DEV = /^dv_[0-9a-f]{32}$/, PID = /^[A-Za-z0-9_-]{3,64}$/, MAX_MIN = 60, DEFAULT_MIN = 30, APPROVAL_MS = 15 * 60_000;
const clean = (t) => String(t == null ? "" : t).replace(/<[^>]*>/g, " ").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
export function createSimTransport() { let n = 0; return { kind: "simulated", async open({ sessionId }) { return { ticket: "sim-" + sessionId + "-" + (++n), simulated: true }; }, async close() { return true; } }; }
export function createRemoteSessions({ store, tenantId, auditStrict, transport, deviceOk = async () => true, ownerOf = async () => null, now = () => Date.now() } = {}) {
  for (const [k, v] of Object.entries({ store, auditStrict, transport })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), key = (id) => "rs/" + id, no = (error) => ({ ok: false, error });
  const strict = async (e) => { try { await auditStrict({ ts: now(), tenantId, ...e }); return true; } catch { return false; } };
  const isStaff = (a) => !!a && PID.test(a.personId || "") && ["technician", "lead"].includes(a.role);
  let seq = 0; const newId = () => "rs" + now().toString(36) + (seq++).toString(36);
  const load = async (id) => (typeof id === "string" && /^rs[a-z0-9]{3,30}$/.test(id) ? s.get(key(id)) : null);
  const save = (e, r) => (e ? s.putIfMatch(key(r.id), r, e.etag) : s.putIfNew(key(r.id), r));
  const view = (r) => ({ id: r.id, deviceId: r.deviceId, state: r.state, scope: r.scope, minutes: r.minutes, requestedBy: r.requestedBy, approvedBy: r.approvedBy || null, ownerConsent: r.ownerConsent === true, startedAt: r.startedAt || null, endsAt: r.endsAt || null, simulated: true });
  async function readyToApprove(r) { return !!r.approvedBy && (r.scope === "view" || r.ownerConsent === true); }
  return {
    async request({ actor, deviceId, reason, scope = "view", minutes = DEFAULT_MIN }) {
      if (!isStaff(actor)) return no("forbidden"); if (!DEV.test(deviceId || "") || !SCOPES.includes(scope)) return no("bad_request");
      const m = minutes; if (!Number.isInteger(m) || m < 5 || m > MAX_MIN) return no("bad_duration");
      const why = clean(reason); if (why.length < 5) return no("reason_required"); if (!(await deviceOk(deviceId))) return no("device_not_eligible");
      const id = newId(), r = { id, deviceId, scope, minutes: m, reason: why, requestedBy: actor.personId, state: "requested", createdAt: now() };
      if (!(await strict({ type: "remote_requested", sessionId: id, deviceId, scope, minutes: m, by: actor.personId }))) return no("unavailable");
      return (await save(null, r)) ? { ok: true, sessionId: id } : no("conflict");
    },
    async approve(sessionId, actor) {
      if (!actor || actor.role !== "lead" || !PID.test(actor.personId || "")) return no("forbidden"); const e = await load(sessionId); if (!e) return no("not_found"); const r = structuredClone(e.value);
      if (r.state !== "requested") return no("bad_state"); if (r.requestedBy === actor.personId) return no("self_approval");
      if (!(await strict({ type: "remote_approved", sessionId, by: actor.personId }))) return no("unavailable");
      r.approvedBy = actor.personId; r.approvedAt = now(); if (await readyToApprove(r)) r.state = "approved";
      return (await save(e, r)) ? { ok: true, state: r.state, needsOwnerConsent: r.state !== "approved" } : no("conflict");
    },
    /* the device owner (an employee, from the auth layer) consents; must be the registered owner of that device */
    async consent(sessionId, actor) {
      if (!actor || !PID.test(actor.personId || "")) return no("forbidden"); const e = await load(sessionId); if (!e) return no("not_found"); const r = structuredClone(e.value);
      if (r.state !== "requested") return no("bad_state"); if (r.scope !== "assist") return no("not_required");
      if ((await ownerOf(r.deviceId)) !== actor.personId) return no("not_owner");
      if (!(await strict({ type: "remote_owner_consent", sessionId, by: actor.personId }))) return no("unavailable");
      r.ownerConsent = true; if (await readyToApprove(r)) r.state = "approved";
      return (await save(e, r)) ? { ok: true, state: r.state } : no("conflict");
    },
    async deny(sessionId, actor) {
      if (!actor || !PID.test(actor.personId || "")) return no("forbidden"); const e = await load(sessionId); if (!e) return no("not_found"); const r = structuredClone(e.value);
      if (!["requested", "approved"].includes(r.state)) return no("bad_state");
      const owner = r.scope === "assist" && (await ownerOf(r.deviceId)) === (actor && actor.personId); if (!(actor && actor.role === "lead") && !owner && !(isStaff(actor) && r.requestedBy === actor.personId)) return no("forbidden");
      if (!(await strict({ type: "remote_denied", sessionId, by: actor.personId }))) return no("unavailable"); r.state = "denied";
      return (await save(e, r)) ? { ok: true } : no("conflict");
    },
    async start(sessionId, actor) {
      if (!isStaff(actor)) return no("forbidden"); const e = await load(sessionId); if (!e) return no("not_found"); const r = structuredClone(e.value);
      if (r.requestedBy !== actor.personId) return no("not_requester"); if (r.state !== "approved") return no("bad_state");
      if (now() - r.approvedAt > APPROVAL_MS) { if (await strict({ type: "remote_expired", sessionId })) { r.state = "expired"; await save(e, r); } return no("approval_expired"); }
      if (!(await deviceOk(r.deviceId))) return no("device_not_eligible");
      for (const x of await s.list("rs/")) if (x.value.state === "active" && x.value.id !== r.id && (x.value.deviceId === r.deviceId || x.value.requestedBy === actor.personId)) return no("already_active");
      if (!(await strict({ type: "remote_started", sessionId, deviceId: r.deviceId, by: actor.personId }))) return no("unavailable");
      const t = await transport.open({ sessionId, deviceId: r.deviceId, scope: r.scope }); r.state = "active"; r.startedAt = now(); r.endsAt = r.startedAt + r.minutes * 60_000;
      return (await save(e, r)) ? { ok: true, ticket: t.ticket, endsAt: r.endsAt, simulated: true } : no("conflict");
    },
    async end(sessionId, actor) {
      if (!isStaff(actor)) return no("forbidden"); const e = await load(sessionId); if (!e) return no("not_found"); const r = structuredClone(e.value);
      if (r.state !== "active") return no("bad_state"); if (r.requestedBy !== actor.personId && actor.role !== "lead") return no("forbidden");
      if (!(await strict({ type: "remote_ended", sessionId, by: actor.personId }))) return no("unavailable");
      await transport.close({ sessionId }); r.state = "ended"; r.endedAt = now(); return (await save(e, r)) ? { ok: true } : no("conflict");
    },
    /* run by the scheduler: ends overrun sessions, expires stale approvals. If audit is down it changes nothing and says so. */
    async sweep() {
      let ended = 0, expired = 0, blocked = 0;
      for (const e of await s.list("rs/")) { const r = structuredClone(e.value);
        const overrun = r.state === "active" && now() >= r.endsAt, stale = ["requested", "approved"].includes(r.state) && now() - (r.approvedAt || r.createdAt) > (r.approvedAt ? APPROVAL_MS : 24 * 3600_000);
        if (!overrun && !stale) continue;
        if (!(await strict({ type: overrun ? "remote_auto_ended" : "remote_expired", sessionId: r.id }))) { blocked++; continue; }
        if (overrun) { await transport.close({ sessionId: r.id }); r.state = "ended"; r.endedAt = now(); r.autoEnded = true; ended++; } else { r.state = "expired"; expired++; }
        await save(e, r); }
      return { ok: true, ended, expired, blocked };
    },
    async get(sessionId) { const e = await load(sessionId); return e ? { ok: true, session: view(e.value) } : no("not_found"); },
    async list() { return (await s.list("rs/")).map((e) => view(e.value)).sort((a, b) => a.id.localeCompare(b.id)); },
  };
}
