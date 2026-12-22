/* M1: schema, row level security and grants for the Postgres store. Run as the OWNER role (vd_owner), never as the runtime role.
   - migrations are append-only and checksummed: editing an applied migration is REFUSED (checksum_mismatch), a newer database than this code is REFUSED (db_is_newer);
   - one runner at a time (advisory lock), each migration in its own transaction;
   - roles (none superuser, none BYPASSRLS):  owner   = DDL only, never used by the server
                                               app     = the server at runtime, subject to row level security (one company per transaction)
                                               backup  = the scheduled backup job: READ ONLY, all companies
                                               restore = OPTIONAL, held by the operator only for a restore or drill: read + insert (never update/delete). Insert is a write window into a database,
                                                         so the daily job must not hold it (independent review of PR #17)
   - provision() creates the database and roles for self-hosted/staging use. A managed provider (Supabase, Neon, RDS) creates them in its own console; migrate() works the same. */
import crypto from "node:crypto";

const IDENT = /^[a-z][a-z0-9_]{2,40}$/;
const KINDS = (r) => ["owner", "app", "backup", ...(r && r.restore !== undefined ? ["restore"] : [])];
const checkRoles = (r) => { if (!r || !KINDS(r).every((k) => IDENT.test(String(r[k])))) throw new Error("bad_roles"); if (new Set(KINDS(r).map((k) => r[k])).size !== KINDS(r).length) throw new Error("roles_must_differ"); };
const q = (s) => '"' + s + '"';

export const MIGRATIONS = Object.freeze([
  { id: "001_kv", sql: (r) => `
CREATE TABLE vd_kv (
  key        text COLLATE "C" PRIMARY KEY,
  tenant_id  text GENERATED ALWAYS AS (CASE WHEN key LIKE 't/%' THEN split_part(key, '/', 2) END) STORED,
  value      json NOT NULL,
  etag       text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vd_kv_key_shape CHECK (key ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,230}$' AND key !~ '\\.\\.' AND key !~ '//'),
  CONSTRAINT vd_kv_tenant_shape CHECK (tenant_id IS NULL OR tenant_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$'),
  CONSTRAINT vd_kv_etag_nonempty CHECK (length(etag) > 0)
);
CREATE INDEX vd_kv_tenant_idx ON vd_kv (tenant_id, key);
ALTER TABLE vd_kv ENABLE ROW LEVEL SECURITY;
ALTER TABLE vd_kv FORCE ROW LEVEL SECURITY;
REVOKE ALL ON vd_kv FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON vd_kv TO ${q(r.app)};
GRANT SELECT ON vd_kv TO ${q(r.backup)};${r.restore ? `\nGRANT SELECT, INSERT ON vd_kv TO ${q(r.restore)};` : ""}
CREATE POLICY vd_app_rows ON vd_kv AS PERMISSIVE FOR ALL TO ${q(r.app)}
  USING      (tenant_id IS NOT DISTINCT FROM nullif(current_setting('vd.tenant', true), ''))
  WITH CHECK (tenant_id IS NOT DISTINCT FROM nullif(current_setting('vd.tenant', true), ''));
CREATE POLICY vd_backup_read ON vd_kv AS PERMISSIVE FOR SELECT TO ${q(r.backup)} USING (true);
${r.restore ? `CREATE POLICY vd_restore_read ON vd_kv AS PERMISSIVE FOR SELECT TO ${q(r.restore)} USING (true);\nCREATE POLICY vd_restore_insert ON vd_kv AS PERMISSIVE FOR INSERT TO ${q(r.restore)} WITH CHECK (true);` : ""}` },
]);
const checksum = (m, roles) => crypto.createHash("sha256").update(m.id + "\n" + m.sql(roles)).digest("hex");

/* pool: a pg Pool/Client connected AS THE OWNER role to the target database */
export async function migrate(pool, { roles, migrations = MIGRATIONS } = {}) {
  checkRoles(roles);
  const c = await pool.connect();
  try {
    await c.query("SELECT pg_advisory_lock(727001)");
    await c.query("CREATE TABLE IF NOT EXISTS vd_migrations (id text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Map((await c.query("SELECT id, checksum FROM vd_migrations")).rows.map((r) => [r.id, r.checksum]));
    const known = new Set(migrations.map((m) => m.id));
    for (const id of done.keys()) if (!known.has(id)) throw new Error("db_is_newer:" + id);
    const applied = [];
    for (const m of migrations) {
      const sum = checksum(m, roles);
      if (done.has(m.id)) { if (done.get(m.id) !== sum) throw new Error("checksum_mismatch:" + m.id); continue; }
      try { await c.query("BEGIN"); await c.query(m.sql(roles)); await c.query("INSERT INTO vd_migrations (id, checksum) VALUES ($1, $2)", [m.id, sum]); await c.query("COMMIT"); }
      catch (e) { try { await c.query("ROLLBACK"); } catch { /* connection gone */ } throw new Error("migration_failed:" + m.id + ":" + e.message); }
      applied.push(m.id);
    }
    return { ok: true, applied };
  } finally { try { await c.query("SELECT pg_advisory_unlock(727001)"); } catch { /* released with the session */ } c.release(); }
}

/* Self-hosted / staging: create the three roles and the database. adminPoolFactory(database) -> a pg Pool as a role allowed to CREATE ROLE / DATABASE. Idempotent. */
export async function provision(makePool, { database = "velohood", roles, passwords } = {}) {
  checkRoles(roles); if (!IDENT.test(database)) throw new Error("bad_database");
  for (const k of KINDS(roles)) if (typeof passwords?.[roles[k]] !== "string" || passwords[roles[k]].length < 24) throw new Error("weak_password_for_" + k);
  const admin = makePool("postgres");
  try {
    for (const k of KINDS(roles)) {
      const name = roles[k], ex = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [name]);
      const stmt = (await admin.query(`SELECT format('%s ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L', $1::text, $2::text, $3::text) AS s`, [ex.rowCount ? "ALTER" : "CREATE", name, passwords[name]])).rows[0].s;
      await admin.query(stmt);
    }
    if (!(await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [database])).rowCount) await admin.query(`CREATE DATABASE ${q(database)} OWNER ${q(roles.owner)}`);
    await admin.query(`REVOKE ALL ON DATABASE ${q(database)} FROM PUBLIC`);
    await admin.query(`GRANT CONNECT ON DATABASE ${q(database)} TO ${KINDS(roles).map((k) => q(roles[k])).join(", ")}`);
    /* our roles must not wander into the cluster's other databases (self-hosted/test clusters; a managed provider does its own) */
    for (const other of ["postgres", "template1"]) if (other !== database) await admin.query(`REVOKE CONNECT ON DATABASE ${q(other)} FROM PUBLIC`);
  } finally { await admin.end(); }
  const db = makePool(database);
  try {
    await db.query(`ALTER SCHEMA public OWNER TO ${q(roles.owner)}`);
    await db.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
    await db.query(`GRANT USAGE ON SCHEMA public TO ${KINDS(roles).filter((k) => k !== "owner").map((k) => q(roles[k])).join(", ")}`);
  } finally { await db.end(); }
  return { ok: true };
}
