/* dns and apipa_dhcp playbooks (owner unfreeze 2026-12-29). Evidence: [simulated] pwsh with stubbed cmdlets; no Windows network is touched. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const AGENT = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "agent", "enterprise");
const PWSH = spawnSync("pwsh", ["-NoProfile", "-Command", "1"]).status === 0 ? "pwsh" : null;
if (!PWSH && process.env.VELODESK_REQUIRE_PWSH === "1") throw new Error("pwsh is required here and was not found");
const ps = (script) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vdp-")), f = path.join(d, "t.ps1");
  fs.writeFileSync(f, "param($Agent)\n$ErrorActionPreference='Stop'\n. (Join-Path $Agent 'VeloDesk-Playbooks.ps1')\nfunction Start-Sleep{}\n" + script);
  const r = spawnSync(PWSH, ["-NoProfile", "-NonInteractive", "-File", f, AGENT], { encoding: "utf8" }); fs.rmSync(d, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout.trim().split("\n").map((l) => l.trim());
};
const line = "function Out-R($r){ $r.status + '|' + ($r.reasons -join ',') }\n";

/* Get-VdeNameFail below mirrors the real probe: without IP connectivity it answers "no name fault". $script:tcp is consumed one answer per call, the last one repeats. */
const DNS = line + `
function Test-VdeTcp{ $v=$script:tcp[0]; if($script:tcp.Count -gt 1){ $script:tcp=@($script:tcp[1..($script:tcp.Count-1)]) }; $v }
function Get-VdeNameFail{ if(-not (Test-VdeTcp '1.1.1.1' 443)){return $false}; $script:fail }
function Clear-DnsClientCache{ $script:fail=$script:after; $script:tcp=@($script:next) }
function Run($after,$next){ $script:fail=$true; $script:tcp=@($true); $script:after=$after; $script:next=$next; Out-R (Invoke-VdPlaybook -Id dns -Apply -AllowUnsigned) }
`;
test("dns: success only with IP connectivity; without it the result is unknown, never success", { skip: !PWSH }, () => {
  const out = ps(DNS + `
Run $false @($true)
Run $true @($true)
Run $true @($false)
Run $false @($true,$false)
Run $false @($false,$true)
`);
  assert.deepEqual(out, ["success|", "failed|verification_failed,no_rollback_escalate", "inconclusive|cannot_measure_ask_employee", "inconclusive|cannot_measure_ask_employee", "inconclusive|cannot_measure_ask_employee"]);
});

