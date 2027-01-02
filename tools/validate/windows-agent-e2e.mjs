/* REAL Windows agent against the platform, over HTTPS, on the machine this runs on.
   Real: Windows, Windows PowerShell 5.1, the installer (ACLs, Scheduled Tasks as SYSTEM), the CNG device key, the machine's own CPU/memory/disk/service readings, a service that is really stopped, and (E2E_STORE=postgres) PostgreSQL.
   Not real: platform and agent share one machine (loopback), the certificate is self-signed and trusted for the run only, and a CI runner is not a customer device.
   usage (elevated Windows): node tools/validate/windows-agent-e2e.mjs   env: VD_TLS_CERT, VD_TLS_KEY (cert already trusted by the machine), NODE_EXTRA_CA_CERTS, E2E_STORE=postgres|file, E2E_OUT */
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { openStores, bootstrapOwner } from "../../lib/platform/app.mjs";
import { scopedStore } from "../../lib/store/tenant-store.mjs";
import { createEncryptedStore, keyringFromEnv } from "../../lib/store/encrypted-store.mjs";
import { totpAt, stepOf } from "../../lib/platform/totp.mjs";
import { newDeviceKey } from "../../lib/integrity/signed-result.mjs";
import { PROBES } from "../../lib/business/probe-contract.mjs";

if (process.platform !== "win32") { console.error("this validation only means something on Windows"); process.exit(2); }
const ROOT = path.resolve(import.meta.dirname, "../.."), STORE = process.env.E2E_STORE || "postgres";
const PS51 = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), out = { startedAt: new Date().toISOString(), store: STORE, checks: {}, measurements: {} };
const check = (name, ok, detail) => { out.checks[name] = { ok: !!ok, detail }; console.log((ok ? "PASS " : "FAIL ") + name + " " + JSON.stringify(detail ?? "")); };
/* a PowerShell 7 parent (the CI step) puts its own modules on PSModulePath and Windows PowerShell 5.1 then fails to load Security: give 5.1 its default path */
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== "psmodulepath"));
const ps = (command, env = {}) => { const r = spawnSync(PS51, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "$ProgressPreference='SilentlyContinue'; " + command], { encoding: "utf8", env: { ...cleanEnv, ...env }, timeout: 180_000 }); return { code: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() }; };
const save = () => fs.writeFileSync(process.env.E2E_OUT || path.join(ROOT, "e2e-windows.json"), JSON.stringify(out, null, 2));

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const port = await freePort(), origin = "https://127.0.0.1:" + port;
let server = null;
const env = { ...process.env, VD_STORE_KEYS: "k1:" + crypto.randomBytes(32).toString("base64"), VD_STORE_KEY_CURRENT: "k1", VD_OPS: "1", VD_ORIGIN: origin, VD_SCHEDULER_MS: "5000", VD_SESSION_SECRET: crypto.randomBytes(48).toString("base64"),
  VD_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "vd-data-")), PORT: String(port) };
if (STORE === "postgres") {
  const { startPg, provisioned, PROOF_ENV } = await import("../../tests/helpers/pg-fixture.mjs"), { migrate, provision } = await import("../../lib/store/pg-migrate.mjs");
  server = await startPg(); await provisioned(server, { migrate, provision });
  Object.assign(env, { VD_STORE: "postgres", VD_PG_URL: `postgres://vd_app:${server.passwords.vd_app}@127.0.0.1:${server.port}/velohood`, VD_RLS_KEY: PROOF_ENV });
}
const boot = openStores({ dataDir: env.VD_DATA_DIR, env }); const owner = await bootstrapOwner({ store: boot.store, login: "owner1" }); await boot.file.close?.(); if (!owner.ok) throw new Error("bootstrap " + JSON.stringify(owner));
const log = [];
const app = await new Promise((res, rej) => { const p = spawn(process.execPath, ["tools/start.mjs"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] }); p.stdout.on("data", (d) => { log.push(String(d)); if (String(d).includes("on port")) res(p); }); p.stderr.on("data", (d) => log.push(String(d))); p.on("exit", (c) => rej(new Error("app exited " + c + " " + log.join("").slice(-800)))); });

app.on("exit", (c) => console.log("APP EXITED " + c + " " + log.join("").slice(-1500)));

