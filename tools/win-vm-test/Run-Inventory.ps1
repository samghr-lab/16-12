<#
 Evidence for the Device Agent HARDWARE INVENTORY collector (agent/device/VeloDesk-DeviceAgent.ps1: Get-VdInventory / Send-VdInventory) on a DISPOSABLE Windows host, Windows PowerShell 5.1. TEST ONLY, read-only: nothing is installed or changed.
 What this CAN show: the collector runs under real PS 5.1, every value is bounded and of the right type, the canonical JSON parses, it finishes quickly, and the Node tests of the transport pass against real PS 5.1.
 What it can NOT show: that model/serial/CPU are right on real hardware (a hosted VM reports virtual values), or anything on a domain-joined / GPO-restricted machine (T2). A missing value is BLOCKED with the reason, never a pass. The serial NUMBER is never written to the evidence (only its length).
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
$raw=(& $PS51 -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -Command ". '$Agent'; `$t=Get-VdInventory; ConvertTo-Canonical `$t" 2>&1 | Out-String).Trim(); $sw.Stop(); $ms=$sw.ElapsedMilliseconds
$o=$null; try{ $o=$raw | ConvertFrom-Json }catch{}; $redacted=$raw; if($o -and $o.serial){ $redacted=$raw.Replace([string]$o.serial,'<serial:redacted>') }
Save-Text 'inventory-raw.txt' ("elapsedMs=$ms`n$redacted") | Out-Null
Step 'I-1' 'collector runs under Windows PowerShell 5.1 and its canonical JSON parses' { if($null -ne $o){ Pass "parsed; keys=$((@($o.PSObject.Properties.Name) | Sort-Object) -join ',')" } else { Fail "not JSON: $redacted" } }
foreach($k in 'manufacturer','model','cpu_name','os_caption','os_build','os_arch'){ Step ("I-"+$k) ("$k is a bounded safe string (<=80, safe characters)") {
  if($null -eq $o){ return (Fail 'no parsed output') }; $v=$o.$k; if($null -eq $v){ return (Blocked "$k omitted by the collector on this host; not a pass") }
  if($v -is [string] -and $v.Length -ge 1 -and $v.Length -le 80 -and $v -cmatch '^[A-Za-z0-9 ._()/+:,-]+$'){ Pass "$k=$v" } else { Fail "$k invalid: type=$($v.GetType().Name) len=$([string]$v.Length)" } } }
foreach($k in 'ram_mb','cpu_cores','disk_total_gb'){ Step ("I-"+$k) ("$k is a positive integer in the server's accepted range") {
  if($null -eq $o){ return (Fail 'no parsed output') }; $v=$o.$k; if($null -eq $v){ return (Blocked "$k omitted by the collector on this host; not a pass") }
  $rng=@{ram_mb=@(256,4194304);cpu_cores=@(1,1024);disk_total_gb=@(1,1048576)}[$k]; if(($v -is [int] -or $v -is [long]) -and $v -ge $rng[0] -and $v -le $rng[1]){ Pass "$k=$v" } else { Fail "$k=$v type=$($v.GetType().Name)" } } }
Step 'I-serial' 'serial is a bounded safe string (value NOT recorded here; firmware placeholders are dropped by the server)' { if($null -eq $o){ return (Fail 'no parsed output') }; $v=$o.serial; if($null -eq $v){ return (Blocked 'serial omitted (empty after cleaning) on this host') }; if($v -is [string] -and $v.Length -le 80 -and $v -cmatch '^[A-Za-z0-9 ._()/+:,-]+$'){ Pass "serial present, length=$($v.Length)" } else { Fail 'serial invalid' } }
Step 'I-sw' 'software: at most 300 entries, names bounded and safe, no duplicates' {
 if($null -eq $o){ return (Fail 'no parsed output') }; $s=@($o.software); if($s.Count -eq 0 -or $null -eq $o.software){ return (Blocked 'no software entries read on this host') }
 $bad=@($s | Where-Object { -not ($_.name -is [string]) -or $_.name.Length -gt 80 -or $_.name -cnotmatch '^[A-Za-z0-9 ._()/+:,-]+$' -or ($_.version -and ([string]$_.version).Length -gt 32) }); $dup=$s.Count-@($s | ForEach-Object { "$($_.name)|$($_.version)" } | Select-Object -Unique).Count
 if($s.Count -gt 300){ Fail "count=$($s.Count) over 300" } elseif($bad.Count -gt 0){ Fail ("invalid entries: "+$bad.Count) } elseif($dup -gt 0){ Fail "duplicates=$dup" } else { Pass "count=$($s.Count); first=$((@($s | Select-Object -First 5 | ForEach-Object { $_.name })) -join '; ')" } }
Step 'I-nokey' 'no licence-key or per-user data is collected: the output carries only the whitelisted keys' {
 if($null -eq $o){ return (Fail 'no parsed output') }; $allowed=@('manufacturer','model','serial','cpu_name','cpu_cores','ram_mb','os_caption','os_build','os_arch','disk_total_gb','software'); $extra=@($o.PSObject.Properties.Name | Where-Object { $_ -notin $allowed })
 if($extra.Count -eq 0){ Pass 'only whitelisted keys' } else { Fail ("unexpected keys: "+($extra -join ',')) } }
Step 'I-time' 'collector (including PowerShell start-up and the registry read) finishes in under 30 s' { if($ms -lt 30000){ Pass "$ms ms" } else { Fail "$ms ms" } }
Step 'I-node' 'Node tests of the transport (route + signed request from the REAL agent function) against Windows PowerShell 5.1' {
 $node=(Get-Command node -ErrorAction SilentlyContinue); if(-not $node){ return (Blocked 'node not installed') }
 $env:VELODESK_PS_EXE=$PS51; Push-Location $Repo; try{ $t=& node --test tests/p7-device-inventory.test.mjs 2>&1 | Out-String }finally{ Pop-Location }; $f=Save-Text 'inventory-node-tap.txt' $t
 $p=[regex]::Match($t,'(?m)^# pass (\d+)').Groups[1].Value; $fl=[regex]::Match($t,'(?m)^# fail (\d+)').Groups[1].Value; $sk=[regex]::Match($t,'(?m)^# skipped (\d+)').Groups[1].Value
 if($fl -eq '0' -and $sk -eq '0' -and [int]$p -ge 7){ Pass "pass=$p fail=$fl skipped=$sk ($f)" } else { Fail "pass=$p fail=$fl skipped=$sk ($f)" } }
Save-Text 'results.json' ($script:Results | ConvertTo-Json -Depth 4) | Out-Null
$md=@('| ID | result | step | evidence |','|---|---|---|---|'); foreach($r in $script:Results){ $md+="| $($r.id) | $($r.result) | $($r.desc) | $(($r.evidence -replace '\|','/' -replace '\r?\n',' ')) |" }
Save-Text 'results.md' ($md -join "`n") | Out-Null; $script:Results | Format-Table id,result,desc -AutoSize | Out-String | Write-Host
$f=@($script:Results | Where-Object { $_.result -eq 'FAIL' }).Count; Write-Host "FAIL=$f. Evidence folder: $Evidence"; exit 0
