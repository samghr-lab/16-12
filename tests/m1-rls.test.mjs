/* M1.2: row level security tested with RAW SQL as the runtime role, i.e. WITHOUT going through lib/store/pg-store.mjs. The point: even if application code is wrong
   (forgotten WHERE, bad key, injected SQL), the DATABASE refuses to cross company lines. Real PostgreSQL (tests/helpers/pg-fixture.mjs). */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { migrate, provision, MIGRATIONS } from "../lib/store/pg-migrate.mjs";
import { makeProof } from "../lib/store/rls-proof.mjs";
import { createPgStore } from "../lib/store/pg-store.mjs";
import { pgAvailable, pgRequired, startPg, provisioned, pg, PROOF_KEY, PROOF_ENV } from "./helpers/pg-fixture.mjs";

const HAVE_PG = pgAvailable();
if (!HAVE_PG && pgRequired()) test("PG-REQUIRED: server binaries present", () => assert.fail("VELODESK_REQUIRE_PG=1 but no PostgreSQL server binaries found"));
let server, app, backup, owner;
const skip = HAVE_PG ? false : "no PostgreSQL server binaries";
before(async () => {
  if (!HAVE_PG) return; server = await startPg(); await provisioned(server, { migrate, provision });
  app = new pg.Pool(server.conn(server.roles.app)); backup = new pg.Pool(server.conn(server.roles.backup)); owner = new pg.Pool(server.conn(server.roles.owner));
  /* seed through the RLS-bound role itself, one transaction per company */
  for (const [t, keys] of [["acme-corp", ["a1", "a2"]], ["globex-inc", ["g1"]], [null, ["global/reg1"]]]) {
    for (const k of keys) await as(t, (c) => c.query("INSERT INTO vd_kv (key, value, etag) VALUES ($1, '{\"secret\":true}', 'e1')", [t ? `t/${t}/${k}` : k]));
  }
});
after(async () => { for (const p of [app, backup, owner]) if (p) await p.end(); if (server) await server.stop(); });
/* what the server does (lib/store/pg-store.mjs), written out so these tests stay independent of it */
async function declare(c, tenant, key = PROOF_KEY) {
  const { pid, xact } = (await c.query("SELECT pg_backend_pid()::text AS pid, extract(epoch FROM transaction_timestamp())::text AS xact")).rows[0];
  const proof = makeProof(key, tenant, pid, xact); await c.query("SELECT set_config('vd.tenant', $1, true), set_config('vd.proof', $2, true)", [tenant, proof]); return proof;
}
async function as(tenant, fn, pool = () => app) {
  const c = await pool().connect(); try { await c.query("BEGIN"); if (tenant !== undefined) await declare(c, tenant || ""); const r = await fn(c); await c.query("COMMIT"); return r; }
  catch (e) { try { await c.query("ROLLBACK"); } catch { /* gone */ } throw e; } finally { c.release(); }
}
const keys = async (tenant, sql = "SELECT key FROM vd_kv ORDER BY key") => (await as(tenant, (c) => c.query(sql))).rows.map((r) => r.key);

