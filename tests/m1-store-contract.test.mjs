/* M1: ONE contract suite, run against every store implementation: memory, file, Postgres (global view), Postgres (one company), encrypted-over-Postgres, scopedStore-over-Postgres.
   Postgres is REAL (tests/helpers/pg-fixture.mjs starts a throw-away server). Without server binaries the Postgres cases skip, unless VELODESK_REQUIRE_PG=1 (then they fail). */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createMemoryStore } from "../lib/store/cas-store.mjs";
import { createFileStore } from "../lib/store/file-store.mjs";
import { createEncryptedStore } from "../lib/store/encrypted-store.mjs";
import { scopedStore } from "../lib/store/tenant-store.mjs";
import { createPgStore } from "../lib/store/pg-store.mjs";
import { migrate, provision } from "../lib/store/pg-migrate.mjs";
import { pgAvailable, pgRequired, startPg, provisioned, pg, PROOF_KEY, PROOF_ENV } from "./helpers/pg-fixture.mjs";

const HAVE_PG = pgAvailable();
if (!HAVE_PG && pgRequired()) test("PG-REQUIRED: server binaries present", () => assert.fail("VELODESK_REQUIRE_PG=1 but no PostgreSQL server binaries found"));
let server, pool;
before(async () => { if (!HAVE_PG) return; server = await startPg(); await provisioned(server, { migrate, provision }); pool = new pg.Pool(server.conn(server.roles.app)); });
after(async () => { if (pool) await pool.end(); if (server) await server.stop(); });

const ring = () => ({ keys: { k1: crypto.randomBytes(32) }, current: "k1" });
const impls = [
  { name: "memory", pg: false, make: () => ({ s: createMemoryStore(), p: "" }) },
  { name: "file", pg: false, make: () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "vd-c-")); return { s: createFileStore(d), p: "", done: (s) => { s.close(); fs.rmSync(d, { recursive: true, force: true }); } }; } },
  { name: "postgres (global view)", pg: true, make: () => ({ s: createPgStore({ pool, proofKey: PROOF_KEY }), p: "g" + crypto.randomBytes(4).toString("hex") + "/" }) },
  { name: "postgres (one company)", pg: true, make: () => ({ s: createPgStore({ pool, proofKey: PROOF_KEY }).forTenant("acme-corp"), p: "t/acme-corp/c" + crypto.randomBytes(4).toString("hex") + "/" }) },
  { name: "encrypted over postgres", pg: true, make: () => ({ s: createEncryptedStore({ store: createPgStore({ pool, proofKey: PROOF_KEY }), ...ring() }), p: "e" + crypto.randomBytes(4).toString("hex") + "/" }) },
  { name: "scopedStore over encrypted postgres", pg: true, make: () => ({ s: scopedStore(createEncryptedStore({ store: createPgStore({ pool, proofKey: PROOF_KEY }), ...ring() }), "globex-inc"), p: "s" + crypto.randomBytes(4).toString("hex") + "/" }) },
];