/* ---------- people (real HTTPS, real sessions) ---------- */
const call = async (who, method, p, body, extra = {}) => {
  const h = { origin, ...extra }; if (who?.cookie) h.cookie = who.cookie; if (body !== undefined) h["content-type"] = "application/json"; if (who?.csrf) h["x-csrf"] = who.csrf;
  const send = () => fetch(origin + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
  /* spawnSync (PowerShell) blocks this process for seconds, so a kept-alive socket can be closed by the server before it is reused: one retry on a fresh one */
  const r = await send().catch(async (e) => { if (!["ECONNRESET", "UND_ERR_SOCKET", "EPIPE"].includes(e.cause?.code)) throw e; await sleep(200); return send(); });
  let data = null; try { data = await r.json(); } catch { /* not json */ }
  const sc = r.headers.getSetCookie?.() || []; if (who && sc.length) who.cookie = sc[0].split(";")[0];
  return { status: r.status, data };
};
const must = (r, code, what) => { if (r.status !== code) throw new Error(what + " " + r.status + " " + JSON.stringify(r.data)); return r.data; };
const nextStep = async () => { const s = stepOf(Date.now()); while (stepOf(Date.now()) === s) await sleep(250); };
async function activate(people) {
  for (const p of people) { const st = must(await call(p, "POST", "/api/auth/activate/start", { code: p.code }), 200, "activate"); p.secret = st.totpSecret; p.key = st.accessKey; }
  await nextStep(); for (const p of people) must(await call(p, "POST", "/api/auth/activate/confirm", { code: p.code, totp: totpAt(p.secret, stepOf(Date.now())) }), 200, "confirm");
  await nextStep(); for (const p of people) p.csrf = must(await call(p, "POST", "/api/auth/login", { login: p.login, accessKey: p.key, totp: totpAt(p.secret, stepOf(Date.now())) }), 200, "login").csrf;
}
const lead = { login: "owner1", code: owner.activationCode }; await activate([lead]);
await nextStep(); must(await call(lead, "POST", "/api/auth/step-up", { totp: totpAt(lead.secret, stepOf(Date.now())) }), 200, "step-up");
const t = must(await call(lead, "POST", "/api/onboarding", { step: "employee", displayName: "tech1", login: "tech1", role: "technician" }), 201, "add tech");
const tech = { login: "tech1", code: t.activationCode, personId: t.personId }; await activate([tech]);
const tickets = async () => must(await call(lead, "GET", "/api/desk/tickets"), 200, "tickets").tickets;

/* ---------- install the agent with the real installer ---------- */
const token = must(await call(lead, "POST", "/api/onboarding", { step: "device_token", deviceClass: "managed", hostname: os.hostname().toLowerCase() }), 201, "token");
const agentSrc = path.join(ROOT, "agent", "device", "VeloDesk-DeviceAgent.ps1"), installer = path.join(ROOT, "agent", "device", "Install-VeloDeskDeviceAgent.ps1");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "vd-cfg-")), cfg = path.join(work, "agent.json");
fs.writeFileSync(cfg, JSON.stringify({ platformUrl: origin, tenantId: token.tenantId, execKeys: { x1: token.platformPublicKey }, releaseKeys: { r1: newDeviceKey().publicKeyPem }, version: 1 }));
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const dataDir = path.join(process.env.ProgramData, "VeloDesk", "device"), agentLog = () => { try { return fs.readFileSync(path.join(dataDir, "agent.log"), "utf8").slice(-1500); } catch (e) { return String(e.code); } };
const q = (s) => "'" + s.replaceAll("'", "''") + "'";
const inst = ps(`$s=ConvertTo-SecureString $env:VD_TOKEN -AsPlainText -Force; & ${q(installer)} -Action install -AgentSource ${q(agentSrc)} -ExpectedSha256 ${sha(agentSrc)} -ConfigSource ${q(cfg)} -ExpectedConfigSha256 ${sha(cfg)} -EnrollmentTokenSecure $s; exit $LASTEXITCODE`, { VD_TOKEN: token.enrollmentToken });
check("installer_installs_and_enrols_as_system", inst.code === 0 && /installed/.test(inst.out), { code: inst.code, out: inst.out.slice(-600), err: inst.err.slice(-600), log: inst.code === 0 ? undefined : agentLog() });
const finish = async () => { ps(`& ${q(installer)} -Action uninstall -RemoveData`); app.removeAllListeners("exit"); app.kill(); await view.file.close?.(); await sleep(500); if (server) await server.stop(); save(); process.exit(Object.values(out.checks).every((c) => c.ok) ? 0 : 1); };
if (inst.code !== 0) { app.removeAllListeners("exit"); app.kill(); if (server) await server.stop(); save(); process.exit(1); }

