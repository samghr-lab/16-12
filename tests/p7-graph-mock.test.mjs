/* P7 Entra T3 prep: tests of the SIMULATED Graph mock.  EVIDENCE LEVEL: [simulated, T0].
   They prove properties of the MOCK (it is read-only, labelled, deterministic, and can reproduce the failures we need to rehearse).
   They prove NOTHING about Microsoft Graph or any real tenant (that is T3). There is no Graph client in the repository yet. */
import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs"; import path from "node:path";
import { createMockGraph, READ_ROLES, SIMULATED, MOCK_VERSION } from "../tools/mock-graph/graph-mock.mjs";

const SRC = path.resolve(import.meta.dirname, "../tools/mock-graph/graph-mock.mjs");
const bearer = (t) => ({ authorization: "Bearer " + t });
const get = (g, url, t) => g.handle({ method: "GET", url, headers: t ? bearer(t) : {} });

/* Reference semantics for a future read-only sync client (an executable SPECIFICATION, not product code):
   a read is AUTHORITATIVE only if every page arrived; any error, loop, or an unexpectedly empty result makes it incomplete. */
async function readAll(g, firstUrl, token, { maxPages = 50, sleep = async () => {} } = {}) {
  const seen = new Set(), items = []; let url = firstUrl, pages = 0;
  while (url) {
    if (seen.has(url) || ++pages > maxPages) return { complete: false, reason: "loop-or-too-many-pages", items };
    seen.add(url);
    let r = get(g, url, token);
    for (let tries = 0; r.status === 429 && tries < 5; tries++) { await sleep(Number(r.headers["retry-after"]) * 1000); r = get(g, url, token); }
    if (r.status !== 200) return { complete: false, reason: "http-" + r.status, items };
    items.push(...r.body.value); url = r.body["@odata.nextLink"] || null;
  }
  return { complete: true, items };
}

test("P7-G1 every response is labelled simulated, and so is the module", () => {
  assert.equal(SIMULATED, true); assert.equal(MOCK_VERSION, "1");
  assert.match(fs.readFileSync(SRC, "utf8").slice(0, 200), /\[SIMULATED\]/);
  const g = createMockGraph({ seed: 1 }), t = g.issueToken();
  for (const r of [get(g, "/v1.0/users", t), get(g, "/v1.0/users"), get(g, "/v1.0/users/nope", t), get(g, "/v1.0/nothing", t), g.handle({ method: "POST", url: "/v1.0/users", headers: bearer(t) })]) {
    assert.equal(r.headers["x-velo-simulated"], "1");
    if (r.status >= 400) assert.match(r.body.error.message, /^\[simulated\]/);
  }
});

test("P7-G2 auth matrix: no token, junk, expired, wrong role, right role", () => {
  const g = createMockGraph({ seed: 2 });
  assert.equal(get(g, "/v1.0/users").status, 401);
  assert.equal(get(g, "/v1.0/users", "garbage").status, 401);
  assert.equal(get(g, "/v1.0/users", g.issueToken({ expired: true })).status, 401);
  assert.equal(get(g, "/v1.0/users", g.issueToken({ roles: [] })).status, 403);
  assert.equal(get(g, "/v1.0/users", g.issueToken({ roles: ["Group.Read.All"] })).status, 403, "a group permission must not read users");
  assert.equal(get(g, "/v1.0/users", g.issueToken({ roles: ["User.Read.All"] })).status, 200);
  assert.equal(get(g, "/v1.0/groups", g.issueToken({ roles: ["User.Read.All"] })).status, 403);
});

test("P7-G3 read-only: no verb except GET works, whatever the token holds", () => {
  const g = createMockGraph({ seed: 3 }), t = g.issueToken({ roles: [...READ_ROLES, "User.ReadWrite.All", "Directory.ReadWrite.All"] });
  const id = g.userIds()[0], before = get(g, `/v1.0/users/${id}`, t).body;
  for (const m of ["POST", "PATCH", "PUT", "DELETE"]) assert.equal(g.handle({ method: m, url: `/v1.0/users/${id}`, headers: bearer(t) }).status, 403, m);
  assert.deepEqual(get(g, `/v1.0/users/${id}`, t).body, before, "a refused write changed data");
});

