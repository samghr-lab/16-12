/* P7 Graph read-only client + AD connector gateway + separation (S8, S9). Evidence: [simulated] T0, fake fetch, no network, no Microsoft, no AD. */
import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs"; import crypto from "node:crypto";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createGraphClient, REQUIRED_SCOPES } from "../lib/platform/id-graph-client.mjs";
import { createConnectorGateway, createSimConnector, canonical, cleanUser, MAX_USERS } from "../lib/platform/id-ad-connector.mjs"; import { createSimDirectory } from "../lib/identity/directory-sim.mjs"; import { createIdentitySync, detectAnomalies } from "../lib/platform/id-sync.mjs";
const T = "acme-corp", DAY = 86_400_000, BASE = "https://graph.microsoft.com";
const res = (status, body, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k] ?? null }, json: async () => { if (body === "BAD") throw new Error("x"); return body; } });
const mk = (handler, o = {}) => { const calls = []; const c = createGraphClient({ fetchImpl: async (u, init) => { calls.push({ u, init }); return handler(u, init, calls.length); }, getToken: async () => "TOKEN-123", sleep: async () => {}, ...o }); return { c, calls }; };
test("P7-G1 S8: required scopes are all read-only and minimal; the client can only GET", async () => {
  assert.deepEqual([...REQUIRED_SCOPES].sort(), ["AuditLog.Read.All", "Group.Read.All", "User.Read.All"]); for (const s of REQUIRED_SCOPES) assert.ok(/\.Read\./.test(s) && !/Write|ReadWrite|Manage|Delete|\.All\.All/.test(s), s);
  const { c, calls } = mk(() => res(200, { value: [{ id: "u1", mail: "a@x.com", accountEnabled: true, signInActivity: { lastSignInDateTime: "2026-12-01T00:00:00Z" } }] })); await c.listUsers(); await c.listGroups().catch(() => {});
  assert.ok(calls.length >= 2); assert.ok(calls.every((x) => x.init.method === "GET" && !("body" in x.init))); assert.deepEqual(Object.keys(c).sort(), ["getUser", "kind", "listGroups", "listUsers", "scopes"]);
});
test("P7-G2 paging follows nextLink only on the same Graph host; a foreign or non-allowed link is refused before any request", async () => {
  const { c, calls } = mk((u) => (u.includes("page2") ? res(200, { value: [{ id: "u2", mail: "b@x.com" }] }) : res(200, { value: [{ id: "u1", mail: "a@x.com" }], "@odata.nextLink": BASE + "/v1.0/users?$select=id&page2=1" })));
  assert.equal((await c.listUsers()).length, 2); assert.equal(calls.length, 2);
  const e = mk(() => res(200, { value: [], "@odata.nextLink": "https://evil.example/v1.0/users" })); await assert.rejects(() => e.c.listUsers(), { code: "bad_next_link" }); assert.equal(e.calls.length, 1, "the foreign link was never requested");
  const p = mk(() => res(200, { value: [], "@odata.nextLink": BASE + "/v1.0/me/messages" })); await assert.rejects(() => p.c.listUsers(), { code: "path_not_allowed" });
});
test("P7-G3 throttling: 429 honours Retry-After with a bound and gives up after maxRetries; token is sent but never returned or leaked in errors", async () => {
  const waits = []; let n = 0; const { c } = mk(() => (++n < 3 ? res(429, {}, { "Retry-After": "5" }) : res(200, { value: [] })), { sleep: async (ms) => waits.push(ms) }); assert.deepEqual(await c.listUsers(), []); assert.deepEqual(waits, [5000, 5000]);
  const big = mk(() => res(429, {}, { "Retry-After": "9999" }), { sleep: async (ms) => waits.push(ms), maxRetries: 2 }); await assert.rejects(() => big.c.listUsers(), { code: "throttled" }); assert.ok(waits.every((w) => w <= 60_000));
  const bad = mk(() => res(401, {})); await assert.rejects(() => bad.c.listUsers(), (e) => e.code === "unauthorized" && !String(e.message + e.stack).includes("TOKEN-123"));
});
test("P7-G4 free tenant: Graph refuses signInActivity -> users come back with signInKnown:false and no last sign-in (unknown, not 'never')", async () => {
  const { c, calls } = mk((u) => (u.includes("signInActivity") ? res(403, {}) : res(200, { value: [{ id: "u1", mail: "a@x.com", accountEnabled: true, createdDateTime: "2026-01-01T00:00:00Z" }] })));
  const u = (await c.listUsers())[0]; assert.equal(u.signInKnown, false); assert.equal(u.lastSignInAt, null); assert.equal(calls.length, 2);
  const f = detectAnomalies([u], { now: Date.parse("2026-12-19T00:00:00Z") }); assert.ok(!f.some((x) => x.rule === "never_signed_in" || x.rule === "dormant"), "no false 'never signed in' when the data is unavailable");
  const known = detectAnomalies([{ ...u, signInKnown: true }], { now: Date.parse("2026-12-19T00:00:00Z") }); assert.ok(known.some((x) => x.rule === "never_signed_in"), "same user WITH known data is still flagged");
});
test("P7-G5 errors are coded, bad shapes and runaway paging are bounded, and a failing source reaches id-sync as source_<code>", async () => {
  for (const [st, code] of [[403, "forbidden"], [404, "not_found"], [500, "http_500"]]) { const m = mk(() => res(st, {})); await assert.rejects(() => m.c.getUser("11111111-2222"), { code }); }
  await assert.rejects(() => mk(() => res(200, "BAD")).c.getUser("11111111-2222"), { code: "bad_json" }); await assert.rejects(() => mk(() => res(200, { nope: 1 })).c.listGroups(), { code: "bad_shape" });
  await assert.rejects(() => mk(() => { throw new Error("socket"); }).c.listUsers(), { code: "network" }); const loop = mk(() => res(200, { value: [], "@odata.nextLink": BASE + "/v1.0/users?$select=id" }), { maxPages: 5 }); await assert.rejects(() => loop.c.listUsers(), { code: "too_many_pages" });
  const store = createMemoryStore(); const bad = mk(() => res(500, {})); const sync = createIdentitySync({ store, tenantId: T, directory: bad.c, persons: async () => [], auditStrict: async () => {} }); assert.equal((await sync.run()).error, "source_http_500");
});
const ec = () => crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }), pem = (k) => k.export({ type: "spki", format: "pem" }), priv = (k) => k.export({ type: "pkcs8", format: "pem" });
const mkAD = (o = {}) => { const store = createMemoryStore(), audit = []; let down = false, t = 1e12; const { publicKey, privateKey } = ec(); const dir = createSimDirectory({ now: () => t }); dir.seed({ id: "u1", email: "a@acme.com", roles: ["Domain Admins"], synced: true, mfa: false, lastSignInAt: t - 200 * DAY }); dir.seed({ id: "u2", email: "b@acme.com" });
  const gw = createConnectorGateway({ store, tenantId: T, trustedKeys: { "conn-1": pem(publicKey) }, auditStrict: async (e) => { if (down) throw new Error("d"); audit.push(e); }, now: () => t, ...o }); const conn = createSimConnector({ directory: dir, privateKeyPem: priv(privateKey), connectorId: "conn-1", now: () => t });
  return { gw, conn, dir, audit, store, setDown: (v) => { down = v; }, adv: (ms) => { t += ms; }, priv: priv(privateKey) }; };
