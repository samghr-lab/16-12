/* M1: PostgreSQL implementation of the CAS store contract (lib/store/cas-store.mjs):
     get(key) -> {value, etag}|null   putIfNew(key, v) -> bool   putIfMatch(key, v, etag) -> bool   deleteIfMatch(key, etag) -> bool   list(prefix) -> [{key, value, etag}] sorted by key
   Same contract as the file/memory stores (tests/m1-store-contract.test.mjs runs ONE suite against all of them).

   Isolation (defence in depth, enforced BY THE DATABASE, see lib/store/pg-migrate.mjs):
   - every row whose key starts "t/<tenant>/" has tenant_id = <tenant> (a GENERATED column: the client cannot disagree with the key);
   - the runtime role (vd_app) is subject to row level security: a connection only sees rows of the tenant it declared in the CURRENT TRANSACTION (set_config 'vd.tenant', is_local),
     or, with no tenant declared, only the global rows (tenant_id IS NULL). A forgotten WHERE, a wrong key or a logic bug in application code cannot cross that line.
     The declaration must be PROVEN with an HMAC (VD_RLS_KEY, lib/store/rls-proof.mjs, migration 002): SQL injected into a session of this role can change vd.tenant but cannot forge
     the proof for another company. NOT covered: a compromised server process (it holds the key), a database admin, and injection acting inside the company of its own transaction;
     the store API never builds SQL from caller text (values are bound parameters, keys/prefixes are validated);
   - the base store (createPgStore) has NO tenant: it reaches global registries only. store.forTenant(id) gives the view for one company; scopedStore() uses it automatically.
   - scope "all" is for the backup/restore role (vd_backup, its own policies: read everything, insert only). The server never holds that role's password.
   Failure model: any database error THROWS (callers already treat an exception as deny; strict audit means audit down = no action). There is NO automatic retry of writes: after a dropped
   connection the outcome of a write is unknown and the caller must re-read (retrying putIfNew blindly could report false for a write that did happen). */
import crypto from "node:crypto";
import { checkProofKey, makeProof } from "./rls-proof.mjs";

export const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_\-./]{0,230}$/;
export const TENANT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
const TABLE = "public.vd_kv";   // every name is schema-qualified: a temporary object on a pooled connection must not be able to stand in for ours
const newEtag = () => "p" + crypto.randomBytes(12).toString("hex");
const badKey = (k) => typeof k !== "string" || !KEY_RE.test(k) || k.includes("..") || k.includes("//");
const tenantOfKey = (k) => (k.startsWith("t/") ? k.split("/")[1] : null);
const asJson = (v) => { let s; try { s = JSON.stringify(v); } catch { throw new Error("bad_value"); } if (typeof s !== "string") throw new Error("bad_value"); return s; };

