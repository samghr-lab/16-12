/* LAB runner: runs on the TEST machine next to the platform. It asks for one job, runs agent/repair/VeloDesk-Repair.ps1 for a repair ID from the fixed list, and sends the status back.
     set VD_LAB_RUNNER_TOKEN, then:  node tools/lab-runner.mjs --url http://127.0.0.1:8787 [--sim] [--once]
   --sim: every system cmdlet is a fake (works anywhere with PowerShell; proves the wiring, NOT the repair). Without --sim it is REAL and needs Windows, elevated for service repairs. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { fileURLToPath, pathToFileURL } from "node:url";
import { REPAIR_CARDS } from "../lib/platform/repair-cards.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SCRIPT = path.join(ROOT, "agent/repair/VeloDesk-Repair.ps1"), DRIVER = path.join(ROOT, "agent/repair/tests/Drive-Repair.ps1");
export const psExe = () => process.env.VELODESK_PS_EXE || (process.platform === "win32" ? "powershell.exe" : "pwsh");
const svc = (status) => ({ status, startType: "Automatic" });
/* one broken-but-repairable fake machine per repair */
function fakeWorld(repair, dir) {
  const w = { elevated: true, services: { Spooler: svc("Stopped"), Audiosrv: svc("Stopped"), W32Time: svc("Stopped"), Dhcp: svc("Running") }, productType: 1, shares: [0], skew: 400, resyncWorks: true,
    adapters: [{ name: "Ethernet", index: 3, ip: "169.254.3.4", dhcp: true, gateway: false }], renewWorks: true, disks: ["Healthy"], disk: { free: 1e9, freeAfter: 2e9, size: 1e11 } };
  const env = {};
  if (repair === "teams_cache") { env.LOCALAPPDATA = path.join(dir, "Local"); env.APPDATA = path.join(dir, "Roaming"); fs.mkdirSync(path.join(env.APPDATA, "Microsoft/Teams"), { recursive: true }); }
  if (repair === "disk_cleanup") { env.TEMP = path.join(dir, "Temp"); env.windir = path.join(dir, "nowhere"); env.SystemDrive = "C:"; fs.mkdirSync(env.TEMP, { recursive: true }); const f = path.join(env.TEMP, "old.tmp"), old = new Date(Date.now() - 30 * 86400000); fs.writeFileSync(f, "x"); fs.utimesSync(f, old, old); }
  return { world: w, env };
}
/* asynchronous on purpose: a repair takes seconds, and the caller (journey.mjs) serves HTTP from the same process */
const exec = promisify(execFile);
export async function runRepair({ repair, consent }, { sim }) {
  if (!Object.prototype.hasOwnProperty.call(REPAIR_CARDS, repair)) return { status: "blocked", reason: "unknown_repair", mode: "execute" };
  const flags = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]; let dir = null;
  try {
    let args;
    if (sim) { dir = fs.mkdtempSync(path.join(os.tmpdir(), "vd-lab-")); const f = path.join(dir, "s.json"); fs.writeFileSync(f, JSON.stringify({ repair, mode: "execute", consent, ...fakeWorld(repair, dir) })); args = [...flags, DRIVER, "-Scenario", f]; }
    else args = [...flags, SCRIPT, "-Id", repair, "-Execute", ...(consent ? ["-Consent"] : [])];
    const r = await exec(psExe(), args, { encoding: "utf8", timeout: 4 * 60_000, env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: "1" } });
    const last = JSON.parse(String(r.stdout || "").trim().split("\n").pop()), out = sim ? last.result : last;
    return { status: out.status, reason: out.reason, mode: "execute" };
  } catch { return { status: "failed", reason: "runner_could_not_run_the_script", mode: "execute" }; } finally { if (dir) fs.rmSync(dir, { recursive: true, force: true }); }
}
/* one poll: -> null (no job) or { repair, status, reason, accepted } */
export async function pollOnce({ url, token, sim }) {
  const post = async (p, body) => { const r = await fetch(url + p, { method: "POST", headers: { "content-type": "application/json", "x-vd-lab-token": token }, body: JSON.stringify(body) }); if (!r.ok) throw new Error(p + " -> HTTP " + r.status); return r.json(); };
  const { job } = await post("/api/lab/repair/claim", {}); if (!job) return null;
  const res = await runRepair(job, { sim }), sent = await post("/api/lab/repair/result", { jobId: job.jobId, ...res, evidence: sim ? "simulated" : "real" });
  return { repair: job.repair, ...res, accepted: sent.ok === true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
  const url = arg("--url", "http://127.0.0.1:8787"), token = process.env.VD_LAB_RUNNER_TOKEN, sim = process.argv.includes("--sim");
  if (!token || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url)) { console.error("needs VD_LAB_RUNNER_TOKEN and a loopback --url"); process.exit(2); }
  console.log("lab runner -> " + url + (sim ? " [SIMULATED]" : " [REAL: this machine will be changed]"));
  for (;;) {
    try { const r = await pollOnce({ url, token, sim }); if (r) console.log(r.repair + ": " + r.status + " (" + r.reason + ")"); } catch (e) { console.error(String(e.message || e)); }
    if (process.argv.includes("--once")) break;
    await new Promise((ok) => setTimeout(ok, 3000));
  }
}
