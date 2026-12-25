/* Repair waves A and B. Evidence: [simulated]. The real script runs under PowerShell with every system cmdlet faked; file operations are real inside temp folders.
   THIS IS NOT A WINDOWS REPAIR TEST. */
import test from "node:test"; import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { spawnSync } from "node:child_process"; import { fileURLToPath } from "node:url";
import { PWSH } from "./helpers/ps-host.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url))), DRV = path.join(ROOT, "agent/repair/tests/Drive-Wave.ps1");
if (!PWSH && process.env.VELODESK_REQUIRE_PWSH) throw new Error("VELODESK_REQUIRE_PWSH is set but pwsh was not found");
const svc = (status, startType = "Automatic") => ({ status, startType });
const proc = (name, id = 1, responding = true) => ({ name, id, responding });
const GB = 1024 ** 3, IE = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings", RUN = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", ADD = "HKCU:\\Software\\Microsoft\\Office\\Outlook\\Addins\\Acme.Addin", MIC = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone";
const SAVER = "a1841308-3541-4fab-bc81-f71556f20b4a", DEV = "PCI\\VEN_8086&DEV_15F3\\3&11";
const file = (rel, text = "x") => (root) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const oneDrive = file("local/Microsoft/OneDrive/OneDrive.exe");
const printers = () => [{ name: "Office", port: "WSD-1", default: false }, { name: "PDF", port: "IP_10.0.0.9", default: true }];
/* id: [target, broken world, healthy/refused world, expected refusal reason, file setup] */
const CASES = {
  privacy_permission_grant: ["microphone", { reg: { [MIC + "|Value"]: "Deny" } }, { reg: { [MIC + "|Value"]: "Allow" } }, "not_denied"],
  "service_restart:WlanSvc": ["", { services: { WlanSvc: svc("Stopped") } }, { services: { WlanSvc: svc("Stopped", "Disabled") } }, "service_disabled"],
  "service_restart:wuauserv": ["", { services: { wuauserv: svc("Stopped") } }, { services: { wuauserv: svc("Running") } }, "service_running"],
  proxy_off: ["", { reg: { [IE + "|ProxyEnable"]: 1, [IE + "|ProxyServer"]: "10.1.1.1:8080" } }, { tcpAnswers: true, reg: { [IE + "|ProxyEnable"]: 1, [IE + "|ProxyServer"]: "10.1.1.1:8080" } }, "proxy_answers_check_with_it"],
  ip_auto: ["Ethernet", { productType: 1, renewWorks: true, nic: { dhcp: "Disabled", ip: "192.168.9.9", gateway: "192.168.9.1", dns: ["192.168.9.1"] } }, { productType: 1, pingAnswers: true, nic: { dhcp: "Disabled", ip: "192.168.9.9", gateway: "192.168.9.1", dns: [] } }, "gateway_answers_address_in_use"],
  hosts_clean: ["intra.acme.test", {}, {}, "host_not_listed", file("win/System32/drivers/etc/hosts", "# keep intra.acme.test\n10.9.9.9 intra.acme.test\n10.0.0.2 other.acme.test\n")],
  wifi_profile_forget: ["Office-WiFi", { profiles: ["Office-WiFi", "Home"] }, { profiles: ["Home"] }, "no_such_profile"],
  driver_enable: [DEV, { device: { status: "Error", problem: 22 } }, { device: { status: "Error", problem: 43 } }, "not_disabled_other_fault"],
  power_plan_set: ["", { plan: SAVER }, { plan: "381b4222-f694-41f0-9685-ff5bb260df2e" }, "not_power_saver"],
  startup_disable: ["Updater", { reg: { [RUN + "|Updater"]: "C:\\u.exe" } }, { reg: {} }, "not_in_user_startup"],
  default_printer_set: ["Office", { printers: printers() }, { printers: [{ name: "Office", port: "x", default: true }] }, "already_default"],
  port_wsd_to_tcp: ["Office|10.0.0.9", { tcpAnswers: true, printers: printers() }, { tcpAnswers: false, printers: printers() }, "printer_not_reachable_on_9100"],
  snmp_status_disable: ["PDF", { snmp: true, printers: printers() }, { snmp: false, printers: printers() }, "snmp_already_off"],
  job_cancel_single: ["Office", { jobs: [{ id: 7, status: "Error" }] }, { jobs: [{ id: 7, status: "Error" }, { id: 8, status: "Error" }] }, "several_failed_jobs_use_queue_purge"],
  process_kill_reopen: ["", { processes: [proc("OUTLOOK", 5, false)] }, { processes: [proc("OUTLOOK", 5, true)] }, "no_hung_outlook"],
  addin_disable: ["Acme.Addin", { reg: { [ADD + "|LoadBehavior"]: 3 } }, { reg: {} }, "not_a_user_addin"],
  sync_resume: ["", { processes: [] }, { processes: [proc("OneDrive")] }, "onedrive_running", oneDrive],
  onedrive_reset: ["", { processes: [] }, null, "onedrive_not_installed", oneDrive],
  browser_clean: ["chrome", { processes: [] }, { processes: [proc("chrome")] }, "close_the_browser_first", file("local/Google/Chrome/User Data/Default/Cache/a.bin")],
  reboot_retry: ["", { rebootPending: true }, { rebootPending: false }, "no_pending_restart"],
  reboot_with_baseline: ["", { uptimeDays: 30 }, { uptimeDays: 1 }, "restarted_recently"],
  recycle_cleanup: ["", { free: 2 * GB, gain: GB }, { free: 50 * GB }, "enough_free_space"],
  update_cleanup: ["", { free: 2 * GB, gain: GB }, { free: 50 * GB }, "enough_free_space"],
  schedule_scan: ["", { scanTime: "10:00:00" }, { scanTime: "13:00:00" }, "already_at_lunch"],
  winsock_reset: ["", {}, null, ""],
  wu_reset: ["", { services: { wuauserv: svc("Running"), bits: svc("Running") } }, null, "update_folder_missing", file("win/SoftwareDistribution/d.log")],
  sfc: ["", {}, null, ""],
  dism: ["", {}, null, ""],
  queue_purge: ["", { shares: [0], services: { Spooler: svc("Running") } }, { shares: [1], services: { Spooler: svc("Running") } }, "shares_printers", file("win/System32/spool/PRINTERS/00001.SPL")],
  credentials_clear: ["TERMSRV/srv1", { creds: ["TERMSRV/srv1"] }, { creds: [] }, "no_such_credential"],
  ost_rebuild: ["user.ost", { processes: [] }, { processes: [proc("OUTLOOK")] }, "close_outlook_first", file("local/Microsoft/Outlook/user.ost")],
  adware_clean: ["", { defender: true }, { defender: false }, "defender_not_active_use_company_av"],
  driver_reinstall: [DEV, { device: { status: "Error", class: "Net" } }, { device: { status: "Error", class: "DiskDrive" } }, "critical_device"],
  app_repair: ["7zip.7zip", { packages: ["7zip.7zip"] }, { packages: [] }, "not_installed"],
  app_reinstall: ["7zip.7zip", { packages: ["7zip.7zip"] }, { packages: [] }, "not_installed"],
  catalog_install: ["7zip.7zip", { packages: [] }, { packages: ["7zip.7zip"] }, "already_installed"],
};
const SUCCESS = new Set(["verified", "needs_user_confirmation"]);

