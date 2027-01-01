/* P7: HTTP surface for the operations blocks (Service Desk intake, fleet telemetry, recurring problems, quarantine, identity sync). Pure handler like desk-http.mjs: ({method,path,headers,body,ip}) -> {status,headers,body}.
   Authentication is INJECTED (authorize(req) -> {ok, tenantId, actor, personId}); this module never invents an identity, and the tenant ALWAYS comes from the session, never from the path or body.
   `opsFor(tenantId)` returns the per-company services {sd, telemetry, sync}; it is injected, so this file knows nothing about simulation or real sources: whoever composes it labels the data (every fleet row carries `source`).
   app.mjs mounts it only with VD_OPS=1 and refuses that in production: the data is simulated and must not be reachable on a real deployment without a deliberate, reviewed decision.
   Routes: POST /api/ops/intake (employee|technician|manager sources only; the source is bounded by the session role) | GET /api/ops/fleet | GET /api/ops/assets | GET /api/ops/recurring | GET /api/ops/quarantine
           GET /api/ops/tickets/{id}/status | POST /api/ops/sim/seed (lead; simulated demo fleet) | POST /api/ops/tick (lead) | POST /api/ops/identity/sync (lead; read-only proposals) | GET /api/ops/identity/last (lead)
           GET /api/ops/journey and POST /api/ops/journey/{fault,request,approve,reject,run,confirm,close} (staff; approve by a lead who did not request) | GET /api/ops/forecast | patches | security (staff) and discovery | autonomy | report (lead) | POST /api/ops/patch/{plan,dry-run,approve,apply,cancel} and /api/ops/remote/{request,approve,consent,deny,start,end}: the actor and role come from the session; each module enforces its own rules (lead approval, not the requester, owner consent). Security events and discovery observations have NO inbound route here. Monitoring + PSA: GET monitor (staff) and POST monitor/{profile,maintenance,maintenance-end,checks,events,discovery-tickets} (lead; checks and events are always marked synthetic) | POST psa/{time,entries,void} (staff) and psa/statement (lead) | GET scheduler (staff; this company's automatic sweep) | POST psa/contract {tenantId} (platform owner or delegate, step-up) and psa/delegate (platform owner, step-up). */
