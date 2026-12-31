/* M1: the REAL composition root (lib/platform/app.mjs) running on the RLS-protected Postgres store: bootstrap, activation, login (access key + TOTP), a ticket written, a restart.
   Evidence: [simulated] T0, real PostgreSQL server on loopback, real HTTP server; everything else as in the other simulated tests. Not a deployment, not Supabase, not a real network. */
import test, { before, after } from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import crypto from "node:crypto";
import { buildApp, bootstrapOwner, openStores } from "../lib/platform/app.mjs";
import { pgConfigFromEnv } from "../lib/store/pg-config.mjs";
import { migrate, provision } from "../lib/store/pg-migrate.mjs";
import { totpAt, stepOf } from "../lib/platform/totp.mjs";
import { injected } from "../tools/start.mjs";
import { pgAvailable, pgRequired, startPg, provisioned, pg, PROOF_KEY, PROOF_ENV } from "./helpers/pg-fixture.mjs";

const HAVE_PG = pgAvailable(), skip = HAVE_PG ? false : "no PostgreSQL server binaries";
if (!HAVE_PG && pgRequired()) test("PG-REQUIRED: server binaries present", () => assert.fail("VELODESK_REQUIRE_PG=1 but no PostgreSQL server binaries found"));
let server, url;
before(async () => { if (!HAVE_PG) return; server = await startPg(); await provisioned(server, { migrate, provision }); url = `postgres://vd_app:${server.passwords.vd_app}@127.0.0.1:${server.port}/velohood`; });
after(async () => { if (server) await server.stop(); });
const envFor = () => ({ VD_STORE: "postgres", VD_PG_URL: url, VD_RLS_KEY: PROOF_ENV, VD_STORE_KEYS: "k1:" + crypto.randomBytes(32).toString("base64"), VD_STORE_KEY_CURRENT: "k1" });

