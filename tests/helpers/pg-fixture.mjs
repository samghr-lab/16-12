/* M1: a REAL, throw-away PostgreSQL server for tests (T0 Linux / T1 Windows runner). No mocks: the contract tests, RLS tests, backup and rotation tests all run against it.
   Needs the server binaries (initdb, pg_ctl): VELODESK_PG_BIN=<dir>, else the Debian/Ubuntu postgresql directory under /usr/lib, else PATH.
   initdb refuses to run as root, so on Linux-as-root the cluster is created and started as the "postgres" OS user (runuser). Listens on 127.0.0.1 only, random port,
   scram-sha-256 for every connection (passwords are random, per run). VELODESK_REQUIRE_PG=1 turns "no server binaries" into a failure instead of a skip. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
let pgPkg = null; try { pgPkg = createRequire(import.meta.url)("pg"); } catch { /* not installed: the PostgreSQL tests skip (or fail under VELODESK_REQUIRE_PG=1) */ }

const exe = (n) => (process.platform === "win32" ? n + ".exe" : n);
function findBin() {
  const cands = [];
  if (process.env.VELODESK_PG_BIN) cands.push(process.env.VELODESK_PG_BIN);
  if (process.platform === "win32") { const root = path.join(process.env.ProgramFiles || "C:\\Program Files", "PostgreSQL"); try { for (const v of fs.readdirSync(root).sort().reverse()) cands.push(path.join(root, v, "bin")); } catch { /* none */ } }
  else { try { for (const v of fs.readdirSync("/usr/lib/postgresql").sort((a, b) => Number(b) - Number(a))) cands.push("/usr/lib/postgresql/" + v + "/bin"); } catch { /* none */ } }
  for (const d of cands) if (fs.existsSync(path.join(d, exe("initdb"))) && fs.existsSync(path.join(d, exe("pg_ctl")))) return d;
  return null;
}
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); s.on("error", rej); });
const isRoot = () => typeof process.getuid === "function" && process.getuid() === 0;

export function pgAvailable() { return !!pgPkg && !!findBin(); }
export const pgRequired = () => process.env.VELODESK_REQUIRE_PG === "1";

/* returns { port, admin: {user,password,database}, roles: {...}, url(role), stop() } */
export async function startPg() {
  const bin = findBin(); if (!bin) throw new Error("no_pg_binaries");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vd-pg-")); fs.chmodSync(dir, 0o755);
  const asPg = isRoot();
  if (asPg) { const r = spawnSync("chown", ["postgres", dir]); if (r.status !== 0) throw new Error("chown_failed"); }
  const run = (cmd, args, opts = {}) => {
    const full = path.join(bin, exe(cmd));
    /* pg_ctl start leaves the server running in the background; if it inherited OUR pipes, spawnSync would wait for them to close forever (seen on Windows). Its output goes to the -l log file. */
    if (cmd === "pg_ctl" && args.includes("start")) opts = { ...opts, stdio: "ignore" };
    opts = { timeout: 120_000, ...opts };
    const r = asPg ? spawnSync("runuser", ["-u", "postgres", "--", full, ...args], { encoding: "utf8", ...opts }) : spawnSync(full, args, { encoding: "utf8", ...opts });
    if (r.status !== 0) { let log = ""; try { log = fs.readFileSync(path.join(dir, "server.log"), "utf8").slice(-600); } catch { /* no log yet */ } throw new Error(cmd + "_failed: " + String(r.stderr || r.stdout || r.error).slice(0, 600) + " | " + log); } return r;
  };
  const pw = () => crypto.randomBytes(18).toString("base64url");
  const adminPw = pw(), pwfile = path.join(dir, "pw"); fs.writeFileSync(pwfile, adminPw + "\n"); if (asPg) spawnSync("chown", ["postgres", pwfile]);
  const data = path.join(dir, "data"), port = await freePort();
  run("initdb", ["-D", data, "-U", "vdadmin", "--pwfile=" + pwfile, "-A", "scram-sha-256", "-E", "UTF8", "--no-sync"]);
  fs.appendFileSync(path.join(data, "postgresql.conf"), `\nlisten_addresses='127.0.0.1'\nport=${port}\nunix_socket_directories=''\nfsync=off\nsynchronous_commit=off\nfull_page_writes=off\nmax_connections=60\nlog_min_messages=warning\n`);
  run("pg_ctl", ["-D", data, "-l", path.join(dir, "server.log"), "-w", "-t", "60", "start"]);
  const admin = { host: "127.0.0.1", port, user: "vdadmin", password: adminPw, database: "postgres" };
  const roles = { owner: "vd_owner", app: "vd_app", backup: "vd_backup", restore: "vd_restore" }, passwords = { vd_owner: pw(), vd_app: pw(), vd_backup: pw(), vd_restore: pw() };
  let stopped = false;
  const self = {
    dir, port, admin, roles, passwords, logFile: path.join(dir, "server.log"),
    conn: (role, database = "velohood") => ({ host: "127.0.0.1", port, user: role, password: passwords[role], database, max: 6 }),
    adminConn: (database = "postgres") => ({ ...admin, database, max: 3 }),
    async stop() { if (stopped) return; stopped = true; try { run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "-t", "30", "stop"]); } catch { /* already down */ } try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } },
    async restart() { run("pg_ctl", ["-D", data, "-m", "fast", "-w", "-t", "30", "restart", "-l", path.join(dir, "server.log")]); },
  };
  return self;
}

/* Fresh database "vd" with the three roles and the schema applied through the SAME code production uses (lib/store/pg-migrate.mjs). Returns the pool factory pieces. */
export const PROOF_KEY = Object.freeze({ kid: "t1", key: crypto.randomBytes(32) });
export const PROOF_ENV = "t1:" + PROOF_KEY.key.toString("base64");
export async function provisioned(server, { migrate, provision }) {
  await provision((db) => new pg.Pool(server.adminConn(db)), { database: "velohood", roles: server.roles, passwords: server.passwords });
  const owner = new pg.Pool(server.conn(server.roles.owner));
  try { return await migrate(owner, { roles: server.roles, proofKey: PROOF_KEY }); } finally { await owner.end(); }
}
export const pg = pgPkg;
