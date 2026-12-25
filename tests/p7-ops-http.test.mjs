/* P7 ops HTTP surface. Evidence: [simulated] T0: the handler is called directly with an injected authorize and in-memory services; no socket, no real session, no browser. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createServiceDesk } from "../lib/platform/sd-service.mjs"; import { createTelemetryService } from "../lib/platform/mon-telemetry.mjs"; import { createSimDirectory } from "../lib/identity/directory-sim.mjs"; import { createIdentitySync } from "../lib/platform/id-sync.mjs"; import { createOpsApi } from "../lib/platform/ops-http.mjs";
const T = "acme-corp", D = "dv_" + "a".repeat(32), NOW = 1e12;
const mk = () => { const store = createMemoryStore(), audit = []; const roster = [{ personId: "tech-1", role: "technician", active: true, skills: ["Hardware/Endpoint"] }]; const auditStrict = async (e) => { audit.push(e); };
  const sd = createServiceDesk({ store, tenantId: T, roster: async () => roster, auditStrict, now: () => NOW }); const telemetry = createTelemetryService({ store, now: () => NOW }); const dir = createSimDirectory({ now: () => NOW }); dir.seed({ id: "u1", email: "a@x.tn" });
  const sync = createIdentitySync({ store, tenantId: T, directory: dir, persons: async () => [{ personId: "p1", email: "a@x.tn", active: true }], auditStrict, now: () => NOW });
  const sessions = { emp: { ok: true, tenantId: T, actor: "employee", personId: "emp-1" }, tech: { ok: true, tenantId: T, actor: "l2_engineer", personId: "tech-1" }, lead: { ok: true, tenantId: T, actor: "it_approver", personId: "lead-1" }, other: { ok: true, tenantId: "other-co", actor: "it_approver", personId: "x" } };
  const api = createOpsApi({ authorize: async (req) => sessions[req.headers && req.headers["x-test-session"]] || { ok: false }, opsFor: (t) => (t === T ? { sd, telemetry, sync } : null) });
  const call = async (as, method, path, body) => { const r = await api({ method, path, headers: { "x-test-session": as }, body: body === undefined ? "" : JSON.stringify(body) }); return { status: r.status, body: JSON.parse(r.body) }; };
  return { call, sd, telemetry, audit }; };
test("P7-H1 unauthenticated -> 401, unknown route -> 404, wrong method -> 405; the tenant comes from the session (a foreign company without services is 403)", async () => {
  const w = mk(); assert.equal((await w.call("nobody", "GET", "/api/ops/fleet")).status, 401); assert.equal((await w.call("lead", "GET", "/api/ops/nope")).status, 404); assert.equal((await w.call("lead", "GET", "/api/ops/intake")).status, 405); assert.equal((await w.call("lead", "POST", "/api/ops/fleet", {})).status, 405);
  assert.equal((await w.call("other", "GET", "/api/ops/fleet")).status, 403);
});
test("P7-H2 intake: the SOURCE is bounded by the session role; employees cannot file as technician or manager; the ticket is the caller's own", async () => {
  const w = mk(); const p = { description: "mon PC ne démarre plus" };
  const a = await w.call("emp", "POST", "/api/ops/intake", { payload: p }); assert.equal(a.status, 201); assert.equal(a.body.created, true);
  assert.equal((await w.call("emp", "POST", "/api/ops/intake", { source: "technician", payload: p })).status, 403); assert.equal((await w.call("emp", "POST", "/api/ops/intake", { source: "manager", payload: { ...p, onBehalfOf: "x" } })).status, 403);
  assert.equal((await w.call("tech", "POST", "/api/ops/intake", { source: "manager", payload: { ...p, onBehalfOf: "x" } })).status, 403); assert.equal((await w.call("lead", "POST", "/api/ops/intake", { source: "manager", payload: { ...p, onBehalfOf: "emp-7" } })).status, 201);
  assert.equal((await w.call("emp", "POST", "/api/ops/intake", { source: "email", payload: p })).status, 403); assert.equal((await w.call("lead", "POST", "/api/ops/intake", { source: "api", payload: p })).status, 403);
});
test("P7-H3 intake input: bad JSON / missing payload -> 400; short text -> 400 with a fixed code; audit down -> 503", async () => {
  const w = mk(); const raw = await createOpsApi({ authorize: async () => ({ ok: true, tenantId: T, actor: "employee", personId: "e" }), opsFor: () => ({ sd: w.sd }) })({ method: "POST", path: "/api/ops/intake", headers: {}, body: "{nope" }); assert.equal(raw.status, 400);
  assert.equal((await w.call("emp", "POST", "/api/ops/intake", {})).status, 400); const s = await w.call("emp", "POST", "/api/ops/intake", { payload: { description: "x" } }); assert.deepEqual([s.status, s.body.error], [400, "description_too_short"]);
  const down = createServiceDesk({ store: createMemoryStore(), tenantId: T, roster: async () => [], auditStrict: async () => { throw new Error("d"); }, now: () => NOW }); const api = createOpsApi({ authorize: async () => ({ ok: true, tenantId: T, actor: "employee", personId: "e" }), opsFor: () => ({ sd: down }) });
  const r = await api({ method: "POST", path: "/api/ops/intake", headers: {}, body: JSON.stringify({ payload: { description: "problème imprimante" } }) }); assert.equal(r.status, 503); assert.equal((await down.desk.list()).length, 0);
});
test("P7-H4 staff-only reads: employees get 403 on fleet / recurring / quarantine / status; staff see them; fleet rows always carry the source label", async () => {
  const w = mk(); await w.telemetry.ingest({ tenantId: T, deviceId: D, source: "synthetic", facts: { cpu_pct: 99 } });
  for (const p of ["/api/ops/fleet", "/api/ops/recurring", "/api/ops/quarantine", "/api/ops/tickets/1/status"]) assert.equal((await w.call("emp", "GET", p)).status, 403, p);
  const f = await w.call("tech", "GET", "/api/ops/fleet"); assert.equal(f.status, 200); assert.equal(f.body.devices[0].source, "synthetic"); assert.deepEqual([f.body.synthetic, f.body.real], [1, 0]);
  assert.equal((await w.call("tech", "GET", "/api/ops/recurring")).body.ok, true); assert.deepEqual((await w.call("tech", "GET", "/api/ops/quarantine")).body.items, []);
});
test("P7-H5 ticket status is staff-only and unknown ids are 404; tick and identity are LEAD only (technician 403)", async () => {
  const w = mk(); const t = (await w.call("emp", "POST", "/api/ops/intake", { payload: { description: "souris cassée ici" } })).body.ticketId;
  assert.equal((await w.call("tech", "GET", "/api/ops/tickets/" + t + "/status")).body.state, "NEW"); assert.equal((await w.call("tech", "GET", "/api/ops/tickets/999/status")).status, 404);
  for (const [m, p] of [["POST", "/api/ops/tick"], ["POST", "/api/ops/identity/sync"], ["GET", "/api/ops/identity/last"]]) { assert.equal((await w.call("tech", m, p, {})).status, 403, p); assert.equal((await w.call("emp", m, p, {})).status, 403, p); }
  assert.equal((await w.call("lead", "POST", "/api/ops/tick", {})).status, 200);
});
test("P7-H6 identity sync via HTTP is read-only proposals marked simulated; last is 404 before the first run", async () => {
  const w = mk(); assert.equal((await w.call("lead", "GET", "/api/ops/identity/last")).status, 404); const r = await w.call("lead", "POST", "/api/ops/identity/sync", {}); assert.equal(r.status, 200); assert.equal(r.body.kind, "simulated"); assert.deepEqual(r.body.proposals, []);
  assert.equal((await w.call("lead", "GET", "/api/ops/identity/last")).status, 200);
});
test("P7-H7 internal failures never leak: a throwing service gives 500 internal_error with no message", async () => {
  const api = createOpsApi({ authorize: async () => ({ ok: true, tenantId: T, actor: "it_approver", personId: "l" }), opsFor: () => ({ sd: { desk: { list: async () => { throw new Error("secret path /etc/x"); } } } }) });
  const r = await api({ method: "GET", path: "/api/ops/recurring", headers: {} }); assert.equal(r.status, 500); assert.deepEqual(JSON.parse(r.body), { error: "internal_error" });
});
test("P7-H8 assets: staff only; employee 403; the inventory result is returned as is (self-reported note included); a missing inventory service is a 500 not a leak", async () => {
  const inv = { list: async (t) => ({ ok: true, note: "enrolled devices only; hostname, osBuild and keyStorage are self-reported by the device", summary: { total: 0 }, devices: [], t }) };
  const api = createOpsApi({ authorize: async (r) => ({ ok: true, tenantId: T, actor: r.headers["x-a"], personId: "p" }), opsFor: () => ({ inventory: inv }) });
  const get = async (a) => { const r = await api({ method: "GET", path: "/api/ops/assets", headers: { "x-a": a } }); return { status: r.status, body: JSON.parse(r.body) }; };
  assert.equal((await get("employee")).status, 403); const ok = await get("l2_engineer"); assert.equal(ok.status, 200); assert.equal(ok.body.t, T); assert.match(ok.body.note, /self-reported/);
  const bad = createOpsApi({ authorize: async () => ({ ok: true, tenantId: T, actor: "it_approver", personId: "p" }), opsFor: () => ({}) }); assert.equal((await bad({ method: "GET", path: "/api/ops/assets", headers: {} })).status, 500);
});
