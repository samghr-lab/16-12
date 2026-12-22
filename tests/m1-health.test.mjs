/* M1.4: platform health monitoring (checks, alert dedupe, webhook) and /readyz. Real PostgreSQL for the database check; the certificate is a test-only PUBLIC certificate (no key in the repo). */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHealthMonitor, notify, webhookSink, ntfySink, DEFAULTS } from "../lib/platform/health-monitor.mjs";
import { createHttpServer } from "../lib/platform/http-server.mjs";
import { createPgStore } from "../lib/store/pg-store.mjs";
import { migrate, provision } from "../lib/store/pg-migrate.mjs";
import { runBackup } from "../lib/store/backup-runner.mjs";
import { pgAvailable, pgRequired, startPg, provisioned, pg, PROOF_KEY, PROOF_ENV } from "./helpers/pg-fixture.mjs";

const HAVE_PG = pgAvailable(), skipPg = HAVE_PG ? false : "no PostgreSQL server binaries";
if (!HAVE_PG && pgRequired()) test("PG-REQUIRED: server binaries present", () => assert.fail("VELODESK_REQUIRE_PG=1 but no PostgreSQL server binaries found"));
const CERT = `-----BEGIN CERTIFICATE-----
MIIDITCCAgmgAwIBAgIUQ/L4+RWHl3uViMgKaJgo7X4hNeIwDQYJKoZIhvcNAQEL
BQAwIDEeMBwGA1UEAwwVdmVsb2hvb2QtdGVzdC5pbnZhbGlkMB4XDTI2MTIyMTA5
NTg1N1oXDTI3MTIyMTA5NTg1N1owIDEeMBwGA1UEAwwVdmVsb2hvb2QtdGVzdC5p
bnZhbGlkMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA3srIpu2KDR7f
EICXHxhxQTVeCj1Ca7ANq7mKYdG2VO8OLYUR6MVRbCIZuej3TtUqWV1LSmj9ogoR
2BPzT3EfEbxMoK7GoFIXTEMjxULTm18C7bPXqnwa+A5sP0EpRzG2+YWLcgM4Fhyy
3bi+UjSvNSsagt7LduHgxJHhUqpZ/wlfiQH3yJozYTz5faamCWY9OxBMyI8jzkcw
th5kSCQzBOvlPtJvG62aQXOvSZ4qb1SGcmq2IUPBwTgyVz3EOxSYBOygCodrwbHi
BEPK7fwosssguZiV6V2nKrtq1iALrcYRQVZwijktolGCzRJpy/W6MjFdaAXXC/qp
hV1izPwAAQIDAQABo1MwUTAdBgNVHQ4EFgQU2SxMkUqzazuXTZfocwuqi1qc39Ew
HwYDVR0jBBgwFoAU2SxMkUqzazuXTZfocwuqi1qc39EwDwYDVR0TAQH/BAUwAwEB
/zANBgkqhkiG9w0BAQsFAAOCAQEAVbBJpHjkaX1iGRLp1SDDG8SeKXS8M1YpcDSx
9/r6ZeH/x3TnFKTlMtW0HJpIBysb10OMgSaPiPB3GLcpRSZ3eod/zGtFkKxe7MWo
emKtG4SQ6hvTovOeqb3GTkzUth7CH3FGp5v4Xyr8GmUuUXSjOdD7rfkw444kT89B
ZmyFXY7Zycz7XYmYYhZBFWpHDc2kaYlnofp1nfdjBRz7vyO18pMpJxYBAM64oXHB
TcsZB0v1k2XWe4jkA9mZzo/uC02csjB07P6z1liS2OmMJ8GlwLsW1ljqtqaM3X++
ftQ116QfMDGtJHdjjKEJLBCosL1UobmmxwI9WxgcFZnnSnYC6Q==
-----END CERTIFICATE-----
`;
const CERT_END = new Date("2027-12-21T09:58:57Z").getTime();
let server, app;
before(async () => { if (!HAVE_PG) return; server = await startPg(); await provisioned(server, { migrate, provision }); app = new pg.Pool(server.conn(server.roles.app)); });
after(async () => { if (app) await app.end(); if (server) await server.stop(); });
const mon = (o = {}) => createHealthMonitor({ now: () => CERT_END - 100 * 86400_000, ...o });
const lv = async (m, name) => (await m.run()).results.find((r) => r.check === name);