test("APG-1: the server boots on Postgres, an owner logs in with access key + TOTP, a ticket is stored ENCRYPTED and tagged with its company by the database", { skip }, async () => {
  const env = { ...envFor(), VD_OPS: "1" }; let clock = Date.now(); const now = () => clock, tick = () => (clock += 31_000);
  const s = openStores({ dataDir: "unused", env }); const owner = await bootstrapOwner({ store: s.store, login: "owner1", now }); await s.file.close(); assert.equal(owner.ok, true);
  let app = await buildApp({ ...injected, env, dataDir: "unused", now }); let a = await app.listen(0); let base = "http://127.0.0.1:" + a.port, cookie = "", csrf = "";
  const call = async (method, p, body) => { const h = { origin: base }; if (cookie) h.cookie = cookie; if (body !== undefined) h["content-type"] = "application/json"; if (csrf) h["x-csrf"] = csrf; const r = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }); const sc = r.headers.getSetCookie?.() || []; if (sc.length) cookie = sc[0].split(";")[0]; const t = await r.text(); let d = null; try { d = JSON.parse(t); } catch { /* */ } return { status: r.status, data: d, text: t }; };
  try {
    const st = await call("POST", "/api/auth/activate/start", { code: owner.activationCode }); assert.equal(st.status, 200);
    tick(); assert.equal((await call("POST", "/api/auth/activate/confirm", { code: owner.activationCode, totp: totpAt(st.data.totpSecret, stepOf(now())) })).status, 200);
    tick(); const lg = await call("POST", "/api/auth/login", { login: "owner1", accessKey: st.data.accessKey, totp: totpAt(st.data.totpSecret, stepOf(now())) }); assert.equal(lg.status, 200); csrf = lg.data.csrf;
    const sentence = "my PC does not start any more PLAINTEXT-MARKER-" + crypto.randomBytes(4).toString("hex");
    const t = await call("POST", "/api/ops/intake", { payload: { description: sentence } }); assert.equal(t.status, 201, t.text);
    /* look at the database as the BACKUP role (reads every company): no plaintext, company rows carry tenant_id, global rows do not */
    const bk = new pg.Pool(server.conn(server.roles.backup)); try {
      const rows = (await bk.query("SELECT key, tenant_id, value::text AS v FROM vd_kv")).rows; assert.ok(rows.length > 10);
      assert.equal(rows.some((r) => r.v.includes("PLAINTEXT-MARKER")), false, "no plaintext of the ticket in the database");
      assert.ok(rows.filter((r) => r.key.startsWith("t/")).every((r) => r.tenant_id && r.key.startsWith("t/" + r.tenant_id + "/"))); assert.ok(rows.some((r) => r.key.startsWith("t/velodesk-owner/")), "company rows exist"); assert.ok(rows.filter((r) => !r.key.startsWith("t/")).every((r) => r.tenant_id === null));
    } finally { await bk.end(); }
    /* restart: a NEW server process-equivalent reads the same database and the old session secret / keys still work (login again with the same access key) */
    await app.close(); cookie = ""; csrf = ""; app = await buildApp({ ...injected, env, dataDir: "unused", now }); a = await app.listen(0); base = "http://127.0.0.1:" + a.port;
    tick(); const again = await call("POST", "/api/auth/login", { login: "owner1", accessKey: st.data.accessKey, totp: totpAt(st.data.totpSecret, stepOf(now())) }); assert.equal(again.status, 200, again.text); csrf = again.data.csrf;
    assert.equal((await call("GET", "/api/ops/report")).status, 200);
    const rz = await fetch(base + "/readyz"); assert.equal(rz.status, 200); assert.deepEqual(await rz.json(), { ready: true });
  } finally { await app.close(); }
});
test("APG-2: with the database unreachable the server REFUSES to start (nothing is served from memory)", { skip }, async () => {
  const env = { ...envFor(), VD_PG_URL: `postgres://vd_app:${server.passwords.vd_app}@127.0.0.1:1/velohood` };
  await assert.rejects(() => buildApp({ ...injected, env, dataDir: "unused" }));
});
test("APG-3: pg config: remote host needs TLS, admin roles are refused, bad values refused, loopback may be plain", () => {
  const ok = (u, extra = {}) => pgConfigFromEnv({ VD_PG_URL: u, ...extra });
  assert.equal(ok("postgres://vd_app:secretsecretsecret@127.0.0.1:5432/velohood").ssl, false);
  const remote = ok("postgres://vd_app:secretsecretsecret@db.eu.example.com/velohood"); assert.equal(remote.ssl.rejectUnauthorized, true); assert.equal(remote.port, 5432); assert.equal(remote.statement_timeout, 15000);
  for (const m of ["disable", "allow", "prefer"]) assert.throws(() => ok(`postgres://vd_app:secretsecretsecret@db.eu.example.com/velohood?sslmode=${m}`), /needs TLS/);
  for (const u of ["", "mysql://a:b@h/d", "postgres://vd_app@h/d", "postgres://:pw@h/d", "postgres://vd_app:pw@h", "not a url"]) assert.throws(() => ok(u), /refused/, u);
  for (const user of ["postgres", "vdadmin", "root", "vd_owner", "vd_backup", "vd_restore", "Postgres"]) assert.throws(() => ok(`postgres://${user}:secretsecretsecret@127.0.0.1/velohood`), /runtime role/, user);
  assert.throws(() => ok("postgres://vd_app:x@127.0.0.1/velohood", { VD_PG_POOL: "0" }), /VD_PG_POOL/); assert.throws(() => ok("postgres://vd_app:x@127.0.0.1/velohood", { VD_PG_POOL: "abc" }), /VD_PG_POOL/);
  assert.throws(() => ok("postgres://vd_app:x@db.example.com/velohood", { VD_PG_CA: "/no/such/file" }), /VD_PG_CA/);
  assert.equal(ok("postgres://vd_app:p%40ss%3Aw@127.0.0.1/velohood").password, "p@ss:w");
  const v6 = ok("postgres://vd_app:secretsecretsecret@[::1]:5432/velohood"); assert.equal(v6.host, "::1", "brackets removed for the driver"); assert.equal(v6.ssl, false, "::1 is loopback");
  assert.equal(ok("postgres://vd_app:x@[2001:db8::1]/velohood").ssl.rejectUnauthorized, true, "a remote IPv6 host needs TLS");
});
test("APG-4: an unknown VD_STORE value is refused", () => { assert.throws(() => openStores({ dataDir: "x", env: { VD_STORE: "mongo" } }), /VD_STORE must be/); });
