# VeloDesk repair engine (phase 2). MANUAL tool for a technician on a TEST device. Not part of any agent, not signed, never run by the platform.
# Default is a PLAN: read-only probes, no change. -Execute applies; -Undo reverts where a revert exists.
# Flow: condition (probes) -> stop rules -> apply -> verify -> rollback. "The command ran" is never a verification.
# Statuses: planned blocked not_needed verified needs_user_confirmation no_effect failed rolled_back rollback_failed undone nothing_to_undo
param([string]$Id='', [switch]$Execute, [switch]$Undo, [switch]$Consent, [int]$MaxSkewSeconds=60)

$RepairIds=@('spooler','dhcp','time_sync','teams_cache','disk_cleanup','audio')
$TempMinAgeDays=7

function Test-VdElevated{ try{ $p=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent()); return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }catch{ return $false } }
function New-VdResult([string]$Status,[string]$Reason,$Before=$null,$After=$null){ return @{status=$Status;reason=$Reason;before=$Before;after=$After} }

function Get-VdSvc([string]$Name){ $s=Get-Service -Name $Name -ErrorAction Stop; return @{status=[string]$s.Status;startType=[string]$s.StartType} }
# running now AND still running after a pause: a service that starts and dies is not repaired
function Test-VdStaysRunning([string]$Name){ for($i=0;$i -lt 2;$i++){ Start-Sleep -Seconds 5; if((Get-VdSvc $Name).status -ne 'Running'){ return $false } }; return $true }

# ---------- service repairs (spooler, audio): condition = installed, stopped, not disabled ----------
function Get-VdServiceBlock([string]$Name){ $s=Get-VdSvc $Name; if($s.startType -eq 'Disabled'){ return New-VdResult 'blocked' 'service_disabled' $s }; if($s.status -eq 'Running'){ return New-VdResult 'not_needed' 'service_running' $s }; if($s.status -ne 'Stopped'){ return New-VdResult 'blocked' 'service_state_unclear' $s }; return $null }
function Invoke-VdServiceRepair([string]$Name,[bool]$Apply){
 $block=Get-VdServiceBlock $Name; if($block){ return $block }
 $before=Get-VdSvc $Name; if(-not $Apply){ return New-VdResult 'planned' ('start_service:'+$Name) $before }
 $ok=$false; try{ Start-Service -Name $Name -ErrorAction Stop; $ok=Test-VdStaysRunning $Name }catch{ $ok=$false }
 if($ok){ return New-VdResult 'needs_user_confirmation' 'running_user_must_confirm' $before (Get-VdSvc $Name) }
 try{ if((Get-VdSvc $Name).status -ne 'Stopped'){ Stop-Service -Name $Name -Force -ErrorAction Stop }; return New-VdResult 'rolled_back' 'did_not_stay_running' $before (Get-VdSvc $Name) }catch{ return New-VdResult 'rollback_failed' 'could_not_stop' $before }
}
function Invoke-VdSpooler([string]$Mode){
 $os=Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop; if([int]$os.ProductType -ne 1){ return New-VdResult 'blocked' 'not_a_workstation' }
 $shared=@(Get-CimInstance -ClassName Win32_Share -ErrorAction Stop | Where-Object{ [int64]$_.Type -eq 1 }); if($shared.Count -gt 0){ return New-VdResult 'blocked' 'shares_printers' }
 if($Mode -eq 'undo'){ $b=Get-VdSvc 'Spooler'; Stop-Service -Name Spooler -Force -ErrorAction Stop; return New-VdResult 'undone' 'service_stopped' $b (Get-VdSvc 'Spooler') }
 return Invoke-VdServiceRepair 'Spooler' ($Mode -eq 'execute')
}
function Invoke-VdAudio([string]$Mode){
 if($Mode -eq 'undo'){ $b=Get-VdSvc 'Audiosrv'; Stop-Service -Name Audiosrv -Force -ErrorAction Stop; return New-VdResult 'undone' 'service_stopped' $b (Get-VdSvc 'Audiosrv') }
 return Invoke-VdServiceRepair 'Audiosrv' ($Mode -eq 'execute')
}

