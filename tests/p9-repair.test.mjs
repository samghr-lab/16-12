/* Phase 2 repair engine. Evidence: [simulated]. The real script runs under PowerShell with every system cmdlet shadowed by a fake; file operations are real inside a temp folder.
   THIS IS NOT A WINDOWS REPAIR TEST. */
import test from "node:test"; import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { spawnSync } from "node:child_process"; import { fileURLToPath } from "node:url";
import { REPAIR_CARDS, repairFor } from "../lib/platform/repair-cards.mjs";
import { staffView, employeeView } from "../lib/platform/desk-collab.mjs";
import { TREES } from "../scenario-gym/trees/index.mjs";
import { PWSH } from "./helpers/ps-host.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url))), SCRIPT = path.join(ROOT, "agent/repair/VeloDesk-Repair.ps1"), DRV = path.join(ROOT, "agent/repair/tests/Drive-Repair.ps1");
if (!PWSH && process.env.VELODESK_REQUIRE_PWSH) throw new Error("VELODESK_REQUIRE_PWSH is set but pwsh was not found");
const T = (name, fn) => test(name, { skip: PWSH ? false : "pwsh not available: repair simulation NOT run" }, fn);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "vd-rx-"));
function sim(repair, mode, world = {}, extra = {}) {
  const d = tmp(), f = path.join(d, "s.json");
  fs.writeFileSync(f, JSON.stringify({ repair, mode, consent: false, ...extra, world: { elevated: true, services: {}, ...world } }));
  const r = spawnSync(PWSH, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", DRV, "-Scenario", f], { encoding: "utf8", env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: "1" } });
  assert.equal(r.status, 0, r.stderr + r.stdout); const o = JSON.parse(r.stdout.trim().split("\n").pop());
  return { ...o.result, calls: o.calls };
}
const is = (r, status, reason) => { assert.equal(r.status, status, JSON.stringify(r)); if (reason) assert.equal(r.reason, reason, JSON.stringify(r)); };
const svc = (status, startType = "Automatic") => ({ status, startType });
const ws = (x = {}) => ({ productType: 1, shares: [0], services: { Spooler: svc("Stopped") }, ...x });
const nic = (x = {}) => ({ name: "Ethernet", index: 3, ip: "169.254.3.4", dhcp: true, gateway: false, ...x });
const net = (x = {}) => ({ adapters: [nic()], services: { Dhcp: svc("Running") }, renewWorks: true, ...x });

test("P9-1 every card links to real execution leaves, is complete in three languages, and matches the script's repair ids", () => {
  const ids = /\$RepairIds=@\(([^)]*)\)/.exec(fs.readFileSync(SCRIPT, "utf8"))[1].match(/[a-z_]+/g);
  assert.deepEqual(Object.keys(REPAIR_CARDS).sort(), [...ids].sort());
  for (const c of Object.values(REPAIR_CARDS)) {
    assert.equal(c.maturity, "simulated"); assert.ok(["R1", "R2"].includes(c.risk));
    for (const k of ["title", "condition", "verification", "rollback", "stop"]) for (const l of ["ar", "fr", "en"]) assert.ok(c[k][l], c.id + "." + k + "." + l);
    for (const ref of c.leaves) { const [tree, leafId] = ref.split(":"), leaf = TREES[tree].leaves.find((x) => x.id === leafId); assert.ok(leaf, ref); assert.equal(leaf.cls, "X", ref); assert.equal(repairFor(tree, leafId), c); }
  }
  assert.equal(repairFor("printer", "PR-L4"), null, "a print server is never a device repair");
  for (const f of ["tools/build-fix.mjs", "tools/build-endpoint-agent.mjs", "tools/build-device-agent.mjs"]) assert.ok(!/repair-cards|VeloDesk-Repair/.test(fs.readFileSync(path.join(ROOT, f), "utf8")), f + " must not pull the new engine into a shipped agent");
});
test("P9-2 the card is shown to staff only", () => {
  const t = { id: 1, state: "ESCALATED_L2", level: "L2", createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), events: [], triage: { tree: "printer", leafId: "PR-L3" } };
  assert.equal(staffView(t, new Map(), 0).repair.id, "spooler");
  assert.ok(!JSON.stringify(employeeView(t, 0)).includes("spooler"));
  assert.ok(staffView(t, new Map(), 0, TREES).routes.some((r) => r.action === "service_restart:Spooler"));
  assert.equal(employeeView(t, 0).routes, undefined);
});
T("P9-3 spooler: plan changes nothing; success still needs the user; a dying service is stopped again; servers, shares, disabled and non-admin are refused", () => {
  let r = sim("spooler", "plan", ws()); is(r, "planned"); assert.deepEqual(r.calls, []);
  is(sim("spooler", "execute", ws()), "needs_user_confirmation");
  r = sim("spooler", "execute", ws({ dieAfterStart: "Spooler" })); is(r, "rolled_back"); assert.deepEqual(r.calls, ["start:Spooler"]);
  r = sim("spooler", "execute", ws({ startFails: "Spooler" })); is(r, "rolled_back");
  is(sim("spooler", "execute", ws({ productType: 3 })), "blocked", "not_a_workstation");
  is(sim("spooler", "execute", ws({ shares: [1] })), "blocked", "shares_printers");
  is(sim("spooler", "execute", ws({ services: { Spooler: svc("Stopped", "Disabled") } })), "blocked", "service_disabled");
  is(sim("spooler", "execute", ws({ services: { Spooler: svc("Running") } })), "not_needed");
  r = sim("spooler", "execute", ws({ elevated: false })); is(r, "blocked", "needs_administrator"); assert.deepEqual(r.calls, []);
  is(sim("spooler", "undo", ws({ services: { Spooler: svc("Running") } })), "undone");
});
T("P9-4 audio: success needs the user; a disabled service is refused", () => {
  is(sim("audio", "execute", { services: { Audiosrv: svc("Stopped") } }), "needs_user_confirmation");
  is(sim("audio", "execute", { services: { Audiosrv: svc("Stopped", "Disabled") } }), "blocked", "service_disabled");
});
T("P9-5 DHCP: verified only with a real address and gateway; static adapters are never touched; nothing is released", () => {
  let r = sim("dhcp", "plan", net()); is(r, "planned"); assert.deepEqual(r.calls, []);
  r = sim("dhcp", "execute", net()); is(r, "verified"); assert.deepEqual(r.calls, ["ipconfig:/renew Ethernet"]);
  is(sim("dhcp", "execute", net({ adapters: [nic({ name: "Wi-Fi", index: 7, ip: "10.0.0.8", gateway: true }), nic()] })), "verified");
  is(sim("dhcp", "execute", net({ adapters: [nic({ name: "IPv6only", index: 9, noIpv4: true }), nic()] })), "verified");
  is(sim("dhcp", "execute", net({ renewWorks: false })), "failed", "no_address_after_renew_escalate_network");
  // an address and a route are not enough: the gateway must reply, else the result is unknown
  is(sim("dhcp", "execute", net({ gatewayReplies: false })), "unknown", "gateway_no_reply");
  is(sim("dhcp", "execute", net({ pingThrows: true })), "unknown", "gateway_no_reply");
  r = sim("dhcp", "execute", net({ adapters: [nic({ dhcp: false })] })); is(r, "blocked", "dhcp_disabled_static_policy"); assert.deepEqual(r.calls, []);
  is(sim("dhcp", "execute", net({ adapters: [nic({ ip: "10.0.0.9", gateway: true })] })), "not_needed");
});
T("P9-6 time: measured before and after; an unreachable source or a disabled service blocks", () => {
  const w = (x) => ({ skew: 400, resyncWorks: true, services: { W32Time: svc("Stopped", "Manual") }, ...x });
  let r = sim("time_sync", "execute", w()); is(r, "verified"); assert.deepEqual(r.calls, ["start:W32Time", "resync"]);
  is(sim("time_sync", "execute", w({ resyncWorks: false })), "failed");
  is(sim("time_sync", "execute", w({ skew: null })), "blocked", "time_source_unreachable");
  is(sim("time_sync", "execute", w({ skew: 3 })), "not_needed");
  is(sim("time_sync", "execute", w({ services: { W32Time: svc("Stopped", "Disabled") } })), "blocked", "time_service_disabled");
});
function profile(both = true) {
  const d = tmp(), local = path.join(d, "Local"), roaming = path.join(d, "Roaming");
  const a = path.join(local, "Packages/MSTeams_8wekyb3d8bbwe/LocalCache/Microsoft/MSTeams"), b = path.join(roaming, "Microsoft/Teams");
  for (const p of both ? [a, b] : [a]) { fs.mkdirSync(p, { recursive: true }); fs.writeFileSync(path.join(p, "data"), "keep"); }
  return { a, b, env: { LOCALAPPDATA: local, APPDATA: roaming } };
}
const names = (p) => fs.readdirSync(path.dirname(p)).sort();
T("P9-7 Teams cache: needs consent, renames and never deletes, restores on a locked folder and on undo", () => {
  let p = profile();
  let r = sim("teams_cache", "execute", {}, { env: p.env }); is(r, "blocked", "consent_required"); assert.ok(fs.existsSync(path.join(p.a, "data")));
  r = sim("teams_cache", "execute", { teamsRunning: true }, { env: p.env, consent: true }); is(r, "needs_user_confirmation"); assert.equal(r.calls[0], "kill:4242");
  assert.ok(!fs.existsSync(p.a)); const bak = names(p.a)[0]; assert.match(bak, /^MSTeams\.vdbak-\d{14}$/); assert.equal(fs.readFileSync(path.join(path.dirname(p.a), bak, "data"), "utf8"), "keep");
  is(sim("teams_cache", "undo", {}, { env: p.env, consent: true }), "undone"); assert.ok(fs.existsSync(path.join(p.a, "data")) && fs.existsSync(path.join(p.b, "data")));
  p = profile(); r = sim("teams_cache", "execute", { locked: "Microsoft/Teams" }, { env: p.env, consent: true }); is(r, "rolled_back"); assert.ok(fs.existsSync(path.join(p.a, "data")) && fs.existsSync(path.join(p.b, "data")));
});
T("P9-8 disk cleanup: only old files inside Temp; recent files, links and the outside stay; an unhealthy disk blocks", () => {
  const d = tmp(), temp = path.join(d, "Temp"), outside = path.join(d, "docs"), old = new Date(Date.now() - 30 * 86400000);
  fs.mkdirSync(path.join(temp, "sub"), { recursive: true }); fs.mkdirSync(outside);
  const put = (p, when) => { fs.writeFileSync(p, "x".repeat(100)); if (when) fs.utimesSync(p, when, when); };
  put(path.join(temp, "old.tmp"), old); put(path.join(temp, "sub/old2.tmp"), old); put(path.join(temp, "new.tmp")); put(path.join(outside, "report.docx"), old);
  fs.symlinkSync(outside, path.join(temp, "link"), "junction");
  const env = { TEMP: temp, windir: path.join(d, "nowhere"), SystemDrive: "C:" }, w = (x) => ({ disks: ["Healthy"], disk: { free: 1e9, freeAfter: 2e9, size: 1e11 }, ...x });
  is(sim("disk_cleanup", "execute", w({ disks: ["Warning"] }), { env }), "blocked", "disk_not_healthy_save_data_first"); assert.ok(fs.existsSync(path.join(temp, "old.tmp")));
  is(sim("disk_cleanup", "execute", w({ disk: { free: 5e10, size: 1e11 } }), { env }), "not_needed");
  is(sim("disk_cleanup", "plan", w(), { env }), "planned"); assert.ok(fs.existsSync(path.join(temp, "old.tmp")));
  is(sim("disk_cleanup", "execute", w(), { env }), "verified");
  assert.deepEqual([fs.existsSync(path.join(temp, "old.tmp")), fs.existsSync(path.join(temp, "sub/old2.tmp")), fs.existsSync(path.join(temp, "new.tmp")), fs.existsSync(path.join(outside, "report.docx"))], [false, false, true, true]);
  is(sim("disk_cleanup", "execute", w(), { env }), "no_effect");
  is(sim("disk_cleanup", "undo", w(), { env }), "nothing_to_undo");
});
T("P9-12 the card that N-DHCPSVC links to refuses a disabled DHCP service and leaves it disabled", () => {
  assert.equal(repairFor("network", "N-DHCPSVC")?.id, "dhcp");
  const r = sim("dhcp", "execute", net({ services: { Dhcp: svc("Stopped", "Disabled") } }));
  is(r, "blocked", "dhcp_service_disabled"); assert.deepEqual(r.calls, []);
});