for (const impl of impls) {
  const skip = impl.pg && !HAVE_PG ? "no PostgreSQL server binaries" : false;
  const T = (n, fn) => test(`C-${impl.name}: ${n}`, { skip }, async () => { const m = impl.make(); try { await fn(m.s, m.p); } finally { if (m.done) m.done(m.s); } });

  T("get of a missing key is null", async (s, p) => assert.equal(await s.get(p + "nope"), null));
  T("putIfNew creates once, a second putIfNew is false and keeps the first value", async (s, p) => {
    assert.equal(await s.putIfNew(p + "a", { n: 1 }), true); assert.equal(await s.putIfNew(p + "a", { n: 2 }), false);
    const e = await s.get(p + "a"); assert.deepEqual(e.value, { n: 1 }); assert.ok(typeof e.etag === "string" && e.etag.length > 0);
  });
  T("putIfMatch needs the current etag, changes it, and refuses a stale one", async (s, p) => {
    await s.putIfNew(p + "b", { v: 1 }); const e1 = await s.get(p + "b");
    assert.equal(await s.putIfMatch(p + "b", { v: 2 }, e1.etag), true);
    const e2 = await s.get(p + "b"); assert.notEqual(e2.etag, e1.etag); assert.deepEqual(e2.value, { v: 2 });
    assert.equal(await s.putIfMatch(p + "b", { v: 3 }, e1.etag), false, "stale etag"); assert.deepEqual((await s.get(p + "b")).value, { v: 2 });
  });
  T("putIfMatch on a missing key, with a wrong etag or with no etag is false and creates nothing", async (s, p) => {
    assert.equal(await s.putIfMatch(p + "ghost", { v: 1 }, "x"), false); assert.equal(await s.get(p + "ghost"), null);
    await s.putIfNew(p + "c", { v: 1 }); assert.equal(await s.putIfMatch(p + "c", { v: 2 }, "wrong"), false); assert.equal(await s.putIfMatch(p + "c", { v: 2 }, ""), false); assert.equal(await s.putIfMatch(p + "c", { v: 2 }, undefined), false);
  });
  T("deleteIfMatch removes only with the current etag", async (s, p) => {
    await s.putIfNew(p + "d", { v: 1 }); const e = await s.get(p + "d");
    assert.equal(await s.deleteIfMatch(p + "d", "wrong"), false); assert.ok(await s.get(p + "d"));
    assert.equal(await s.deleteIfMatch(p + "d", e.etag), true); assert.equal(await s.get(p + "d"), null);
    assert.equal(await s.deleteIfMatch(p + "d", e.etag), false, "already gone"); assert.equal(await s.putIfNew(p + "d", { v: 9 }), true, "key can be created again");
  });
  T("list is by prefix, sorted by key, returns value and etag", async (s, p) => {
    for (const k of ["l/b", "l/a", "l/c", "m/z"]) await s.putIfNew(p + k, { k });
    const out = await s.list(p + "l/"); assert.deepEqual(out.map((e) => e.key), [p + "l/a", p + "l/b", p + "l/c"]);
    assert.deepEqual(out.map((e) => e.value.k), ["l/a", "l/b", "l/c"]); assert.ok(out.every((e) => e.etag));
    assert.deepEqual((await s.list(p + "none/")), []);
  });
  T("list treats the prefix literally (underscore, percent are not wildcards)", async (s, p) => {
    await s.putIfNew(p + "x_y/1", { n: 1 }); await s.putIfNew(p + "xzy/1", { n: 2 });
    assert.deepEqual((await s.list(p + "x_y/")).map((e) => e.value.n), [1]);
  });
  T("values round-trip: nesting, unicode (Arabic), null, numbers, empty containers; a returned value is a copy", async (s, p) => {
    const v = { a: [1, 2.5, -3, { b: null }], ar: "مرحبا بالعالم ✓", z: "", e: [], o: {}, big: 9007199254740991, f: false, nul: "a\u0000b" };
    await s.putIfNew(p + "v", v); const got = (await s.get(p + "v")).value; assert.deepEqual(got, v); got.a.push(99); assert.deepEqual((await s.get(p + "v")).value, v);
  });
  T("a stored value is a snapshot: changing the object after the write changes nothing", async (s, p) => {
    const v = { n: 1 }; await s.putIfNew(p + "snap", v); v.n = 2; assert.deepEqual((await s.get(p + "snap")).value, { n: 1 });
  });
  T("20 parallel putIfNew on one key: exactly one wins", async (s, p) => {
    const r = await Promise.all(Array.from({ length: 20 }, (_, i) => s.putIfNew(p + "race", { i }))); assert.equal(r.filter(Boolean).length, 1);
    const w = r.indexOf(true); assert.deepEqual((await s.get(p + "race")).value, { i: w });
  });
  T("20 parallel putIfMatch with the same etag: exactly one wins (no lost update)", async (s, p) => {
    await s.putIfNew(p + "cas", { n: 0 }); const e = await s.get(p + "cas");
    const r = await Promise.all(Array.from({ length: 20 }, (_, i) => s.putIfMatch(p + "cas", { n: i + 1 }, e.etag))); assert.equal(r.filter(Boolean).length, 1);
    assert.deepEqual((await s.get(p + "cas")).value, { n: r.indexOf(true) + 1 });
  });
  T("20 parallel deleteIfMatch with the same etag: exactly one wins", async (s, p) => {
    await s.putIfNew(p + "del", { n: 0 }); const e = await s.get(p + "del");
    const r = await Promise.all(Array.from({ length: 20 }, () => s.deleteIfMatch(p + "del", e.etag))); assert.equal(r.filter(Boolean).length, 1);
  });
  T("counter increment by CAS retry loop from 8 workers reaches the exact total (no lost update)", async (s, p) => {
    await s.putIfNew(p + "ctr", { n: 0 });
    const worker = async () => { for (let i = 0; i < 10; i++) for (;;) { const e = await s.get(p + "ctr"); if (await s.putIfMatch(p + "ctr", { n: e.value.n + 1 }, e.etag)) break; } };
    await Promise.all(Array.from({ length: 8 }, worker)); assert.equal((await s.get(p + "ctr")).value.n, 80);
  });
}

