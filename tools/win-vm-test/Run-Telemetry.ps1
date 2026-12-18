<#
 Evidence for the Device Agent TELEMETRY collector (agent/device/VeloDesk-DeviceAgent.ps1: Get-VdTelemetry / Send-VdTelemetry) on a DISPOSABLE Windows host, Windows PowerShell 5.1. TEST ONLY, read-only: nothing is installed or changed.
 What this CAN show: the collector runs under real PS 5.1, returns integers in range from real CIM/service data, finishes quickly, its canonical JSON parses, and the Node tests of the transport pass against real PS 5.1.
 What it can NOT show: that the numbers match reality under load on a Windows 11 PC (T2), or anything on a domain-joined / GPO-restricted machine. Each step is PASS/FAIL/BLOCKED; a missing value is BLOCKED with the reason, never hidden.
#>
param([Parameter(Mandatory)][string]$Repo,[Parameter(Mandatory)][string]$Evidence)
$ErrorActionPreference='Continue'; New-Item -ItemType Directory -Force -Path $Evidence | Out-Null
$PS51="$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"; $Agent=Join-Path $Repo 'agent\device\VeloDesk-DeviceAgent.ps1'; $script:Results=@()
function Save-Text($n,$t){ $p=Join-Path $Evidence $n; Set-Content -LiteralPath $p -Value $t -Encoding UTF8; return $p }
function Step([string]$Id,[string]$Desc,[scriptblock]$Body){
 $r=$null; try{ $r=& $Body }catch{ $r=@{result='FAIL';evidence="runner_error: $($_.Exception.Message) @ $($_.InvocationInfo.ScriptLineNumber)"} }
 if($null -eq $r -or -not $r.result){ $r=@{result='FAIL';evidence='runner_error: step returned nothing'} }
 $script:Results+=[pscustomobject]@{id=$Id;desc=$Desc;result=$r.result;evidence=[string]$r.evidence;time=(Get-Date).ToString('s')}
 Write-Host ("{0,-6} {1,-8} {2}" -f $Id,$r.result,$Desc); if($r.result -ne 'PASS'){ Write-Host ("   EVIDENCE[{0}]: {1}" -f $Id,([string]$r.evidence)) } }
function Pass($e){@{result='PASS';evidence=$e}}; function Fail($e){@{result='FAIL';evidence=$e}}; function Blocked($e){@{result='BLOCKED';evidence=$e}}
$sw=[Diagnostics.Stopwatch]::StartNew()
$raw=(& $PS51 -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -Command ". '$Agent'; `$t=Get-VdTelemetry; ConvertTo-Canonical `$t" 2>&1 | Out-String).Trim(); $sw.Stop(); $ms=$sw.ElapsedMilliseconds
Save-Text 'telemetry-raw.txt' ("elapsedMs=$ms`n$raw") | Out-Null; $o=$null; try{ $o=$raw | ConvertFrom-Json }catch{}
Step 'T-1' 'collector runs under Windows PowerShell 5.1 and its canonical JSON parses' { if($null -ne $o){ Pass "parsed; keys=$((@($o.PSObject.Properties.Name) | Sort-Object) -join ',')" } else { Fail "not JSON: $raw" } }
foreach($m in 'cpu_pct','mem_pct','disk_used_pct'){ Step ("T-"+$m) ("$m is an integer 0..100 from real CIM data") {
  if($null -eq $o){ return (Fail 'no parsed output') }; $v=$o.$m; if($null -eq $v){ return (Blocked "$m omitted by the collector on this host (CIM returned nothing); not a pass") }
  if(($v -is [int] -or $v -is [long]) -and $v -ge 0 -and $v -le 100){ Pass "$m=$v" } else { Fail "$m=$v type=$($v.GetType().Name)" } } }
Step 'T-uptime' 'uptime_days is a non-negative integer' { if($null -eq $o){ return (Fail 'no parsed output') }; $v=$o.uptime_days; if($null -eq $v){ return (Blocked 'uptime_days omitted') }; if(($v -is [int] -or $v -is [long]) -and $v -ge 0 -and $v -lt 3650){ Pass "uptime_days=$v" } else { Fail "uptime_days=$v" } }
Step 'T-svc' 'services: only the four fixed names, states within running/stopped/disabled, Dnscache present' {
 if($null -eq $o){ return (Fail 'no parsed output') }; $s=@($o.services); if($s.Count -eq 0){ return (Blocked 'no services reported') }
 $bad=@($s | Where-Object { $_.name -notin @('Spooler','Dnscache','W32Time','WinDefend') -or $_.state -notin @('running','stopped','disabled') }); $dns=@($s | Where-Object { $_.name -eq 'Dnscache' })
 if($bad.Count -gt 0){ Fail ("unexpected: "+($bad | ConvertTo-Json -Compress)) } elseif($dns.Count -eq 0){ Blocked 'Dnscache not reported' } else { Pass (($s | ForEach-Object { "$($_.name)=$($_.state)" }) -join ',') } }
Step 'T-time' 'collector (including PowerShell start-up) finishes in under 15 s so it cannot slow the cycle' { if($ms -lt 15000){ Pass "$ms ms" } else { Fail "$ms ms" } }
Step 'T-node' 'Node tests of the transport (route + signed request from the REAL agent function) against Windows PowerShell 5.1' {
 $node=(Get-Command node -ErrorAction SilentlyContinue); if(-not $node){ return (Blocked 'node not installed') }
 $env:VELODESK_PS_EXE=$PS51; Push-Location $Repo; try{ $t=& node --test tests/p7-device-telemetry.test.mjs 2>&1 | Out-String }finally{ Pop-Location }; $f=Save-Text 'telemetry-node-tap.txt' $t
 $p=[regex]::Match($t,'(?m)^# pass (\d+)').Groups[1].Value; $fl=[regex]::Match($t,'(?m)^# fail (\d+)').Groups[1].Value; $sk=[regex]::Match($t,'(?m)^# skipped (\d+)').Groups[1].Value
 if($fl -eq '0' -and $sk -eq '0' -and [int]$p -ge 6){ Pass "pass=$p fail=$fl skipped=$sk ($f)" } else { Fail "pass=$p fail=$fl skipped=$sk ($f)" } }
Save-Text 'results.json' ($script:Results | ConvertTo-Json -Depth 4) | Out-Null
$md=@('| ID | result | step | evidence |','|---|---|---|---|'); foreach($r in $script:Results){ $md+="| $($r.id) | $($r.result) | $($r.desc) | $(($r.evidence -replace '\|','/' -replace '\r?\n',' ')) |" }
Save-Text 'results.md' ($md -join "`n") | Out-Null; $script:Results | Format-Table id,result,desc -AutoSize | Out-String | Write-Host
$f=@($script:Results | Where-Object { $_.result -eq 'FAIL' }).Count; Write-Host "FAIL=$f. Evidence folder: $Evidence"; exit 0