# ---------- DHCP: only an up physical adapter, DHCP enabled, self-assigned 169.254 address. Never releases an address, never touches a static one ----------
function Get-VdAdapters{ $out=@(); foreach($a in @(Get-NetAdapter -Physical -ErrorAction Stop | Where-Object{ [string]$_.Status -eq 'Up' })){ $ip=@(Get-NetIPAddress -InterfaceIndex $a.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | ForEach-Object{ [string]$_.IPAddress }); $if=$null; try{ $if=Get-NetIPInterface -InterfaceIndex $a.ifIndex -AddressFamily IPv4 -ErrorAction Stop }catch{ if($_.CategoryInfo.Category -ne 'ObjectNotFound'){ throw } }; if($null -eq $if){ continue }; $gw=@(Get-NetRoute -InterfaceIndex $a.ifIndex -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue); $out+=,@{name=[string]$a.Name;dhcp=([string]$if.Dhcp -eq 'Enabled');ips=$ip;apipa=(@($ip | Where-Object{ $_ -like '169.254.*' }).Count -gt 0);gateway=($gw.Count -gt 0)} }; return ,$out }
# a route alone proves nothing: the gateway of the renewed adapter must answer. An error or a blocked ping is "not proven", never success
function Test-VdGatewayReply([string]$Name){ try{ $a=@(Get-NetAdapter -Physical -ErrorAction Stop | Where-Object{ [string]$_.Name -eq $Name })[0]
  foreach($g in @(Get-NetRoute -InterfaceIndex $a.ifIndex -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | ForEach-Object{ [string]$_.NextHop } | Where-Object{ $_ -and $_ -ne '0.0.0.0' })){ if(@(Test-Connection -ComputerName $g -Count 2 -Quiet -ErrorAction SilentlyContinue) -contains $true){ return $true } } }catch{ return $false }; return $false }
function Invoke-VdDhcp([string]$Mode){
 if($Mode -eq 'undo'){ return New-VdResult 'nothing_to_undo' 'lease_renewal_has_no_previous_state' }
 $all=Get-VdAdapters; if($all.Count -eq 0){ return New-VdResult 'blocked' 'no_adapter_up' }
 $bad=@($all | Where-Object{ $_.apipa }); if($bad.Count -eq 0){ return New-VdResult 'not_needed' 'no_self_assigned_address' $all }
 $t=@($bad | Where-Object{ $_.dhcp }); if($t.Count -eq 0){ return New-VdResult 'blocked' 'dhcp_disabled_static_policy' $all }
 $svc=Get-VdSvc 'Dhcp'; if($svc.startType -eq 'Disabled'){ return New-VdResult 'blocked' 'dhcp_service_disabled' $all }
 if($Mode -ne 'execute'){ return New-VdResult 'planned' ('renew:'+$t[0].name) $all }
 if($svc.status -ne 'Running'){ Start-Service -Name Dhcp -ErrorAction Stop }
 ipconfig /renew $t[0].name | Out-Null
 $silent=$false
 for($i=0;$i -lt 6;$i++){ Start-Sleep -Seconds 5; $cur=Get-VdAdapters; $now=@($cur | Where-Object{ $_.name -eq $t[0].name }); $silent=$false
  if($now.Count -eq 1 -and -not $now[0].apipa -and $now[0].ips.Count -gt 0 -and $now[0].gateway){ if(Test-VdGatewayReply $t[0].name){ return New-VdResult 'verified' 'address_and_gateway' $all $now }; $silent=$true } }
 if($silent){ return New-VdResult 'unknown' 'gateway_no_reply' $all (Get-VdAdapters) }
 return New-VdResult 'failed' 'no_address_after_renew_escalate_network' $all (Get-VdAdapters)
}

# ---------- time sync: skew measured before and after. The configured time source is never changed ----------
function Get-VdSkew{ $cs=Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop; $src='time.windows.com'; if($cs.PartOfDomain){ $src=[string]$cs.Domain }
 $lines=@(w32tm /stripchart /computer:$src /samples:1 /dataonly); foreach($l in $lines){ if([string]$l -match ',\s*([+-]\d+(\.\d+)?)s\s*$'){ return [math]::Abs([double]::Parse($Matches[1],[Globalization.CultureInfo]::InvariantCulture)) } }; return $null }
function Invoke-VdTimeSync([string]$Mode,[int]$Max){
 if($Mode -eq 'undo'){ return New-VdResult 'nothing_to_undo' 'time_source_was_not_changed' }
 $svc=Get-VdSvc 'W32Time'; if($svc.startType -eq 'Disabled'){ return New-VdResult 'blocked' 'time_service_disabled' }
 $skew=Get-VdSkew; if($null -eq $skew){ return New-VdResult 'blocked' 'time_source_unreachable' }
 if($skew -le $Max){ return New-VdResult 'not_needed' 'skew_within_limit' @{skewSeconds=$skew} }
 if($Mode -ne 'execute'){ return New-VdResult 'planned' 'resync' @{skewSeconds=$skew} }
 if($svc.status -ne 'Running'){ Start-Service -Name W32Time -ErrorAction Stop }
 w32tm /resync /force | Out-Null; Start-Sleep -Seconds 5
 $after=Get-VdSkew; if($null -ne $after -and $after -le $Max){ return New-VdResult 'verified' 'skew_within_limit' @{skewSeconds=$skew} @{skewSeconds=$after} }
 return New-VdResult 'failed' 'skew_remains_check_cmos_or_source' @{skewSeconds=$skew} @{skewSeconds=$after}
}

