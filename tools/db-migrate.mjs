/* Apply the database schema (lib/store/pg-migrate.mjs). Run by the operator or CI with the OWNER role, never with the runtime role.
   VD_PG_OWNER_URL=postgres://vd_owner:<pw>@host/velohood  [VD_PG_CA=...]   VD_PG_ROLES=owner,app,backup[,restore]  (default vd_owner,vd_app,vd_backup; add vd_restore as 4th ONLY when migrating the EMPTY drill/restore database)   VD_RLS_KEY=<kid>:<base64> (required: installs the pads the server proves its company against; same value as the server's; a drill database may use a throw-away one)
   --retire-rls-kid=<kid> = remove an old key after the server runs with the new one.   --check = only report what would be applied */
import pg from "pg";
import fs from "node:fs";
import { migrate, MIGRATIONS } from "../lib/store/pg-migrate.mjs";
import { proofKeyFromEnv } from "../lib/store/rls-proof.mjs";
const url = process.env.VD_PG_OWNER_URL; if (!url) { console.error("refused: VD_PG_OWNER_URL is required"); process.exit(2); }
const u = new URL(url), local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(u.hostname);
if (!local && ["disable", "allow", "prefer"].includes(u.searchParams.get("sslmode"))) { console.error("refused: a remote database needs TLS"); process.exit(2); }
const check = process.argv.includes("--check");
let proofKey = null; if (!check) { try { proofKey = proofKeyFromEnv(process.env); } catch (e) { console.error(e.message); process.exit(2); } }
const retireProofKid = (process.argv.find((a) => a.startsWith("--retire-rls-kid=")) || "").split("=")[1] || null;
const [owner, app, backup, restore] = (process.env.VD_PG_ROLES || "vd_owner,vd_app,vd_backup").split(",");
const pool = new pg.Pool({ host: u.hostname, port: u.port ? Number(u.port) : 5432, user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: u.pathname.slice(1), max: 1,
  ssl: local ? false : { rejectUnauthorized: true, minVersion: "TLSv1.2", ...(process.env.VD_PG_CA ? { ca: fs.readFileSync(process.env.VD_PG_CA, "utf8") } : {}) } });
try {
  if (check) { const done = new Set((await pool.query("SELECT id FROM vd_migrations").catch(() => ({ rows: [] }))).rows.map((r) => r.id)); console.log(JSON.stringify({ pending: MIGRATIONS.filter((m) => !done.has(m.id)).map((m) => m.id) })); }
  else console.log(JSON.stringify(await migrate(pool, { roles: { owner, app, backup, ...(restore ? { restore } : {}) }, proofKey, retireProofKid })));
} catch (e) { console.error("failed: " + e.message); process.exitCode = 1; } finally { await pool.end(); }
