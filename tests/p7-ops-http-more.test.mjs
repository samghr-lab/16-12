/* P7 ops HTTP: forecast, patches, security, discovery, autonomy, report, patch + remote actions. Evidence: [simulated] T0, handler called directly, injected sessions, memory store; no socket, no real session. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createNativeDesk } from "../lib/platform/native-desk.mjs"; import { createOpsApi } from "../lib/platform/ops-http.mjs";
import { createForecast } from "../lib/platform/mon-forecast.mjs"; import { createPatchManager, createSimExecutor } from "../lib/platform/pm-patch.mjs"; import { createRemoteSessions, createSimTransport } from "../lib/platform/rs-session.mjs";
import { createSecurityMonitor } from "../lib/platform/sec-monitor.mjs"; import { createDiscovery } from "../lib/platform/infra-discovery.mjs"; import { maturityTable } from "../lib/platform/autonomy-levels.mjs"; import { createReports } from "../lib/platform/reports.mjs"; import { WAVE1_CARDS } from "../lib/business/wave1-cards.mjs";
const T = "acme-corp", D = "dv_" + "a".repeat(32), NOW = 1e12;
const mk = ({ partial = false } = {}) => { const store = createMemoryStore(), audit = [], auditStrict = async (e) => { audit.push(e); }; const desk = createNativeDesk({ store, tenantId: T, now: () => NOW, policy: undefined, classify: () => ({ allowed: false }) });
  const patch = createPatchManager({ store, tenantId: T, auditStrict, executor: createSimExecutor({ pending: { [D]: ["KB5000001"] } }), catalog: async () => [{ patchId: "KB5000001", severity: "critical" }], now: () => NOW });
  const remote = createRemoteSessions({ store, tenantId: T, auditStrict, transport: createSimTransport(), ownerOf: async () => "emp-1", now: () => NOW });
  const security = createSecurityMonitor({ store, tenantId: T, desk, auditStrict, now: () => NOW }), discovery = createDiscovery({ store, tenantId: T, managedHosts: async () => ["pc-01"], auditStrict, now: () => NOW }), forecast = createForecast({ store, now: () => NOW });
  const reports = createReports({ tenantId: T, now: () => NOW, sources: { tickets: async () => desk.list(), security: async () => security.open(), patches: async () => patch.compliance() } });
  const ops = partial ? {} : { forecast, patch, remote, security, discovery, autonomy: async () => maturityTable(WAVE1_CARDS, {}), reports };
  const sessions = { emp: { ok: true, tenantId: T, actor: "employee", personId: "emp-1" }, tech: { ok: true, tenantId: T, actor: "l2_engineer", personId: "tech-1" }, lead: { ok: true, tenantId: T, actor: "it_approver", personId: "lead-1" }, other: { ok: true, tenantId: "other-corp", actor: "it_approver", personId: "lead-9" } };
  const api = createOpsApi({ authorize: async (r) => sessions[r.headers["x-test-session"]] || { ok: false }, opsFor: (t) => (t === T ? ops : null) });
  const call = async (as, method, path, body) => { const r = await api({ method, path, headers: { "x-test-session": as }, body: body === undefined ? "" : JSON.stringify(body) }); return { status: r.status, body: JSON.parse(r.body) }; }; return { call, security, discovery, patch, audit }; };
test("P7-O1 read routes: staff see forecast/patches/security; only the lead sees discovery/autonomy/report; employees see none; unknown tenants 403", async () => {
  const w = mk(); for (const r of ["forecast", "patches", "security"]) { assert.equal((await w.call("tech", "GET", "/api/ops/" + r)).status, 200, r); assert.equal((await w.call("emp", "GET", "/api/ops/" + r)).status, 403, r); }
  for (const r of ["discovery", "autonomy", "report"]) { assert.equal((await w.call("lead", "GET", "/api/ops/" + r)).status, 200, r); assert.equal((await w.call("tech", "GET", "/api/ops/" + r)).status, 403, r); assert.equal((await w.call("emp", "GET", "/api/ops/" + r)).status, 403, r); }
  assert.equal((await w.call("other", "GET", "/api/ops/report")).status, 403); assert.equal((await w.call("nobody", "GET", "/api/ops/report")).status, 401);
});
test("P7-O2 services not composed -> 404, never a fake empty success", async () => { const w = mk({ partial: true }); for (const r of ["forecast", "patches", "security", "discovery", "autonomy", "report"]) assert.equal((await w.call("lead", "GET", "/api/ops/" + r)).status, 404, r); assert.equal((await w.call("tech", "POST", "/api/ops/patch/plan", {})).status, 404); });
test("P7-O3 patch lifecycle over HTTP: tech plans and dry-runs, the LEAD approves, tech applies; the technician cannot approve and an employee cannot even plan", async () => {
  const w = mk(); const p = await w.call("tech", "POST", "/api/ops/patch/plan", { patchId: "KB5000001", deviceIds: [D] }); assert.equal(p.status, 200); const jobId = p.body.jobId;
  assert.equal((await w.call("emp", "POST", "/api/ops/patch/plan", { patchId: "KB5000001", deviceIds: [D] })).status, 403); assert.equal((await w.call("tech", "POST", "/api/ops/patch/apply", { jobId })).status, 409, "not approved yet");
  assert.equal((await w.call("tech", "POST", "/api/ops/patch/dry-run", { jobId })).body.state, "dry_run_ok"); assert.equal((await w.call("tech", "POST", "/api/ops/patch/approve", { jobId })).status, 403); assert.equal((await w.call("lead", "POST", "/api/ops/patch/approve", { jobId })).status, 200);
  const ap = await w.call("tech", "POST", "/api/ops/patch/apply", { jobId }); assert.deepEqual([ap.status, ap.body.state], [200, "applied"]); assert.equal((await w.call("tech", "POST", "/api/ops/patch/apply", { jobId })).status, 409);
  const list = (await w.call("tech", "GET", "/api/ops/patches")).body; assert.equal(list.jobs[0].kind, "simulated"); assert.equal(list.jobs[0].state, "applied");
});
test("P7-O4 patch input errors map to fixed codes; method and body are checked", async () => {
  const w = mk(); assert.equal((await w.call("tech", "GET", "/api/ops/patch/plan")).status, 405); assert.equal((await w.call("tech", "POST", "/api/ops/patch/plan", { patchId: "rm -rf", deviceIds: [D] })).status, 400); assert.equal((await w.call("tech", "POST", "/api/ops/patch/dry-run", { jobId: "pjnope" })).status, 404);
  const raw = createOpsApi({ authorize: async () => ({ ok: true, tenantId: T, actor: "l2_engineer", personId: "t-1" }), opsFor: () => ({ patch: {} }) }); assert.equal((await raw({ method: "POST", path: "/api/ops/patch/plan", headers: {}, body: "{bad" })).status, 400); assert.equal((await w.call("tech", "POST", "/api/ops/patch/plan", [1])).status, 400);
});
test("P7-O5 remote session over HTTP: tech requests, lead approves, owner (employee) consents for assist, tech starts and the response has a simulated end time but no ticket/secret", async () => {
  const w = mk(); const r = await w.call("tech", "POST", "/api/ops/remote/request", { deviceId: D, reason: "vpn client keeps failing", scope: "assist", minutes: 20 }); assert.equal(r.status, 200); const sessionId = r.body.sessionId;
  assert.equal((await w.call("emp", "POST", "/api/ops/remote/request", { deviceId: D, reason: "let me in please" })).status, 403); assert.equal((await w.call("tech", "POST", "/api/ops/remote/approve", { sessionId })).status, 403);
  assert.equal((await w.call("lead", "POST", "/api/ops/remote/approve", { sessionId })).body.needsOwnerConsent, true); assert.equal((await w.call("tech", "POST", "/api/ops/remote/start", { sessionId })).status, 409);
  assert.equal((await w.call("emp", "POST", "/api/ops/remote/consent", { sessionId })).status, 200); const s = await w.call("tech", "POST", "/api/ops/remote/start", { sessionId }); assert.equal(s.status, 200); assert.deepEqual(Object.keys(s.body).sort(), ["endsAt", "ok", "simulated"]);
  assert.equal((await w.call("tech", "POST", "/api/ops/remote/end", { sessionId })).status, 200);
});
test("P7-O6 a stranger employee cannot consent for someone else's device; consent is not required for view scope", async () => {
  const w = mk(); const a = await w.call("tech", "POST", "/api/ops/remote/request", { deviceId: D, reason: "check printer queue now", scope: "assist" }); const stranger = createOpsApi({ authorize: async () => ({ ok: true, tenantId: T, actor: "employee", personId: "emp-9" }), opsFor: () => ({ remote: { consent: async () => ({ ok: false, error: "not_owner" }) } }) });
  assert.equal((await stranger({ method: "POST", path: "/api/ops/remote/consent", headers: {}, body: JSON.stringify({ sessionId: a.body.sessionId }) })).status, 403);
  const v = await w.call("tech", "POST", "/api/ops/remote/request", { deviceId: D, reason: "look at event viewer", scope: "view" }); assert.equal((await w.call("emp", "POST", "/api/ops/remote/consent", { sessionId: v.body.sessionId })).status, 400);
});
test("P7-O7 there is NO inbound route for security events or discovery observations (nothing outside can feed them), and the report names simulated sections", async () => {
  const w = mk(); for (const p of ["/api/ops/security/ingest", "/api/ops/security/events", "/api/ops/discovery/record"]) assert.equal((await w.call("lead", "POST", p, { events: [] })).status, 404, p); assert.equal((await w.call("lead", "POST", "/api/ops/security", {})).status, 405); assert.equal((await w.call("lead", "POST", "/api/ops/report", {})).status, 405);
  await w.security.ingest({ source: "synthetic", events: [{ type: "audit_chain_break" }] }); const r = (await w.call("lead", "GET", "/api/ops/report")).body; assert.ok(r.simulatedSections.includes("security")); assert.equal(r.sections.security.open, 1); assert.equal((await w.call("lead", "GET", "/api/ops/autonomy")).body.levels.length, 16);
});
