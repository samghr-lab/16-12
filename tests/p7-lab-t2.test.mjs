/* P7 lab-as-code (T2 prep). EVIDENCE LEVEL: [T0 source/plan checks on pwsh]. Nothing here runs Hyper-V or Active Directory.
   These tests prove properties of the PLAN and of the SOURCE (mutating commands only inside step blocks, Apply refuses by default).
   They do NOT prove that the lab builds, that GPO precedence is as predicted, or that any step works on Windows. */
import test from "node:test"; import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { spawnSync, execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const LAB = path.join(ROOT, "tools", "lab");
const find = () => { for (const c of ["pwsh", "powershell"]) { const r = spawnSync(c, ["-NoProfile", "-Command", "1"], { encoding: "utf8" }); if (r.status === 0) return c; } return null; };
const PWSH = find();
const need = (t) => { if (PWSH) return false; if (process.env.VELODESK_REQUIRE_PWSH === "1") assert.fail("pwsh required but not found"); t.skip("no pwsh available"); return true; };
const ps = (args, env = {}) => spawnSync(PWSH, ["-NoProfile", "-File", ...args], { encoding: "utf8", env: { ...process.env, ...env }, timeout: 120000 });
const plan = (extra = [], tag = "x") => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "vlab-" + tag + "-"));
  const r = ps([path.join(LAB, "New-VeloLab.ps1"), "-Mode", "Plan", "-OutDir", out, ...extra]);
  return { r, out, plan: r.status === 0 ? JSON.parse(fs.readFileSync(path.join(out, "plan.json"), "utf8")) : null,
           users: r.status === 0 ? JSON.parse(fs.readFileSync(path.join(out, "users.plan.json"), "utf8")) : null };
};
const BIG = ["-HostSpecJson", '{"ram_gb":32,"disk_gb":500,"cores":8}'];

test("P7-L0 every lab script parses and the static safety check is clean (mutating commands only inside step blocks)", (t) => {
  if (need(t)) return;
  const r = ps([path.join(LAB, "Test-LabStaticSafety.ps1"), "-Root", LAB]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout); assert.ok(j.filesChecked >= 7); assert.deepEqual(j.violations, []);
});

