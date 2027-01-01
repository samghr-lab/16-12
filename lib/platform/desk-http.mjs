/* HTTP surface of the internal desk (L1/L2). Pure handler ({method,path,headers,body(string),ip} -> {status,headers,body}), like device-http.mjs.
   Authentication is INJECTED: authorize(req) -> { ok, tenantId, actor } (actor one of l1l2.ACTORS). This module never invents an identity; the local dev server uses a bearer token on loopback only.
   Routes (all JSON): POST /api/desk/tickets | GET /api/desk/tickets | GET /api/desk/tickets/{id} | GET /api/desk/agents (staff) | GET /api/desk/tickets/{id}/attachments/{attachmentId}
     | POST /api/desk/tickets/{id}/{comment|update|reopen|merge|attach (desk-collab.mjs)|diagnose|remediate|outcome|confirm|reject|escalate|request-approval|decide|take|resolve|close}
   Every refusal is a fixed code; unknown routes 404; bodies are capped by the server adapter and re-parsed here. */
import { REPAIR_CARDS } from "./repair-cards.mjs";
import { teamviewerUrl } from "./desk-approval.mjs";
import { createCollab, staffRow, staffView, employeeRow, employeeView } from "./desk-collab.mjs";
const HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
const json = (status, body) => ({ status, headers: HEADERS, body: JSON.stringify(body) });
const ACTIONS = new Set(["diagnose", "remediate", "outcome", "confirm", "reject", "escalate", "request-approval", "decide", "take", "resolve", "close", "run", "remote-session", "approve", "comment", "update", "reopen", "merge", "attach", "lab-run"]);
const L2_ACTIONS = new Set(["request-approval", "decide", "take", "resolve", "close", "remote-session", "approve", "update", "merge", "lab-run"]);
/* only these fields of a request body ever reach the desk; the monitoring channels are the platform's own and cannot be claimed */
const RESERVED_CHANNELS = new Set(["monitoring alert", "security monitoring"]);
const rawFields = (b, own, openedBy) => ({ description: b.description, category: b.category, asset: b.asset, requester: b.requester, deviceId: b.deviceId, teamviewerClientId: b.teamviewerClientId,
  channel: typeof b.channel === "string" && !RESERVED_CHANNELS.has(b.channel.trim().toLowerCase()) ? b.channel : undefined, ...own, openedBy });