test("H-1: database check is ok on a healthy database with RLS enforced", { skip: skipPg }, async () => { const r = await lv(mon({ store: createPgStore({ pool: app, proofKey: PROOF_KEY }) }), "database"); assert.equal(r.level, "ok"); assert.match(r.message, /row level security enforced/); });
test("H-2: database check is CRIT when the database is down, and when RLS has been switched off on the table", { skip: skipPg }, async () => {
  const dead = new pg.Pool({ ...server.conn(server.roles.app), port: 1, connectionTimeoutMillis: 600 }); try { assert.equal((await lv(mon({ store: createPgStore({ pool: dead, proofKey: PROOF_KEY }) }), "database")).level, "crit"); } finally { await dead.end(); }
  const own = new pg.Pool(server.conn(server.roles.owner)); try {
    await own.query("ALTER TABLE vd_kv DISABLE ROW LEVEL SECURITY"); const r = await lv(mon({ store: createPgStore({ pool: app, proofKey: PROOF_KEY }) }), "database"); assert.equal(r.level, "crit"); assert.match(r.message, /NOT enforced/);
    await own.query("ALTER TABLE vd_kv ENABLE ROW LEVEL SECURITY"); await own.query("ALTER TABLE vd_kv NO FORCE ROW LEVEL SECURITY"); assert.equal((await lv(mon({ store: createPgStore({ pool: app, proofKey: PROOF_KEY }) }), "database")).level, "crit", "not forced");
    await own.query("ALTER TABLE vd_kv FORCE ROW LEVEL SECURITY"); assert.equal((await lv(mon({ store: createPgStore({ pool: app, proofKey: PROOF_KEY }) }), "database")).level, "ok");
  } finally { await own.end(); }
  assert.equal((await lv(mon({}), "database")).level, "crit", "no store configured is not 'ok'");
});
test("H-2b: database check is CRIT when the connected role bypasses RLS (superuser, BYPASSRLS) or when the tenant policy was replaced (independent review of PR #17)", { skip: skipPg }, async () => {
  const adm = new pg.Pool(server.adminConn("velohood")), own = new pg.Pool(server.conn(server.roles.owner)); const pw = server.passwords.vd_app; const made = [];
  try {
    for (const [name, attrs] of [["h_super", "SUPERUSER"], ["h_bypass", "BYPASSRLS"]]) { await adm.query(`CREATE ROLE ${name} LOGIN PASSWORD '${pw}' ${attrs}`); made.push(name); await adm.query(`GRANT CONNECT ON DATABASE velohood TO ${name}`); await adm.query(`GRANT USAGE ON SCHEMA public TO ${name}`); }
    for (const name of made) { const p = new pg.Pool({ ...server.conn(server.roles.app), user: name }); try { const r = await createPgStore({ pool: p, proofKey: PROOF_KEY }).ping(); assert.equal(r.roleBypassesRls, true, name); const m = await lv(mon({ store: createPgStore({ pool: p, proofKey: PROOF_KEY }) }), "database"); assert.equal(m.level, "crit", name); assert.match(m.message, /bypasses row level security/); } finally { await p.end(); } }
    const good = await createPgStore({ pool: app, proofKey: PROOF_KEY }).ping(); assert.equal(good.roleBypassesRls, false); assert.equal(good.policyInPlace, true);
    await own.query("DROP POLICY vd_app_rows ON vd_kv"); await own.query("CREATE POLICY vd_app_rows ON vd_kv FOR ALL TO vd_app USING (true) WITH CHECK (true)");
    const bad = await lv(mon({ store: createPgStore({ pool: app, proofKey: PROOF_KEY }) }), "database"); assert.equal(bad.level, "crit"); assert.match(bad.message, /policy is missing or has an unexpected definition/);
    await own.query("DROP POLICY vd_app_rows ON vd_kv"); await own.query("CREATE POLICY vd_app_rows ON vd_kv AS PERMISSIVE FOR ALL TO vd_app USING (coalesce(tenant_id, '') = (SELECT public.vd_proven_tenant())) WITH CHECK (coalesce(tenant_id, '') = (SELECT public.vd_proven_tenant()))");
    assert.equal((await lv(mon({ store: createPgStore({ pool: app, proofKey: PROOF_KEY }) }), "database")).level, "ok", "restored policy is healthy again");
  } finally { for (const n of made) await adm.query(`DROP ROLE IF EXISTS ${n}`).catch(() => {}); await adm.end(); await own.end(); }
});
test("H-2c: an extra permissive policy, a wrong VD_RLS_KEY or a missing key is CRIT (behaviour is probed, not only definitions)", { skip: skipPg }, async () => {
  const own = new pg.Pool(server.conn(server.roles.owner)); const db = async (k = PROOF_KEY) => lv(mon({ store: createPgStore({ pool: app, proofKey: k }) }), "database");
  await createPgStore({ pool: app, proofKey: PROOF_KEY }).putIfNew("global/h2c", { x: 1 });
  try {
    await own.query("CREATE POLICY extra_open ON vd_kv FOR SELECT TO vd_app USING (true)");
    let r = await db(); assert.equal(r.level, "crit"); assert.match(r.message, /without a company proof can read/);
    await own.query("DROP POLICY extra_open ON vd_kv");
    r = await db({ kid: "t1", key: Buffer.alloc(32, 7) }); assert.equal(r.level, "crit"); assert.match(r.message, /does not accept/);
    await own.query("DELETE FROM vd_rls_key"); r = await db(); assert.equal(r.level, "crit"); assert.match(r.message, /does not accept/);
    await migrate(own, { roles: server.roles, proofKey: PROOF_KEY }); assert.equal((await db()).level, "ok");
  } finally { await own.query("DROP POLICY IF EXISTS extra_open ON vd_kv").catch(() => {}); await own.end(); }
});
test("H-3: disk thresholds (warn <20% free, crit <10%), unreadable volume is crit", async () => {
  const fake = (pct) => async () => ({ bavail: pct, blocks: 100 });
  assert.equal((await lv(mon({ diskPaths: ["/a"], statfs: fake(50) }), "disk")).level, "ok"); assert.equal((await lv(mon({ diskPaths: ["/a"], statfs: fake(15) }), "disk")).level, "warn"); assert.equal((await lv(mon({ diskPaths: ["/a"], statfs: fake(5) }), "disk")).level, "crit");
  assert.equal((await lv(mon({ diskPaths: ["/a", "/b"], statfs: async (p) => { if (p === "/b") throw new Error("x"); return { bavail: 90, blocks: 100 }; } }), "disk")).level, "crit");
  assert.equal((await lv(mon({ diskPaths: [os.tmpdir()] }), "disk")).level === "crit", false, "real statfs works on this machine");
});
test("H-4: TLS certificate expiry (warn <21 days, crit <7, expired, unreadable)", async () => {
  const at = (days) => mon({ tlsCertFile: "x", readFile: () => CERT, now: () => CERT_END - days * 86400_000 });
  assert.equal((await lv(at(60), "tls")).level, "ok"); assert.equal((await lv(at(20), "tls")).level, "warn"); assert.equal((await lv(at(5), "tls")).level, "crit"); const ex = await lv(at(-1), "tls"); assert.equal(ex.level, "crit"); assert.match(ex.message, /EXPIRED/);
  assert.equal((await lv(mon({ tlsCertFile: "x", readFile: () => "garbage" }), "tls")).level, "crit"); assert.equal((await lv(mon({ tlsCertFile: "x", readFile: () => { throw new Error("nofile"); } }), "tls")).level, "crit"); assert.equal((await lv(mon({}), "tls")).level, "ok");
});
test("H-5: backup freshness (ok <26 h, warn, crit >50 h, none = crit)", { skip: skipPg }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vd-hb-")); try {
    const bpool = new pg.Pool(server.conn(server.roles.backup)), store = createPgStore({ pool: bpool, scope: "all" }); const t0 = Date.UTC(2026, 11, 10), m = (h) => createHealthMonitor({ backupDir: dir, now: () => t0 + h * 3600_000 });
    assert.equal((await lv(m(0), "backup")).level, "crit"); await runBackup({ store, secret: Buffer.alloc(32, 1), dir, now: () => t0 });
    assert.equal((await lv(m(5), "backup")).level, "ok"); assert.equal((await lv(m(30), "backup")).level, "warn"); assert.equal((await lv(m(60), "backup")).level, "crit"); assert.equal((await lv(createHealthMonitor({}), "backup")).level, "warn", "no directory configured is a warning, not ok"); await bpool.end();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test("H-6: key ring check never prints a key and is crit when the current key is missing", async () => {
  const ok = await lv(mon({ keyring: { keys: { k1: Buffer.alloc(32, 9) }, current: "k1" } }), "keys"); assert.equal(ok.level, "ok"); assert.equal(JSON.stringify(ok).includes("CQkJ"), false);
  assert.equal((await lv(mon({ keyring: { keys: {}, current: "" } }), "keys")).level, "crit"); assert.equal((await lv(mon({}), "keys")).level, "ok", "no key ring given: the monitor does not need the master keys"); assert.match((await lv(mon({}), "keys")).message, /not checked/);
});
test("H-7: a crashing check is crit, never silently ok; overall level is the worst", async () => {
  const m = mon({ store: { ping: async () => { throw new Error("boom"); } }, tlsCertFile: "x", readFile: () => CERT }); const r = await m.run(); assert.equal(r.level, "crit"); assert.equal(r.results.find((x) => x.check === "tls").level, "ok");
});

const rep = (level, check = "database", message = "m") => ({ results: [{ check, level, message }] });
test("N-1: alerts on change, silent while unchanged, repeat after repeatMs, one recovery", async () => {
  let t = 1_000_000; const got = []; const sink = async (a) => got.push(a); let state = {}; const step = async (level) => { const r = await notify({ report: rep(level), state, sink, now: () => t }); state = r.state; return r; };
  assert.equal((await step("ok")).sent.length, 0, "healthy from the start: nothing"); t += 1000; assert.equal((await step("crit")).sent.length, 1); t += 60_000; assert.equal((await step("crit")).sent.length, 0, "still crit: no spam");
  t += DEFAULTS.repeatMs; assert.equal((await step("crit")).sent.length, 1, "repeat after 6 h"); t += 1000; const rec = await step("ok"); assert.equal(rec.sent.length, 1); assert.equal(rec.sent[0].level, "recovered"); t += 1000; assert.equal((await step("ok")).sent.length, 0);
  assert.equal((await step("warn")).sent[0].level, "warn"); assert.equal((await step("crit")).sent[0].level, "crit", "escalation is a change"); assert.deepEqual(Object.keys(got[0]).sort(), ["at", "check", "host", "level", "message"]);
});
test("N-2: if the alert cannot be delivered it is reported as failed AND retried next run (state not advanced)", async () => {
  let fail = true; const sink = async () => { if (fail) throw new Error("down"); }; let r = await notify({ report: rep("crit"), state: {}, sink, now: () => 5 }); assert.equal(r.failed.length, 1); assert.equal(r.sent.length, 0);
  fail = false; r = await notify({ report: rep("crit"), state: r.state, sink, now: () => 6 }); assert.equal(r.sent.length, 1);
});
test("N-3: webhook sink: https only (http only on loopback), no embedded credentials, no redirects, non-2xx = failure, body is the alert", async () => {
  assert.throws(() => webhookSink("http://example.com/x"), /needs_https/); assert.throws(() => webhookSink("https://u:p@example.com/x"), /credentials/); assert.throws(() => webhookSink("nope"), /bad_webhook_url/); webhookSink("https://example.com/hook"); webhookSink("http://127.0.0.1:1/x");
  let seen = null, mode = "ok"; const srv = http.createServer((q, a) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => { seen = { method: q.method, ct: q.headers["content-type"], body: JSON.parse(b) }; if (mode === "redirect") { a.writeHead(302, { location: "http://127.0.0.1:1/x" }); a.end(); } else { a.writeHead(mode === "ok" ? 200 : 500); a.end(); } }); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r)); const url = "http://127.0.0.1:" + srv.address().port + "/h";
  try {
    const sink = webhookSink(url), alert = { level: "crit", check: "database", message: "m", at: "t", host: "h" }; await sink(alert); assert.equal(seen.method, "POST"); assert.equal(seen.ct, "application/json"); assert.deepEqual(seen.body, alert);
    mode = "500"; await assert.rejects(() => sink(alert), /webhook_status_500/); mode = "redirect"; await assert.rejects(() => sink(alert));
  } finally { srv.close(); }
});