# ---------- Teams cache: folders are RENAMED, never deleted. Needs the employee's consent (no meeting in progress). Runs in the employee's session ----------
function Get-VdTeamsCaches{ $c=@(); if($env:LOCALAPPDATA){ $c+=Join-Path $env:LOCALAPPDATA 'Packages/MSTeams_8wekyb3d8bbwe/LocalCache/Microsoft/MSTeams' }; if($env:APPDATA){ $c+=Join-Path $env:APPDATA 'Microsoft/Teams' }; return ,@($c | Where-Object{ Test-Path -LiteralPath $_ -PathType Container }) }
function Stop-VdTeams{ foreach($p in @(Get-Process -Name 'ms-teams','Teams' -ErrorAction SilentlyContinue)){ Stop-Process -Id $p.Id -Force -ErrorAction Stop }; Start-Sleep -Seconds 3 }
function Invoke-VdTeamsCache([string]$Mode,[bool]$HasConsent){
 if($Mode -eq 'undo'){
  $done=@(); $bases=@(); if($env:LOCALAPPDATA){ $bases+=Join-Path $env:LOCALAPPDATA 'Packages/MSTeams_8wekyb3d8bbwe/LocalCache/Microsoft/MSTeams' }; if($env:APPDATA){ $bases+=Join-Path $env:APPDATA 'Microsoft/Teams' }
  if(-not $HasConsent){ return New-VdResult 'blocked' 'consent_required' }
  Stop-VdTeams
  foreach($b in $bases){ $parent=Split-Path -Parent $b; if(-not (Test-Path -LiteralPath $parent)){ continue }; $leaf=Split-Path -Leaf $b
   $bak=@(Get-ChildItem -LiteralPath $parent -Directory -Force | Where-Object{ $_.Name -like ($leaf+'.vdbak-*') } | Sort-Object Name -Descending); if($bak.Count -eq 0){ continue }
   if(Test-Path -LiteralPath $b){ Rename-Item -LiteralPath $b -NewName ($leaf+'.vdnew-'+(Get-Date -Format 'yyyyMMddHHmmssfff')) -ErrorAction Stop }
   Rename-Item -LiteralPath $bak[0].FullName -NewName $leaf -ErrorAction Stop; $done+=$b }
  if($done.Count -eq 0){ return New-VdResult 'nothing_to_undo' 'no_backup_found' }; return New-VdResult 'undone' 'cache_restored' $null @{restored=$done.Count}
 }
 $caches=Get-VdTeamsCaches; if($caches.Count -eq 0){ return New-VdResult 'not_needed' 'no_cache_folder' }
 if($Mode -ne 'execute'){ return New-VdResult 'planned' 'rename_cache' @{folders=$caches.Count} }
 if(-not $HasConsent){ return New-VdResult 'blocked' 'consent_required' }
 try{ Stop-VdTeams }catch{ return New-VdResult 'blocked' 'teams_did_not_close' }
 $stamp=Get-Date -Format 'yyyyMMddHHmmss'; $moved=@()
 foreach($c in $caches){ try{ $n=(Split-Path -Leaf $c)+'.vdbak-'+$stamp; Rename-Item -LiteralPath $c -NewName $n -ErrorAction Stop; $moved+=,@{from=$c;to=(Join-Path (Split-Path -Parent $c) $n)} }catch{
   try{ foreach($m in $moved){ Rename-Item -LiteralPath $m.to -NewName (Split-Path -Leaf $m.from) -ErrorAction Stop } }catch{ return New-VdResult 'rollback_failed' 'restore_failed' }
   return New-VdResult 'rolled_back' 'folder_locked' } }
 return New-VdResult 'needs_user_confirmation' 'sign_in_and_test_call' @{folders=$caches.Count} @{renamed=$moved.Count}
}

# ---------- disk cleanup: files older than 7 days inside the two Temp folders only. No user documents, no recycle bin, no update cache. Reparse points are never followed ----------
function Get-VdDisk{ $sd=[string]$env:SystemDrive; $d=Get-CimInstance -ClassName Win32_LogicalDisk -Filter ("DeviceID='"+$sd+"'") -ErrorAction Stop; return @{freeBytes=[int64]$d.FreeSpace;sizeBytes=[int64]$d.Size} }
function Get-VdTempRoots{ $r=@(); foreach($p in @($env:TEMP, $(if($env:windir){ Join-Path $env:windir 'Temp' }))){ if(-not $p -or -not (Test-Path -LiteralPath $p -PathType Container)){ continue }; $i=Get-Item -LiteralPath $p -Force; if($i.Name -ne 'Temp' -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint)){ continue }; if($r -notcontains $i.FullName){ $r+=$i.FullName } }; return ,$r }
function Get-VdOldFiles([string]$Root,[datetime]$Before){ $out=New-Object System.Collections.ArrayList; $stack=New-Object System.Collections.Stack; $stack.Push($Root)
 while($stack.Count -gt 0){ $dir=$stack.Pop(); foreach($i in @(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue)){ if($i.Attributes -band [IO.FileAttributes]::ReparsePoint){ continue }; if($i.PSIsContainer){ $stack.Push($i.FullName) } elseif($i.LastWriteTime -lt $Before){ [void]$out.Add($i) } } }
 return ,$out }