test("P7-G4 paging: 250 users in 3 pages, nextLink never repeats, host can never resolve, all ids unique", async () => {
  const g = createMockGraph({ seed: 4, userCount: 250 }), t = g.issueToken();
  const r = await readAll(g, "/v1.0/users?$top=100", t);
  assert.equal(r.complete, true); assert.equal(r.items.length, 250); assert.equal(new Set(r.items.map((x) => x.id)).size, 250);
  const first = get(g, "/v1.0/users?$top=100", t).body; assert.match(first["@odata.nextLink"], /^https:\/\/graph\.mock\.invalid\//);
  assert.equal(get(g, "/v1.0/users?$top=100&$skiptoken=mockskip:-5", t).status, 400);
  assert.equal(get(g, "/v1.0/users?$top=5&$select=displayName", t).body.value[0].mail, undefined, "$select must trim fields");
});

test("P7-G5 determinism: same seed identical, different seed different", () => {
  const a = createMockGraph({ seed: 5 }), b = createMockGraph({ seed: 5 }), c = createMockGraph({ seed: 6 });
  const f = (g) => JSON.stringify(get(g, "/v1.0/users?$top=50", g.issueToken()).body.value);
  assert.equal(f(a), f(b)); assert.notEqual(f(a), f(c));
});

test("P7-G6 throttling: 429 carries Retry-After; a client that waits finishes, one that ignores it does not", async () => {
  const g = createMockGraph({ seed: 7, throttleEvery: 3 }), t = g.issueToken(); let slept = 0;
  const polite = await readAll(g, "/v1.0/users?$top=25", t, { sleep: async (ms) => { slept += ms; } });
  assert.equal(polite.complete, true); assert.equal(polite.items.length, 250); assert.ok(slept >= 2000, "never had to wait");
  const g2 = createMockGraph({ seed: 7, throttleEvery: 1 }); const r = get(g2, "/v1.0/users", g2.issueToken());
  assert.equal(r.status, 429); assert.match(r.headers["retry-after"], /^\d+$/);
});

test("P7-G7 partial failure: an error on page 2 makes the read INCOMPLETE, and an emptied tenant is visible as such", async () => {
  const g = createMockGraph({ seed: 8, faults: [{ pathRe: "skiptoken=mockskip%3A100|skiptoken=mockskip:100", status: 503, times: 99 }] }), t = g.issueToken();
  const r = await readAll(g, "/v1.0/users?$top=100", t);
  assert.equal(r.complete, false); assert.equal(r.reason, "http-503"); assert.equal(r.items.length, 100, "page 1 arrived, but the read is not authoritative");
  const g2 = createMockGraph({ seed: 8, faults: [{ pathRe: "^/v1.0/groups$", status: 503, times: 2 }] }), t2 = g2.issueToken();
  assert.equal(get(g2, "/v1.0/groups", t2).status, 503); assert.equal(get(g2, "/v1.0/groups", t2).status, 503); assert.equal(get(g2, "/v1.0/groups", t2).status, 200, "fault must stop after `times`");
  const g3 = createMockGraph({ seed: 8 }), t3 = g3.issueToken(); g3.mutate.emptyTenant();
  const e = await readAll(g3, "/v1.0/users", t3); assert.equal(e.complete, true); assert.equal(e.items.length, 0, "an EMPTY but successful read is a signal a real client must treat as suspicious, never as 'everyone left'");
});

test("P7-G8 sign-in reports need BOTH roles AND a premium tenant (the licence limit is reproducible)", () => {
  const free = createMockGraph({ seed: 9 }), prem = createMockGraph({ seed: 9, premium: true });
  assert.equal(get(prem, "/v1.0/auditLogs/signIns", prem.issueToken({ roles: ["AuditLog.Read.All"] })).status, 403, "AuditLog alone is not enough");
  assert.equal(get(free, "/v1.0/auditLogs/signIns", free.issueToken()).status, 403, "free tenant must refuse even with every role");
  assert.equal(get(prem, "/v1.0/auditLogs/signIns", prem.issueToken()).status, 200);
});

test("P7-G9 a token from another tenant is refused", () => {
  const g = createMockGraph({ seed: 10 }); assert.equal(get(g, "/v1.0/users", g.issueToken({ tid: "00000000-0000-4000-8000-000000000000" })).status, 401);
});

test("P7-G10 membership: nested group appears; disabled and deleted users are visible on the next read; none of it is reachable over HTTP", async () => {
  const g = createMockGraph({ seed: 11 }), t = g.issueToken(); const [g0] = g.groupIds();
  const m = await readAll(g, `/v1.0/groups/${g0}/members?$top=20`, t);
  assert.ok(m.items.some((x) => x["@odata.type"] === "#microsoft.graph.group"), "nested group missing");
  const [u1, u2] = g.userIds(); g.mutate.disableUser(u1); g.mutate.deleteUser(u2);
  assert.equal(get(g, `/v1.0/users/${u1}`, t).body.accountEnabled, false); assert.equal(get(g, `/v1.0/users/${u2}`, t).status, 404);
  assert.equal(typeof g.handle({ method: "GET", url: "/mutate/disableUser", headers: bearer(t) }).status, "number");
  assert.equal(g.handle({ method: "GET", url: "/mutate/disableUser", headers: bearer(t) }).status, 404);
});

test("P7-G11 hygiene (S9/S10): only node:crypto imported, no listener, no filesystem, no real host, no secret-looking literal", () => {
  const src = fs.readFileSync(SRC, "utf8");
  assert.deepEqual([...src.matchAll(/^import .* from "([^"]+)"/gm)].map((m) => m[1]), ["node:crypto"]);
  assert.doesNotMatch(src, /\.listen\(|createServer|node:(http|https|net|fs|child_process)|XMLHttpRequest|\bfetch\(/);
  const hosts = [...src.matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)].map((m) => m[1]); assert.deepEqual([...new Set(hosts)], ["graph.mock.invalid"]);
  assert.doesNotMatch(src, /eyJ[A-Za-z0-9_-]{10,}|client_secret|BEGIN [A-Z ]*PRIVATE KEY|AKIA[0-9A-Z]{12}/);
  const g = createMockGraph({ seed: 1 }); assert.match(g.issueToken(), /^mock-token-/);
});
