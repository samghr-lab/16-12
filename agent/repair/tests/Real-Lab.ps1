# REAL execution of repair waves A and B on a throw-away GitHub runner (Windows Server). No fakes.
# Each case breaks the real system, runs the repair, checks the system itself (not the script's answer), then undoes it.
# NOT evidence for Windows 10/11. Refuses to run anywhere except GitHub Actions.
param([ValidateSet('admin','user')][string]$As='admin', [string]$Root='C:\vdlab')
if($env:GITHUB_ACTIONS -ne 'true' -and $env:VD_LAB -ne '1'){ throw 'Real-Lab changes the machine: it only runs on a throw-away CI runner' }
$ErrorActionPreference='Continue'
. (Join-Path $Root 'VeloDesk-Wave.ps1')
$script:rows=New-Object System.Collections.ArrayList
function Row([string]$Id,[string]$Result,[string]$Detail=''){ [void]$script:rows.Add(("{0}|{1}|{2}|{3}" -f $As,$Id,$Result,($Detail -replace '[\r\n\|]+',' '))) }
function Show($r){ return ([string]$r.status+' '+[string]$r.reason) }
# Check: scriptblocks look at the real system. Broken = the fault is present; Fixed = the fault is gone.
function Case([string]$Id,[string]$Target,[scriptblock]$Break,[scriptblock]$Broken,[scriptblock]$Fixed,[bool]$HasUndo=$true,[string[]]$Ok=@('verified','needs_user_confirmation')){
 try{
  & $Break; if(-not (& $Broken)){ Row $Id 'SKIP' 'could not create the fault on this machine'; return }
  $p=Invoke-VdWave $Id 'plan' $Target; if($p.status -ne 'planned'){ Row $Id 'FAIL' ('plan: '+(Show $p)); return }
  if(-not (& $Broken)){ Row $Id 'FAIL' 'plan changed the machine'; return }
  $r=Invoke-VdWave $Id 'execute' $Target $true $true
  if($Ok -notcontains $r.status){ Row $Id 'FAIL' ('execute: '+(Show $r)); return }
  if(-not (& $Fixed)){ Row $Id 'FAIL' ('reported '+$r.status+' but the system is not repaired'); return }
  if(-not $HasUndo){ Row $Id 'PASS' ('repaired: '+$r.status); return }
  $u=Invoke-VdWave $Id 'undo' $Target $true $true
  if($u.status -ne 'undone'){ Row $Id 'FAIL' ('undo: '+(Show $u)); return }
  if(-not (& $Broken)){ Row $Id 'FAIL' 'undo reported undone but the previous state is not back'; return }
  Row $Id 'PASS' ('repaired and undone: '+$r.status)
 }catch{ Row $Id 'FAIL' ('exception: '+$_.Exception.Message) }
}
function Seed-File([string]$Path,[string]$Text='x'){ New-Item -ItemType Directory -Path (Split-Path -Parent $Path) -Force | Out-Null; Set-Content -LiteralPath $Path -Value $Text -Encoding ASCII }
function Reg-Value([string]$Path,[string]$Name){ (Get-ItemProperty -LiteralPath $Path -Name $Name -ErrorAction SilentlyContinue).$Name }
function Reg-Set([string]$Path,[string]$Name,$Value,[string]$Type){ if(-not (Test-Path -LiteralPath $Path)){ New-Item -Path $Path -Force | Out-Null }; New-ItemProperty -LiteralPath $Path -Name $Name -Value $Value -PropertyType $Type -Force | Out-Null }

