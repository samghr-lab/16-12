/* End-to-end validation and measurement on REAL parts: a real PostgreSQL server (RLS), two app processes, a real nginx reverse proxy, devices that sign their requests with their own keys.
   What is NOT real: the devices are this script (no Windows, no hardware), the network is loopback, the telemetry values are chosen by the script. Nothing here says monitoring of a real machine works.
   usage: node tools/validate/e2e-bench.mjs [--offline]   (--offline adds the ~31 minute real-time offline detection run). Writes e2e-result.json. Linux, needs postgres binaries and nginx. */
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { startPg, provisioned, pg, PROOF_ENV } from "../../tests/helpers/pg-fixture.mjs";
import { migrate, provision } from "../../lib/store/pg-migrate.mjs";
import { openStores, bootstrapOwner } from "../../lib/platform/app.mjs";
import { totpAt, stepOf } from "../../lib/platform/totp.mjs";
import { newDeviceKey } from "../../lib/integrity/signed-result.mjs";
import { createAuditChain } from "../../lib/authority/audit-chain.mjs";
import { requestString } from "../../lib/platform/device-auth.mjs";
import { signBytes } from "../../lib/integrity/manifest.mjs";

const ROOT = path.resolve(new URL("../..", import.meta.url).pathname), OFFLINE = process.argv.includes("--offline"), DEVICES = 30;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), out = { startedAt: new Date().toISOString(), checks: {} };
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const pct = (a) => { const s = [...a].sort((x, y) => x - y), at = (q) => Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10; return { n: s.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) }; };
const check = (name, ok, detail) => { out.checks[name] = { ok: !!ok, detail }; console.log((ok ? "PASS " : "FAIL ") + name + " " + JSON.stringify(detail ?? "")); };

/* ---------- database, two app processes, proxy ---------- */
const server = await startPg(); await provisioned(server, { migrate, provision });
const admin = () => new pg.Pool({ ...server.adminConn("velohood"), max: 1 });
const q = async (text) => { const p = admin(); try { return (await p.query(text)).rows; } finally { await p.end(); } };
const dataDir = path.join(server.dir, "data"), pgBin = fs.readdirSync("/usr/lib/postgresql").sort((a, b) => b - a)[0];
const pgctl = (...a) => { const bin = `/usr/lib/postgresql/${pgBin}/bin/pg_ctl`, args = ["-D", dataDir, ...a]; const r = process.getuid() === 0 ? spawnSync("runuser", ["-u", "postgres", "--", bin, ...args], { stdio: "ignore" }) : spawnSync(bin, args, { stdio: "ignore" }); if (r.status !== 0) throw new Error("pg_ctl " + a.join(" ")); };
await q("ALTER SYSTEM SET shared_preload_libraries = 'pg_stat_statements'"); pgctl("restart", "-w", "-l", path.join(dataDir, "..", "server.log")); await q("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");

const proxyPort = await freePort(), origin = "http://127.0.0.1:" + proxyPort, ports = [await freePort(), await freePort()];
const env = { ...process.env, VD_STORE: "postgres", VD_PG_URL: `postgres://vd_app:${server.passwords.vd_app}@127.0.0.1:${server.port}/velohood`, VD_RLS_KEY: PROOF_ENV, VD_STORE_KEYS: "k1:" + crypto.randomBytes(32).toString("base64"), VD_STORE_KEY_CURRENT: "k1",
  VD_OPS: "1", VD_ORIGIN: origin, VD_TRUSTED_PROXIES: "127.0.0.1", VD_SCHEDULER_MS: "2000", VD_SESSION_SECRET: crypto.randomBytes(48).toString("base64") };