const tasks = ps("Get-ScheduledTask -TaskName 'VeloDesk Device Agent*' | ForEach-Object { $_.TaskName + '|' + $_.Principal.UserId }").out.split(/\r?\n/).sort();
check("scheduled_tasks_run_as_system", tasks.length === 2 && tasks.every((x) => /\|(SYSTEM|S-1-5-18)$/i.test(x)), tasks);
const acl = ps(`(Get-Acl ${q(dataDir)}).Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } | Sort-Object -Unique`).out.split(/\r?\n/);
check("agent_data_directory_is_locked", acl.length > 0 && acl.every((s) => ["S-1-5-18", "S-1-5-32-544"].includes(s)), acl);

/* ---------- the scheduled task sends this machine's readings ---------- */
async function until(fn, ms, step = 2000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return { v, ms: Date.now() - t0 }; await sleep(step); } return null; }
/* read-only look at what the platform stored. The file store is single-process (the app holds its lock), so for it the files are read directly, without writing anything. */
const fileView = () => { const get = async (k) => { try { const e = JSON.parse(fs.readFileSync(path.join(env.VD_DATA_DIR, crypto.createHash("sha256").update(k).digest("hex") + ".json"), "utf8")); return { value: e.value, etag: e.etag }; } catch { return null; } };
  const ring = keyringFromEnv(env); return { file: {}, store: createEncryptedStore({ store: { get, putIfNew: async () => false, putIfMatch: async () => false, deleteIfMatch: async () => false, list: async () => [] }, keys: ring.keys, current: ring.current }) }; };
const view = STORE === "postgres" ? openStores({ dataDir: env.VD_DATA_DIR, env }) : fileView(), scoped = scopedStore(view.store, token.tenantId);
const mine = async () => { const f = must(await call(lead, "GET", "/api/ops/fleet"), 200, "fleet"); const id = f.devices?.[0]?.deviceId; if (!id) return null; return (await scoped.get("tele/" + id))?.value || null; };
const first = await until(mine, 200_000);
check("real_machine_telemetry_arrives_from_the_scheduled_task", first && first.v.source === "agent" && typeof first.v.last.mem_pct === "number" && typeof first.v.last.disk_used_pct === "number" && (first.v.last.services || []).some((s) => s.name === "Spooler"), first ? { afterMs: first.ms, reading: first.v.last } : { log: agentLog() });
if (!first) await finish();
/* inventory is sent after telemetry in the same cycle (it reads the registry), so it is waited for */
const inv = await until(async () => { const a = await call(lead, "GET", "/api/ops/assets"); return a.data?.devices?.[0]?.hardware || null; }, 180_000);
check("real_inventory_reports_windows", inv && /Windows/.test(JSON.stringify(inv.v)), inv ? { afterMs: inv.ms, hardware: JSON.stringify(inv.v).slice(0, 500) } : { log: agentLog(), collected: ps(`. ${q(agentSrc)}; $f=Get-VdInventory; ($f.Keys -join ',') + ' software=' + @($f['software']).Count + ' bytes=' + (ConvertTo-Canonical @{agentVersion=$AgentVersion;facts=$f}).Length`) });