test("P7-A1 signed snapshot is accepted and feeds id-sync; the sync sees the anomalies of the simulated AD", async () => {
  const w = mkAD(); assert.equal((await w.gw.ingest(await w.conn.snapshot())).users, 2); const sync = createIdentitySync({ store: w.store, tenantId: T, directory: w.gw, persons: async () => [], auditStrict: async () => {}, now: () => 1e12 }); const r = await sync.run();
  assert.equal(r.ok, true); assert.ok(r.findings.some((f) => f.rule === "privileged_without_mfa")); assert.ok(r.findings.some((f) => f.rule === "dormant")); assert.deepEqual(w.audit.map((a) => a.type), ["ad_snapshot_received"]); assert.equal((await w.gw.status("conn-1")).simulated, true);
});
test("P7-A2 trust: bad signature, tampered body, unknown connector and a key swap are all refused", async () => {
  const w = mkAD(); const b = await w.conn.snapshot(); assert.equal((await w.gw.ingest({ ...b, users: [...b.users, { id: "evil" }] })).error, "bad_signature"); assert.equal((await w.gw.ingest({ ...b, sig: Buffer.from("x".repeat(64)).toString("base64") })).error, "bad_signature");
  assert.equal((await w.gw.ingest({ ...b, connectorId: "conn-2" })).error, "unknown_connector"); const other = ec(); const forged = { ...b, sig: crypto.sign("sha256", Buffer.from(canonical({ connectorId: b.connectorId, seq: b.seq, issuedAt: b.issuedAt, users: b.users })), { key: priv(other.privateKey), dsaEncoding: "ieee-p1363" }).toString("base64") };
  assert.equal((await w.gw.ingest(forged)).error, "bad_signature"); assert.equal((await w.gw.status("conn-1")).error, "no_snapshot", "nothing was stored");
});
test("P7-A3 replay and old sequence numbers are refused; clock skew beyond 10 minutes is refused", async () => {
  const w = mkAD(); const b1 = await w.conn.snapshot(); assert.equal((await w.gw.ingest(b1)).ok, true); assert.equal((await w.gw.ingest(b1)).error, "replay"); const b2 = await w.conn.snapshot(); assert.equal((await w.gw.ingest(b2)).ok, true);
  const old = { ...b1 }; assert.equal((await w.gw.ingest(old)).error, "replay"); const w2 = mkAD(); const b = await w2.conn.snapshot(); w2.adv(11 * 60_000); assert.equal((await w2.gw.ingest(b)).error, "clock_skew");
});
test("P7-A4 stale snapshot is an error for id-sync, never fresh data; audit down stores nothing; size and shape are bounded", async () => {
  const w = mkAD(); await w.gw.ingest(await w.conn.snapshot()); w.adv(27 * 3600_000); await assert.rejects(() => w.gw.listUsers(), { code: "stale" }); assert.equal((await w.gw.status("conn-1")).stale, true);
  const w2 = mkAD(); w2.setDown(true); assert.equal((await w2.gw.ingest(await w2.conn.snapshot())).error, "unavailable"); assert.equal((await w2.gw.status("conn-1")).error, "no_snapshot");
  const w3 = mkAD(); await assert.rejects(() => w3.gw.listUsers(), { code: "no_snapshot" }); assert.equal((await w3.gw.ingest({ connectorId: "conn-1", seq: 1, issuedAt: 1e12, users: new Array(MAX_USERS + 1).fill({}), sig: "x" })).error, "too_large"); assert.equal((await w3.gw.ingest(null)).error, "bad_request");
});
test("P7-A5 users are reduced to whitelisted read-only fields: no secrets, no commands, hostile strings dropped", () => {
  const u = cleanUser({ id: "u9", email: "X@Acme.com", password: "p", unicodePwd: "q", memberOf: ["a"], groups: ["g1", 5, "x".repeat(200)], roleNames: ["Domain Admins", {}], mfa: "yes", lastSignInAt: 12.7, script: "del *" });
  assert.deepEqual(Object.keys(u).sort(), ["createdAt", "email", "enabled", "groups", "id", "kind", "lastSignInAt", "manager", "mfa", "ownedItems", "privilegedSince", "refreshTokensRevoked", "roleNames", "roles", "signInKnown", "synced"]);
  assert.equal(u.email, "x@acme.com"); assert.deepEqual(u.groups, ["g1"]); assert.deepEqual(u.roleNames, ["Domain Admins"]); assert.equal(u.mfa, null); assert.equal(u.lastSignInAt, 12); assert.equal(cleanUser({ id: "../x y" }), null); assert.ok(!JSON.stringify(u).includes("del *"));
});
test("P7-A6 the connector design is outbound only: the gateway has no method that sends anything, and the sim connector has no listener", () => {
  const strip = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""); const gw = strip("../lib/platform/id-ad-connector.mjs");
  assert.ok(!/\bfetch\(|node:(net|http|https|dgram|tls|child_process)|\.listen\(|createServer/.test(gw), "no network or listener in the gateway/connector");
});
test("P7-X1 S9 separation: Graph/AD identity modules import nothing from the agents or local Windows code, and the agents never mention Graph or Entra endpoints", () => {
  const strip = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const f of ["../lib/platform/id-graph-client.mjs", "../lib/platform/id-ad-connector.mjs"]) { const imports = [...strip(f).matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]); for (const i of imports) assert.ok(!/agent|device-http|device-auth|win|fix\//i.test(i), f + " imports " + i); }
  for (const f of ["../agent/device/VeloDesk-DeviceAgent.ps1", "../agent/endpoint/VeloDesk-EndpointAgent.ps1"]) { const t = fs.readFileSync(new URL(f, import.meta.url), "utf8"); assert.ok(!/graph\.microsoft\.com|login\.microsoftonline\.com|Connect-MgGraph|Get-AzureAD|Get-ADUser/i.test(t), f); }
});