const boot = openStores({ dataDir: "unused", env }); const owner = await bootstrapOwner({ store: boot.store, login: "owner1" }); await boot.file.close(); if (!owner.ok) throw new Error("bootstrap " + JSON.stringify(owner));
const appLog = [];
const startApp = (port) => new Promise((res, rej) => { const p = spawn(process.execPath, ["tools/start.mjs"], { cwd: ROOT, env: { ...env, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] }); p.stdout.on("data", (d) => { appLog.push(String(d)); if (String(d).includes("on port")) res(p); }); p.stderr.on("data", (d) => appLog.push(String(d))); p.on("exit", (c) => rej(new Error("app exited " + c + " " + appLog.join("").slice(-500)))); });
const apps = [await startApp(ports[0]), await startApp(ports[1])];
const ng = fs.mkdtempSync(path.join(os.tmpdir(), "vd-ng-"));
fs.writeFileSync(path.join(ng, "nginx.conf"), `daemon off; pid ${ng}/pid; error_log ${ng}/error.log; events { worker_connections 1024; }
http { access_log off; client_body_temp_path ${ng}/b; proxy_temp_path ${ng}/p; fastcgi_temp_path ${ng}/f; uwsgi_temp_path ${ng}/u; scgi_temp_path ${ng}/s;
 upstream app { server 127.0.0.1:${ports[0]} max_fails=1 fail_timeout=2s; server 127.0.0.1:${ports[1]} max_fails=1 fail_timeout=2s; }
 server { listen 127.0.0.1:${proxyPort}; location / { proxy_pass http://app; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_next_upstream error timeout; } } }\n`);
fs.chmodSync(ng, 0o777);
const nginx = spawn("nginx", ["-p", ng, "-c", path.join(ng, "nginx.conf")], { stdio: "ignore" }); await sleep(700);

const samples = [];
const sampler = setInterval(() => { const r = spawnSync("ps", ["-o", "pid=,rss=,pcpu=", "-p", apps.filter((a) => a.exitCode === null && !a.killed).map((a) => a.pid).join(",") || "1"], { encoding: "utf8" }); for (const l of r.stdout.trim().split("\n")) { const [pid, rss, cpu] = l.trim().split(/\s+/).map(Number); if (pid > 1) samples.push({ rssMb: rss / 1024, cpu }); } }, 2000);

/* ---------- people ---------- */
const call = async (who, method, p, body, extra = {}) => {
  const h = { origin, ...extra }; if (who?.cookie) h.cookie = who.cookie; if (body !== undefined) h["content-type"] = "application/json"; if (who?.csrf) h["x-csrf"] = who.csrf;
  const t0 = performance.now(); const r = await fetch(origin + p, { method, headers: h, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body), redirect: "manual" });
  const text = await r.text(); let data = null; try { data = JSON.parse(text); } catch { /* not json */ }
  const sc = r.headers.getSetCookie?.() || []; if (who && sc.length) who.cookie = sc[0].split(";")[0];
  return { status: r.status, data, ms: performance.now() - t0 };
};
const must = (r, code, what) => { if (r.status !== code) throw new Error(what + " " + r.status + " " + JSON.stringify(r.data)); return r.data; };
const nextStep = async () => { const s = stepOf(Date.now()); while (stepOf(Date.now()) === s) await sleep(250); };
let fake = 1; const ipHeader = () => ({ "x-forwarded-for": "198.51.100." + (fake++ % 250 + 1) });
async function activate(people) { // {code, login} -> signed-in sessions; one TOTP step per phase
  for (const p of people) { const st = must(await call(p, "POST", "/api/auth/activate/start", { code: p.code }, ipHeader()), 200, "activate " + p.login); p.secret = st.totpSecret; p.key = st.accessKey; }
  await nextStep(); for (const p of people) must(await call(p, "POST", "/api/auth/activate/confirm", { code: p.code, totp: totpAt(p.secret, stepOf(Date.now())) }, ipHeader()), 200, "confirm " + p.login);
  await nextStep(); for (const p of people) p.csrf = must(await call(p, "POST", "/api/auth/login", { login: p.login, accessKey: p.key, totp: totpAt(p.secret, stepOf(Date.now())) }, ipHeader()), 200, "login " + p.login).csrf;
}
const lead = { login: "owner1", code: owner.activationCode }; await activate([lead]);
await nextStep(); must(await call(lead, "POST", "/api/auth/step-up", { totp: totpAt(lead.secret, stepOf(Date.now())) }), 200, "step-up");
const add = async (who, login, role) => { const d = must(await call(who, "POST", "/api/onboarding", { step: "employee", displayName: login, role, login }), 201, "add " + login); return { login, code: d.activationCode, personId: d.personId }; };
const techs = [await add(lead, "tech1", "technician"), await add(lead, "tech2", "technician"), await add(lead, "tech3", "technician")], emp = await add(lead, "emp1", "employee");
const co = await call(lead, "POST", "/api/onboarding", { step: "company", tenantId: "rival-co", name: "Rival Co", leadName: "Rival Lead", leadLogin: "rival1" });
if (![200, 201].includes(co.status)) throw new Error("company " + co.status + " " + JSON.stringify(co.data));
const rival = { login: "rival1", code: co.data.activationCode };
await activate([...techs, emp, rival]);