test("P7-L1 the static check catches violations (3 injected mutations, each must be flagged)", (t) => {
  if (need(t)) return;
  const muts = [
    ["a top-level mutating cmdlet in the core library", "Lab.Core.ps1", "lib", "\nNew-VM -Name oops\n", /New-VM/],
    ["a mutating cmdlet inside a plain helper function", "Lab.Users.ps1", "lib", "\nfunction Oops { Remove-ADUser -Identity x }\n", /Remove-ADUser/],
    ["Invoke-LabVm called outside a step block", "10-host-vms.ps1", "steps", "\nInvoke-LabVm -VmName DC1 -Script { 1 }\n", /Invoke-LabVm/]];
  for (const [label, file, dir, add, re] of muts) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vlab-mut-")); fs.cpSync(LAB, tmp, { recursive: true });
    fs.appendFileSync(path.join(tmp, dir, file), add);
    const r = ps([path.join(tmp, "Test-LabStaticSafety.ps1"), "-Root", tmp]);
    assert.equal(r.status, 1, "not flagged: " + label); assert.match(r.stdout, re, label);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("P7-L2 plan mode executes nothing: exit 0, executed=false, repository untouched, mutating cmdlets do not even exist on this host", (t) => {
  if (need(t)) return;
  const before = execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" });
  const { r, plan: p } = plan(BIG, "l2");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(p.mode, "plan"); assert.equal(p.executed, false); assert.match(p.tier, /T0 plan only/);
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" }), before, "plan mode changed the working tree");
  const probe = spawnSync(PWSH, ["-NoProfile", "-Command", "(Get-Command New-VM,New-ADUser,Install-ADDSForest -ErrorAction SilentlyContinue).Count"], { encoding: "utf8" });
  if (process.platform !== "win32") assert.equal(probe.stdout.trim(), "0", "this host unexpectedly has Hyper-V/AD cmdlets: the 'cannot have executed' argument does not hold here");
});

test("P7-L3 the plan has the promised shape: several DCs, OUs, groups, GPO conflicts, faults with revert, vTPM clients, unique step ids", (t) => {
  if (need(t)) return;
  const { plan: p } = plan(BIG, "l3");
  const roles = p.vms.map((v) => v.role);
  assert.ok(roles.filter((x) => x.startsWith("dc-")).length >= 2, "needs two domain controllers");
  assert.ok(p.vms.filter((v) => v.os === "Win11" && v.vtpm).length >= 3, "Windows 11 clients need vTPM");
  assert.ok(p.vms.some((v) => v.role === "client-workgroup" && v.domainJoined === false), "needs a non-domain client");
  const ids = p.steps.map((s) => s.id); assert.equal(new Set(ids).size, ids.length);
  for (const ph of ["host", "vm", "ad", "gpo", "infra", "join", "fault", "evidence"]) assert.ok(p.counts.byPhase[ph] > 0, "no steps in phase " + ph);
  const faults = p.steps.filter((s) => s.phase === "fault"); assert.equal(faults.length, 14);
  for (const f of faults) assert.equal(f.hasRevert, true, f.id + " has no revert");
  for (const s of p.steps) assert.match(s.actionSha256, /^[0-9a-f]{64}$/);
  assert.equal(p.gpoExpectations.length, 7);
  assert.ok(p.gpoExpectations.some((e) => e.Setting === "NoAutoUpdate" && e.Computer === "W11-03" && e.Expect === 0), "enforced-override case missing");
});

test("P7-L4 the user generator is deterministic, unique, covers the special states, and puts no secret in the plan", (t) => {
  if (need(t)) return;
  const a = plan([...BIG, "-UserCount", "300", "-Seed", "7"], "l4a"), b = plan([...BIG, "-UserCount", "300", "-Seed", "7"], "l4b"), c = plan([...BIG, "-UserCount", "300", "-Seed", "8"], "l4c");
  assert.equal(a.users.length, 300); assert.deepEqual(a.users, b.users); assert.notDeepEqual(a.users, c.users);
  assert.equal(new Set(a.users.map((u) => u.sam)).size, 300);
  for (const u of a.users) assert.ok(u.sam.length <= 20, u.sam);
  const flags = a.plan.counts.userFlags;
  for (const k of ["locked", "pwd-must-change", "disabled", "never-logged-on", "server-admin", "service", "privileged"]) assert.ok(flags[k] >= 1, "no users flagged " + k);
  const thousand = plan([...BIG, "-UserCount", "1000"], "l4d"); assert.equal(thousand.users.length, 1000);
  const small = plan([...BIG, "-UserCount", "20"], "l4e"); assert.notEqual(small.r.status, 0, "20 users must be refused");
  const text = JSON.stringify(a.plan) + JSON.stringify(a.users);
  assert.doesNotMatch(text, /"[^"]*(password|pwd|secret)[^"]*"\s*:\s*"[^"]{6,}"/i);
});

test("P7-L5 fit arithmetic: a 32 GB profile does NOT fit a 16 GB host, the 16 GB profile fits a 16 GB host, no spec means unknown", (t) => {
  if (need(t)) return;
  const small = plan(["-HostSpecJson", '{"ram_gb":16,"disk_gb":500,"cores":8}'], "l5a").plan.host.fit;
  assert.equal(small.fits, false); assert.match(small.reasons.join(" "), /RAM 16 GB/);
  const ok16 = plan(["-Profile", "host-16gb", "-HostSpecJson", '{"ram_gb":16,"disk_gb":300,"cores":4}'], "l5b");
  assert.equal(ok16.plan.host.fit.fits, true); assert.equal(ok16.plan.vms.length, 4);
  assert.deepEqual([...new Set(ok16.plan.gpoExpectations.map((e) => e.Computer))].sort(), ["W11-01"], "expectations must only name computers in the profile");
  const unknown = plan([], "l5c").plan.host.fit; assert.equal(unknown.fits, null);
  assert.equal(plan(["-HostSpecJson", '{"ram_gb":16}'], "l5d").r.status === 0, false, "an incomplete host spec must be rejected");
});

test("P7-L6 Apply and Fault REFUSE by default and create nothing (no env, wrong host name, not Windows, no fit proof)", (t) => {
  if (need(t)) return;
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "vlab-ref-")), sec = fs.mkdtempSync(path.join(os.tmpdir(), "vlab-sec-"));
  const full = { VELOLAB_APPLY: "1", VELOLAB_SECRETS_DIR: sec, VELOLAB_EVIDENCE_DIR: path.join(out, "ev"), VELOLAB_GOLDEN_SERVER: "x", VELOLAB_GOLDEN_WIN11: "y", VELOLAB_GOLDEN_ADMIN_PASSWORD: "p" };
  const cases = [["Apply", [], {}], ["Apply", ["-ConfirmHost", "wrong"], full], ["Fault", ["-FaultId", "F01"], full], ...(process.platform === "win32" ? [] : [["Fault", ["-FaultId", "F01", "-ConfirmHost", os.hostname(), ...BIG], full]])]; // never on Windows: with every guard satisfied this would attempt a REAL Hyper-V fault on the machine running the tests (it did on the hosted runner: "unable to find VM DC1")
  for (const [mode, extra, env] of cases) {
    const sub = path.join(out, mode + extra.length);
    const r = ps([path.join(LAB, "New-VeloLab.ps1"), "-Mode", mode, "-OutDir", sub, ...extra], env);
    assert.notEqual(r.status, 0, mode + " must refuse"); assert.match(r.stdout + r.stderr, /REFUSED/);
    assert.equal(fs.existsSync(sub), false, "a refused run created its output dir");
    assert.deepEqual(fs.readdirSync(sec), [], "a refused run wrote secrets");
  }
  if (process.platform !== "win32") { const r = ps([path.join(LAB, "New-VeloLab.ps1"), "-Mode", "Apply", "-ConfirmHost", os.hostname(), ...BIG], { ...full, VELOLAB_APPLY: "1" }); assert.match(r.stdout + r.stderr, /not a Windows host/); }
});