let R = null;
function run() {
  if (R) return R;
  const scenarios = [], add = (name, id, mode, world, extra = {}, setup) => {
    const root = extra.root || fs.mkdtempSync(path.join(os.tmpdir(), "vd-wv-"));
    if (setup && !extra.root) setup(root);
    scenarios.push({ name, repair: id, mode, target: CASES[id]?.[0] ?? "", consent: true, approved: true, world: { elevated: true, reg: {}, fail: [], ...JSON.parse(JSON.stringify(world)) }, ...extra, root });
    return root;
  };
  for (const [id, [, broken, healthy, , setup]] of Object.entries(CASES)) {
    add(id + "/plan", id, "plan", broken, {}, setup);
    const root = add(id + "/execute", id, "execute", broken, {}, setup);
    /* the undo scenario starts from the changed world: same files and saved state */
    add(id + "/undo", id, "undo", broken, { root });
    if (healthy) add(id + "/refused", id, "execute", healthy, id === "hosts_clean" ? { target: "absent.acme.test" } : {}, setup);
    else if (id === "onedrive_reset" || id === "wu_reset") add(id + "/refused", id, "execute", broken);
    add(id + "/noconsent", id, "execute", broken, { consent: false, approved: false }, setup);
    add(id + "/user", id, "execute", { ...broken, elevated: false }, {}, setup);
  }
  add("fail/dism", "dism", "execute", { fail: ["dism"] }); add("fail/sfc", "sfc", "execute", { fail: ["sfc"] });
  add("fail/power", "power_plan_set", "execute", { plan: SAVER, fail: ["plan"] }); add("fail/mic", "privacy_permission_grant", "execute", { reg: { [MIC + "|Value"]: "Deny" }, fail: ["reg"] });
  add("fail/ip", "ip_auto", "execute", { ...CASES.ip_auto[1], renewWorks: false });
  add("fail/av", "adware_clean", "execute", { defender: true, threatRemains: true });
  add("fail/untrusted", "hosts_clean", "execute", { untrustedState: true }, {}, CASES.hosts_clean[4]);
  add("bad/target", "hosts_clean", "execute", {}, { target: "a b; rm" }); add("bad/pkg", "catalog_install", "execute", { packages: [] }, { target: "Evil.Tool" });
  add("bad/id", "format_disk", "execute", {}); add("bad/case", "SFC", "execute", {});
  const hr = add("hosts/first", "hosts_clean", "execute", {}, {}, CASES.hosts_clean[4]);
  add("hosts/undo-other", "hosts_clean", "undo", {}, { root: hr, target: "other.acme.test" });
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vd-wv-")), "s.json"); fs.writeFileSync(f, JSON.stringify(scenarios));
  const p = spawnSync(PWSH, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", DRV, "-Scenarios", f], { encoding: "utf8", maxBuffer: 1e7, env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: "1" } });
  assert.equal(p.status, 0, p.stderr + p.stdout);
  R = { ...JSON.parse(p.stdout.trim().split("\n").pop()), scenarios };
  return R;
}
const T = (name, fn) => test(name, { skip: PWSH ? false : "pwsh not available: repair simulation NOT run" }, fn);
const res = (k) => run().results[k].result, calls = (k) => run().results[k].calls;
const is = (k, status, reason) => { assert.equal(res(k).status, status, k + " " + JSON.stringify(res(k))); if (reason) assert.equal(res(k).reason, reason, k + " " + JSON.stringify(res(k))); };

T("P11-1 the table of cases covers every repair in the script", () => { assert.deepEqual([...run().ids].sort(), Object.keys(CASES).sort()); });
T("P11-2 every repair: the plan changes nothing, a broken world is repaired", () => {
  for (const id of Object.keys(CASES)) {
    is(id + "/plan", "planned"); assert.deepEqual(calls(id + "/plan").filter((c) => !/^netsh:wlan show/.test(c)), [], id);
    assert.ok(SUCCESS.has(res(id + "/execute").status), id + " " + JSON.stringify(res(id + "/execute")));
  }
});
T("P11-3 every repair: a healthy or unsuitable world is left alone", () => {
  for (const [id, c] of Object.entries(CASES)) if (c[2] || id === "wu_reset") {
    const r = res(id + "/refused"); assert.ok(["not_needed", "blocked"].includes(r.status), id + " " + JSON.stringify(r)); assert.equal(r.reason, c[3], id);
  }
});
T("P11-4 consent, approval and administrator gates", () => {
  for (const d of run().defs) {
    if (d.consent) is(d.id + "/noconsent", "blocked", "consent_required");
    else if (d.approval) is(d.id + "/noconsent", "blocked", "approval_required");
    if (d.wave === "B") assert.equal(d.approval, true, d.id);
    if (d.admin) is(d.id + "/user", "blocked", "needs_administrator");
    if (d.consent || d.approval) assert.deepEqual(calls(d.id + "/noconsent"), [], d.id);
  }
});
T("P11-5 undo restores only what was saved; repairs without undo say so", () => {
  for (const d of run().defs) { if (d.undo) is(d.id + "/undo", "undone"); else is(d.id + "/undo", "nothing_to_undo"); }
  is("hosts/undo-other", "blocked", "saved_state_is_for_another_target");
});
T("P11-6 a repair that does not verify is rolled back or reported failed, never successful", () => {
  is("fail/dism", "failed"); is("fail/sfc", "failed"); is("fail/av", "failed");
  is("fail/power", "rolled_back"); is("fail/mic", "rolled_back"); is("fail/ip", "rolled_back");
  assert.ok(calls("fail/ip").includes("ip-set:192.168.9.9"), "static address restored");
  is("fail/untrusted", "blocked"); assert.match(res("fail/untrusted").reason, /state_dir_untrusted/);
});
T("P11-7 unknown ids, bad targets and packages outside the list are refused", () => {
  is("bad/target", "blocked", "target_missing_or_invalid"); is("bad/pkg", "blocked", "package_not_allowed"); is("bad/id", "blocked", "unknown_repair"); is("bad/case", "blocked", "unknown_repair");
  for (const k of ["bad/target", "bad/pkg", "bad/id"]) assert.deepEqual(calls(k), []);
});