/* ---------- devices: enrolled over HTTP, each with its own key ---------- */
async function enrol(who, host) {
  const tk = must(await call(who, "POST", "/api/onboarding", { step: "device_token", deviceClass: "managed", hostname: host }), 201, "token " + host), key = newDeviceKey();
  const en = must(await call(null, "POST", "/api/device/enroll", { token: tk.enrollmentToken, publicKeyPem: key.publicKeyPem, keyStorage: "software", hostname: host }, ipHeader()), 200, "enrol " + host);
  if (en.state !== "active") throw new Error("device not active " + en.state);
  return { id: en.deviceId, key };
}
const send = (dev, p, obj) => { const body = JSON.stringify(obj), ts = Date.now(), nonce = crypto.randomBytes(18).toString("base64url"); return call(null, "POST", p, body, { "x-vd-device": dev.id, "x-vd-ts": String(ts), "x-vd-nonce": nonce, "x-vd-sig": signBytes(requestString({ method: "POST", path: p, ts, nonce, body }), dev.key.privateKeyPem) }); };
const fleet = []; for (let i = 0; i < DEVICES; i++) fleet.push(await enrol(lead, "pc-" + String(i).padStart(3, "0")));
const outageDev = await enrol(lead, "pc-outage"); // used only after the database outage, so its own 60/min limit is untouched
const tickets = async (who = lead) => must(await call(who, "GET", "/api/desk/tickets"), 200, "list").tickets;

/* ---------- offline detection, real time (optional) ---------- */
let offline = null;
if (OFFLINE) {
  const quiet = fleet.slice(-3);
  for (const d of quiet) { must(await call(lead, "POST", "/api/ops/monitor/profile", { deviceId: d.id, role: "server", watchOffline: true }), 200, "profile"); must(await send(d, "/api/device/telemetry", { facts: { cpu_pct: 3 } }), 200, "heartbeat"); }
  const lastSeen = Date.now(); offline = { ids: quiet.map((d) => d.id), lastSeen };
}

/* ---------- alert to ticket, duplicates, both processes ---------- */
const loadFleet = fleet.slice(0, DEVICES - 3), before = (await tickets()).length, alertMs = [];
for (const d of loadFleet) { const t0 = performance.now(); must(await send(d, "/api/device/telemetry", { facts: { disk_used_pct: 99 } }), 200, "alert"); const list = await tickets(); if (!list.some((t) => t.channel === "Monitoring alert" || t.deviceId === d.id) && list.length === before) throw new Error("no ticket for alert"); alertMs.push(performance.now() - t0); }
out.alertToTicketMs = pct(alertMs); // signed POST until the ticket is readable through the API, sequential
const burst = await Promise.all(loadFleet.flatMap((d) => [1, 2, 3, 4, 5].map(() => send(d, "/api/device/telemetry", { facts: { disk_used_pct: 99 } }))));
const after = await tickets();
check("no_lost_and_no_duplicate_tickets", after.length - before === loadFleet.length, { alerts: loadFleet.length, repeatsInParallel: burst.length, ticketsCreated: after.length - before, repeatStatuses: Object.fromEntries(Object.entries(Object.groupBy(burst, (r) => r.status)).map(([k, v]) => [k, v.length])) });
const fresh = await Promise.all(loadFleet.map(async (d) => Promise.all(Array.from({ length: 6 }, () => send(d, "/api/device/telemetry", { facts: { mem_pct: 99 } })))));
const after2 = await tickets();
check("first_time_alert_under_concurrency_makes_one_ticket", after2.length - after.length === loadFleet.length, { expected: loadFleet.length, got: after2.length - after.length, statuses: Object.fromEntries(Object.entries(Object.groupBy(fresh.flat(), (r) => r.status)).map(([k, v]) => [k, v.length])) });