/* ---------- a real fault: the print service is stopped ---------- */
const spoolerState = () => ps("(Get-Service Spooler).Status").out;
ps("Set-Service Spooler -StartupType Manual; Start-Service Spooler"); await sleep(1000);
const healthy = await until(async () => { const d = await mine(); return d.last.services.find((s) => s.name === "Spooler")?.state === "running" ? d : null; }, 150_000);
/* a list row carries no device id; there is one device here, and the alert title names the metric */
const spoolerTickets = async () => (await tickets()).filter((x) => x.channel === "Monitoring alert" && x.title.includes("service:Spooler"));
const before = await spoolerTickets();
ps("Stop-Service Spooler -Force"); const stoppedAt = Date.now();
const hit = await until(async () => (await spoolerTickets()).find((x) => !before.some((b) => b.id === x.id)), 200_000, 1000);
check("stopped_service_becomes_one_ticket", healthy && hit && spoolerState() === "Stopped", hit ? { detectionMs: Date.now() - stoppedAt, ticket: { priority: hit.v.priority, state: hit.v.state, title: hit.v.title } } : { spooler: spoolerState(), tickets: (await tickets()).map((x) => x.title || x.description), log: agentLog() });
if (hit) {
  out.measurements.serviceStopToTicketMs = Date.now() - stoppedAt;
  await call(lead, "POST", "/api/desk/tickets/" + hit.v.id + "/escalate", { reasons: ["needs_triage"] });
  const tick = await call(lead, "POST", "/api/ops/tick", {}), after = (await tickets()).find((x) => x.id === hit.v.id);
  check("ticket_is_assigned_and_visible", tick.status === 200 && !!after.assigneeId, { priority: after.priority, assignedTo: after.assigneeId === tech.personId ? "technician" : after.assigneeId ? "lead" : null });
  const seen = (await mine()).last.at; await until(async () => ((await mine()).last.at > seen + 60_000 ? true : null), 200_000);
  const again = await spoolerTickets();
  check("repeated_readings_make_no_second_ticket", again.length === before.length + 1, { tickets: again.length - before.length });
  ps("Start-Service Spooler");
  const rec = await until(async () => { const d = await mine(); return d.last.services.find((s) => s.name === "Spooler")?.state === "running" ? d : null; }, 150_000);
  const end = (await tickets()).find((x) => x.id === hit.v.id);
  check("recovery_is_measured_and_does_not_close_the_ticket", rec && end.state && !/CLOSED|RESOLVED/i.test(end.state), { recoveryMs: rec?.ms, ticketState: end.state });
}
ps("Set-Service Spooler -StartupType Automatic; Start-Service Spooler");

/* ---------- the agent stops reporting: the platform must notice by itself, on the real 30 minute threshold ---------- */
if (process.env.E2E_OFFLINE === "1") {
  const deviceId = (await mine()).deviceId;
  must(await call(lead, "POST", "/api/ops/monitor/profile", { deviceId, role: "server", watchOffline: true }), 200, "profile");
  ps("Disable-ScheduledTask -TaskName 'VeloDesk Device Agent' | Out-Null"); await sleep(20_000); // a cycle already running finishes
  const lastSeen = (await mine()).last.at;
  const off = await until(async () => (await tickets()).find((x) => x.channel === "Monitoring alert" && x.title.includes("offline")), 35 * 60_000, 10_000);
  const afterMin = off ? Math.round((Date.parse(off.v.createdAt) - lastSeen) / 6000) / 10 : null;
  check("silent_device_is_detected_by_the_scheduler", off && afterMin >= 29.5 && afterMin <= 33, { thresholdMin: 30, detectedAfterMin: afterMin, title: off?.v.title });
  out.measurements.offlineDetectionMin = afterMin;
  ps("Enable-ScheduledTask -TaskName 'VeloDesk Device Agent' | Out-Null");
}

/* ---------- read-only enterprise probes under Windows PowerShell 5.1 ---------- */
const ids = Object.keys(PROBES);
const pr = ps(`. ${q(path.join(ROOT, "agent", "enterprise", "VeloDesk-Probes.ps1"))}; Get-VdeProbeFacts @(${ids.map(q).join(",")}) @{} | ConvertTo-Json -Compress -Depth 4`);
let facts = null; try { facts = JSON.parse(pr.out); } catch { /* reported below */ }
const known = new Set(Object.values(PROBES).flatMap((p) => Object.keys(p))); // nothing outside the contract may come back
check("enterprise_probes_run_on_windows_and_return_only_contract_facts", pr.code === 0 && facts && Object.keys(facts).length >= 5 && Object.keys(facts).every((k) => known.has(k)), { code: pr.code, asked: ids.length, measured: facts ? Object.keys(facts) : null, err: pr.err.slice(-400) });

out.environment = { os: ps("(Get-CimInstance Win32_OperatingSystem).Caption + ' build ' + (Get-CimInstance Win32_OperatingSystem).BuildNumber").out, arch: process.arch, cpus: os.cpus().length, memGb: Math.round(os.totalmem() / 2 ** 30), node: process.version, powershell: ps("$PSVersionTable.PSVersion.ToString()").out, devices: 1 };
await finish();