test("R-1: /readyz answers 200/503 with no detail, is cached, treats a throwing check as not ready, and /healthz stays independent", async () => {
  let ready = true, calls = 0, t = 0; const h = createHttpServer({ routes: [], ready: async () => { calls++; if (ready === "throw") throw new Error("x"); return ready; }, now: () => t, readyCacheMs: 5000 }); const a = await h.listen(0), u = "http://127.0.0.1:" + a.port;
  try {
    let r = await fetch(u + "/readyz"); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ready: true }); await Promise.all(Array.from({ length: 20 }, () => fetch(u + "/readyz"))); assert.equal(calls, 1, "cached");
    ready = false; assert.equal((await fetch(u + "/readyz")).status, 200, "still cached"); t += 5001; r = await fetch(u + "/readyz"); assert.equal(r.status, 503); assert.deepEqual(await r.json(), { ready: false });
    ready = "throw"; t += 5001; assert.equal((await fetch(u + "/readyz")).status, 503); ready = "yes"; t += 5001; assert.equal((await fetch(u + "/readyz")).status, 503, "only exactly true counts");
    assert.equal((await fetch(u + "/healthz")).status, 200); assert.equal((await fetch(u + "/readyz", { method: "POST" })).status, 404);
  } finally { await h.close(); }
  const plain = createHttpServer({ routes: [] }); const b = await plain.listen(0); try { assert.equal((await fetch("http://127.0.0.1:" + b.port + "/readyz")).status, 200, "no check configured = ready"); } finally { await plain.close(); }
});