/* ---------- assignment shows on the ticket ---------- */
const empIds = [];
for (let i = 0; i < 9; i++) empIds.push(must(await call(emp, "POST", "/api/desk/tickets", { description: "the printer on floor two does not print " + i }), 201, "emp ticket").ticketId);
for (const id of [...after2.slice(0, 12).map((t) => t.id), ...empIds]) await call(lead, "POST", "/api/desk/tickets/" + id + "/escalate", { reasons: ["needs_triage"] });
const tk0 = performance.now(), tick = await call(lead, "POST", "/api/ops/tick", {}); out.manualTickMs = Math.round(performance.now() - tk0);
const shown = (await tickets()).filter((t) => t.assigneeId), isTech = (id) => techs.some((x) => x.personId === id);
const plain = shown.filter((t) => empIds.includes(t.id)), p1 = shown.filter((t) => t.priority === "P1");
check("assignment_visible_on_tickets", tick.status === 200 && plain.length === empIds.length && plain.every((t) => isTech(t.assigneeId)) && p1.length > 0 && p1.every((t) => !isTech(t.assigneeId)), { tickStatus: tick.status, assigned: tick.data?.assigned, employeeTicketsPerTechnician: techs.map((x) => plain.filter((t) => t.assigneeId === x.personId).length), p1ToTheLead: p1.length });

/* ---------- tenant isolation and RBAC, adversarial ---------- */
const mineA = await tickets(), ids = mineA.slice(0, 20).map((t) => t.id); let leaks = 0, probes = 0;
const rivalList = await tickets(rival);
for (const id of ids) for (const [m, p, b] of [["GET", "/api/desk/tickets/" + id], ["POST", "/api/desk/tickets/" + id + "/take", {}], ["POST", "/api/desk/tickets/" + id + "/update", { assigneeId: rival.personId ?? null }], ["GET", "/api/ops/tickets/" + id + "/status"]]) { probes++; const r = await call(rival, m, p, b); if (r.status < 400) leaks++; }
for (const d of fleet.slice(0, 5)) for (const [p, b] of [["/api/ops/monitor/profile", { deviceId: d.id, role: "server" }], ["/api/ops/monitor/maintenance", { deviceId: d.id, minutes: 60 }]]) { probes++; const r = await call(rival, "POST", p, b); if (r.status < 400) leaks++; }
probes++; if ((await call(rival, "POST", "/api/ops/psa/contract", { tenantId: "default", includedMinutes: 1 })).status < 400) leaks++;
for (const [m, p, b] of [["POST", "/api/ops/tick", {}], ["GET", "/api/ops/report"], ["GET", "/api/ops/assets"], ["POST", "/api/ops/monitor/profile", { deviceId: fleet[0].id, role: "server" }]]) { probes++; if ((await call(emp, m, p, b)).status !== 403) leaks++; }
check("tenant_isolation_and_rbac", leaks === 0 && rivalList.length === 0, { crossTenantAndEmployeeProbes: probes, succeeded: leaks, rivalSeesTickets: rivalList.length });
const app = new pg.Pool({ ...server.conn(server.roles.app), max: 1 }); const unproven = (await app.query("SELECT count(*)::int AS n FROM (SELECT 1 FROM information_schema.tables WHERE table_schema='public') x")).rows[0].n;
const tables = (await q("SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='r' AND n.nspname NOT IN ('pg_catalog','information_schema')"));
let seen = 0; for (const t of tables.filter((x) => x.rls)) { const s = (await q(`SELECT schemaname FROM pg_tables WHERE tablename='${t.relname}'`))[0].schemaname; try { seen += (await app.query(`SELECT count(*)::int AS n FROM "${s}"."${t.relname}"`)).rows[0].n; } catch { /* refused */ } }
await app.end(); check("rls_app_role_without_tenant_proof_reads_nothing", tables.some((x) => x.rls && x.forced) && seen === 0, { tablesWithRls: tables.filter((x) => x.rls).map((x) => x.relname + (x.forced ? "(forced)" : "")), rowsRead: seen, publicTables: unproven });