if($As -eq 'admin'){
 $hosts=Join-Path $env:windir 'System32\drivers\etc\hosts'
 $orig=[IO.File]::ReadAllBytes($hosts)
 Case 'hosts_clean' 'vdlab.example.test' { [IO.File]::AppendAllText($hosts,"`r`n10.9.9.9 vdlab.example.test`r`n") } { [IO.File]::ReadAllText($hosts) -match '(?m)^10\.9\.9\.9 vdlab\.example\.test' } { -not ([IO.File]::ReadAllText($hosts) -match '(?m)^10\.9\.9\.9 vdlab\.example\.test') }
 [IO.File]::WriteAllBytes($hosts,$orig)
 Case 'service_restart:wuauserv' '' { Set-Service wuauserv -StartupType Manual; Stop-Service wuauserv -Force } { (Get-Service wuauserv).Status -eq 'Stopped' } { (Get-Service wuauserv).Status -eq 'Running' }
 if(Get-Service WlanSvc -ErrorAction SilentlyContinue){ Case 'service_restart:WlanSvc' '' { Stop-Service WlanSvc -Force } { (Get-Service WlanSvc).Status -eq 'Stopped' } { (Get-Service WlanSvc).Status -eq 'Running' } } else { Row 'service_restart:WlanSvc' 'SKIP' 'Server image has no wireless service' }
 $plan={ [string](powercfg /getactivescheme) }
 Case 'power_plan_set' '' { powercfg /setactive a1841308-3541-4fab-bc81-f71556f20b4a | Out-Null } { (& $plan) -match 'a1841308' } { (& $plan) -match '381b4222' }
 powercfg /setactive 381b4222-f694-41f0-9685-ff5bb260df2e | Out-Null
 $spool=Join-Path $env:windir 'System32\spool\PRINTERS'
 Case 'queue_purge' '' { Start-Service Spooler; Set-Content -LiteralPath (Join-Path $spool 'vdlab.SPL') -Value 'x' } { Test-Path (Join-Path $spool 'vdlab.SPL') } { -not (Test-Path (Join-Path $spool 'vdlab.SPL')) -and (Get-Service Spooler).Status -eq 'Running' }
 Remove-Item (Join-Path $spool 'vdlab.SPL') -ErrorAction SilentlyContinue
 $sd=Join-Path $env:windir 'SoftwareDistribution'
 Case 'wu_reset' '' { Start-Service wuauserv; Seed-File (Join-Path $sd 'vdlab.marker') } { Test-Path (Join-Path $sd 'vdlab.marker') } { -not (Test-Path (Join-Path $sd 'vdlab.marker')) }
 Case 'schedule_scan' '' { Set-MpPreference -ScanScheduleTime '10:00:00' } { [string](Get-MpPreference).ScanScheduleTime -eq '10:00:00' } { [string](Get-MpPreference).ScanScheduleTime -ne '10:00:00' }
 foreach($id in 'dism','sfc','winsock_reset','ip_auto','adware_clean'){ Row $id 'SKIP' 'not run here: slow or would cut the runner off' }
 foreach($id in 'wifi_profile_forget','driver_enable','driver_reinstall','port_wsd_to_tcp','snmp_status_disable','update_cleanup'){ Row $id 'SKIP' 'runner has no suitable hardware, printer or disk condition' }
 if(Get-Command winget -ErrorAction SilentlyContinue){
  $pkg='7zip.7zip'; $p=Invoke-VdWave 'catalog_install' 'plan' $pkg
  if($p.status -eq 'planned'){ $r=Invoke-VdWave 'catalog_install' 'execute' $pkg $true $true; winget list --id $pkg --exact --accept-source-agreements | Out-Null; if($r.status -ne 'failed' -and $LASTEXITCODE -eq 0){ Row 'catalog_install' 'PASS' (Show $r) } else { Row 'catalog_install' 'FAIL' ((Show $r)+' list exit '+$LASTEXITCODE) } }
  else { Row 'catalog_install' 'SKIP' ('plan: '+(Show $p)) }
 } else { Row 'catalog_install' 'SKIP' 'winget not on this image' }
}else{
 $cv='HKCU:\Software\Microsoft\Windows\CurrentVersion'
 $mic=$cv+'\CapabilityAccessManager\ConsentStore\microphone'
 Case 'privacy_permission_grant' 'microphone' { Reg-Set $mic 'Value' 'Deny' 'String' } { (Reg-Value $mic 'Value') -eq 'Deny' } { (Reg-Value $mic 'Value') -eq 'Allow' }
 $ie=$cv+'\Internet Settings'
 Case 'proxy_off' '' { Reg-Set $ie 'ProxyServer' '127.0.0.1:9' 'String'; Reg-Set $ie 'ProxyEnable' 1 'DWord' } { (Reg-Value $ie 'ProxyEnable') -eq 1 } { (Reg-Value $ie 'ProxyEnable') -eq 0 }
 $run=$cv+'\Run'
 Case 'startup_disable' 'VdLabApp' { Reg-Set $run 'VdLabApp' 'C:\Windows\System32\notepad.exe' 'String' } { (Reg-Value $run 'VdLabApp') -ne $null } { (Reg-Value $run 'VdLabApp') -eq $null }
 $addin='HKCU:\Software\Microsoft\Office\Outlook\Addins\VdLab.Addin'
 Case 'addin_disable' 'VdLab.Addin' { Reg-Set $addin 'LoadBehavior' 3 'DWord' } { (Reg-Value $addin 'LoadBehavior') -eq 3 } { (Reg-Value $addin 'LoadBehavior') -ne 3 }
 $cache=Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data\Default\Cache'
 Case 'browser_clean' 'edge' { Get-Process msedge -ErrorAction SilentlyContinue | Out-Null; Seed-File (Join-Path $cache 'vdlab.bin') } { Test-Path (Join-Path $cache 'vdlab.bin') } { -not (Test-Path (Join-Path $cache 'vdlab.bin')) }
 $ost=Join-Path $env:LOCALAPPDATA 'Microsoft\Outlook\vdlab.ost'
 Case 'ost_rebuild' 'vdlab.ost' { Seed-File $ost } { Test-Path $ost } { -not (Test-Path $ost) }
 Case 'credentials_clear' 'TERMSRV/vdlabhost' { cmdkey /generic:TERMSRV/vdlabhost /user:lab /pass:Lab-only-1 | Out-Null } { [string](cmdkey /list) -match 'vdlabhost' } { -not ([string](cmdkey /list) -match 'vdlabhost') } $false
 foreach($id in 'default_printer_set','job_cancel_single','process_kill_reopen','sync_resume','onedrive_reset','recycle_cleanup','app_repair','app_reinstall'){ Row $id 'SKIP' 'needs a desktop session, printer or application the runner does not have' }
}
$script:rows | Set-Content -LiteralPath (Join-Path $Root ('out\'+$As+'.txt')) -Encoding UTF8