/* adapters: name, ifIndex, dhcp, ip. ipconfig is a stub that records its arguments; a successful renew gives that adapter a network address. */
const NET = line + `
$script:calls=@(); $script:set=@(); $script:started=@(); $script:svc='running'; $script:renewWorks=$true
function A($n,$i,$dhcp,$ip){ [pscustomobject]@{Name=$n;ifIndex=$i;Status='Up';Dhcp=$dhcp;IP=$ip} }
function Get-NetAdapter{ param([switch]$Physical) $script:nics }
function Get-NetIPInterface{ param($InterfaceIndex,$AddressFamily) $x=$script:nics | Where-Object{$_.ifIndex -eq $InterfaceIndex}; [pscustomobject]@{Dhcp=$x.Dhcp} }
function Get-NetIPAddress{ param($InterfaceIndex,$AddressFamily,$ErrorAction) $x=$script:nics | Where-Object{$_.ifIndex -eq $InterfaceIndex}; if($x.IP){ [pscustomobject]@{IPAddress=$x.IP;AddressState='Preferred'} } }
function Get-VdeServiceWord{ $script:svc }
function Set-Service{ $script:set+=,($args -join ' ') }
function Start-Service{ param($Name,$ErrorAction) $script:started+=,$Name }
function ipconfig.exe{ $script:calls+=,($args -join ' '); if($args[0] -eq '/renew' -and $script:renewWorks){ foreach($x in $script:nics){ if($x.Name -eq $args[1] -or $args.Count -eq 1){ $x.IP='10.0.0.9' } } } }
$script:gw='10.0.0.1'; $script:reply=$true; $script:pinged=@()
function Get-NetRoute{ param($InterfaceIndex,$DestinationPrefix,$ErrorAction) if($script:gw){ [pscustomobject]@{NextHop=$script:gw} } }
function Test-Connection{ param($ComputerName,$Count,[switch]$Quiet,$ErrorAction) $script:pinged+=,$ComputerName; $script:reply }
function Run{ $script:calls=@(); $script:set=@(); $script:started=@(); Out-R (Invoke-VdPlaybook -Id apipa_dhcp -Apply -AllowUnsigned); 'calls=' + ($script:calls -join ';'); 'set=' + $script:set.Count + ' started=' + ($script:started -join ',') }
`;
test("apipa_dhcp: releases and renews only the DHCP adapter that holds 169.254; a static one is never touched", { skip: !PWSH }, () => {
  const out = ps(NET + `
$script:nics=@((A 'Ethernet 2' 1 'Enabled' '169.254.1.5'), (A 'Lab static' 2 'Disabled' '169.254.7.7'))
Run
`);
  assert.deepEqual(out, ["success|", "calls=/release Ethernet 2;/renew Ethernet 2", "set=0 started="]);
});
test("apipa_dhcp: a disabled DHCP service is refused and escalated, never re-enabled; an unreadable state is refused too", { skip: !PWSH }, () => {
  const out = ps(NET + `
$script:nics=@((A 'Ethernet' 1 'Enabled' '169.254.1.5'))
$script:svc='disabled'; Run
$script:svc=$null; Run
$script:svc='stopped'; Run
`);
  assert.deepEqual(out, [
    "refused|dhcp_service_disabled_escalate", "calls=", "set=0 started=",
    "refused|dhcp_service_state_unknown", "calls=", "set=0 started=",
    "success|", "calls=/release Ethernet;/renew Ethernet", "set=0 started=Dhcp",
  ]);
});
test("apipa_dhcp: a failed renew rolls back on the same adapter only; a wildcard adapter name is refused", { skip: !PWSH }, () => {
  const out = ps(NET + `
$script:renewWorks=$false; $script:nics=@((A 'Ethernet' 1 'Enabled' '169.254.1.5')); Run
$script:nics=@((A 'Local Area Connection* 1' 1 'Enabled' '169.254.1.5')); Run
$script:nics=@((A 'Ethernet' 1 'Disabled' '169.254.1.5')); Run
`);
  assert.deepEqual(out, [
    "rolled_back|verification_failed", "calls=/release Ethernet;/renew Ethernet;/renew Ethernet", "set=0 started=",
    "refused|adapter_name_has_wildcard", "calls=", "set=0 started=",
    "refused|static_address_adapter", "calls=", "set=0 started=",
  ]);
});
test("apipa_dhcp: if an adapter that was renewed no longer exists, the result is unknown, never success", { skip: !PWSH }, () => {
  const out = ps(NET + `
function ipconfig.exe{ $script:calls+=,($args -join ' '); if($args[0] -eq '/renew'){ foreach($x in $script:nics){ $x.IP='10.0.0.9' }; if($args[1] -eq $script:vanish){ $script:nics=@($script:nics | Where-Object{$_.Name -ne $script:vanish}) } } }
$script:vanish='Ethernet'; $script:nics=@((A 'Ethernet' 1 'Enabled' '169.254.1.5')); Run
$script:vanish='Dock'; $script:nics=@((A 'Ethernet' 1 'Enabled' '169.254.1.5'), (A 'Dock' 2 'Enabled' '169.254.2.6')); Run
`);
  assert.deepEqual([out[0], out[3]], ["inconclusive|cannot_measure_ask_employee", "inconclusive|cannot_measure_ask_employee"]);
});
test("apipa_dhcp: success only if the gateway of the renewed adapter replies; otherwise unknown", { skip: !PWSH }, () => {
  const out = ps(NET + `
function Case{ $script:pinged=@(); $script:nics=@((A 'Ethernet' 1 'Enabled' '169.254.1.5')); Run; 'pinged=' + (($script:pinged | Select-Object -Unique) -join ',') }
Case
$script:reply=$false; Case
$script:reply=$true; $script:gw=$null; Case
$script:gw='0.0.0.0'; Case
$script:gw='10.0.0.1'; function Test-Connection{ param($ComputerName,$Count,[switch]$Quiet,$ErrorAction) throw 'icmp blocked' }; Case
`);
  const at = (i) => [out[i * 4], out[i * 4 + 3]], unknown = "inconclusive|cannot_measure_ask_employee";
  assert.deepEqual(at(0), ["success|", "pinged=10.0.0.1"]);
  assert.deepEqual(at(1), [unknown, "pinged=10.0.0.1"]);
  assert.deepEqual(at(2), [unknown, "pinged="]);
  assert.deepEqual(at(3), [unknown, "pinged="]);
  assert.deepEqual(at(4), [unknown, "pinged="]);
});
test("apipa_dhcp: with two renewed adapters, one silent gateway makes the result unknown; a still self-assigned address fails without any ping", { skip: !PWSH }, () => {
  const out = ps(NET + `
function Get-NetRoute{ param($InterfaceIndex,$DestinationPrefix,$ErrorAction) [pscustomobject]@{NextHop="10.0.$InterfaceIndex.1"} }
function Test-Connection{ param($ComputerName,$Count,[switch]$Quiet,$ErrorAction) $script:pinged+=,$ComputerName; $ComputerName -ne '10.0.2.1' }
$script:nics=@((A 'Ethernet' 1 'Enabled' '169.254.1.5'), (A 'Dock' 2 'Enabled' '169.254.2.6')); Run
$script:renewWorks=$false; $script:pinged=@(); $script:nics=@((A 'Ethernet' 1 'Enabled' '169.254.1.5')); Run; 'pinged=' + $script:pinged.Count
`);
  assert.deepEqual([out[0], out[3], out[6]], ["inconclusive|cannot_measure_ask_employee", "rolled_back|verification_failed", "pinged=0"]);
});