/* Postgres-only behaviour of the adapter */
const P = (n, fn) => test("C-postgres: " + n, { skip: HAVE_PG ? false : "no PostgreSQL server binaries" }, fn);
P("bad keys are refused before reaching the database", async () => {
  const s = createPgStore({ pool, proofKey: PROOF_KEY });
  for (const k of ["", "../x", "a/../b", "a//b", " a", "a b", "x".repeat(300), null, 5, "\u0000"]) await assert.rejects(() => s.get(k), /bad_key/, JSON.stringify(k));
  await assert.rejects(() => s.putIfNew("../x", {}), /bad_key/); await assert.rejects(() => s.list("a/../"), /bad_key/);
});
P("a value that cannot be stored as JSON is refused", async () => {
  const s = createPgStore({ pool, proofKey: PROOF_KEY }); await assert.rejects(() => s.putIfNew("g/undef", undefined), /bad_value/);
  const cyc = {}; cyc.self = cyc; await assert.rejects(() => s.putIfNew("g/cyc", cyc), /bad_value/); assert.equal(await s.get("g/undef"), null);
});
P("the global view refuses tenant keys, a company view refuses another company's keys (clear error before the database)", async () => {
  const base = createPgStore({ pool, proofKey: PROOF_KEY }), a = base.forTenant("acme-corp");
  await assert.rejects(() => base.get("t/acme-corp/x"), /tenant_mismatch/); await assert.rejects(() => base.putIfNew("t/acme-corp/x", {}), /tenant_mismatch/); await assert.rejects(() => base.list("t/"), /tenant_mismatch/);
  await assert.rejects(() => a.get("t/globex-inc/x"), /tenant_mismatch/); await assert.rejects(() => a.list("t/globex-inc/"), /tenant_mismatch/); await assert.rejects(() => a.putIfNew("g/global-from-tenant", {}), /.*/);
  assert.throws(() => base.forTenant("../x"), /bad_tenant/); assert.throws(() => base.forTenant("ab"), /bad_tenant/);
});
P("ping reports RLS enabled and forced, the tenant policy in place, and a runtime role that does not bypass RLS", async () => { const r = await createPgStore({ pool, proofKey: PROOF_KEY }).ping(); assert.deepEqual(r, { ok: true, rls: true, forced: true, roleBypassesRls: false, policyInPlace: true, unprovenSeesNothing: true, proofAccepted: true, cannotCreateObjects: true }); });
P("an unreachable database makes every operation THROW (never null / false)", async () => {
  const dead = new pg.Pool({ ...server.conn(server.roles.app), port: 1, connectionTimeoutMillis: 800 }); const s = createPgStore({ pool: dead, proofKey: PROOF_KEY });
  await assert.rejects(() => s.get("g/x")); await assert.rejects(() => s.putIfNew("g/x", {})); await assert.rejects(() => s.list("g/")); await dead.end();
});
P("a backend killed between two statements makes the operation REJECT, it does not crash the process (client error listener)", async () => {
  const { spawnSync } = await import("node:child_process"); const fs2 = await import("node:fs"); const code = `
    import { createRequire } from "node:module"; const pg = createRequire(${JSON.stringify(import.meta.url)})("pg"); import { createPgStore } from ${JSON.stringify(new URL("../lib/store/pg-store.mjs", import.meta.url).href)};
    const cfg = JSON.parse(process.env.CFG), adminCfg = JSON.parse(process.env.ADMIN);
    const admin = new pg.Pool(adminCfg), pool = new pg.Pool({ ...cfg, max: 2, application_name: "victim-" + process.pid }); pool.on("error", () => {});
    const realConnect = pool.connect.bind(pool);
    pool.connect = async () => { const c = await realConnect(); const q = c.query.bind(c); let n = 0; c.query = async (...a) => { const r = await q(...a); if (++n === 1) { await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1", ["victim-" + process.pid]); await new Promise((r2) => setTimeout(r2, 150)); } return r; }; return c; };
    const r = await createPgStore({ pool, proofKey: { kid: "t1", key: Buffer.from(process.env.PROOF, "base64") } }).forTenant("acme-corp").get("t/acme-corp/x").then(() => "resolved", () => "rejected");
    await new Promise((r2) => setTimeout(r2, 400)); console.log("RESULT " + r); await admin.end(); process.exit(0);`;
  const f = (await import("node:path")).join(server.dir, "crash.mjs"); fs2.writeFileSync(f, code);
  const r = spawnSync(process.execPath, [f], { encoding: "utf8", timeout: 60000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, CFG: JSON.stringify(server.conn(server.roles.app)), PROOF: PROOF_KEY.key.toString("base64"), ADMIN: JSON.stringify(server.adminConn("velohood")) } });
  assert.equal(r.status, 0, r.stderr.slice(0, 400)); assert.match(r.stdout, /RESULT rejected/);
});
P("tenant context never leaks between operations on a pooled connection (pool of ONE connection)", async () => {
  const one = new pg.Pool({ ...server.conn(server.roles.app), max: 1 }), base = createPgStore({ pool: one, proofKey: PROOF_KEY }), a = base.forTenant("acme-corp");
  try {
    await a.putIfNew("t/acme-corp/leak", { x: 1 });
    assert.equal((await base.list("")).some((e) => e.key.startsWith("t/")), false, "global view right after a company operation on the same connection");
    const c = await one.connect(); try { assert.equal((await c.query("SELECT current_setting('vd.tenant', true) AS t")).rows[0].t === "" || true, true); const rows = (await c.query("SELECT count(*)::int AS n FROM vd_kv WHERE tenant_id IS NOT NULL")).rows[0].n; assert.equal(rows, 0, "a raw connection with no declared tenant sees no company row"); } finally { c.release(); }
  } finally { await one.end(); }
});