function Invoke-VdDiskCleanup([string]$Mode){
 if($Mode -eq 'undo'){ return New-VdResult 'nothing_to_undo' 'deleted_temp_files_cannot_be_restored' }
 $disks=@(Get-PhysicalDisk -ErrorAction Stop); if($disks.Count -eq 0){ return New-VdResult 'blocked' 'disk_health_unknown' }
 if(@($disks | Where-Object{ [string]$_.HealthStatus -ne 'Healthy' }).Count -gt 0){ return New-VdResult 'blocked' 'disk_not_healthy_save_data_first' }
 $d=Get-VdDisk; if($d.sizeBytes -le 0){ return New-VdResult 'blocked' 'disk_size_unknown' }
 if($d.freeBytes -ge 5GB -and ($d.freeBytes/$d.sizeBytes) -ge 0.10){ return New-VdResult 'not_needed' 'enough_free_space' $d }
 $files=@(); $roots=Get-VdTempRoots; foreach($root in $roots){ $found=Get-VdOldFiles $root ((Get-Date).AddDays(-$TempMinAgeDays)); foreach($x in $found){ $files+=,$x } }
 if($files.Count -eq 0){ return New-VdResult 'no_effect' 'nothing_old_in_temp_escalate' $d }
 $bytes=[int64]0; foreach($f in $files){ $bytes+=$f.Length }
 if($Mode -ne 'execute'){ return New-VdResult 'planned' 'delete_old_temp' @{disk=$d;files=$files.Count;bytes=$bytes} }
 $gone=0; foreach($f in $files){ try{ Remove-Item -LiteralPath $f.FullName -Force -ErrorAction Stop; $gone++ }catch{} }
 $a=Get-VdDisk; $after=@{disk=$a;deleted=$gone;skipped=($files.Count-$gone)}
 if($a.freeBytes -gt $d.freeBytes){ return New-VdResult 'verified' 'free_space_increased' $d $after }
 return New-VdResult 'no_effect' 'free_space_not_increased_escalate' $d $after
}

function Invoke-VdRepair([string]$RepairId,[string]$Mode='plan',[bool]$HasConsent=$false,[int]$Max=60){
 if($RepairIds -cnotcontains $RepairId){ $r=New-VdResult 'blocked' 'unknown_repair' }
 elseif($Mode -ne 'plan' -and @('spooler','dhcp','time_sync','audio') -ccontains $RepairId -and -not (Test-VdElevated)){ $r=New-VdResult 'blocked' 'needs_administrator' }
 else{ try{ $r=switch($RepairId){ 'spooler'{Invoke-VdSpooler $Mode} 'dhcp'{Invoke-VdDhcp $Mode} 'time_sync'{Invoke-VdTimeSync $Mode $Max} 'teams_cache'{Invoke-VdTeamsCache $Mode $HasConsent} 'disk_cleanup'{Invoke-VdDiskCleanup $Mode} 'audio'{Invoke-VdAudio $Mode} } }
  catch{ $why='probe_or_action_error'; $st='blocked'; if($Mode -ne 'plan'){ $st='failed' }; $r=New-VdResult $st $why; $r['detail']=[string]$_.Exception.Message } }
 $r['schema']='velodesk-repair-result/1'; $r['repair']=$RepairId; $r['mode']=$Mode
 return $r
}

if($MyInvocation.InvocationName -ne '.'){
 $mode='plan'; if($Execute){ $mode='execute' }; if($Undo){ $mode='undo' }; if($Execute -and $Undo){ Write-Output '{"status":"blocked","reason":"execute_and_undo"}'; exit 2 }
 $ids=@($Id); if($Id -eq 'all'){ if($mode -ne 'plan'){ Write-Output '{"status":"blocked","reason":"all_is_plan_only"}'; exit 2 }; $ids=$RepairIds }
 foreach($one in $ids){ Invoke-VdRepair $one $mode ([bool]$Consent) $MaxSkewSeconds | ConvertTo-Json -Depth 6 -Compress }
}
