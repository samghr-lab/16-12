// A stateful Microsoft Graph / Entra ID simulator served over REAL HTTP, plus scenario tests for the /health collector and checks.
// It models what graph.microsoft.com does that mocks do not: bearer auth (401), paging with @odata.nextLink and server-side page caps,
// 403 when a tenant lacks Entra ID P1 (signInActivity, userRegistrationDetails), 403 when a permission is missing, 429 + Retry-After,
// 5xx, and a tenant whose data is consistent across endpoints (users, roles, licenses, MFA registration, Conditional Access).
// Expected results are computed from the problems PLANTED in the tenant, not from checks.js, so the checks are cross-examined.
//   node --test tests/sim/entra-sim.sim.mjs
// Result is [simulated]: it models documented Graph behaviour, not a real tenant. Parity with real Graph is not proven.
import test from "node:test";
import assert from "node:assert/strict";
import { GRAPH, startSim } from "./lib/graph-sim.mjs";

await import("../../public/health/checks.js");
await import("../../public/health/graph.js");
const { VDChecks: C, VDGraph: G } = globalThis;

async function scan(sc) {
  const sim = await startSim(sc);
  try {
    const facts = await G.collectFacts("test-token", (url, opt) => fetch(url.replace(GRAPH, sim.base), opt));
    const by = Object.fromEntries(C.run(facts).map((r) => [r.id, r]));
    return { facts, by, stats: sim.stats };
  } finally { sim.close(); }
}
const want = (by, id, status, n) => { assert.equal(by[id].status, status, `${id}: expected ${status}, got ${by[id].status} (${by[id].obs})`); if (n !== undefined) assert.equal(by[id].n, n, `${id}: n expected ${n}, got ${by[id].n}`); };

test("ES-01 healthy tenant (security defaults on, 3 admins with MFA, nothing stale): every automated check passes", async () => {
  const { by, facts } = await scan({ users: 300, admins: 3, guests: 5, securityDefaults: true });
  for (const id of ["vd.mfa_coverage", "vd.ca_mfa", "vd.legacy_auth", "vd.ca_report_only", "vd.baseline", "vd.priv_holders", "vd.guests", "vd.dormant_accounts", "vd.orphaned_accounts", "vd.unused_licenses"]) want(by, id, "pass");
  assert.equal(facts.users.length, 305);
});

test("ES-02 weak tenant: every planted weakness is reported with the exact planted count", async () => {
  const sc = { users: 400, admins: 1, noMfa: 30, dormant: 25, disabledLicensed: 12, noManager: 18, guests: 10, inviteFrom: "everyone", securityDefaults: false };
  const { by } = await scan(sc);
  want(by, "vd.mfa_coverage", "fail", 30); want(by, "vd.ca_mfa", "fail"); want(by, "vd.legacy_auth", "fail"); want(by, "vd.baseline", "fail");
  want(by, "vd.priv_holders", "fail", 1); want(by, "vd.guests", "fail", 10); want(by, "vd.dormant_accounts", "fail", 25);
  want(by, "vd.orphaned_accounts", "fail", 18); want(by, "vd.unused_licenses", "fail", 25 + 12);
});

test("ES-03 a blocking policy left in report-only is called out (not passed as blocked)", async () => {
  const { by } = await scan({ users: 120, admins: 3, securityDefaults: false, ca: ["mfaAll", "blockLegacyReportOnly"] });
  want(by, "vd.ca_mfa", "pass"); want(by, "vd.baseline", "pass"); want(by, "vd.legacy_auth", "fail"); want(by, "vd.ca_report_only", "fail", 1);
  assert.match(by["vd.legacy_auth"].obs, /report-only/i);
});

test("ES-04 tenant without Entra ID P1: collector falls back after the 403s and the checks say 'data missing' instead of guessing", async () => {
  const { by, facts } = await scan({ users: 200, admins: 3, noMfa: 20, dormant: 15, disabledLicensed: 6, p1: false, securityDefaults: true });
  want(by, "vd.mfa_coverage", "error"); want(by, "vd.dormant_accounts", "error"); want(by, "vd.priv_holders", "pass"); assert.match(by["vd.priv_holders"].obs, /^3 Global/);
  want(by, "vd.unused_licenses", "fail", 6); // only the disabled ones are knowable without sign-in dates
  assert.ok(facts.users.every((u) => u.last_signin === null && u.mfa === null));
});

test("ES-05 missing Policy.Read.All (403 on Conditional Access): CA checks report an error, everything else still completes", async () => {
  const { by } = await scan({ users: 100, admins: 3, fail: { "/identity/conditionalAccess/policies": 403 } });
  for (const id of ["vd.ca_mfa", "vd.legacy_auth", "vd.ca_report_only", "vd.baseline"]) want(by, id, "error");
  want(by, "vd.priv_holders", "pass"); assert.match(by["vd.priv_holders"].obs, /^3 Global/); want(by, "vd.mfa_coverage", "pass");
});

test("ES-06 throttling (429 + Retry-After) on three endpoints: collector retries once and still gets full data", async () => {
  const { facts, stats } = await scan({ users: 150, admins: 3, throttle: ["/subscribedSkus", "/users", "/directoryRoles"] });
  assert.equal(stats.throttled, 3); assert.equal(facts.users.length, 150); assert.ok(Array.isArray(facts.skus) && facts.skus.length === 1);
});

test("ES-07 large tenant (5000 users, 500 per page): collector stops at its 8-page cap, flags users_truncated, and checks still return verdicts", async () => {
  const { facts, by } = await scan({ users: 5000, admins: 3, noMfa: 40, pageSize: 500, securityDefaults: true });
  console.log(`\nES-07: tenant has 5000 users, collector returned ${facts.users.length}, users_truncated=${facts.users_truncated}`);
  assert.equal(facts.users_truncated, true); assert.equal(facts.users.length, 4000); // 8 pages x 500: a real limit of graph.js
  want(by, "vd.mfa_coverage", "fail");
});

test("ES-08 Graph answers 500 on /users: users section is an error, dependent checks say error, CA checks unaffected, no crash", async () => {
  const { by } = await scan({ users: 100, admins: 3, securityDefaults: true, fail: { "/users": 500 } });
  for (const id of ["vd.mfa_coverage", "vd.priv_holders", "vd.dormant_accounts", "vd.orphaned_accounts", "vd.unused_licenses"]) want(by, id, "error");
  want(by, "vd.ca_mfa", "pass");
});