test("P7-L7 password generator meets the lab policy (length, all 4 classes, no repeats across runs); no secret file or password literal is committed", (t) => {
  if (need(t)) return;
  const r = spawnSync(PWSH, ["-NoProfile", "-Command", `. '${path.join(LAB, "lib", "Lab.Core.ps1")}'; 1..200 | ForEach-Object { New-LabPassword 20 }`], { encoding: "utf8" });
  const pws = r.stdout.trim().split(/\r?\n/); assert.equal(pws.length, 200); assert.equal(new Set(pws).size, 200);
  for (const p of pws) { assert.equal(p.length, 20); assert.match(p, /[A-Z]/); assert.match(p, /[a-z]/); assert.match(p, /[0-9]/); assert.match(p, /[!@#%+=]/); }
  const src = fs.readdirSync(LAB, { recursive: true }).filter((f) => /\.(ps1|psd1|md)$/.test(f)).map((f) => fs.readFileSync(path.join(LAB, f), "utf8")).join("\n");
  assert.doesNotMatch(src, /-AsPlainText -Force\)\s*#|ConvertTo-SecureString\s+['"][^'"$]{6,}['"]/, "a password literal is converted to a secure string");
  assert.equal(fs.existsSync(path.join(LAB, "lab-secrets.json")), false);
});

test("P7-L8 S9-style separation: lab tooling imports nothing from the agents, lib/fix or the Graph code", () => {
  const src = fs.readdirSync(LAB, { recursive: true }).filter((f) => f.endsWith(".ps1")).map((f) => fs.readFileSync(path.join(LAB, f), "utf8")).join("\n");
  assert.doesNotMatch(src, /VeloDesk-(Endpoint|Device|Enterprise)Agent|lib[\\/]fix|Microsoft\.Graph|graph\.microsoft\.com|graph-mock|\bConnect-MgGraph|\bGet-Mg[A-Z]/i);
});
