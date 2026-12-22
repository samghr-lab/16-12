<#
 MEASUREMENT (TEST ONLY) of one suspected cause of the intermittent s5-windows-p4567 failures (W6-4, W7-1, W7-3): the Device Agent's Write-VdLog swallows every exception (`try{...}catch{}`), so an append that collides with another handle on agent.log would silently lose a log line,
 and those steps read agent.log to decide PASS/FAIL. This script runs the REAL Write-VdLog (extracted from agent/device/VeloDesk-DeviceAgent.ps1 with the PowerShell parser, not a copy) from several concurrent Windows PowerShell 5.1 processes while another process keeps reading the file with Get-Content (as the harness does),
 then counts how many of the expected lines are missing. It proves or disproves the mechanism on a hosted runner only; it says nothing about a real PC. Per round it counts lost lines, duplicates, mixed (garbled) lines, per-writer order violations and unexpected lines; it exits 1 if any is non-zero.
#>
param([Parameter(Mandatory)][string]$Repo,[Parameter(Mandatory)][string]$Evidence,[int]$Rounds=5,[int]$Writers=3,[int]$Lines=300,[switch]$NoReader)
$ErrorActionPreference='Continue'; New-Item -ItemType Directory -Force -Path $Evidence | Out-Null
$PS51="$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"; $Agent=Join-Path $Repo 'agent\device\VeloDesk-DeviceAgent.ps1'
$tk=$null; $er=$null; $ast=[Management.Automation.Language.Parser]::ParseFile($Agent,[ref]$tk,[ref]$er)
$fn=$ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Write-VdLog' },$true) | Select-Object -First 1
if(-not $fn){ Write-Host 'BLOCKED: Write-VdLog not found'; exit 0 }
$fnFile=Join-Path $Evidence 'Write-VdLog.ps1'; Set-Content -LiteralPath $fnFile -Value $fn.Extent.Text -Encoding UTF8
$wFile=Join-Path $Evidence 'writer.ps1'; $rFile=Join-Path $Evidence 'reader.ps1'
Set-Content -LiteralPath $wFile -Encoding UTF8 -Value 'param($fnFile,$dir,$id,$n); . $fnFile; for($i=0;$i -lt $n;$i++){ Write-VdLog $dir ("w{0}-{1}" -f $id,$i) }'
Set-Content -LiteralPath $rFile -Encoding UTF8 -Value 'param($f,$secs); $end=(Get-Date).AddSeconds($secs); while((Get-Date) -lt $end){ try{ $x=@(Get-Content -LiteralPath $f -Encoding UTF8 -ErrorAction Stop).Count }catch{} }'
$total=0; $summary=@()
for($r=1;$r -le $Rounds;$r++){
 $dir=Join-Path $Evidence "round$r"; New-Item -ItemType Directory -Force -Path $dir | Out-Null; $log=Join-Path $dir 'agent.log'; Set-Content -LiteralPath $log -Value 'seed' -Encoding ASCII
 $procs=@(); $rd=$null; if(-not $NoReader){ $rd=Start-Process -FilePath $PS51 -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$rFile,$log,'40') -PassThru -WindowStyle Hidden }
 foreach($w in 1..$Writers){ $procs+=Start-Process -FilePath $PS51 -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$wFile,$fnFile,$dir,"$w","$Lines") -PassThru -WindowStyle Hidden }
 foreach($p in $procs){ [void]$p.WaitForExit(120000) }; if($rd){ try{ $rd.Kill() }catch{} }
 $have=@{}; $dup=0; $garbled=0; $ooo=0; $last=@{}; $other=0
 foreach($l in @(Get-Content -LiteralPath $log -Encoding UTF8)){
  if($l -eq 'seed'){ continue }
  if($l -match '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z (w(\d+)-(\d+))$'){ $id=$Matches[1]; $w=[int]$Matches[2]; $i=[int]$Matches[3]; if($have.ContainsKey($id)){ $dup++ } else { $have[$id]=1 }; if($last.ContainsKey($w) -and $i -le $last[$w]){ $ooo++ }; $last[$w]=$i }
  elseif($l -match 'w\d+-\d+'){ $garbled++ } else { $other++ } }
 if($have.Count -eq 0){ Write-Host "BLOCKED round ${r}: no writer line reached the file, so the harness itself did not run; this round proves nothing"; $summary+="round $r BLOCKED (harness)"; continue }
 $lost=0; foreach($w in 1..$Writers){ for($i=0;$i -lt $Lines;$i++){ if(-not $have.ContainsKey("w$w-$i")){ $lost++ } } }
 $total+=($lost+$dup+$garbled+$ooo+$other); $summary+="round $r expected=$($Writers*$Lines) unique=$($have.Count) LOST=$lost DUPLICATES=$dup MIXED_LINES=$garbled OUT_OF_ORDER_PER_WRITER=$ooo OTHER_LINES=$other"; Write-Host $summary[-1]
}
Set-Content -LiteralPath (Join-Path $Evidence 'summary.txt') -Value ($summary + "TOTAL_DEFECTS=$total") -Encoding UTF8
Write-Host "TOTAL_DEFECTS=$total (lost + duplicates + mixed + out-of-order + other) over $Rounds rounds ($Writers concurrent writers x $Lines lines)"
if($total -gt 0){ exit 1 } else { exit 0 }