/* ---------- rate limit through the proxy ---------- */
const flood = []; for (let i = 0; i < 700; i++) flood.push((await call(null, "GET", "/api/ops/autonomy", undefined, { "x-forwarded-for": "203.0.113.77" })).status);
const other = (await call(null, "GET", "/api/ops/autonomy", undefined, { "x-forwarded-for": "203.0.113.78" })).status;
check("rate_limit_per_client_behind_proxy", flood.filter((s) => s === 429).length >= 90 && other === 401, { sent: 700, refused429: flood.filter((s) => s === 429).length, otherClientStatus: other, note: "two app processes share one counter in PostgreSQL; the window is fixed, so a burst across a window boundary can pass up to twice the limit" });

/* ---------- latency and throughput ---------- */
async function load(name, seconds, concurrency, one) {
  const ms = [], status = {}, end = Date.now() + seconds * 1000; let i = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => { while (Date.now() < end) { try { const r = await one(i++); ms.push(r.ms); status[r.status] = (status[r.status] || 0) + 1; } catch { status.network_error = (status.network_error || 0) + 1; } } }));
  const n = Object.values(status).reduce((a, b) => a + b, 0); (out.load ??= {})[name] = { seconds, concurrency, requests: n, rps: Math.round(n / seconds), errorRate: Math.round((1 - (status[200] || 0) / n) * 1e4) / 1e4, status, latencyMs: pct(ms) };
}
await q("SELECT pg_stat_statements_reset()");
const realIds = (await tickets()).map((t) => t.id), count = realIds.length;
await load("ticket_list_" + count + "_tickets", 30, 10, () => call(lead, "GET", "/api/desk/tickets"));
await load("one_ticket", 30, 20, (i) => call(lead, "GET", "/api/desk/tickets/" + realIds[i % count]));
let di = 0; await load("signed_telemetry_healthy", 30, 5, () => send(loadFleet[di++ % loadFleet.length], "/api/device/telemetry", { facts: { cpu_pct: 10 } })); // 60 a minute per device is the limit: 429 above it
out.dbTopStatements = (await q("SELECT calls::int, round(mean_exec_time::numeric,3)::float AS mean_ms, round(total_exec_time::numeric)::int AS total_ms, left(regexp_replace(query, '\\s+', ' ', 'g'), 110) AS query FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 6"));

/* ---------- scheduler with two processes, then one is killed ---------- */
const status = async () => must(await call(lead, "GET", "/api/ops/scheduler"), 200, "scheduler");
const gaps = []; let last = (await status()).lastRunAt; const until = Date.now() + 30_000;
while (Date.now() < until) { await sleep(200); const s = await status(); if (s.lastRunAt !== last) { if (last) gaps.push(s.lastRunAt - last); last = s.lastRunAt; } }
out.scheduler = { intervalMs: 2000, processes: 2, gapBetweenRunsMs: pct(gaps), state: await status() };
const killedAt = Date.now(); apps[0].removeAllListeners("exit"); apps[0].kill("SIGKILL");
let recovered = null, errors = 0; for (let i = 0; i < 300 && !recovered; i++) { await sleep(200); try { const s = await status(); if (s.lastRunAt > killedAt) recovered = s.lastRunAt - killedAt; } catch { errors++; } }
check("scheduler_continues_after_one_process_is_killed", recovered !== null, { msUntilNextRun: recovered, apiErrorsMeanwhile: errors });
apps[0] = await startApp(ports[0]);

