/* P7: HTTP surface for the operations blocks (Service Desk intake, fleet telemetry, recurring problems, quarantine, identity sync). Pure handler like desk-http.mjs: ({method,path,headers,body,ip}) -> {status,headers,body}.
   Authentication is INJECTED (authorize(req) -> {ok, tenantId, actor, personId}); this module never invents an identity, and the tenant ALWAYS comes from the session, never from the path or body.
   `opsFor(tenantId)` returns the per-company services {sd, telemetry, sync}; it is injected, so this file knows nothing about simulation or real sources: whoever composes it labels the data (every fleet row carries `source`).
   NOT wired into app.mjs on purpose: the only data available today is simulated, and a simulated feed must not be reachable in a production composition without a deliberate, reviewed decision.
   Routes: POST /api/ops/intake (employee|technician|manager sources only; the source is bounded by the session role) | GET /api/ops/fleet | GET /api/ops/assets | GET /api/ops/recurring | GET /api/ops/quarantine
           GET /api/ops/tickets/{id}/status | POST /api/ops/tick (lead) | POST /api/ops/identity/sync (lead; read-only proposals) | GET /api/ops/identity/last (lead) */
import { recurringReport } from "./sd-recurring.mjs";
const HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
const json = (status, body) => ({ status, headers: HEADERS, body: JSON.stringify(body) });
const ROLE_OF = Object.freeze({ employee: "employee", l2_engineer: "technician", it_approver: "lead" });
const ALLOWED_SOURCES = Object.freeze({ employee: ["employee"], technician: ["employee", "technician"], lead: ["employee", "technician", "manager"] });
const STAFF = new Set(["l2_engineer", "it_approver"]);
export function createOpsApi({ authorize, opsFor } = {}) {
  if (typeof authorize !== "function" || typeof opsFor !== "function") throw new Error("authorize and opsFor required");
  return async function handle(req = {}) {
    const { method = "GET", path = "", body = "" } = req, route = String(path).split("?")[0].replace(/\/+$/, "");
    const m = /^\/api\/ops\/(intake|fleet|assets|recurring|quarantine|tick|identity\/sync|identity\/last|tickets\/([1-9][0-9]{0,12})\/status)$/.exec(route); if (!m) return json(404, { error: "not_found" });
    let a; try { a = await authorize(req); } catch { a = { ok: false }; }
    if (!a || a.ok !== true || typeof a.tenantId !== "string" || !ROLE_OF[a.actor]) return json(401, { error: "unauthorized" });
    const what = m[1].startsWith("tickets/") ? "status" : m[1], role = ROLE_OF[a.actor], want = { intake: "POST", tick: "POST", "identity/sync": "POST" }[what] || "GET";
    if (method !== want) return json(405, { error: "method_not_allowed" });
    if (["fleet", "assets", "recurring", "quarantine", "status"].includes(what) && !STAFF.has(a.actor)) return json(403, { error: "forbidden" });
    if (["tick", "identity/sync", "identity/last"].includes(what) && a.actor !== "it_approver") return json(403, { error: "forbidden" });
    let ops; try { ops = opsFor(a.tenantId); } catch { ops = null; } if (!ops) return json(403, { error: "forbidden" });
    try {
      if (what === "intake") {
        let b; try { b = body ? JSON.parse(body) : null; } catch { return json(400, { error: "bad_request" }); } if (!b || typeof b !== "object" || Array.isArray(b) || !b.payload || typeof b.payload !== "object") return json(400, { error: "bad_request" });
        const source = b.source ?? "employee"; if (!ALLOWED_SOURCES[role].includes(source)) return json(403, { error: "forbidden_source" });
        const r = await ops.sd.submit({ source, actor: { kind: "person", role, personId: a.personId }, payload: b.payload });
        return r.ok ? json(r.created === false ? 200 : 201, { ok: true, ticketId: r.ticketId, created: r.created !== false, duplicate: !!r.duplicate }) : json(r.error === "unavailable" ? 503 : r.error === "forbidden_actor" ? 403 : 400, { ok: false, error: r.error });
      }
      if (what === "fleet") { const f = await ops.telemetry.fleet(a.tenantId); return f.ok ? json(200, { devices: f.devices.map((d) => ({ deviceId: d.deviceId, source: d.source, severity: d.severity, stale: d.stale, ageMinutes: d.ageMinutes, alerts: d.alerts })), synthetic: f.synthetic, real: f.real }) : json(503, { error: "unavailable" }); }
      if (what === "assets") { const r = await ops.inventory.list(a.tenantId); return r.ok ? json(200, r) : json(r.error === "bad_tenant" ? 403 : 503, { error: r.error === "bad_tenant" ? "forbidden" : "unavailable" }); }
      if (what === "recurring") { const recs = await ops.sd.desk.list(); const r = recurringReport(recs, { now: Date.now() }); return r.ok ? json(200, r) : json(500, { error: "internal_error" }); }
      if (what === "quarantine") return json(200, { items: (await ops.sd.intake.quarantined()).map((q) => ({ id: q.id, source: q.source, reason: q.reason, at: q.at })) });
      if (what === "status") { const s = await ops.sd.status(Number(m[2])); return s ? json(200, s) : json(404, { error: "not_found" }); }
      if (what === "tick") { const r = await ops.sd.tick(); return json(r.ok ? 200 : 503, { ok: r.ok, applied: r.sla.applied, assigned: r.assigned, unassigned: r.unassigned, failed: r.sla.failed + r.failed }); }
      if (what === "identity/sync") { const r = await ops.sync.run(); return r.ok ? json(200, r) : json(r.error === "unavailable" ? 503 : 502, { ok: false, error: r.error }); }
      const last = await ops.sync.last(); return last ? json(200, last) : json(404, { error: "not_found" });
    } catch { return json(500, { error: "internal_error" }); }
  };
}