export function createDeskApi({ deskFor, authorize, bridge = null, approvals = null, lab = null, peopleOf = async () => [], now = () => Date.now(), audit = () => {}, trees = null, stepUp = null } = {}) {   // trees: injected, only for the read-only action routes   // peopleOf(tenantId) -> [{personId,name,role}] names shown to staff only   // approvals (desk-approval.mjs) enables POST .../{id}/approve   // stepUp(auth) -> true when the session confirmed MFA recently: given by the platform, it is required for every decision that lets something run   // bridge (run-bridge.mjs) enables POST .../{id}/run; without it that route answers 501 not_configured
  if (typeof deskFor !== "function" || typeof authorize !== "function") throw new Error("deskFor and authorize required");
  return async function handle(req = {}) {
    const { method = "GET", path = "", body = "" } = req, route = String(path).split("?")[0].replace(/\/+$/, "");
    const staffList = route === "/api/desk/agents";
    const blob = /^\/api\/desk\/tickets\/([1-9][0-9]{0,12})\/attachments\/(at_[0-9a-f]{16})$/.exec(route);
    const m = blob ? [route, blob[1]] : staffList ? [route] : /^\/api\/desk\/tickets(?:\/([1-9][0-9]{0,12})(?:\/([a-z-]+))?)?$/.exec(route); if (!m) return json(404, { error: "not_found" });
    let a; try { a = await authorize(req); } catch { a = { ok: false }; }
    if (!a || a.ok !== true || typeof a.tenantId !== "string") return json(401, { error: "unauthorized" });
    let desk; try { desk = deskFor(a.tenantId); } catch { return json(403, { error: "forbidden" }); }
    let b = {}; if (method === "POST") { try { b = body ? JSON.parse(body) : {}; } catch { return json(400, { error: "bad_request" }); } if (!b || typeof b !== "object" || Array.isArray(b)) return json(400, { error: "bad_request" }); }
    const id = m[1] ? Number(m[1]) : null, action = m[2] || null;
    const out = (r) => (r && r.ok ? json(200, { ok: true, ticketId: r.ticketId ?? id, state: r.state, level: r.level, ...(r.decision ? { decision: r.decision } : {}) }) : json(r && r.error === "not_found" ? 404 : 409, { ok: false, error: (r && r.error) || "refused", detail: (r && r.detail) || null }));
    /* an employee session sees and answers only its own tickets; another person's ticket looks the same as none */
    const self = a.actor === "employee" && typeof a.personId === "string" ? a.personId : null;
    const mine = (t) => !self || t.requester?.personId === self || t.openedBy === self;
    const staff = a.actor === "l2_engineer" || a.actor === "it_approver";
    const collab = createCollab({ desk, now, audit });
    const people = async () => (staff ? await peopleOf(a.tenantId) : []);
    const names = async () => new Map((await people()).map((p) => [p.personId, p.name]));
    const done = (r, status = 200) => { if (!r.ok) return json(r.status || 409, { ok: false, error: r.error }); const { status: _, ...rest } = r; return json(status, rest); };
    try {
      if (staffList) {
        if (method !== "GET") return json(405, { error: "method_not_allowed" });
        if (!staff) return json(403, { error: "forbidden" });
        return json(200, { agents: (await people()).filter((p) => ["technician", "lead"].includes(p.role)).map((p) => ({ personId: p.personId, name: p.name })), me: a.personId });
      }
      if (self && id) { const g = await desk.get(id); if (!g.ok || !mine(g.record)) return json(404, { error: "not_found" }); }
      if (!id && !action) {
        if (method === "GET") { const n = await names(), rows = (await desk.list()).filter(mine); return json(200, { tickets: rows.map((t) => (self ? employeeRow(t) : staffRow(t, n, now()))) }); }
        if (method === "POST") { const own = self ? { requester: { personId: self }, deviceId: undefined } : {}; // an employee cannot open a ticket in another name or on a device of their choice
          const r = b.ticket ? await desk.open({ ticket: b.ticket, deviceRef: b.deviceRef, deviceId: self ? undefined : b.deviceId, teamviewerClientId: b.teamviewerClientId }) : await desk.openRaw(rawFields(b, own, a.personId)); return r.ok ? json(201, { ok: true, ticketId: r.ticketId, state: r.state, level: r.level }) : json(422, { ok: false, error: r.error, detail: r.detail || null }); }
        return json(405, { error: "method_not_allowed" });
      }
      if (blob) { if (method !== "GET") return json(405, { error: "method_not_allowed" }); return done(await collab.attachment(id, blob[2])); }
      if (id && !action) { if (method !== "GET") return json(405, { error: "method_not_allowed" }); const g = await desk.get(id); if (!g.ok) return json(404, { error: "not_found" }); return json(200, self ? { record: employeeView(g.record, now()) } : { record: g.record, view: { ...staffView(g.record, await names(), now(), trees), ...(lab ? { lab: { canRun: a.actor === "it_approver", repairs: Object.keys(REPAIR_CARDS), runs: g.record.labRuns || [] } } : {}) } }); }
      if (method !== "POST" || !ACTIONS.has(action)) return json(method === "POST" ? 404 : 405, { error: method === "POST" ? "not_found" : "method_not_allowed" });
      if (self && !["confirm", "reject", "escalate", "comment", "reopen", "attach"].includes(action)) return json(403, { error: "forbidden" }); // diagnosis, remediation and outcomes are never the employee's to report
      const L2 = L2_ACTIONS.has(action);
      if (L2 && !["l2_engineer", "it_approver"].includes(a.actor)) return json(403, { error: "human_required" });
      const lacksStepUp = async () => !!stepUp && a.actor === "it_approver" && (await stepUp(a)) !== true;
      if (((action === "approve" || action === "decide") && b.approve === true || action === "lab-run") && (await lacksStepUp())) return json(403, { error: "mfa_required" });
      if (action === "run") {   // the safe /api/runs bridge: only the system line or a human of L2 may request it; the AI and the employee may not
        if (!["system", "l2_engineer", "it_approver"].includes(a.actor)) return json(403, { error: "forbidden" });
        if (!bridge) return json(501, { error: "not_configured" });
        const r = await bridge.requestRun({ tenantId: a.tenantId, ticketId: id, fixId: b.fixId, approvalId: typeof b.approvalId === "string" ? b.approvalId : null, requesterRef: a.personId });
        return r.ok ? json(202, { ok: true, runId: r.runId, category: r.category, duplicate: r.duplicate }) : json(r.reason === "not_found" ? 404 : r.reason === "forbidden" ? 403 : 409, { ok: false, error: r.reason });
      }
      if (action === "lab-run") {   // LAB ONLY (lab-repair.mjs): a lead starts a manual repair card on the test machine
        if (!lab) return json(404, { error: "not_found" });
        if (a.actor !== "it_approver" || typeof a.personId !== "string") return json(403, { error: "only_it_can_decide" });
        const r = await lab.request({ tenantId: a.tenantId, ticketId: id, repair: b.repair, consent: b.consent, personId: a.personId });
        return r.ok ? json(202, { ok: true, jobId: r.jobId }) : json(r.status, { ok: false, error: r.error });
      }
      if (action === "remote-session") {
        const r = await desk.recordRemoteSession(id, { actor: a.actor, personId: a.personId, sessionRef: b.sessionRef, purpose: b.purpose, startedAt: b.startedAt, endedAt: b.endedAt });
        if (!r.ok) return out(r);
        const g = await desk.get(id); return json(200, { ok: true, ticketId: id, connectUrl: teamviewerUrl(g.record.teamviewerClientId) });
      }
      if (action === "approve") {
        if (a.actor !== "it_approver" || typeof a.personId !== "string") return json(403, { error: "only_it_can_decide" });
        if (!approvals) return json(501, { error: "not_configured" });
        if (typeof b.approve !== "boolean") return json(400, { error: "bad_request" });
        const { ok, status, reason, ...r } = await approvals.decide({ tenantId: a.tenantId, ticketId: id, approverPersonId: a.personId, approve: b.approve });
        return ok ? json(200, { ok: true, ticketId: id, ...r }) : json(status, { ok: false, error: reason });
      }
      if (["comment", "reopen", "attach"].includes(action) && !staff && !self) return json(403, { error: "forbidden" });
      if (action === "comment") return done(await collab.comment(id, { actor: a.actor, personId: a.personId, text: b.text, visibility: b.visibility }), 201);
      if (action === "reopen") return done(await collab.reopen(id, { actor: a.actor, personId: a.personId, reason: b.reason }), 201);
      if (action === "attach") return done(await collab.attach(id, { actor: a.actor, data: b.data }), 201);
      if (action === "update") return done(await collab.update(id, { personId: a.personId, impact: b.impact, urgency: b.urgency, category: b.category, assigneeId: b.assigneeId, staffIds: new Set((await people()).filter((p) => ["technician", "lead"].includes(p.role)).map((p) => p.personId)) }));
      if (action === "merge") return done(await collab.merge(id, { actor: a.actor, personId: a.personId, into: b.into }));
      if (action === "diagnose") return out(await desk.diagnose(id, { triage: b.triage, diagnostics: b.diagnostics }));
      if (action === "remediate") return out(await desk.startRemediation(id));
      if (action === "outcome") return out(await desk.recordOutcome(id, { outcome: b.outcome, verification: b.verification }));
      if (action === "confirm") { if (a.actor !== "employee") return json(403, { error: "employee_confirmation_required" }); return out(await desk.confirmResolved(id, { confirmedByEmployee: b.confirmedByEmployee === true })); }
      if (action === "reject") { if (a.actor !== "employee") return json(403, { error: "employee_only" }); return out(await desk.rejectResolution(id)); }
      if (action === "escalate") return out(await desk.escalate(id, Array.isArray(b.reasons) ? b.reasons : ["needs_triage"], a.actor));
      if (action === "request-approval") return out(await desk.requestApproval(id, { actor: a.actor === "it_approver" ? "l2_engineer" : a.actor }));
      if (action === "decide") { if (a.actor !== "it_approver") return json(403, { error: "only_it_can_decide" }); return out(await desk.decideApproval(id, { approve: b.approve === true, approvedBy: a.personId, actor: a.actor, requesterId: b.requesterId })); }
      if (action === "take") return out(await desk.takeL2(id, { actor: a.actor }));
      if (action === "resolve") return out(await desk.resolveL2(id, { actor: a.actor }));
      /* a person closing by hand says why; it is recorded as manual, never as a verified repair */
      const reason = typeof b.reason === "string" ? b.reason.trim().slice(0, 500) : "";
      if (reason.length < 5) return json(400, { error: "reason_required" });
      return out(await desk.close(id, { actor: a.actor, closure: { kind: "manual", reason, by: a.personId || null } }));
    } catch { return json(500, { error: "internal_error" }); }
  };
}