test("N-4: ntfy sink: secret topic enforced, https only, headers ASCII, body = reason + time + host and nothing else, failures and redirects reported", async () => {
  for (const bad of ["https://ntfy.sh/alerts", "https://ntfy.sh/velohood-staging-alerts", "https://ntfy.sh/password12345678901234", "https://ntfy.sh/aaaaaaaaaaaaaaaaaaaaaaaa1", "https://ntfy.sh/abcdefghijklmnopqrstuvwx", "https://ntfy.sh/", "https://u:p@ntfy.sh/aB3dE6gH9jK2mN5pQ8sT1", "http://ntfy.sh/aB3dE6gH9jK2mN5pQ8sT1", "nope"]) assert.throws(() => ntfySink(bad), /ntfy_/, bad);
  const TOPIC = "aB3dE6gH9jK2mN5pQ8sT1vX"; ntfySink("https://ntfy.sh/" + TOPIC);
  let seen = null, mode = "ok"; const srv = http.createServer((q, a) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => { seen = { url: q.url, h: q.headers, body: b }; if (mode === "redirect") { a.writeHead(302, { location: "http://127.0.0.1:1/x" }); a.end(); } else { a.writeHead(mode === "ok" ? 200 : 403); a.end("{}"); } }); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r)); const sink = ntfySink("http://127.0.0.1:" + srv.address().port + "/" + TOPIC);
  try {
    await sink({ level: "crit", check: "database", message: "database unreachable (ECONNREFUSED)", at: "2026-12-21T10:00:00.000Z", host: "stg-1" });
    assert.equal(seen.url, "/" + TOPIC); assert.equal(seen.h.title, "VeloHood crit: database"); assert.equal(seen.h.priority, "5"); assert.match(seen.h.tags, /rotating_light/); assert.equal(seen.body, "database unreachable (ECONNREFUSED)\n2026-12-21T10:00:00.000Z stg-1");
    await sink({ level: "recovered", check: "backup", message: "ok", at: "t", host: "h" }); assert.equal(seen.h.priority, "3");
    await sink({ level: "warn", check: "d\u0627\u0644isk", message: "m", at: "t", host: "h" }); assert.ok(/^[\x20-\x7e]+$/.test(seen.h.title), "header stays ASCII");
    mode = "403"; await assert.rejects(() => sink({ level: "crit", check: "x", message: "m", at: "t", host: "h" }), /ntfy_status_403/); mode = "redirect"; await assert.rejects(() => sink({ level: "crit", check: "x", message: "m", at: "t", host: "h" }));
  } finally { srv.close(); }
});

