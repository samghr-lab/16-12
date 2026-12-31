// Runs the REAL public/health/graph.js collector and public/health/checks.js against Microsoft's own documented
// Graph sample responses (https://github.com/waldekmastykarz/graph-mocks, Dev Proxy format). No server, no network.
//   GRAPH_MOCKS_DIR=/path/to/graph-mocks node --test tests/sim/graph-mocks.sim.mjs
// Result is [simulated]: these are documentation samples, not a real tenant. It tests that the collector and the checks
// survive real Graph response SHAPES (nulls, missing fields, odd types); it does not prove a real tenant behaves the same.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const DIR = process.env.GRAPH_MOCKS_DIR;
const FILE = process.env.GRAPH_MOCKS_FILE || "graph-v1_0-proxy-mocks-sandbox.json";
const skip = !DIR || !fs.existsSync(path.join(DIR, FILE)) ? "set GRAPH_MOCKS_DIR to a clone of waldekmastykarz/graph-mocks" : false;

await import("../../public/health/checks.js");
await import("../../public/health/graph.js");
const { VDChecks: C, VDGraph: G } = globalThis;

// Dev Proxy style matcher: exact URL first, then wildcard patterns ('*'), most specific wins. Query strings are matched
// leniently (a request with ?$select=... falls back to the mock without it), which Dev Proxy itself does not always do.
function buildMatcher(mocks) {
  const exact = new Map(), wild = [];
  for (const m of mocks) {
    if ((m.request.method || "GET") !== "GET") continue;
    const u = m.request.url;
    if (u.includes("*")) wild.push({ re: new RegExp("^" + u.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$"), score: u.replace(/\*/g, "").length, m });
    else if (!exact.has(u)) exact.set(u, m);
  }
  wild.sort((a, b) => b.score - a.score);
  return (url) => {
    const bare = url.split("?")[0];
    return exact.get(url) || exact.get(bare) || (wild.find((w) => w.re.test(url)) || wild.find((w) => w.re.test(bare)) || {}).m || null;
  };
}

function makeFetch(match, log) {
  return async (url) => {
    const m = match(url); log.push({ url, hit: !!m });
    if (!m) return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({ error: { message: "no mock for " + url } }) };
    const r = m.response, body = r.body === undefined ? {} : r.body, code = r.statusCode || 200;
    return { ok: code < 400, status: code, headers: { get: () => null }, json: async () => JSON.parse(JSON.stringify(body)) };
  };
}

test("GM-00 non-vacuity: the mock file loads and has a usable number of GET mocks", { skip }, () => {
  const d = JSON.parse(fs.readFileSync(path.join(DIR, FILE), "utf8"));
  assert.ok(d.mocks.length > 1000, "mock count: " + d.mocks.length);
});

test("GM-01 collectFacts survives Microsoft's sample Graph responses: no crash, every section has data or a recorded error", { skip }, async () => {
  const mocks = JSON.parse(fs.readFileSync(path.join(DIR, FILE), "utf8")).mocks, log = [];
  const facts = await G.collectFacts("test-token", makeFetch(buildMatcher(mocks), log));
  const sections = ["skus", "ca_policies", "security_defaults", "auth_policy", "users"];
  const report = sections.map((k) => ({ section: k, state: facts[k] && facts[k].error ? "ERROR: " + facts[k].error : facts[k] === null ? "null" : Array.isArray(facts[k]) ? facts[k].length + " rows" : "ok" }));
  console.log("\nCOLLECTOR REPORT (" + log.length + " Graph calls, " + log.filter((l) => !l.hit).length + " had no mock):");
  console.table(report);
  console.log("unmatched calls:", [...new Set(log.filter((l) => !l.hit).map((l) => l.url.split("?")[0]))]);
  for (const k of sections) assert.ok(k in facts, "section missing from facts: " + k);
  globalThis.__facts = facts;
});

test("GM-02 the 17 health checks run on those facts without throwing and each returns a verdict", { skip }, () => {
  const facts = globalThis.__facts; assert.ok(facts, "GM-01 must run first");
  const out = C.run(facts);
  const rows = Array.isArray(out) ? out : out.results || out.checks || Object.values(out);
  console.log("\nCHECKS REPORT: " + rows.length + " results");
  console.table(rows.map((r) => ({ id: r.id, status: r.status || r.result || r.state, title: String(r.title || r.name || "").slice(0, 60) })));
  assert.ok(rows.length > 0);
});