/* ---------- database outage ---------- */
const evDev = outageDev, nBefore = (await tickets()).length;
pgctl("stop", "-w", "-m", "fast"); const during = await send(evDev, "/api/device/telemetry", { facts: { cpu_pct: 99 } }).catch(() => ({ status: "network_error" }));
const up0 = Date.now(); pgctl("start", "-w", "-l", path.join(dataDir, "..", "server.log"));
/* ready = both processes' public readiness answer (no rate limit on it); then ONE alert is sent */
let back = null, tries = 0;
while (back === null && Date.now() - up0 < 60_000) { tries++; const ok = await Promise.all(ports.map((p) => fetch("http://127.0.0.1:" + p + "/readyz").then((r) => r.status === 200, () => false))); if (ok.every(Boolean)) back = Date.now() - up0; else await sleep(100); }
const first = await send(evDev, "/api/device/telemetry", { facts: { cpu_pct: 99 } });
await sleep(500); const nAfter = (await tickets()).length;
check("database_outage_refuses_then_recovers_without_losing_the_alert", during.status !== 200 && back !== null && first.status === 200 && nAfter - nBefore === 1, { statusDuringOutage: during.status, msUntilBothReadyAfterRestart: back, tries, firstAlertStatus: first.status, newTickets: nAfter - nBefore });
check("app_processes_alive_after_outage", apps.every((a) => a.exitCode === null && a.signalCode === null), null);

/* ---------- the audit chain after two processes wrote it under load ---------- */
{ const view = openStores({ dataDir: "unused", env }), chain = createAuditChain({ store: view.store }), v = await chain.verify(), entries = await chain.entries();
  const started = entries.filter((e) => e.type === "monitor_sweep_started").length, finished = entries.filter((e) => e.type === "monitor_sweep_finished").length;
  check("audit_chain_intact_after_concurrent_writers", v.ok && v.count > 50, { ...v, headHash: undefined, sweepsStarted: started, sweepsFinished: finished });
  await view.file.close(); }

if (offline) {
  console.log("waiting for the real 30 minute offline threshold..."); const found = {};
  while (Date.now() - offline.lastSeen < 34 * 60_000 && Object.keys(found).length < offline.ids.length) {
    await sleep(5000); const r = await call(lead, "GET", "/api/desk/tickets");
    if (r.status !== 200) continue; // a list row carries no device id: it is read from the ticket itself
    for (const t of r.data.tickets.filter((x) => x.channel === "Monitoring alert" && x.title.includes("offline"))) { const id = (await call(lead, "GET", "/api/desk/tickets/" + t.id)).data?.record?.deviceId; if (offline.ids.includes(id) && !found[id]) found[id] = Date.parse(t.createdAt) - offline.lastSeen; }
  }
  check("offline_detected_by_the_scheduler_in_real_time", Object.keys(found).length === offline.ids.length, { thresholdMin: 30, detectedAfterSec: Object.values(found).map((x) => Math.round(x / 1000)) });
}

clearInterval(sampler);
out.resources = { appProcessRssMb: pct(samples.map((s) => s.rssMb)), appProcessCpuPct: pct(samples.map((s) => s.cpu)) };
out.environment = { cpus: os.cpus().length, memGb: Math.round(os.totalmem() / 2 ** 30), node: process.version, postgres: (await q("SHOW server_version"))[0].server_version, devices: DEVICES + 1, companies: 2, people: 6, ticketsAtEnd: (await tickets()).length, loadGenerator: "same machine" };
fs.writeFileSync(process.env.E2E_OUT || path.join(ROOT, "e2e-result.json"), JSON.stringify(out, null, 2));
nginx.kill(); for (const a of apps) { a.removeAllListeners("exit"); a.kill("SIGTERM"); } await sleep(800); await server.stop();
process.exit(Object.values(out.checks).every((c) => c.ok) ? 0 : 1);