test("H-8: a forged or future-dated file named like a backup does not count as a fresh backup (structural check)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vd-hf-")); try {
    const t0 = Date.UTC(2026, 11, 10); const mk = (name, o) => fs.writeFileSync(path.join(dir, name), JSON.stringify(o));
    mk("vdbackup-20260101T000000Z-aaaaaaaa.json", { createdAt: t0 + 365 * 86400_000 }); mk("vdbackup-20260101T000001Z-bbbbbbbb.json", { createdAt: t0, entries: [], mac: "m" }); mk("vdbackup-20260101T000002Z-cccccccc.json", { createdAt: t0 + 3_600_000, entries: [], mac: "m", digest: "d" });
    const m = createHealthMonitor({ backupDir: dir, now: () => t0 + 7_200_000 }); return m.run().then((r) => { const b = r.results.find((x) => x.check === "backup"); assert.equal(b.level, "ok"); assert.match(b.message, /1\.0 h old/, "only the well-formed, non-future bundle counts"); });
  } finally { setTimeout(() => fs.rmSync(dir, { recursive: true, force: true }), 500); }
});
test("N-5: a corrupt alert state file (null, array, wrong shapes) is treated as empty, not a crash", async () => {
  for (const bad of [null, [], "x", 5, { database: null }, { database: "x" }, { database: { level: 5 } }]) { const r = await notify({ report: rep("crit"), state: bad, sink: async () => {}, now: () => 9 }); assert.equal(r.sent.length, 1, JSON.stringify(bad)); assert.equal(r.state.database.level, "crit"); }
});