export function createPgStore({ pool, tenantId = null, scope = "app", proofKey = null } = {}) {
  if (!pool || typeof pool.connect !== "function") throw new Error("a pg Pool is required");
  if (tenantId !== null && !TENANT_RE.test(String(tenantId))) throw new Error("bad_tenant");
  if (scope !== "app" && scope !== "all") throw new Error("bad_scope");
  if (scope === "all" && tenantId !== null) throw new Error("scope_all_has_no_tenant");
  if (scope === "app") checkProofKey(proofKey);
  const ctx = tenantId === null ? "" : String(tenantId);
  /* inside an open transaction: declare the company and prove it for THIS backend and THIS transaction */
  async function declare(c) {
    const { pid, xact } = (await c.query("SELECT pg_catalog.pg_backend_pid()::pg_catalog.text AS pid, extract(epoch FROM pg_catalog.transaction_timestamp())::pg_catalog.text AS xact")).rows[0];
    await c.query("SELECT pg_catalog.set_config('vd.tenant', $1, true), pg_catalog.set_config('vd.proof', $2, true)", [ctx, makeProof(proofKey, ctx, pid, xact)]);
  }
  /* fail early with a clear error; the database policy is the real guard and is tested without this check */
  const guard = (k) => {
    if (badKey(k)) throw new Error("bad_key");
    if (scope === "all") return;
    const t = tenantOfKey(k);
    if (t !== null && t !== tenantId) throw new Error("tenant_mismatch");
  };
  async function tx(fn) {
    const c = await pool.connect(); let broken = false;
    /* a backend killed between two statements (restart, failover, idle_in_transaction timeout) emits "error" on this client; without a listener Node would exit the whole process */
    const onErr = () => { broken = true; }; c.on("error", onErr);
    try {
      await c.query("BEGIN");
      if (scope === "app") await declare(c);
      const r = await fn(c); await c.query("COMMIT"); return r;
    } catch (e) { try { await c.query("ROLLBACK"); } catch { broken = true; } throw e; }
    finally { c.removeListener("error", onErr); c.release(broken); }
  }
  const self = {
    tenantId, scope,
    async get(k) { guard(k); return tx(async (c) => { const r = await c.query(`SELECT value, etag FROM ${TABLE} WHERE key = $1`, [k]); return r.rows[0] ? { value: r.rows[0].value, etag: r.rows[0].etag } : null; }); },
    async putIfNew(k, v) { guard(k); const j = asJson(v); return tx(async (c) => (await c.query(`INSERT INTO ${TABLE} (key, value, etag) VALUES ($1, $2::pg_catalog.json, $3) ON CONFLICT (key) DO NOTHING`, [k, j, newEtag()])).rowCount === 1); },
    async putIfMatch(k, v, etag) { guard(k); if (typeof etag !== "string" || !etag) return false; const j = asJson(v); return tx(async (c) => (await c.query(`UPDATE ${TABLE} SET value = $2::pg_catalog.json, etag = $4, updated_at = now() WHERE key = $1 AND etag = $3`, [k, j, etag, newEtag()])).rowCount === 1); },
    async deleteIfMatch(k, etag) { guard(k); if (typeof etag !== "string" || !etag) return false; return tx(async (c) => (await c.query(`DELETE FROM ${TABLE} WHERE key = $1 AND etag = $2`, [k, etag])).rowCount === 1); },
    async list(prefix = "") {
      if (typeof prefix !== "string" || (prefix && (!/^[A-Za-z0-9_\-./]{0,231}$/.test(prefix) || prefix.includes("..")))) throw new Error("bad_key");
      if (scope !== "all" && prefix.startsWith("t/")) { const t = prefix.split("/")[1]; if (t !== tenantId) throw new Error("tenant_mismatch"); }
      return tx(async (c) => (await c.query(`SELECT key, value, etag FROM ${TABLE} WHERE starts_with(key, $1) ORDER BY key COLLATE "C"`, [prefix])).rows.map((r) => ({ key: r.key, value: r.value, etag: r.etag })));
    },
    /* the view of ONE company (RLS tenant = id). Shares the pool. */
    forTenant(id) { if (scope === "all") throw new Error("scope_all_has_no_tenant"); if (typeof id !== "string" || !TENANT_RE.test(id)) throw new Error("bad_tenant"); return createPgStore({ pool, tenantId: id, scope, proofKey }); },
    /* operator only (scope "all"): the companies that have rows, for jobs that must visit every company (key rotation, per-company export) */
    async tenants() { if (scope !== "all") throw new Error("scope_all_required"); const r = await pool.query(`SELECT DISTINCT tenant_id FROM ${TABLE} WHERE tenant_id IS NOT NULL ORDER BY 1`); return r.rows.map((x) => x.tenant_id); },
    /* health: round-trip to the database + what is actually in force: RLS enabled and forced, the tenant policy present with its expected shape, and the CONNECTED ROLE does not bypass RLS (a superuser / BYPASSRLS role must never serve) */
    async ping() {
      const c = await pool.connect(); const onErr = () => {}; c.on("error", onErr);
      try {
        const t = await c.query(`SELECT relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_catalog.pg_class WHERE oid = '${TABLE}'::pg_catalog.regclass`);
        const r = await c.query("SELECT rolsuper OR rolbypassrls AS bypass FROM pg_catalog.pg_roles WHERE rolname = current_user");
        const p = await c.query(`SELECT count(*)::pg_catalog.int4 AS n FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = 'vd_kv' AND policyname = 'vd_app_rows' AND qual LIKE '%vd_proven_tenant%' AND with_check LIKE '%vd_proven_tenant%'`);
        const w = await c.query("SELECT pg_catalog.has_database_privilege(pg_catalog.current_database(), 'TEMPORARY') OR pg_catalog.has_schema_privilege('public', 'CREATE') AS w");
        /* behaviour, not only definitions: an unproven session must see nothing, and OUR key must be accepted */
        let unprovenSeesNothing = false, proofAccepted = false;
        if (scope === "app") {
          try { unprovenSeesNothing = (await c.query(`SELECT 1 FROM ${TABLE} LIMIT 1`)).rowCount === 0; } catch { /* cannot even be probed: not healthy */ }
          await c.query("BEGIN");
          try { await declare(c); proofAccepted = (await c.query("SELECT public.vd_proven_tenant() AS t")).rows[0].t === ctx; }
          catch { /* function or key missing: not accepted */ }
          finally { await c.query("ROLLBACK").catch(() => {}); }
        }
        return { ok: true, rls: !!(t.rows[0] && t.rows[0].rls), forced: !!(t.rows[0] && t.rows[0].forced), roleBypassesRls: !r.rows[0] || r.rows[0].bypass !== false, policyInPlace: p.rows[0].n === 1, unprovenSeesNothing, proofAccepted, cannotCreateObjects: scope !== "app" || w.rows[0].w === false };
      } finally { c.removeListener("error", onErr); c.release(); }
    },
    async close() { await pool.end(); },
  };
  return self;
}