test("RLS-1: a company context sees only its own rows (SELECT * with no WHERE at all)", { skip }, async () => {
  assert.deepEqual(await keys("acme-corp"), ["t/acme-corp/a1", "t/acme-corp/a2"]);
  assert.deepEqual(await keys("globex-inc"), ["t/globex-inc/g1"]);
});
test("RLS-2: without a proof nothing is visible; the proven global context sees only the global rows", { skip }, async () => {
  assert.deepEqual(await keys(undefined), []); assert.deepEqual(await keys(null), ["global/reg1"]);
});
test("RLS-3: an unknown company or a weird tenant string sees nothing, and a quote in the tenant string is just text", { skip }, async () => {
  assert.deepEqual(await keys("nobody-inc"), []); assert.deepEqual(await keys("acme-corp' OR '1'='1"), []); assert.deepEqual(await keys("%"), []); assert.deepEqual(await keys("t"), []);
});
test("RLS-4: SQL that targets another company by key finds nothing (read, count, aggregate, subquery, join, CTE)", { skip }, async () => {
  const one = async (sql) => (await as("acme-corp", (c) => c.query(sql))).rows;
  assert.deepEqual(await one("SELECT key FROM vd_kv WHERE key LIKE 't/globex-inc/%'"), []);
  assert.deepEqual(await one("SELECT tenant_id FROM vd_kv WHERE tenant_id = 'globex-inc'"), []);
  assert.equal((await one("SELECT count(*)::int AS n FROM vd_kv"))[0].n, 2);
  assert.deepEqual(await one("SELECT key FROM vd_kv WHERE key IN (SELECT key FROM vd_kv WHERE tenant_id <> 'acme-corp')"), []);
  assert.deepEqual(await one("WITH x AS (SELECT * FROM vd_kv) SELECT a.key FROM x a JOIN vd_kv b ON b.key = a.key WHERE a.tenant_id = 'globex-inc'"), []);
  assert.deepEqual(await one("SELECT DISTINCT tenant_id FROM vd_kv"), [{ tenant_id: "acme-corp" }]);
});
test("RLS-5: writes into another company are refused (INSERT), and UPDATE/DELETE of its rows touch 0 rows", { skip }, async () => {
  await assert.rejects(() => as("acme-corp", (c) => c.query("INSERT INTO vd_kv (key, value, etag) VALUES ('t/globex-inc/evil', '{}', 'x')")), (e) => e.code === "42501");
  const u = await as("acme-corp", (c) => c.query("UPDATE vd_kv SET value = '{\"hacked\":1}' WHERE key = 't/globex-inc/g1'")); assert.equal(u.rowCount, 0);
  const d = await as("acme-corp", (c) => c.query("DELETE FROM vd_kv WHERE tenant_id = 'globex-inc'")); assert.equal(d.rowCount, 0);
  assert.deepEqual(await keys("globex-inc"), ["t/globex-inc/g1"]); assert.equal((await as("globex-inc", (c) => c.query("SELECT value FROM vd_kv WHERE key='t/globex-inc/g1'"))).rows[0].value.hacked, undefined);
});
test("RLS-6: a row cannot be MOVED to another company by rewriting its key", { skip }, async () => {
  await assert.rejects(() => as("acme-corp", (c) => c.query("UPDATE vd_kv SET key = 't/globex-inc/stolen' WHERE key = 't/acme-corp/a1'")), (e) => e.code === "42501");
  await assert.rejects(() => as("acme-corp", (c) => c.query("UPDATE vd_kv SET key = 'global/stolen' WHERE key = 't/acme-corp/a1'")), (e) => e.code === "42501");
  assert.deepEqual(await keys("acme-corp"), ["t/acme-corp/a1", "t/acme-corp/a2"]);
});
test("RLS-7: no company context cannot write a company row, a company context cannot write a global row", { skip }, async () => {
  await assert.rejects(() => as(undefined, (c) => c.query("INSERT INTO vd_kv (key, value, etag) VALUES ('t/acme-corp/x', '{}', 'x')")), (e) => e.code === "42501");
  await assert.rejects(() => as("acme-corp", (c) => c.query("INSERT INTO vd_kv (key, value, etag) VALUES ('global/from-tenant', '{}', 'x')")), (e) => e.code === "42501");
});
test("RLS-8: the declared company is TRANSACTION-local: the next transaction on the same connection starts with none", { skip }, async () => {
  const c = await app.connect(); try {
    for (const end of ["COMMIT", "ROLLBACK"]) {
      await c.query("BEGIN"); await declare(c, "acme-corp"); assert.equal((await c.query("SELECT count(*)::int n FROM vd_kv")).rows[0].n, 2); await c.query(end);
      assert.deepEqual((await c.query("SELECT key FROM vd_kv")).rows, [], "autocommit statement after " + end);
    }
  } finally { c.release(); }
});
test("RLS-9: the runtime role cannot switch off or bypass the policy", { skip }, async () => {
  const r = await app.query("SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication FROM pg_roles WHERE rolname = current_user");
  assert.deepEqual(r.rows[0], { rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false });
  for (const sql of ["ALTER TABLE vd_kv DISABLE ROW LEVEL SECURITY", "ALTER TABLE vd_kv NO FORCE ROW LEVEL SECURITY", "DROP POLICY vd_app_rows ON vd_kv", "TRUNCATE vd_kv", "DROP TABLE vd_kv", "CREATE POLICY p ON vd_kv USING (true)", "ALTER TABLE vd_kv OWNER TO vd_app", "CREATE TABLE evil (x int)", "SET ROLE vd_owner", "SET ROLE vd_backup", "SET ROLE vd_restore", "SET SESSION AUTHORIZATION vd_owner"])
    await assert.rejects(() => app.query(sql), (e) => /permission denied|must be owner|must be superuser|not permitted|permission/i.test(e.message), sql);
  await app.query("GRANT ALL ON vd_kv TO PUBLIC");   // a non-owner's GRANT is a no-op with a warning: prove nothing changed
  assert.deepEqual((await app.query("SELECT privilege_type FROM information_schema.table_privileges WHERE table_name='vd_kv' AND grantee = 'vd_app' ORDER BY 1")).rows.map((r) => r.privilege_type), ["DELETE", "INSERT", "SELECT", "UPDATE"]);
  assert.equal((await app.query("SELECT count(*)::int n FROM information_schema.table_privileges WHERE table_name='vd_kv' AND grantee = 'PUBLIC'")).rows[0].n, 0);
  /* row_security = off makes a policy-protected query FAIL, it does not disable the policy */
  const c = await app.connect(); try { await c.query("SET row_security = off"); await assert.rejects(() => c.query("SELECT * FROM vd_kv"), /row-level security/i); } finally { try { await c.query("RESET row_security"); } catch { /* ignore */ } c.release(); }
});
test("RLS-10: tenant_id is GENERATED from the key: it cannot be supplied or edited, and malformed company keys are rejected by the database", { skip }, async () => {
  await assert.rejects(() => as("acme-corp", (c) => c.query("INSERT INTO vd_kv (key, tenant_id, value, etag) VALUES ('t/acme-corp/z', 'globex-inc', '{}', 'x')")), /generated|cannot insert/i);
  await assert.rejects(() => as("acme-corp", (c) => c.query("UPDATE vd_kv SET tenant_id = 'globex-inc' WHERE key = 't/acme-corp/a1'")), /generated|cannot update|only be updated to DEFAULT/i);
  for (const bad of ["t/ab/x", "t//x", "t/-x-y/x", "t/acme-corp/../x", "t/ac me/x", "t/", "../x", "a//b"]) await assert.rejects(() => as(undefined, (c) => c.query("INSERT INTO vd_kv (key, value, etag) VALUES ($1, '{}', 'x')", [bad])), (e) => ["23514", "42501"].includes(e.code), bad);
  await assert.rejects(() => as("acme-corp", (c) => c.query("INSERT INTO vd_kv (key, value, etag) VALUES ('t/acme-corp/e', '{}', '')")), (e) => e.code === "23514");
});
test("RLS-11: the backup role reads every company and can change NOTHING; the restore role (operator only) reads, inserts, and can not update or delete", { skip }, async () => {
  const all = (await backup.query("SELECT key FROM vd_kv ORDER BY key")).rows.map((r) => r.key); assert.deepEqual(all, ["global/reg1", "t/acme-corp/a1", "t/acme-corp/a2", "t/globex-inc/g1"]);
  for (const sql of ["INSERT INTO vd_kv (key, value, etag) VALUES ('t/acme-corp/squat', '{}', 'r1')", "INSERT INTO vd_kv (key, value, etag) VALUES ('global/squat', '{}', 'r1')", "UPDATE vd_kv SET value = '{}'", "DELETE FROM vd_kv", "TRUNCATE vd_kv"]) await assert.rejects(() => backup.query(sql), (e) => e.code === "42501", sql);
  const restore = new pg.Pool(server.conn(server.roles.restore)); try {
    assert.equal((await restore.query("SELECT count(*)::int n FROM vd_kv")).rows[0].n, 4);
    await restore.query("INSERT INTO vd_kv (key, value, etag) VALUES ('t/acme-corp/restored', '{}', 'r1')");
    for (const sql of ["UPDATE vd_kv SET value = '{}'", "DELETE FROM vd_kv", "TRUNCATE vd_kv"]) await assert.rejects(() => restore.query(sql), (e) => e.code === "42501", sql);
  } finally { await restore.end(); }
  assert.deepEqual(await keys("acme-corp"), ["t/acme-corp/a1", "t/acme-corp/a2", "t/acme-corp/restored"]);
  await as("acme-corp", (c) => c.query("DELETE FROM vd_kv WHERE key = 't/acme-corp/restored'"));
});
test("RLS-14 (W1): SQL injected into a vd_app session can NOT declare another company (changed setting, forged, replayed, mid-statement)", { skip }, async () => {
  const inAcme = (sql) => as("acme-corp", async (c) => { await c.query("SELECT set_config('vd.tenant','globex-inc',true)"); return (await c.query(sql)).rows; });
  assert.deepEqual(await inAcme("SELECT key FROM vd_kv"), [], "switching the setting after the proof: nothing");
  assert.deepEqual(await as("acme-corp", async (c) => { await c.query("SELECT set_config('vd.tenant','',true)"); return (await c.query("SELECT key FROM vd_kv")).rows; }), [], "not even the global rows");
  for (const sql of ["SELECT key FROM vd_kv WHERE set_config('vd.tenant','globex-inc',true) IS NOT NULL", "WITH s AS MATERIALIZED (SELECT set_config('vd.tenant','globex-inc',true) AS x) SELECT v.key FROM s, vd_kv v", "SELECT v.key FROM (SELECT set_config('vd.tenant','globex-inc',true) AS x OFFSET 0) s, vd_kv v WHERE s.x IS NOT NULL", "SELECT key FROM vd_kv UNION ALL SELECT set_config('vd.tenant','globex-inc',true) UNION ALL SELECT key FROM vd_kv"]) {
    const rows = (await as("acme-corp", (c) => c.query(sql))).rows.map((r) => r.key);
    assert.deepEqual(rows.filter((k) => k.startsWith("t/globex-inc/") || k.startsWith("global/")), [], sql);
  }
  await assert.rejects(() => as("acme-corp", async (c) => { await c.query("SELECT set_config('vd.tenant','globex-inc',true)"); await c.query("INSERT INTO vd_kv (key, value, etag) VALUES ('t/globex-inc/evil2', '{}', 'x')"); }), (e) => e.code === "42501");
  const c = await app.connect(); try {
    await c.query("BEGIN"); const old = await declare(c, "globex-inc"); await c.query("COMMIT");
    await c.query("BEGIN"); await c.query("SELECT set_config('vd.tenant','globex-inc',true), set_config('vd.proof',$1,true)", [old]); assert.deepEqual((await c.query("SELECT key FROM vd_kv")).rows, [], "replayed on the same connection, later transaction"); await c.query("ROLLBACK");
    await c.query("BEGIN"); await declare(c, "globex-inc", { kid: "t1", key: Buffer.alloc(32, 1) }); assert.deepEqual((await c.query("SELECT key FROM vd_kv")).rows, [], "forged with another key"); await c.query("ROLLBACK");
  } finally { c.release(); }
  for (const sql of ["SELECT * FROM vd_rls_key", "INSERT INTO vd_rls_key VALUES ('x', decode(repeat('00',64),'hex'), decode(repeat('00',64),'hex'))", "UPDATE vd_rls_key SET kid = 'z'", "DELETE FROM vd_rls_key", "CREATE OR REPLACE FUNCTION public.vd_proven_tenant() RETURNS text LANGUAGE sql AS $$SELECT 'globex-inc'$$", "DROP FUNCTION public.vd_proven_tenant() CASCADE"])
    await assert.rejects(() => app.query(sql), (e) => /permission denied|must be owner/i.test(e.message), sql);
  await assert.rejects(() => backup.query("SELECT * FROM vd_rls_key"), (e) => e.code === "42501");
});
test("RLS-15: the runtime, backup and restore roles can not connect to the cluster's other databases (postgres, template1)", { skip }, async () => {
  for (const role of [server.roles.app, server.roles.backup, server.roles.restore]) for (const db of ["postgres", "template1"]) { const c = new pg.Client(server.conn(role, db)); await assert.rejects(() => c.connect(), /permission denied|not permitted|CONNECT/i, role + " -> " + db); await c.end().catch(() => {}); }
});
test("RLS-12: FORCE ROW LEVEL SECURITY: even the table OWNER sees no row (it has no policy), so a leaked owner password does not expose the data directly", { skip }, async () => {
  assert.equal((await owner.query("SELECT count(*)::int n FROM vd_kv")).rows[0].n, 0);
  const f = (await owner.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'vd_kv'::regclass")).rows[0]; assert.deepEqual(f, { relrowsecurity: true, relforcerowsecurity: true });
});
test("RLS-13: planner paths cannot leak: LIMIT/ORDER/EXPLAIN-free index scans respect the policy for 2000 rows across 20 companies", { skip }, async () => {
  for (let t = 0; t < 20; t++) { const name = "bulk-co-" + String(t).padStart(2, "0"); await as(name, async (c) => { for (let i = 0; i < 100; i++) await c.query("INSERT INTO vd_kv (key, value, etag) VALUES ($1, '{}', 'e')", [`t/${name}/k${i}`]); }); }
  for (const t of [0, 7, 19]) { const name = "bulk-co-" + String(t).padStart(2, "0"); const rows = await keys(name); assert.equal(rows.length, 100); assert.ok(rows.every((k) => k.startsWith(`t/${name}/`))); }
  assert.equal((await as("bulk-co-03", (c) => c.query("SELECT count(*)::int n FROM vd_kv WHERE key >= 't/' AND key < 'u'"))).rows[0].n, 100);
});

/* migrations */
const mig = async (name, fn) => {
  const roles = server.roles; await provision((db) => new pg.Pool(server.adminConn(db)), { database: name, roles, passwords: server.passwords });
  const o = new pg.Pool(server.conn(roles.owner, name)); try { return await fn(o, roles); } finally { await o.end(); }
};
test("MIG-1: running migrate twice applies once; a concurrent pair of runners applies once and both succeed", { skip }, async () => {
  await mig("mig_one", async (o, roles) => {
    const [a, b] = await Promise.all([migrate(o, { roles }), migrate(o, { roles })]); assert.equal(a.applied.length + b.applied.length, MIGRATIONS.length);
    assert.deepEqual((await migrate(o, { roles })).applied, []); assert.equal((await o.query("SELECT count(*)::int n FROM vd_migrations")).rows[0].n, MIGRATIONS.length);
  });
});
test("MIG-2: an edited migration that was already applied is refused (checksum_mismatch); a database newer than the code is refused (db_is_newer)", { skip }, async () => {
  await mig("mig_two", async (o, roles) => {
    await migrate(o, { roles });
    await assert.rejects(() => migrate(o, { roles, migrations: [{ id: MIGRATIONS[0].id, sql: (r) => MIGRATIONS[0].sql(r) + "\n-- edited" }, ...MIGRATIONS.slice(1)] }), /checksum_mismatch/);
    await assert.rejects(() => migrate(o, { roles, migrations: [] }), /db_is_newer/);
  });
});
test("MIG-3: a failing migration is rolled back completely and is not recorded", { skip }, async () => {
  await mig("mig_three", async (o, roles) => {
    const bad = { id: "900_bad", sql: () => "CREATE TABLE half_done (x int); SELECT 1/0;" };
    await assert.rejects(() => migrate(o, { roles, migrations: [bad] }), /migration_failed:900_bad/);
    assert.equal((await o.query("SELECT to_regclass('half_done') AS t")).rows[0].t, null); assert.equal((await o.query("SELECT count(*)::int n FROM vd_migrations")).rows[0].n, 0);
  });
});
test("MIG-4: roles must be valid, distinct identifiers; provisioning refuses weak passwords", { skip }, async () => {
  const o = new pg.Pool(server.conn(server.roles.owner)); try {
    await assert.rejects(() => migrate(o, { roles: { owner: "a", app: "b", backup: "c" } }), /bad_roles/); await assert.rejects(() => migrate(o, { roles: { owner: "vd_owner", app: "vd_owner", backup: "vd_backup" } }), /roles_must_differ/);
    await assert.rejects(() => migrate(o, { roles: { owner: "vd_owner", app: 'vd_app"; DROP TABLE vd_kv; --', backup: "vd_backup" } }), /bad_roles/);
  } finally { await o.end(); }
  await assert.rejects(() => provision(() => null, { roles: server.roles, passwords: { vd_owner: "short", vd_app: "short", vd_backup: "short" } }), /weak_password/);
});
test("MIG-5: provisioning twice (idempotent) keeps data and the roles keep their limits", { skip }, async () => {
  await provision((db) => new pg.Pool(server.adminConn(db)), { database: "velohood", roles: server.roles, passwords: server.passwords });
  assert.deepEqual(await keys("acme-corp"), ["t/acme-corp/a1", "t/acme-corp/a2"]);
  const r = await owner.query("SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('vd_owner','vd_app','vd_backup')"); assert.ok(r.rows.every((x) => !x.rolsuper && !x.rolbypassrls));
});
test("MIG-6 (W1): upgrade from 001 keeps the data; SQL HMAC equals Node's; a second key works during rotation and the old one can be retired; provider API roles get nothing", { skip }, async () => {
  const adm = new pg.Pool(server.adminConn()); await adm.query("CREATE ROLE anon NOLOGIN").catch(() => {});
  try {
    await mig("mig_six", async (o, roles) => {
      await o.query("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon");
      await migrate(o, { roles, migrations: MIGRATIONS.slice(0, 1) });
      const a = new pg.Pool(server.conn(roles.app, "mig_six")); try {
        const c = await a.connect(); try { await c.query("BEGIN"); await c.query("SELECT set_config('vd.tenant','acme-corp',true)"); await c.query("INSERT INTO vd_kv (key, value, etag) VALUES ('t/acme-corp/old', '{}', 'e')"); await c.query("COMMIT"); } finally { c.release(); }
        assert.deepEqual((await migrate(o, { roles, proofKey: PROOF_KEY })).applied, ["002_tenant_proof"]);
        const open = (k) => createPgStore({ pool: a, proofKey: k }).forTenant("acme-corp").list("t/acme-corp/");
        assert.equal((await open(PROOF_KEY)).length, 1);
        const next = { kid: "t2", key: Buffer.alloc(100, 9) };   // longer than one SHA-256 block: the hashed-key branch of HMAC
        assert.equal((await open(next)).length, 0, "not installed yet");
        await migrate(o, { roles, proofKey: next }); assert.equal((await open(next)).length, 1); assert.equal((await open(PROOF_KEY)).length, 1, "both during rotation");
        await assert.rejects(() => migrate(o, { roles, proofKey: next, retireProofKid: "t2" }), /cannot_retire_current/);
        await migrate(o, { roles, proofKey: next, retireProofKid: "t1" }); assert.equal((await open(PROOF_KEY)).length, 0); assert.equal((await open(next)).length, 1);
        assert.equal((await o.query("SELECT has_table_privilege('anon','public.vd_rls_key','SELECT') OR has_table_privilege('anon','public.vd_kv','SELECT') AS x")).rows[0].x, false);
      } finally { await a.end(); }
    });
  } finally { await adm.end(); }
});
test("RLS-16 (W1 review): the runtime role cannot create temporary objects; even if a database grants TEMP again, a planted temp view or type does not capture the store", { skip }, async () => {
  const planted = "CREATE TEMP VIEW vd_kv AS SELECT 't/acme-corp/planted'::text AS key, '{}'::json AS value, 'e'::text AS etag, 'acme-corp'::text AS tenant_id";
  await assert.rejects(() => app.query(planted), (e) => e.code === "42501");
  const adm = new pg.Pool(server.adminConn("velohood")), one = new pg.Pool({ ...server.conn(server.roles.app), max: 1 });
  try {
    await adm.query("GRANT TEMPORARY ON DATABASE velohood TO PUBLIC");
    const store = createPgStore({ pool: one, proofKey: PROOF_KEY }); assert.equal((await store.ping()).cannotCreateObjects, false);
    await one.query(planted); await one.query("CREATE DOMAIN pg_temp.json AS pg_catalog.text"); await one.query("CREATE DOMAIN pg_temp.text AS pg_catalog.text CHECK (false)");
    const a = store.forTenant("acme-corp"); assert.equal(await a.putIfNew("t/acme-corp/a-temp", { x: 1 }), true);
    assert.deepEqual((await a.list("t/acme-corp/")).map((e) => e.key), ["t/acme-corp/a-temp", "t/acme-corp/a1", "t/acme-corp/a2"]); assert.deepEqual((await a.get("t/acme-corp/a-temp")).value, { x: 1 });
  } finally { await one.end(); await adm.query("REVOKE TEMPORARY ON DATABASE velohood FROM PUBLIC"); await adm.end(); await as("acme-corp", (c) => c.query("DELETE FROM vd_kv WHERE key = 't/acme-corp/a-temp'")); }
});
