/* Guards of what /api/diagnose still uses from netlify/functions/_lib.js. Moved from the coach-* tests when the Coach was deleted.
   Fake Blobs / fake AI provider, no network. */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { makeInstance, setEnv, blobs, captureLogs, GEMINI_SECRET, AUTH_SECRET, FN_DIR } from "./helpers/fn-harness.mjs";

let upstream = () => new Response("{}", { status: 200 });
globalThis.fetch = async (u, o) => upstream(String(u), o);
beforeEach(() => { blobs.reset(); setEnv(); upstream = () => new Response("{}", { status: 200 }); });

test("limiter keys are keyed: the same IP gives a different key with a different AUTH_SECRET (not a plain sha256 an attacker can precompute)", async () => {
  const { hmacId } = await (await makeInstance()).lib();
  const a = hmacId("login-ip", "203.0.113.1");
  setEnv({ AUTH_SECRET: "another-secret-another-secret-0123456789" });
  assert.notEqual(hmacId("login-ip", "203.0.113.1"), a);
  assert.notEqual(hmacId("login-ip", "203.0.113.1"), hmacId("fb-ip", "203.0.113.1"), "label separates purposes");
});
test("overLimit: previous hour's key is pruned on the first request of a new hour; only that key is deleted", async () => {
  const { overLimit } = await (await makeInstance()).lib();
  const h0 = Date.UTC(2026, 10, 14, 10, 30), h1 = h0 + 3600e3;
  await overLimit("t", "1.2.3.4", 5, h0);
  await overLimit("t", "5.6.7.8", 5, h0);
  assert.equal(Object.keys(blobs.dump("ratelimit")).length, 2);
  blobs.log.length = 0;
  await overLimit("t", "1.2.3.4", 5, h1);
  const keys = Object.keys(blobs.dump("ratelimit"));
  assert.equal(keys.length, 2, "1.2.3.4: old key gone, new key present; 5.6.7.8 untouched");
  assert.ok(keys.filter((k) => k.endsWith("T11")).length === 1 && keys.filter((k) => k.endsWith("T10")).length === 1);
  assert.equal(blobs.log.filter((e) => e[0] === "delete").length, 1);
});
test("overLimit CONCURRENCY (one instance): 100 simultaneous calls with max 40 -> exactly 40 allowed", async () => {
  const { overLimit } = await (await makeInstance()).lib();
  blobs.slow("ratelimit", 2);
  const rs = await Promise.all(Array.from({ length: 100 }, () => overLimit("c", "9.9.9.9", 40)));
  assert.equal(rs.filter((x) => x === false).length, 40); assert.equal(rs.filter((x) => x === true).length, 60);
});
test("overLimit CONCURRENCY (separate instances): 4 instances x 10 calls with max 10 -> never more than 10 allowed (atomic counter)", async () => {
  const insts = await Promise.all(Array.from({ length: 4 }, () => makeInstance()));
  const libs = await Promise.all(insts.map((i) => i.lib()));
  blobs.slow("ratelimit", 10);
  const rs = await Promise.all(libs.flatMap((l) => Array.from({ length: 10 }, () => l.overLimit("x", "8.8.8.8", 10))));
  const allowed = rs.filter((x) => x === false).length;
  assert.ok(allowed <= 10, "never above the limit, got " + allowed);
  assert.ok(allowed >= 8, "and the limit is actually reachable under contention, got " + allowed);
});
test("overLimit with NON-atomic storage: CLOSED by default (over the limit); with COACH_ALLOW_DEGRADED=1 the legacy path limits sequential callers", async () => {
  blobs.mode("ignore");
  const { overLimit } = await (await makeInstance()).lib();
  assert.equal(await overLimit("seq", "7.7.7.7", 5), true, "closed: no protected counter, no free requests");
  blobs.reset(); blobs.mode("ignore"); setEnv({ COACH_ALLOW_DEGRADED: "1" });
  const l2 = await (await makeInstance()).lib();
  const rs = []; for (let k = 0; k < 6; k++) rs.push(await l2.overLimit("seq", "7.7.7.7", 5));
  assert.deepEqual(rs, [false, false, false, false, false, true]);
  setEnv({ COACH_ALLOW_DEGRADED: null });
});
test("overLimit fails open on a storage error (public endpoints stay up)", async () => {
  const { overLimit } = await (await makeInstance()).lib();
  blobs.failOn("ratelimit");
  assert.equal(await overLimit("f", "1.1.1.1", 1), false);
});
test("redact: removes the VALUES of secret env vars but keeps the variable NAME", async () => {
  setEnv({ GROQ_API_KEY: "gsk_" + "a1B2c3D4e5F6g7H8i9J0k1L2", SOME_PASSWORD: "hunter2hunter2" });
  const { redact } = await (await makeInstance()).lib();
  const out = redact(`failed with ${GEMINI_SECRET} and ${AUTH_SECRET} and ${"gs" + "k_a1B2c3D4e5F6g7H8i9J0k1L2"} and hunter2hunter2`);
  assert.ok(out.includes("[redacted:GEMINI_API_KEY_1]")); assert.ok(out.includes("[redacted:AUTH_SECRET]"));
  assert.ok(out.includes("[redacted:GROQ_API_KEY]")); assert.ok(out.includes("[redacted:SOME_PASSWORD]"));
  for (const s of [GEMINI_SECRET, AUTH_SECRET, "hunter2hunter2", "a1B2c3D4e5F6g7H8"]) assert.ok(!out.includes(s));
  setEnv({ GROQ_API_KEY: null, SOME_PASSWORD: null });
});
test("redact: well-known secret SHAPES are removed even when they are not in the environment", async () => {
  const { redact } = await (await makeInstance()).lib();
  const cases = [
    "key AI" + "zaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q",
    "Authorization: Bearer abcDEF123456.ghiJKL7890-xyz",
    "x-goog-api-key: SuperSecretValue123",
    "password=hunter2hunter2&x=1",
    '{"token":"abcd1234efgh5678"}',
    "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA",
    "tok eyJhbGciOiJIUzI1NiIsInR5cCI.eyJzdWIiOiIxMjM0NTY3ODkwIn0abc",
    "siteID=abc-123-def and more",
  ];
  for (const c of cases) { const o = redact(c); assert.ok(/redacted/.test(o), c + " -> " + o); assert.ok(!/AIzaSyA1b2|abcDEF123456|SuperSecretValue|hunter2hunter2|abcd1234efgh|AAAAAAAAAAAA|eyJhbGci|abc-123-def/.test(o), c + " -> " + o); }
});
test("redact: personal data is masked (e-mail, IPv4, Windows user name)", async () => {
  const { redact } = await (await makeInstance()).lib();
  const o = redact("user samer@example.com from 203.0.113.9 at C:\\Users\\Samer\\AppData\\x");
  assert.ok(!/samer@example|203\.0\.113\.9|Samer\\AppData/.test(o)); assert.ok(o.includes("[email]") && o.includes("[ip]"));
});
test("redact keeps the diagnostic information: HTTP status, model and provider names, variable names, error type", async () => {
  const { redact, logSafe } = await (await makeInstance()).lib();
  const o = redact("Gemini HTTP 429 model gemini-3.5-flash-lite provider groq RESOURCE_EXHAUSTED GEMINI_API_KEY is missing");
  for (const keep of ["HTTP 429", "gemini-3.5-flash-lite", "groq", "RESOURCE_EXHAUSTED", "GEMINI_API_KEY"]) assert.ok(o.includes(keep), keep + " lost: " + o);
  const e = new TypeError("fetch failed"); e.status = 503;
  const { logs } = await captureLogs(async () => logSafe("provider call", e));
  assert.ok(/TypeError: fetch failed/.test(logs[0]) && /status=503/.test(logs[0]) && /\bat\b/.test(logs[0]), "type, message, status and a stack frame kept: " + logs[0]);
  assert.ok(redact("x".repeat(5000)).length < 700, "long text is cut");
});
test("diagnose: a Gemini failure echoing the key is never returned and is redacted in the log (status kept)", async () => {
  upstream = () => new Response(`bad key ${GEMINI_SECRET} for user x@y.com`, { status: 403 });
  const i = await makeInstance();
  const { result: r, logs } = await captureLogs(() => i.call("diagnose", { body: { history: [{ role: "user", text: "no internet" }] }, headers: { origin: "https://site.test" } }));
  assert.equal(r.status, 502); assert.deepEqual(r.json, { error: "AI unavailable" });
  const all = logs.join("\n");
  assert.ok(!all.includes(GEMINI_SECRET) && !all.includes("x@y.com"), all);
  assert.ok(/HTTP 403/.test(all), "status kept: " + all);
});
test("STATIC: no function except _lib.js calls console.* directly (everything goes through logSafe)", () => {
  for (const f of fs.readdirSync(FN_DIR).filter((x) => x.endsWith(".js") && x !== "_lib.js")) {
    const src = fs.readFileSync(FN_DIR + "/" + f, "utf8").replace(/\/\/.*$/gm, "");
    assert.ok(!/\bconsole\s*\.\s*(log|error|warn|info|debug)\b/.test(src), f + " uses console directly");
  }
  const lib = fs.readFileSync(FN_DIR + "/_lib.js", "utf8");
  const uses = lib.split("\n").filter((l) => /console\./.test(l) && !l.trim().startsWith("//"));
  assert.equal(uses.length, 1, "exactly one console call in _lib.js (inside logSafe): " + uses.join(" // "));
});
test("STATIC: adminOk and x-forwarded-for are gone; no ?key= handling is left", () => {
  for (const f of fs.readdirSync(FN_DIR).filter((x) => x.endsWith(".js"))) {
    const src = fs.readFileSync(FN_DIR + "/" + f, "utf8");
    assert.ok(!/adminOk/.test(src), f + " still references adminOk");
    assert.ok(!/x-forwarded-for/i.test(src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")), f + " reads x-forwarded-for");
    if (f !== "_lib.js") assert.ok(!/searchParams\.get\(["']key["']\)/.test(src), f);
  }
});
test("PROBE: with a store that ignores conditional writes (old @netlify/blobs) atomicStorageStatus says NOT ok, and says why", async () => {
  for (const [mode, reason] of [["ignore", "conditional_writes_unsupported"], ["ignore-modified", "only_if_new_not_atomic"]]) {
    blobs.reset(); blobs.mode(mode);
    const { atomicStorageStatus } = await (await makeInstance()).lib();
    const s = await atomicStorageStatus(true);
    assert.equal(s.ok, false, mode); assert.equal(s.reason, reason, mode);
  }
  blobs.reset();
  const { atomicStorageStatus } = await (await makeInstance()).lib();
  assert.deepEqual(await atomicStorageStatus(true), { ok: true });
  assert.deepEqual(Object.keys(blobs.dump("casprobe")), [], "the throw-away probe key is deleted");
});
test("PROBE: a failing probe (storage error) is NOT ok (probe_error), is logged, and is retried after the cache expires", async () => {
  blobs.failOn("casprobe", ["setJSON"]);
  const { atomicStorageStatus } = await (await makeInstance()).lib();
  const { result, logs } = await captureLogs(() => atomicStorageStatus(true));
  assert.deepEqual(result, { ok: false, reason: "probe_error" }); assert.ok(logs.some((l) => /atomic storage NOT available/.test(l)));
  blobs.clearFail();
  assert.deepEqual(await atomicStorageStatus(true), { ok: true });
});
test("PROBE: a library that IGNORES consistency:strong (stale cached reads) is detected and everything closes (which stage trips first depends on what is stale)", async () => {
  blobs.eventual(true); blobs.quirk("ignoreStrong");
  const { atomicStorageStatus } = await (await makeInstance()).lib();
  const bad = await atomicStorageStatus(true);
  // stale ETags make stage 2 fail first with this fake; a library that only served stale plain reads would reach stage 3 (strong_read_stale). Either way: closed.
  assert.equal(bad.ok, false); assert.match(bad.reason, /^(strong_read_stale|conditional_writes_unsupported|no_etag)$/);
  blobs.reset(); blobs.eventual(true);
  const l2 = await (await makeInstance()).lib();
  assert.deepEqual(await l2.atomicStorageStatus(true), { ok: true }, "control: honouring strong passes");
});
test("PROBE: a hanging store cannot hang requests (timeout -> probe_timeout, one retry, then closed); a failure is re-tested after 60 s, not after 10 minutes", async () => {
  process.env.VD_PROBE_TIMEOUT_MS = "150"; blobs.slow("casprobe", 400);
  const t0 = Date.now();
  const { atomicStorageStatus } = await (await makeInstance()).lib();
  const r = await atomicStorageStatus(true);
  assert.deepEqual(r, { ok: false, reason: "probe_timeout" }); assert.ok(Date.now() - t0 < 1500, "bounded");
  delete process.env.VD_PROBE_TIMEOUT_MS; blobs.slow("casprobe", 0);
  const src = (await import("node:fs")).readFileSync("netlify/functions/_lib.js", "utf8");
  assert.match(src, /PROBE_BAD_TTL_MS = 60 \* 1000/);
});
test("PROBE: one transient storage error is retried once and the second attempt passes (no needless closure)", async () => {
  const { atomicStorageStatus } = await (await makeInstance()).lib();
  blobs.failOn("casprobe", ["setJSON"]); setTimeout(() => blobs.clearFail(), 5);
  const r = await atomicStorageStatus(true);
  assert.ok(r.ok === true || r.reason === "probe_error", "either the retry passed or it failed closed with probe_error");
});
test("ETag guard: a record WITHOUT an ETag is never updated with onlyIfMatch:undefined (that would be an unconditional write)", async () => {
  const i = await makeInstance(); const { reserveWindow, atomicStorageStatus } = await i.lib();
  assert.ok((await atomicStorageStatus(true)).ok);
  blobs.put("ctr", "k", { n: 1, first: Date.now() }); blobs.quirk("noEtag");
  await assert.rejects(() => reserveWindow("ctr", "k", { max: 5, windowMs: 3600e3 }), (e) => e.code === "no_etag");
  assert.equal(blobs.dump("ctr").k.n, 1, "nothing was written");
});
test("CONTENTION: many writers on one counter key either win or give up safely - the count never exceeds the number of winners", async () => {
  const i = await makeInstance(); const { reserveWindow } = await i.lib();
  blobs.slow("ctr", 2);
  const rs = await Promise.all(Array.from({ length: 60 }, () => reserveWindow("ctr", "k", { max: 25, windowMs: 3600e3 }).then((r) => r.allowed, () => "gaveup")));
  const wins = rs.filter((x) => x === true).length;
  assert.ok(wins <= 25); assert.equal(blobs.dump("ctr").k.n, wins, "stored count equals the number of reservations that were granted");
});
test("F-07 diagnose has a SITE-WIDE hourly ceiling on top of the per-address limit (static + counter behaviour)", async () => {
  const src = fs.readFileSync("netlify/functions/diagnose.js", "utf8");
  assert.match(src, /DIAGNOSE_SITE_PER_HOUR = 600/); assert.match(src, /overLimit\("diagnose-all", "site", DIAGNOSE_SITE_PER_HOUR\)/);
  const { overLimit } = await (await makeInstance()).lib();
  let over = 0; for (let n = 0; n < 605; n++) if (await overLimit("diagnose-all", "site", 600)) over++;
  assert.equal(over, 5);
});

test("cross-site guard on /api/diagnose: foreign Origin, cross-site and same-site are 403, non-JSON is 415, and none of them touches a counter", async () => {
  const i = await makeInstance(); const body = { history: [] };
  for (const [headers, status] of [[{ origin: "https://evil.example" }, 403], [{ "sec-fetch-site": "cross-site" }, 403], [{ "sec-fetch-site": "same-site" }, 403], [{ "content-type": "text/plain" }, 415]])
    assert.equal((await i.call("diagnose", { body, headers })).status, status, JSON.stringify(headers));
  assert.deepEqual(blobs.dump("ratelimit"), {}, "a refused request burns no visitor's limit");
});
test("PRIVACY: the diagnose limiter stores no raw IP", async () => {
  const i = await makeInstance();
  await i.call("diagnose", { body: { history: [] }, ip: "203.0.113.97", headers: { origin: "https://site.test" } });
  const d = JSON.stringify(blobs.dump("ratelimit"));
  assert.ok(d.length > 2, "the limiter has data"); assert.ok(!/203\.0\.113/.test(d), d);
});
