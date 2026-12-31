/* `slow` verification (owner decision 2026-12-29): the Agent counts files older than 7 days, never through reparse points, $null when it cannot count;
   nothing old before the run is never reported as solved. Uses the Agent's own function and the catalog command on a throwaway TEMP. Windows: real lock and junctions, pwsh and 5.1. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { byId } from "../lib/fix/catalog.mjs";
import { SCHEMA_V4, assessResult4 } from "../lib/fix/result-v4.mjs";

const WIN = process.platform === "win32";
const AGENT = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "agent", "endpoint", "VeloDesk-EndpointAgent.ps1");
const has = (sh) => spawnSync(sh, ["-NoProfile", "-Command", "1"]).status === 0;
const SHELLS = (WIN ? ["pwsh", "powershell"] : ["pwsh"]).filter(has);
if (!SHELLS.includes("pwsh") && process.env.VELODESK_REQUIRE_PWSH === "1") throw new Error("pwsh is required here and was not found");

const OLD = new Date(Date.now() - 30 * 86400_000);
const put = (f, when) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, "x"); if (when) fs.utimesSync(f, when, when); return f; };
const link = (target, at) => fs.symlinkSync(target, at, WIN ? "junction" : "dir");
const tree = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), "vdm-")), temp = path.join(root, "Temp"); fs.mkdirSync(temp); return { root, temp }; };
/* loads ONLY Get-VdTempCount from the Agent (parsed, not copied) and runs `body` */
const ps = (shell, temp, body) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vdm-ps-")), f = path.join(d, "t.ps1"), cmd = path.join(d, "cmd.txt");
  fs.writeFileSync(cmd, byId.slow.cmd);
  fs.writeFileSync(f, `param($Agent,$Temp,$Cmd)
$ast=[System.Management.Automation.Language.Parser]::ParseFile($Agent,[ref]$null,[ref]$null)
$fn=$ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-VdTempCount'},$true)
. ([scriptblock]::Create($fn.Extent.Text))
$env:TEMP=$Temp
function M{ $n=Get-VdTempCount; if($null -eq $n){'null'}else{[string]$n} }
function Fix{ $Error.Clear(); try{ & ([scriptblock]::Create((Get-Content -Raw -LiteralPath $Cmd))) | Out-Null }catch{ return 1 }; if($Error.Count -gt 0){1}else{0} }
${body}
`);
  const r = spawnSync(shell, ["-NoProfile", "-NonInteractive", ...(WIN ? ["-ExecutionPolicy", "Bypass"] : []), "-File", f, AGENT, temp, cmd], { encoding: "utf8", cwd: d });
  fs.rmSync(d, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout.trim().split("\n").map((l) => l.trim());
};
const judge = (before, after, exitCode, status) => assessResult4({ schema: SCHEMA_V4, mode: "slow", status, adminRun: false, command: byId.slow.cmd, changesApplied: true,
  steps: [{ tool: "powershell", exitCode }], restorePoint: { status: "created", at: 1_800_000_000_000 }, services: [], verification: [{ check: "temp_cleanup", before, after }], after: [] });

for (const shell of SHELLS) {
  test(`slow count [${shell}]: only old files, at any depth, never through a link; new files and folders do not count`, () => {
    const { root, temp } = tree(), outside = path.join(root, "outside");
    put(path.join(temp, "old.tmp"), OLD); put(path.join(temp, "a", "b", "old.log"), OLD); put(path.join(temp, "new.tmp")); put(path.join(temp, "a", "new.log")); put(path.join(outside, "victim"), OLD); link(outside, path.join(temp, "jump"));
    const out = ps(shell, temp, "M\nFix\nM");
    assert.deepEqual(out, ["2", "0", "0"]);
    assert.equal(judge(2, 0, 0, "success").status, "success");
    fs.rmSync(root, { recursive: true, force: true });
  });
  test(`slow count [${shell}]: null when it cannot count (missing, link root, listing refused)`, () => {
    const { root, temp } = tree(), alias = path.join(root, "alias"); put(path.join(temp, "old.tmp"), OLD); link(temp, alias);
    assert.deepEqual(ps(shell, alias, "M"), ["null"]);
    assert.deepEqual(ps(shell, path.join(root, "nope"), "M"), ["null"]);
    assert.deepEqual(ps(shell, temp, "function Get-ChildItem{ [CmdletBinding()]param($LiteralPath,[switch]$Force) Write-Error 'Access is denied.' }\nM"), ["null"]);
    fs.rmSync(root, { recursive: true, force: true });
  });
  test(`slow count [${shell}]: a locked file stays counted: partial with progress, failed without`, () => {
    /* Windows: a real exclusive handle. Elsewhere nothing can lock a file against root, so Remove-Item is stubbed to refuse it. */
    const hold = (f) => WIN ? `$h=[IO.File]::Open((Join-Path $Temp '${f}'),'Open','Read','None')`
      : `function Remove-Item{ param($LiteralPath,[switch]$Force) if($LiteralPath -like '*${f}'){ Write-Error 'in use'; return }; Microsoft.PowerShell.Management\\Remove-Item -LiteralPath $LiteralPath -Force }`;
    const { root, temp } = tree(); put(path.join(temp, "locked.tmp"), OLD); put(path.join(temp, "free.tmp"), OLD); put(path.join(temp, "new.tmp"));
    assert.deepEqual(ps(shell, temp, hold("locked.tmp") + "\nM\nFix\nM\nFix\nM"), ["2", "1", "1", "1", "1"]);
    assert.equal(judge(2, 1, 1, "partial").status, "partial");
    assert.equal(judge(1, 1, 1, "failed").status, "failed");
    fs.rmSync(root, { recursive: true, force: true });
  });
}
test("slow: nothing old before the run is never reported as solved", () => {
  const r = judge(0, 0, 0, "success");
  assert.equal(r.derived, "inconclusive"); assert.notEqual(r.status, "success"); assert.equal(r.proven, false);
  assert.equal(judge(0, 0, 0, "inconclusive").ok, true);
});
