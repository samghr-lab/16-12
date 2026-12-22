/* M1: the Postgres connection of the SERVER, from the environment. The server uses the RUNTIME role (row level security applies); it never gets the owner or backup credentials.
     VD_STORE=postgres   VD_PG_URL=postgres://vd_app:<password>@host:5432/velohood   [VD_PG_CA=<path to the CA certificate>]  [VD_PG_POOL=10]
   Rules (refused at start, not at the first query):
   - a remote database is reached over TLS with certificate AND host name verification; "no TLS" is allowed only for a loopback host (development / tests);
   - the URL must name a user and a password, and the user must not be a well-known administrative name (postgres, vdadmin, root, admin, vd_owner, vd_backup);
   - statements and idle transactions have hard time limits so a stuck query cannot hold the server. */
import fs from "node:fs";
import { createRequire } from "node:module";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);
const ADMIN_NAMES = new Set(["postgres", "vdadmin", "root", "admin", "administrator", "vd_owner", "vd_backup", "vd_restore", "supabase_admin"]);

export function pgConfigFromEnv(env, { allowAdminNames = false } = {}) {
  let u; try { u = new URL(String(env.VD_PG_URL || "")); } catch { throw new Error("refused: VD_PG_URL is missing or not a URL"); }
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") throw new Error("refused: VD_PG_URL must be postgres://");
  const user = decodeURIComponent(u.username), password = decodeURIComponent(u.password), database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!user || !password || !database) throw new Error("refused: VD_PG_URL needs user, password and database");
  if (ADMIN_NAMES.has(user.toLowerCase()) && !(allowAdminNames && (user === "vd_backup" || user === "vd_restore"))) throw new Error("refused: the server must connect with the runtime role (row level security), not an administrative one");
  const host = u.hostname.replace(/^\[|\]$/g, ""), local = LOOPBACK.has(host);
  let ssl = false;
  if (!local) {
    if (u.searchParams.get("sslmode") === "disable" || u.searchParams.get("sslmode") === "allow" || u.searchParams.get("sslmode") === "prefer") throw new Error("refused: a remote database needs TLS (sslmode=require or stricter is implied; weaker modes are refused)");
    ssl = { rejectUnauthorized: true, minVersion: "TLSv1.2" };
    if (env.VD_PG_CA) { try { ssl.ca = fs.readFileSync(env.VD_PG_CA, "utf8"); } catch { throw new Error("refused: VD_PG_CA cannot be read"); } }
  }
  const poolSize = env.VD_PG_POOL === undefined ? 10 : Number(env.VD_PG_POOL);
  if (!Number.isInteger(poolSize) || poolSize < 1 || poolSize > 100) throw new Error("refused: VD_PG_POOL must be 1..100");
  return { host, port: u.port ? Number(u.port) : 5432, user, password, database, ssl, max: poolSize, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30_000, statement_timeout: 15_000, idle_in_transaction_session_timeout: 15_000, application_name: "velohood-server" };
}
/* "pg" is loaded ONLY when VD_STORE=postgres: the rest of the platform still runs with Node built-ins only (no npm install needed for the file store, tests, or windows-package) */
export function createPgPool(env) { const cfg = pgConfigFromEnv(env); let pg; try { pg = createRequire(import.meta.url)("pg"); } catch { throw new Error("refused: VD_STORE=postgres needs the 'pg' package (npm ci)"); } const p = new pg.Pool(cfg); p.on("error", () => { /* an idle client died: the next checkout opens a new one */ }); return p; }