import { recurringReport } from "./sd-recurring.mjs";
import { clientKey } from "./ratelimit.mjs";
const HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
const json = (status, body) => ({ status, headers: HEADERS, body: JSON.stringify(body) });
const ROLE_OF = Object.freeze({ employee: "employee", l2_engineer: "technician", it_approver: "lead" });
const ALLOWED_SOURCES = Object.freeze({ employee: ["employee"], technician: ["employee", "technician"], lead: ["employee", "technician", "manager"] });
const STAFF = new Set(["l2_engineer", "it_approver"]);
/* fixed windows, held in the store. ip: before the session lookup; subject: per person; tick: per company (it is the expensive call) */
export const OPS_LIMITS = Object.freeze({ ip: Object.freeze({ max: 600, windowMs: 60_000 }), subject: Object.freeze({ max: 240, windowMs: 60_000 }), tick: Object.freeze({ max: 10, windowMs: 60_000 }) });
const tooMany = (l) => { const r = json(429, { error: "rate_limited" }); return { ...r, headers: { ...r.headers, "retry-after": String(Math.max(1, Math.ceil((l.retryAfterMs || 1000) / 1000))) } }; };
const bodyObject = (body) => { try { const b = body ? JSON.parse(body) : {}; return b && typeof b === "object" && !Array.isArray(b) ? b : null; } catch { return null; } };
export function createOpsApi({ authorize, opsFor, stepUp = null, contracts = null, companyExists = null, scheduler = null, limiter = null } = {}) {   // stepUp(auth): given by the platform, required for every approval
  if (typeof authorize !== "function" || typeof opsFor !== "function") throw new Error("authorize and opsFor required");
  const limit = async (scope, key) => { if (!limiter) return null; try { const l = await limiter.hit("ops-" + scope, key, OPS_LIMITS[scope]); return l.ok ? null : tooMany(l); } catch { return json(503, { error: "unavailable" }); } };
  return async function handle(req = {}) {
    const { method = "GET", path = "", body = "" } = req, route = String(path).split("?")[0].replace(/\/+$/, "");
    const m = /^\/api\/ops\/(intake|fleet|assets|recurring|quarantine|scheduler|tick|identity\/sync|identity\/last|sim\/seed|journey(?:\/(?:fault|request|approve|reject|run|confirm|close|mine))?|forecast|patches|security|discovery|autonomy|report|patch\/(?:plan|dry-run|approve|apply|cancel)|remote\/(?:request|approve|consent|deny|start|end)|monitor(?:\/(?:profile|maintenance|maintenance-end|checks|events|discovery-tickets))?|psa\/(?:delegate|contract|statement|time|entries|void)|tickets\/([1-9][0-9]{0,12})\/status)$/.exec(route); if (!m) return json(404, { error: "not_found" });
    const byAddress = await limit("ip", clientKey(req.ip, req.headers || {})); if (byAddress) return byAddress;
    let a; try { a = await authorize(req); } catch { a = { ok: false }; }
    if (!a || a.ok !== true || typeof a.tenantId !== "string" || !ROLE_OF[a.actor]) return json(401, { error: "unauthorized" });
    const what = m[1].startsWith("tickets/") ? "status" : m[1], role = ROLE_OF[a.actor], want = { intake: "POST", tick: "POST", "identity/sync": "POST", "sim/seed": "POST" }[what] || (/^(patch|remote|journey|monitor|psa)\//.test(what) && what !== "journey/mine" ? "POST" : "GET");
    if (method !== want) return json(405, { error: "method_not_allowed" });
    if (["fleet", "assets", "recurring", "quarantine", "status", "forecast", "patches", "security", "scheduler", "monitor", "psa/contract", "psa/time", "psa/entries", "psa/void"].includes(what) && !STAFF.has(a.actor)) return json(403, { error: "forbidden" });
    if (/^patch\//.test(what) || ["request", "approve", "start", "end"].includes(what.replace(/^remote\//, "")) && /^remote\//.test(what)) { if (!STAFF.has(a.actor)) return json(403, { error: "forbidden" }); }
    if (/\/approve$/.test(what) && stepUp && a.actor === "it_approver" && (await stepUp(a)) !== true) return json(403, { error: "mfa_required" });
    if (/^journey/.test(what) && !STAFF.has(a.actor) && !(a.actor === "employee" && ["journey/mine", "journey/confirm"].includes(what))) return json(403, { error: "forbidden" });
    if ((["discovery", "autonomy", "report", "psa/delegate", "psa/statement"].includes(what) || /^monitor\//.test(what)) && a.actor !== "it_approver") return json(403, { error: "forbidden" });
    if (["tick", "identity/sync", "identity/last", "sim/seed"].includes(what) && a.actor !== "it_approver") return json(403, { error: "forbidden" });
    const bySubject = await limit("subject", a.tenantId + ":" + a.personId); if (bySubject) return bySubject;
    if (what === "tick") { const byCompany = await limit("tick", a.tenantId); if (byCompany) return byCompany; }
    let ops; try { ops = opsFor(a.tenantId); } catch { ops = null; } if (!ops) return json(403, { error: "forbidden" });
    try {
      if (what === "monitor") { if (!ops.watch) return json(404, { error: "not_found" }); const inventory = [];
        const view = await ops.watch.view(); for (const [deviceId] of await ops.hardware.all(a.tenantId)) { const log = await ops.hardware.changes(a.tenantId, deviceId); if (log.length) inventory.push({ deviceId, log: log.slice(-5) }); }
        return json(200, { ...view, network: await ops.signals.networkState(), inventoryChanges: inventory, simulated: true }); }
      if (what === "psa/contract" || what === "psa/delegate") {   // contract hours are the provider's decision, never the client's
        const b = bodyObject(body); if (!b) return json(400, { error: "bad_request" });
        const via = contracts ? await contracts.may(a) : null;
        if (!via || (what === "psa/delegate" && via !== "owner")) { if (contracts) await contracts.denied(a, b.tenantId); return json(403, { error: "forbidden" }); }
        if (!stepUp || (await stepUp(a)) !== true) return json(403, { error: "mfa_required" });
        let r;
        if (what === "psa/delegate") { if (typeof b.grant !== "boolean") return json(400, { error: "bad_request" }); r = await contracts[b.grant ? "grant" : "revoke"]({ by: a, personId: b.personId }); }
        else {
          if (typeof b.tenantId !== "string" || !companyExists || !(await companyExists(b.tenantId))) return json(404, { error: "not_found" });
          r = await opsFor(b.tenantId).psa.setContract({ actor: { personId: a.personId, role: "contract_authority", via }, includedMinutes: b.includedMinutes });
        }
        return r.ok ? json(200, r) : json(r.error === "unavailable" ? 503 : r.error === "forbidden" ? 403 : 400, { ok: false, error: r.error });
      }
      if (/^(monitor|psa)\//.test(what)) {
        const b = bodyObject(body); if (!b) return json(400, { error: "bad_request" });
        const actor = { personId: a.personId, role }, run = {
          "monitor/profile": () => ops.watch.setProfile({ actor, deviceId: b.deviceId, role: b.role, criticalServices: b.criticalServices, watchOffline: b.watchOffline }),
          "monitor/maintenance": () => ops.watch.setMaintenance({ actor, deviceId: b.deviceId, minutes: b.minutes }), "monitor/maintenance-end": () => ops.watch.clearMaintenance({ actor, deviceId: b.deviceId }),
          /* these two have no real source yet: the source is forced to "synthetic" here, whatever the body says */
          "monitor/checks": () => ops.signals.reportChecks({ source: "synthetic", checks: b.checks }), "monitor/events": () => ops.signals.reportEvents({ source: "synthetic", deviceId: b.deviceId, events: b.events }),
          "monitor/discovery-tickets": async () => ops.signals.fromDiscovery(await ops.discovery.report()),
          "psa/statement": () => ops.psa.statement({ month: b.month }),
          "psa/time": () => ops.psa.logTime({ actor, ticketId: b.ticketId, minutes: b.minutes, kind: b.kind, billable: b.billable, date: b.date, requestId: b.requestId }),
          "psa/entries": () => ops.psa.entries(b.ticketId), "psa/void": () => ops.psa.voidEntry({ actor, entryId: b.entryId }),
        }[what];
        const r = await run(); if (r.ok) return json(200, r);
        return json(r.error === "unavailable" ? 503 : r.error === "forbidden" ? 403 : ["not_found", "unknown_device"].includes(r.error) ? 404 : ["bad_state", "conflict"].includes(r.error) ? 409 : 400, { ok: false, error: r.error });
      }
      if (what === "scheduler") return scheduler ? json(200, await scheduler.status(a.tenantId)) : json(404, { error: "not_found" });
      if (what === "forecast") { if (!ops.forecast) return json(404, { error: "not_found" }); const r = await ops.forecast.fleetRisks(a.tenantId); return r.ok ? json(200, r) : json(503, { error: "unavailable" }); }
      if (what === "patches") { if (!ops.patch) return json(404, { error: "not_found" }); return json(200, { compliance: await ops.patch.compliance(), jobs: (await ops.patch.list()).map((j) => ({ id: j.id, patchId: j.patchId, state: j.state, devices: j.items.length, kind: j.kind, requestedBy: j.requestedBy, results: j.items.map((i) => ({ deviceId: i.deviceId, result: i.result })) })), catalog: ops.catalog ? await ops.catalog() : [] }); }
      if (what === "security") { if (!ops.security) return json(404, { error: "not_found" }); return json(200, { open: (await ops.security.open()).map((f) => ({ rule: f.rule, subject: f.subject, severity: f.severity, ticketId: f.ticketId, source: f.source })) }); }
      if (what === "discovery") { if (!ops.discovery) return json(404, { error: "not_found" }); return json(200, await ops.discovery.report()); }
      if (what === "autonomy") { if (!ops.autonomy) return json(404, { error: "not_found" }); return json(200, { levels: await ops.autonomy() }); }
      if (what === "report") { if (!ops.reports) return json(404, { error: "not_found" }); return json(200, await ops.reports.build()); }
      if (/^(patch|remote)\//.test(what)) {
        const svc = what.startsWith("patch/") ? ops.patch : ops.remote; if (!svc) return json(404, { error: "not_found" });
        let b; try { b = body ? JSON.parse(body) : {}; } catch { return json(400, { error: "bad_request" }); } if (!b || typeof b !== "object" || Array.isArray(b)) return json(400, { error: "bad_request" });
        const actor = { personId: a.personId, role }, act = what.split("/")[1]; let r;
        if (what === "patch/plan") r = await svc.plan({ actor, patchId: b.patchId, deviceIds: b.deviceIds });
        else if (what === "patch/dry-run") r = await svc.dryRun(b.jobId, actor); else if (what === "patch/approve") r = await svc.approve(b.jobId, actor); else if (what === "patch/apply") r = await svc.apply(b.jobId, actor); else if (what === "patch/cancel") r = await svc.cancel(b.jobId, actor);
        else if (act === "request") r = await svc.request({ actor, deviceId: b.deviceId, reason: b.reason, scope: b.scope, minutes: b.minutes }); else if (act === "approve") r = await svc.approve(b.sessionId, actor); else if (act === "consent") r = await svc.consent(b.sessionId, actor);
        else if (act === "deny") r = await svc.deny(b.sessionId, actor); else if (act === "start") { r = await svc.start(b.sessionId, actor); if (r && r.ok) r = { ok: true, endsAt: r.endsAt, simulated: true }; } else r = await svc.end(b.sessionId, actor);
        if (r && r.ok) return json(200, r); const e = r && r.error; return json(e === "unavailable" ? 503 : ["forbidden", "self_approval", "not_owner", "not_requester"].includes(e) ? 403 : e === "not_found" ? 404 : ["bad_state", "conflict", "already_active", "approval_expired"].includes(e) ? 409 : 400, { ok: false, error: typeof e === "string" ? e : "bad_request" });
      }
      if (/^journey/.test(what)) {
        const j = ops.journey; if (!j) return json(404, { error: "not_found" });
        const actor = { personId: a.personId, role };
        if (what === "journey") { const r = await j.view({ actor, names: await ops.names() }); return json(r.ok ? 200 : 403, r); }
        if (what === "journey/mine") { const r = await j.mine({ actor }); return json(r.ok ? 200 : 403, r); }
        let b; try { b = body ? JSON.parse(body) : {}; } catch { return json(400, { error: "bad_request" }); } if (!b || typeof b !== "object" || Array.isArray(b)) return json(400, { error: "bad_request" });
        const act = what.split("/")[1], ticketId = b.ticketId;
        const r = act === "fault" ? await j.fault({ actor, deviceId: b.deviceId, repair: b.repair, stubborn: b.stubborn, employeeId: b.employeeId, variant: b.variant ?? undefined }) : act === "approve" || act === "reject" ? await j.decide({ actor, ticketId, approve: act === "approve" })
          : act === "confirm" ? await j.confirm({ actor, ticketId, works: b.works }) : await j[act]({ actor, ticketId, local: b.local });
        if (r.ok) return json(200, r);
        return json(r.error === "audit_unavailable" ? 503 : ["forbidden", "self_approval"].includes(r.error) ? 403 : r.error === "not_found" ? 404 : ["bad_request", "unknown_repair", "not_simulated_device", "not_employee"].includes(r.error) ? 400 : 409, { ok: false, error: r.error });
      }
      if (what === "sim/seed") { if (!ops.seeder) return json(404, { error: "not_found" }); const r = await ops.seeder.seed({ actor: { personId: a.personId, role } }); return json(r.ok ? 200 : r.error === "forbidden" ? 403 : 503, r); }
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
      if (what === "tick") { const m = ops.watch ? await ops.watch.sweep() : null, r = await ops.sd.tick(), ok = r.ok && (!m || m.ok); return json(ok ? 200 : 503, { ok, applied: r.sla.applied, assigned: r.assigned, unassigned: r.unassigned, failed: r.sla.failed + r.failed, ...(m ? { monitoring: { offline: m.offline, tickets: m.tickets, failed: m.failed } } : {}) }); }
      if (what === "identity/sync") { const r = await ops.sync.run(); return r.ok ? json(200, r) : json(r.error === "unavailable" ? 503 : 502, { ok: false, error: r.error }); }
      const last = await ops.sync.last(); return last ? json(200, last) : json(404, { error: "not_found" });
    } catch { return json(500, { error: "internal_error" }); }
  };
}
