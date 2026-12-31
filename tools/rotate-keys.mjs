/* Re-seal every record under the CURRENT store key (all companies). Operator tool, run after the server runs with the new key as current. See docs/ops/key-rotation.md.
   Env: VD_PG_URL (runtime role, does the re-sealing), VD_PG_BACKUP_URL (backup role, ONLY to list the companies), VD_STORE_KEYS, VD_STORE_KEY_CURRENT, VD_PG_CA. Exit 0 only when nothing remains under an old key. */
import { createPgPool } from "../lib/store/pg-config.mjs";
import { createPgStore } from "../lib/store/pg-store.mjs";
import { keyringFromEnv } from "../lib/store/encrypted-store.mjs";
import { rotateKeys } from "../lib/store/rotate.mjs";
import pg from "pg";
import { proofKeyFromEnv } from "../lib/store/rls-proof.mjs";
import { pgConfigFromEnv } from "../lib/store/pg-config.mjs";
const url = process.env.VD_PG_BACKUP_URL; if (!url) { console.error("refused: VD_PG_BACKUP_URL is required (backup role, to list companies)"); process.exit(2); }
let ring; try { ring = keyringFromEnv(process.env); } catch (e) { console.error("refused: " + e.message); process.exit(2); }
const appPool = createPgPool(process.env), base = createPgStore({ pool: appPool, proofKey: proofKeyFromEnv(process.env) });
const cfg = pgConfigFromEnv({ ...process.env, VD_PG_URL: url }, { allowAdminNames: true }); const bpool = new pg.Pool(cfg);
try {
  const tenants = await createPgStore({ pool: bpool, scope: "all" }).tenants();
  const views = [{ label: "global", raw: base }, ...tenants.map((t) => ({ label: t, raw: base.forTenant(t) }))];
  const r = await rotateKeys({ views, keys: ring.keys, current: ring.current }); console.log(JSON.stringify({ ...r, companies: tenants.length })); process.exitCode = r.ok ? 0 : 1;
} catch (e) { console.error("failed: " + e.message); process.exitCode = 1; } finally { await appPool.end(); await bpool.end(); }
