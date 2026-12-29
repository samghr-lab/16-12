/* `slow` (owner decision 2026-12-29): only files older than 7 days, never through or across junctions / reparse points.
   The catalog command itself is executed against a throwaway TEMP. Windows: junctions, on pwsh AND Windows PowerShell 5.1. Elsewhere: pwsh with symbolic links. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { byId } from "../lib/fix/catalog.mjs";
import { stepsOf, toolOfStep } from "../lib/fix/step-tools.mjs";

const WIN = process.platform === "win32";
const has = (sh) => spawnSync(sh, ["-NoProfile", "-Command", "1"]).status === 0;
const SHELLS = (WIN ? ["pwsh", "powershell"] : ["pwsh"]).filter(has);
if (!SHELLS.includes("pwsh") && process.env.VELODESK_REQUIRE_PWSH === "1") throw new Error("pwsh is required here and was not found");

const OLD = new Date(Date.now() - 30 * 86400_000), RECENT = new Date(Date.now() - 6 * 86400_000);
const put = (f, when) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, "x"); if (when) fs.utimesSync(f, when, when); return f; };
const link = (target, at) => fs.symlinkSync(target, at, WIN ? "junction" : "dir");
/* runs the command the way the agent does: each step as its own script block */
const run = (shell, temp) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vds-")), f = path.join(d, "t.ps1"), cmd = path.join(d, "cmd.txt");
  fs.writeFileSync(cmd, byId.slow.cmd);
  fs.writeFileSync(f, "param($Cmd,$Temp)\n$env:TEMP=$Temp\n$Error.Clear()\n$code=0\ntry{ foreach($st in ((Get-Content -Raw -LiteralPath $Cmd) -split '; ')){ & ([scriptblock]::Create($st)) | Out-Null } }catch{ $code=1 }\nif($Error.Count -gt 0){ $code=1 }\n\"exit=$code\"\n");
  const r = spawnSync(shell, ["-NoProfile", "-NonInteractive", ...(WIN ? ["-ExecutionPolicy", "Bypass"] : []), "-File", f, cmd, temp], { encoding: "utf8", cwd: d });
  fs.rmSync(d, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout.trim();
};
const fixture = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vdt-")), temp = path.join(root, "Temp"), outside = path.join(root, "outside");
  const f = { root, temp, outside,
    old: put(path.join(temp, "old.tmp"), OLD), fresh: put(path.join(temp, "new.tmp")), sixDays: put(path.join(temp, "six.tmp"), RECENT),
    deepOld: put(path.join(temp, "a", "b", "old.log"), OLD), deepNew: put(path.join(temp, "a", "b", "new.log")),
    hidden: put(path.join(temp, ".hidden-old"), OLD), bracket: put(path.join(temp, "x[1]", "old [2].tmp"), OLD),
    victim: put(path.join(outside, "keep.docx"), OLD), victimDeep: put(path.join(outside, "sub", "keep2.docx"), OLD) };
  link(outside, path.join(temp, "jump")); link(outside, path.join(temp, "a", "jump2"));
  return f;
};

for (const shell of SHELLS) {
  test(`slow [${shell}]: deletes only files older than 7 days, keeps newer ones`, () => {
    const f = fixture();
    assert.equal(run(shell, f.temp), "exit=0");
    for (const k of ["old", "deepOld", "hidden", "bracket"]) assert.ok(!fs.existsSync(f[k]), k + " should be deleted");
    for (const k of ["fresh", "sixDays", "deepNew"]) assert.ok(fs.existsSync(f[k]), k + " should be kept");
    fs.rmSync(f.root, { recursive: true, force: true });
  });
  test(`slow [${shell}]: never enters or removes a junction / link`, () => {
    const f = fixture();
    run(shell, f.temp);
    for (const k of ["victim", "victimDeep"]) assert.ok(fs.existsSync(f[k]), k + " outside TEMP must survive");
    for (const l of ["jump", path.join("a", "jump2")]) assert.ok(fs.lstatSync(path.join(f.temp, l)).isSymbolicLink(), l + " stays");
    fs.rmSync(f.root, { recursive: true, force: true });
  });
  test(`slow [${shell}]: a TEMP that is itself a link, or missing, changes nothing and reports an error`, () => {
    const f = fixture(), alias = path.join(f.root, "TempLink");
    link(f.temp, alias);
    assert.equal(run(shell, alias), "exit=1"); assert.ok(fs.existsSync(f.old));
    assert.equal(run(shell, path.join(f.root, "nope")), "exit=1"); assert.ok(fs.existsSync(f.old));
    fs.rmSync(f.root, { recursive: true, force: true });
  });
}
test("slow: the command is one step with a known tool, and short enough for the result parser (400)", () => {
  assert.ok(byId.slow.cmd.length <= 400, String(byId.slow.cmd.length));
  const steps = stepsOf(byId.slow.cmd);
  assert.equal(steps.length, 1); assert.equal(toolOfStep(steps[0]), "powershell");
});
