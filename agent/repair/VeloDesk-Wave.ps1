# VeloDesk repair waves A and B. MANUAL tool for a technician on a TEST device. Not part of any agent, not signed, never run by the platform.
# Default is a PLAN (read-only). -Execute applies; -Undo restores the saved previous state where one exists.
# Wave B always needs -Approved (a technician's decision). Actions that touch the employee's session need -Consent.
# Flow: probe (condition + stop rules) -> save state -> apply -> verify -> undo. "The command ran" is never a verification.
param([string]$Id='', [string]$Target='', [switch]$Execute, [switch]$Undo, [switch]$Consent, [switch]$Approved, [string]$StateDir='')

$script:VdStateDir=$StateDir
$VdAppAllow=@('7zip.7zip','Adobe.Acrobat.Reader.64-bit','Google.Chrome','Mozilla.Firefox','VideoLAN.VLC','Microsoft.Teams','Notepad++.Notepad++')
$VdBalanced='381b4222-f694-41f0-9685-ff5bb260df2e'
$VdHostName='^[A-Za-z0-9]([A-Za-z0-9\-\.]{0,251}[A-Za-z0-9])?$'
$VdName='^[^\\/:*?"<>|`$;&]{1,128}$'
$VdDevice='^[A-Za-z0-9_\\&\.\{\}\-]{3,200}$'

function Test-VdElevated{ try{ $p=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent()); return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }catch{ return $false } }
function New-VdResult([string]$Status,[string]$Reason,$State=$null){ return @{status=$Status;reason=$Reason;state=$State} }
function Get-VdReg([string]$Path,[string]$Name){ try{ return (Get-ItemProperty -LiteralPath $Path -Name $Name -ErrorAction Stop).$Name }catch{ return $null } }
function Set-VdReg([string]$Path,[string]$Name,$Value,[string]$Type='String'){ if(-not (Test-Path -LiteralPath $Path)){ New-Item -Path $Path -Force | Out-Null }; New-ItemProperty -LiteralPath $Path -Name $Name -Value $Value -PropertyType $Type -Force | Out-Null }
function Remove-VdReg([string]$Path,[string]$Name){ Remove-ItemProperty -LiteralPath $Path -Name $Name -ErrorAction Stop }
function Get-VdSvc([string]$Name){ $s=Get-Service -Name $Name -ErrorAction Stop; return @{status=[string]$s.Status;startType=[string]$s.StartType} }
# native commands report through the exit code; a non-zero code is a failure, never ignored
function Test-VdExit{ return ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -eq 3010) }

# ---------- saved state for undo. Elevated repairs keep it where only administrators can write ----------
function Test-VdStateTrusted([string]$Dir){ $o=(Get-Acl -LiteralPath $Dir).GetOwner([Security.Principal.SecurityIdentifier]).Value; return ($o -eq 'S-1-5-32-544' -or $o -eq 'S-1-5-18') }
function Get-VdStateDir([bool]$Admin){
 if($script:VdStateDir){ $d=$script:VdStateDir } elseif($Admin){ $d=Join-Path $env:ProgramData 'VeloDesk-repair-state' } else { $d=Join-Path $env:LOCALAPPDATA 'VeloDesk/repair-state' }
 if(-not (Test-Path -LiteralPath $d)){ New-Item -ItemType Directory -Path $d -Force | Out-Null
  if($Admin -and -not $script:VdStateDir){ try{ icacls $d /setowner '*S-1-5-32-544' | Out-Null; if($LASTEXITCODE -ne 0){ throw 'state_dir_acl_failed' }; icacls $d /inheritance:r /grant '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' | Out-Null; if($LASTEXITCODE -ne 0){ throw 'state_dir_acl_failed' } }catch{ Microsoft.PowerShell.Management\Remove-Item -LiteralPath $d -Force -ErrorAction SilentlyContinue; throw } } }
 if($Admin -and -not (Test-VdStateTrusted $d)){ throw 'state_dir_untrusted' }
 return $d }
function Get-VdStatePath([string]$RepairId,[bool]$Admin,[string]$On=''){ $key=$RepairId; if($On){ $h=[Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($On)); $key+='-'+([BitConverter]::ToString($h) -replace '-','').Substring(0,12) }; return Join-Path (Get-VdStateDir $Admin) (($key -replace '[^A-Za-z0-9_\-]','_')+'.json') }

# ---------- repair table. probe returns: @{block='reason'} | @{need=$false;reason=''} | @{need=$true;state=@{...}} ----------
$VdRepairs=[ordered]@{}
function Add-VdRepair([string]$Name,[hashtable]$Def){ $script:VdRepairs[$Name]=$Def }
function Need($State){ return @{need=$true;state=$State} }
function Fine([string]$Reason){ return @{need=$false;reason=$Reason} }
function Block([string]$Reason){ return @{block=$Reason} }
function Test-VdServiceProbe([string]$Name){ $s=Get-VdSvc $Name; if($s.startType -eq 'Disabled'){ return Block 'service_disabled' }; if($s.status -eq 'Running'){ return Fine 'service_running' }; if($s.status -ne 'Stopped'){ return Block 'service_state_unclear' }; return Need @{service=$Name} }
function Test-VdStays([string]$Name){ Start-Sleep -Seconds 5; return ((Get-VdSvc $Name).status -eq 'Running') }

# ===== wave A =====
Add-VdRepair 'privacy_permission_grant' @{wave='A';user=$true;consent=$true;target='^(microphone|webcam)$';ok='needs_user_confirmation'
 probe={ param($t) $p='HKCU:\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\'+$t; $v=Get-VdReg $p 'Value'
  if((Get-VdReg ('HKLM:\SOFTWARE\Policies\Microsoft\Windows\AppPrivacy') ('LetAppsAccess'+$(if($t -eq 'webcam'){'Camera'}else{'Microphone'}))) -eq 2){ return Block 'denied_by_company_policy' }
  if($v -ne 'Deny'){ return Fine 'not_denied' }; return Need @{path=$p;previous=$v} }
 apply={ param($t,$s) Set-VdReg $s.path 'Value' 'Allow' }
 verify={ param($t,$s) return ((Get-VdReg $s.path 'Value') -eq 'Allow') }
 undo={ param($t,$s) Set-VdReg $s.path 'Value' $s.previous }
 undone={ param($t,$s) return ((Get-VdReg $s.path 'Value') -eq $s.previous) } }

Add-VdRepair 'service_restart:WlanSvc' @{wave='A';admin=$true;ok='needs_user_confirmation'
 probe={ param($t) Test-VdServiceProbe 'WlanSvc' }
 apply={ param($t,$s) Start-Service -Name WlanSvc -ErrorAction Stop }
 verify={ param($t,$s) return (Test-VdStays 'WlanSvc') }
 undo={ param($t,$s) Stop-Service -Name WlanSvc -Force -ErrorAction Stop }
 undone={ param($t,$s) return ((Get-VdSvc 'WlanSvc').status -eq 'Stopped') } }

Add-VdRepair 'service_restart:wuauserv' @{wave='A';admin=$true;ok='verified'
 probe={ param($t) Test-VdServiceProbe 'wuauserv' }
 apply={ param($t,$s) Start-Service -Name wuauserv -ErrorAction Stop }
 verify={ param($t,$s) return (Test-VdStays 'wuauserv') }
 undo={ param($t,$s) Stop-Service -Name wuauserv -Force -ErrorAction Stop }
 undone={ param($t,$s) return ((Get-VdSvc 'wuauserv').status -eq 'Stopped') } }

# a working proxy is company infrastructure: only an unreachable manual proxy is switched off
Add-VdRepair 'proxy_off' @{wave='A';user=$true;consent=$true;approval=$true;ok='needs_user_confirmation'
 probe={ param($t) $p='HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
  if((Get-VdReg 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\CurrentVersion\Internet Settings' 'ProxySettingsPerUser') -ne $null){ return Block 'proxy_managed_by_policy' }
  if((Get-VdReg $p 'ProxyEnable') -ne 1){ return Fine 'no_manual_proxy' }
  $entries=@(([string](Get-VdReg $p 'ProxyServer')) -split ';' | Where-Object{ $_.Trim() }); if($entries.Count -eq 0){ return Block 'proxy_setting_unclear' }
  foreach($e in $entries){ if($e.Trim() -notmatch '^(?:[a-z]+=)?(?:https?://)?([A-Za-z0-9\.\-]+):(\d{1,5})/?$'){ return Block 'proxy_setting_unclear' }
   if(Test-NetConnection -ComputerName $Matches[1] -Port ([int]$Matches[2]) -InformationLevel Quiet -WarningAction SilentlyContinue){ return Block 'proxy_answers_check_with_it' } }
  return Need @{path=$p} }
 apply={ param($t,$s) Set-VdReg $s.path 'ProxyEnable' 0 'DWord' }
 verify={ param($t,$s) return ((Get-VdReg $s.path 'ProxyEnable') -eq 0) }
 undo={ param($t,$s) Set-VdReg $s.path 'ProxyEnable' 1 'DWord' }
 undone={ param($t,$s) return ((Get-VdReg $s.path 'ProxyEnable') -eq 1) } }

# changes static addressing: technician approval, one adapter, never on a server or while the gateway answers
function Test-VdStaticAs([string]$If,$S){ $i=Get-NetIPInterface -InterfaceAlias $If -AddressFamily IPv4 -ErrorAction Stop; if([string]$i.Dhcp -eq 'Enabled'){ return $false }; if(@(Get-NetIPAddress -InterfaceAlias $If -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object{ [string]$_.IPAddress -eq [string]$S.ip }).Count -ne 1){ return $false }
 if($S.gateway -and @(Get-NetRoute -InterfaceAlias $If -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Where-Object{ [string]$_.NextHop -eq [string]$S.gateway }).Count -lt 1){ return $false }
 if(@($S.dns).Count -gt 0){ $now=@((Get-DnsClientServerAddress -InterfaceAlias $If -AddressFamily IPv4 -ErrorAction Stop).ServerAddresses); if(($now -join ',') -ne (@($S.dns) -join ',')){ return $false } }
 return $true }
Add-VdRepair 'ip_auto' @{wave='A';admin=$true;approval=$true;target=$VdName;ok='verified'
 probe={ param($t) $os=Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop; if([int]$os.ProductType -ne 1){ return Block 'not_a_workstation' }
  $if=Get-NetIPInterface -InterfaceAlias $t -AddressFamily IPv4 -ErrorAction Stop; if([string]$if.Dhcp -eq 'Enabled'){ return Fine 'already_automatic' }
  $ip=@(Get-NetIPAddress -InterfaceAlias $t -AddressFamily IPv4 -ErrorAction Stop); if($ip.Count -ne 1){ return Block 'several_addresses' }
  $gw=@(Get-NetRoute -InterfaceAlias $t -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue)
  $hop=''; if($gw.Count -gt 0){ $hop=[string]$gw[0].NextHop; if(Test-Connection -ComputerName $hop -Count 2 -Quiet){ return Block 'gateway_answers_address_in_use' }
   if(@(Get-NetNeighbor -IPAddress $hop -ErrorAction SilentlyContinue | Where-Object{ [string]$_.State -match '^(Reachable|Stale|Delay|Probe|Permanent)$' }).Count -gt 0){ return Block 'gateway_present_but_silent' } }
  if($gw.Count -gt 1){ return Block 'several_gateways' }
  $dns=@((Get-DnsClientServerAddress -InterfaceAlias $t -AddressFamily IPv4 -ErrorAction Stop).ServerAddresses)
  return Need @{ip=[string]$ip[0].IPAddress;prefix=[int]$ip[0].PrefixLength;gateway=$hop;dns=$dns} }
 apply={ param($t,$s) Set-NetIPInterface -InterfaceAlias $t -AddressFamily IPv4 -Dhcp Enabled -ErrorAction Stop; if($s.gateway){ Remove-NetRoute -InterfaceAlias $t -DestinationPrefix '0.0.0.0/0' -Confirm:$false -ErrorAction SilentlyContinue }; Set-DnsClientServerAddress -InterfaceAlias $t -ResetServerAddresses -ErrorAction Stop; ipconfig /renew $t | Out-Null }
 verify={ param($t,$s) for($i=0;$i -lt 6;$i++){ Start-Sleep -Seconds 5; $ip=@(Get-NetIPAddress -InterfaceAlias $t -AddressFamily IPv4 -ErrorAction SilentlyContinue); $gw=@(Get-NetRoute -InterfaceAlias $t -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue); if($ip.Count -ge 1 -and [string]$ip[0].IPAddress -notlike '169.254.*' -and $gw.Count -ge 1){ return $true } }; return $false }
 undo={ param($t,$s) if(Test-VdStaticAs $t $s){ return }
  $noDns=$s | Select-Object ip,prefix,gateway,@{n='dns';e={@()}}
  if(-not (Test-VdStaticAs $t $noDns)){ Set-NetIPInterface -InterfaceAlias $t -AddressFamily IPv4 -Dhcp Disabled -ErrorAction Stop; Remove-NetRoute -InterfaceAlias $t -DestinationPrefix '0.0.0.0/0' -Confirm:$false -ErrorAction SilentlyContinue; Remove-NetIPAddress -InterfaceAlias $t -AddressFamily IPv4 -Confirm:$false -ErrorAction SilentlyContinue
  $a=@{InterfaceAlias=$t;IPAddress=[string]$s.ip;PrefixLength=[int]$s.prefix}; if($s.gateway){ $a['DefaultGateway']=[string]$s.gateway }; New-NetIPAddress @a -ErrorAction Stop | Out-Null }
 if(@($s.dns).Count -gt 0){ Set-DnsClientServerAddress -InterfaceAlias $t -ServerAddresses @($s.dns) -ErrorAction Stop } }
 undone={ param($t,$s) return (Test-VdStaticAs $t $s) } }

# switches off only the one host name. Latin-1 maps every byte to one character, so other bytes, encodings and line endings are written back unchanged.
# Undo removes only the marks made here, so later edits to the file are kept.
function Get-VdHostsPath{ return Join-Path $env:windir 'System32\drivers\etc\hosts' }
function Read-VdHosts{ return [Text.Encoding]::GetEncoding(28591).GetString([IO.File]::ReadAllBytes((Get-VdHostsPath))) }
function Write-VdHosts([string]$Text){ [IO.File]::WriteAllBytes((Get-VdHostsPath),[Text.Encoding]::GetEncoding(28591).GetBytes($Text)) }
function Get-VdHostNames([string]$Line){ $bom=[string]([char]0xEF)+[char]0xBB+[char]0xBF; if($Line.StartsWith($bom,[StringComparison]::Ordinal)){ $Line=$Line.Substring(3) }; $code=($Line -split '#')[0].Trim(); if(-not $code){ return ,@() }; return ,@($code -split '\s+' | Select-Object -Skip 1) }
function Test-VdHostListed([string]$Name){ return (@((Read-VdHosts) -split "`n" | Where-Object{ (Get-VdHostNames $_) -contains $Name }).Count -gt 0) }
function Disable-VdHost([string]$Name){
 $out=foreach($raw in ((Read-VdHosts) -split "`n")){ $cr=''; $line=$raw; if($line.EndsWith("`r")){ $cr="`r"; $line=$line.Substring(0,$line.Length-1) }
  $names=Get-VdHostNames $line; if($names -notcontains $Name){ $raw; continue }
  $bom=''; if($line.StartsWith([string]([char]0xEF)+[char]0xBB+[char]0xBF,[StringComparison]::Ordinal)){ $bom=$line.Substring(0,3); $line=$line.Substring(3) }
  $rest=@($names | Where-Object{ $_ -ne $Name }); $mark='#vd-off['+$Name+']'
  if($rest.Count -gt 0){ $ip=($line.Trim() -split '\s+')[0]; $bom+$mark+$line+$cr; $ip+' '+($rest -join ' ')+' #vd-add['+$Name+']'+$cr } else { $bom+$mark+$line+$cr } }
 Write-VdHosts (@($out) -join "`n") }
function Restore-VdHost([string]$Name){
 $mark='#vd-off['+$Name+']'; $add='#vd-add['+$Name+']'
 $out=foreach($raw in ((Read-VdHosts) -split "`n")){ if($raw.TrimEnd("`r").EndsWith($add,[StringComparison]::Ordinal)){ continue }; $i=$raw.IndexOf($mark,[StringComparison]::Ordinal); if($i -ge 0){ $raw.Remove($i,$mark.Length) } else { $raw } }
 Write-VdHosts (@($out) -join "`n") }
Add-VdRepair 'hosts_clean' @{wave='A';admin=$true;approval=$true;target=$VdHostName;ok='verified'
 probe={ param($t) if(-not (Test-VdHostListed $t)){ return Fine 'host_not_listed' }; return Need @{} }
 apply={ param($t,$s) Disable-VdHost $t }
 verify={ param($t,$s) return (-not (Test-VdHostListed $t)) }
 has={ param($t,$s) return (Read-VdHosts).Contains('#vd-off['+$t+']') }
 undo={ param($t,$s) Restore-VdHost $t }
 undone={ param($t,$s) return (-not (Read-VdHosts).Contains('#vd-off['+$t+']')) } }

# the profile is exported before it is removed (the key stays encrypted in the export)
function Test-VdWifiProfile([string]$Name){ netsh wlan show profile "name=$Name" | Out-Null; return ($LASTEXITCODE -eq 0) }
Add-VdRepair 'wifi_profile_forget' @{wave='A';admin=$true;consent=$true;target=$VdName;ok='needs_user_confirmation'
 probe={ param($t) if(-not (Test-VdWifiProfile $t)){ return Fine 'no_such_profile' }; return Need @{folder=('wifi-'+[guid]::NewGuid().ToString('N'))} }
 apply={ param($t,$s) $dir=Join-Path (Get-VdStateDir $true) $s.folder; New-Item -ItemType Directory -Path $dir -Force | Out-Null; netsh wlan export profile "name=$t" "folder=$dir" | Out-Null; if(-not (Test-VdExit) -or @(Get-ChildItem -LiteralPath $dir -Filter '*.xml').Count -ne 1){ throw 'export_failed' }; netsh wlan delete profile "name=$t" | Out-Null; if(-not (Test-VdExit)){ throw 'delete_failed' } }
 verify={ param($t,$s) return (-not (Test-VdWifiProfile $t)) }
 undo={ param($t,$s) if(Test-VdWifiProfile $t){ return }; $dir=Join-Path (Get-VdStateDir $true) $s.folder; $f=@(Get-ChildItem -LiteralPath $dir -Filter '*.xml' -ErrorAction Stop); if($f.Count -ne 1){ throw 'no_export' }; netsh wlan add profile "filename=$($f[0].FullName)" | Out-Null; if(-not (Test-VdExit)){ throw 'restore_failed' } }
 undone={ param($t,$s) return (Test-VdWifiProfile $t) } }

# problem code 22 = the device was disabled. Other codes are driver faults and are not "enabled" away
function Get-VdProblem([string]$InstanceId){ return [int](Get-PnpDeviceProperty -InstanceId $InstanceId -KeyName 'DEVPKEY_Device_ProblemCode' -ErrorAction Stop).Data }
Add-VdRepair 'driver_enable' @{wave='A';admin=$true;approval=$true;target=$VdDevice;ok='verified'
 probe={ param($t) $d=Get-PnpDevice -InstanceId $t -ErrorAction Stop; if([string]$d.Status -eq 'OK'){ return Fine 'device_ok' }; if((Get-VdProblem $t) -ne 22){ return Block 'not_disabled_other_fault' }; return Need @{id=$t} }
 apply={ param($t,$s) Enable-PnpDevice -InstanceId $t -Confirm:$false -ErrorAction Stop }
 verify={ param($t,$s) Start-Sleep -Seconds 3; return ([string](Get-PnpDevice -InstanceId $t).Status -eq 'OK') }
 undo={ param($t,$s) Disable-PnpDevice -InstanceId $t -Confirm:$false -ErrorAction Stop }
 undone={ param($t,$s) return ([string](Get-PnpDevice -InstanceId $t).Status -ne 'OK') } }

function Get-VdPlan{ $o=[string](powercfg /getactivescheme); if($o -match '([0-9a-fA-F]{8}-[0-9a-fA-F\-]{27})'){ return $Matches[1].ToLower() }; return '' }
Add-VdRepair 'power_plan_set' @{wave='A';ok='verified'
 probe={ param($t) $cur=Get-VdPlan; if(-not $cur){ return Block 'plan_unreadable' }; if($cur -ne 'a1841308-3541-4fab-bc81-f71556f20b4a'){ return Fine 'not_power_saver' }; return Need @{previous=$cur} }
 apply={ param($t,$s) powercfg /setactive $VdBalanced | Out-Null }
 verify={ param($t,$s) return ((Get-VdPlan) -eq $VdBalanced) }
 undo={ param($t,$s) powercfg /setactive ([string]$s.previous) | Out-Null }
 undone={ param($t,$s) return ((Get-VdPlan) -eq [string]$s.previous) } }

# current user's Run key only; the value is kept and can be put back
$VdRun='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
Add-VdRepair 'startup_disable' @{wave='A';user=$true;consent=$true;target=$VdName;ok='needs_user_confirmation'
 probe={ param($t) $v=Get-VdReg $VdRun $t; if($null -eq $v){ return Fine 'not_in_user_startup' }; return Need @{value=[string]$v} }
 apply={ param($t,$s) Remove-VdReg $VdRun $t }
 verify={ param($t,$s) return ($null -eq (Get-VdReg $VdRun $t)) }
 undo={ param($t,$s) Set-VdReg $VdRun $t ([string]$s.value) }
 undone={ param($t,$s) return ((Get-VdReg $VdRun $t) -eq [string]$s.value) } }

function Get-VdPrinters{ return ,@(Get-CimInstance -ClassName Win32_Printer -ErrorAction Stop) }
Add-VdRepair 'default_printer_set' @{wave='A';user=$true;consent=$true;target=$VdName;ok='needs_user_confirmation'
 probe={ param($t) $all=Get-VdPrinters; $p=@($all | Where-Object{ $_.Name -eq $t }); if($p.Count -ne 1){ return Block 'no_such_printer' }; if($p[0].Default){ return Fine 'already_default' }; $old=@($all | Where-Object{ $_.Default }); $name=''; if($old.Count -gt 0){ $name=[string]$old[0].Name }; return Need @{previous=$name} }
 apply={ param($t,$s) $p=@((Get-VdPrinters) | Where-Object{ $_.Name -eq $t })[0]; Invoke-CimMethod -InputObject $p -MethodName SetDefaultPrinter -ErrorAction Stop | Out-Null }
 verify={ param($t,$s) return (@((Get-VdPrinters) | Where-Object{ $_.Name -eq $t -and $_.Default }).Count -eq 1) }
 has={ param($t,$s) return [bool]$s.previous }
 undo={ param($t,$s) if($s.previous){ $p=@((Get-VdPrinters) | Where-Object{ $_.Name -eq $s.previous })[0]; Invoke-CimMethod -InputObject $p -MethodName SetDefaultPrinter -ErrorAction Stop | Out-Null } }
 undone={ param($t,$s) return (-not $s.previous -or @((Get-VdPrinters) | Where-Object{ $_.Name -eq $s.previous -and $_.Default }).Count -eq 1) } }

# target "printer name|ip address"
Add-VdRepair 'port_wsd_to_tcp' @{wave='A';admin=$true;approval=$true;target='^[^\\/:*?"<>|`$;&]{1,128}\|(\d{1,3}\.){3}\d{1,3}$';ok='needs_user_confirmation'
 probe={ param($t) $n,$ip=$t.Split('|'); $p=Get-Printer -Name $n -ErrorAction Stop; if([string]$p.PortName -notlike 'WSD*'){ return Fine 'not_a_wsd_port' }; if(-not (Test-NetConnection -ComputerName $ip -Port 9100 -InformationLevel Quiet -WarningAction SilentlyContinue)){ return Block 'printer_not_reachable_on_9100' }; return Need @{printer=$n;previous=[string]$p.PortName;ip=$ip} }
 apply={ param($t,$s) $port='IP_'+$s.ip; if(@(Get-PrinterPort -Name $port -ErrorAction SilentlyContinue).Count -eq 0){ Add-PrinterPort -Name $port -PrinterHostAddress $s.ip -ErrorAction Stop }; Set-Printer -Name $s.printer -PortName $port -ErrorAction Stop }
 verify={ param($t,$s) return ([string](Get-Printer -Name $s.printer).PortName -eq ('IP_'+$s.ip)) }
 undo={ param($t,$s) Set-Printer -Name $s.printer -PortName $s.previous -ErrorAction Stop }
 undone={ param($t,$s) return ([string](Get-Printer -Name $s.printer).PortName -eq [string]$s.previous) } }

function Get-VdTcpPort([string]$Name){ return ,@(Get-CimInstance -ClassName Win32_TCPIPPrinterPort -ErrorAction Stop | Where-Object{ $_.Name -eq $Name }) }
Add-VdRepair 'snmp_status_disable' @{wave='A';admin=$true;approval=$true;target=$VdName;ok='needs_user_confirmation'
 probe={ param($t) $p=Get-Printer -Name $t -ErrorAction Stop; $port=Get-VdTcpPort ([string]$p.PortName); if($port.Count -ne 1){ return Block 'not_a_tcpip_port' }; if(-not $port[0].SNMPEnabled){ return Fine 'snmp_already_off' }; return Need @{port=[string]$p.PortName} }
 apply={ param($t,$s) Set-CimInstance -InputObject (Get-VdTcpPort $s.port)[0] -Property @{SNMPEnabled=$false} -ErrorAction Stop }
 verify={ param($t,$s) return (-not (Get-VdTcpPort $s.port)[0].SNMPEnabled) }
 undo={ param($t,$s) Set-CimInstance -InputObject (Get-VdTcpPort $s.port)[0] -Property @{SNMPEnabled=$true} -ErrorAction Stop }
 undone={ param($t,$s) return ([bool](Get-VdTcpPort $s.port)[0].SNMPEnabled) } }

# exactly one job in error, and only the signed-in user's own
function Get-VdBadJobs([string]$Printer){ return ,@(Get-PrintJob -PrinterName $Printer -ErrorAction Stop | Where-Object{ [string]$_.JobStatus -match 'Error|Blocked' -and [string]$_.UserName -eq $env:USERNAME }) }
Add-VdRepair 'job_cancel_single' @{wave='A';user=$true;consent=$true;target=$VdName;ok='verified'
 probe={ param($t) $j=Get-VdBadJobs $t; if($j.Count -eq 0){ return Fine 'no_failed_job_of_user' }; if($j.Count -gt 1){ return Block 'several_failed_jobs_use_queue_purge' }; return Need @{job=[int]$j[0].Id} }
 apply={ param($t,$s) Remove-PrintJob -PrinterName $t -ID ([int]$s.job) -ErrorAction Stop }
 verify={ param($t,$s) Start-Sleep -Seconds 3; return ((Get-VdBadJobs $t).Count -eq 0) } }

# only an Outlook process that stopped responding
function Get-VdHung{ return ,@(Get-Process -Name OUTLOOK -ErrorAction SilentlyContinue | Where-Object{ -not $_.Responding }) }
Add-VdRepair 'process_kill_reopen' @{wave='A';user=$true;consent=$true;ok='needs_user_confirmation'
 probe={ param($t) if((Get-VdHung).Count -eq 0){ return Fine 'no_hung_outlook' }; return Need @{} }
 apply={ param($t,$s) foreach($p in (Get-VdHung)){ Stop-Process -Id $p.Id -Force -ErrorAction Stop }; Start-Sleep -Seconds 3; Start-Process -FilePath 'outlook.exe' -ErrorAction Stop }
 verify={ param($t,$s) return ((Get-VdHung).Count -eq 0) } }

Add-VdRepair 'addin_disable' @{wave='A';user=$true;consent=$true;target=$VdName;ok='needs_user_confirmation'
 probe={ param($t) $p='HKCU:\Software\Microsoft\Office\Outlook\Addins\'+$t; $v=Get-VdReg $p 'LoadBehavior'; if($null -eq $v){ return Block 'not_a_user_addin' }; if([int]$v -ne 3){ return Fine 'addin_not_loaded_at_start' }; return Need @{path=$p;previous=[int]$v} }
 apply={ param($t,$s) Set-VdReg $s.path 'LoadBehavior' 2 'DWord' }
 verify={ param($t,$s) return ((Get-VdReg $s.path 'LoadBehavior') -eq 2) }
 undo={ param($t,$s) Set-VdReg $s.path 'LoadBehavior' ([int]$s.previous) 'DWord' }
 undone={ param($t,$s) return ((Get-VdReg $s.path 'LoadBehavior') -eq [int]$s.previous) } }

function Get-VdOneDrive{ foreach($p in @($env:LOCALAPPDATA,$env:ProgramFiles)){ if(-not $p){ continue }; $f=Join-Path $p 'Microsoft\OneDrive\OneDrive.exe'; if(Test-Path -LiteralPath $f){ return $f } }; return '' }
function Test-VdOneDrive{ return (@(Get-Process -Name OneDrive -ErrorAction SilentlyContinue).Count -gt 0) }
Add-VdRepair 'sync_resume' @{wave='A';user=$true;consent=$true;ok='needs_user_confirmation'
 probe={ param($t) if(-not (Get-VdOneDrive)){ return Block 'onedrive_not_installed' }; if(Test-VdOneDrive){ return Fine 'onedrive_running' }; return Need @{} }
 apply={ param($t,$s) Start-Process -FilePath (Get-VdOneDrive) -ErrorAction Stop }
 verify={ param($t,$s) Start-Sleep -Seconds 5; return (Test-VdOneDrive) } }

# Microsoft's documented client reset: files stay, the client re-links and syncs again
Add-VdRepair 'onedrive_reset' @{wave='A';user=$true;consent=$true;approval=$true;ok='needs_user_confirmation'
 probe={ param($t) if(-not (Get-VdOneDrive)){ return Block 'onedrive_not_installed' }; return Need @{} }
 apply={ param($t,$s) Start-Process -FilePath (Get-VdOneDrive) -ArgumentList '/reset' -ErrorAction Stop; Start-Sleep -Seconds 30; if(-not (Test-VdOneDrive)){ Start-Process -FilePath (Get-VdOneDrive) -ErrorAction Stop } }
 verify={ param($t,$s) Start-Sleep -Seconds 5; return (Test-VdOneDrive) } }

# cache only (not cookies, passwords or history), renamed rather than deleted
# undo for a rename: without a backup the original was never moved, so it is left alone
function Restore-VdRenamed([string]$Path,[string]$Backup){ if(-not (Test-Path -LiteralPath $Backup)){ if(Test-Path -LiteralPath $Path){ return }; throw 'original_and_backup_missing' }
 if(Test-Path -LiteralPath $Path){ Microsoft.PowerShell.Management\Rename-Item -LiteralPath $Path -NewName ((Split-Path -Leaf $Path)+'.vdnew-'+(Get-Date -Format 'yyyyMMddHHmmssfff')) -ErrorAction Stop }
 Rename-Item -LiteralPath $Backup -NewName (Split-Path -Leaf $Path) -ErrorAction Stop }
function Test-VdRestored([string]$Path,[string]$Backup){ return ((Test-Path -LiteralPath $Path) -and -not (Test-Path -LiteralPath $Backup)) }
function Get-VdBrowserCache([string]$B){ $rel=@{chrome='Google\Chrome\User Data\Default\Cache';edge='Microsoft\Edge\User Data\Default\Cache'}[$B]; return Join-Path $env:LOCALAPPDATA $rel }
function Get-VdBrowserProc([string]$B){ return ,@(Get-Process -Name @{chrome='chrome';edge='msedge'}[$B] -ErrorAction SilentlyContinue) }
Add-VdRepair 'browser_clean' @{wave='A';user=$true;consent=$true;target='^(chrome|edge)$';ok='needs_user_confirmation'
 probe={ param($t) $c=Get-VdBrowserCache $t; if(-not (Test-Path -LiteralPath $c)){ return Fine 'no_cache_folder' }; if((Get-VdBrowserProc $t).Count -gt 0){ return Block 'close_the_browser_first' }; return Need @{path=$c;backup=($c+'.vdbak-'+(Get-Date -Format 'yyyyMMddHHmmss'))} }
 apply={ param($t,$s) Rename-Item -LiteralPath $s.path -NewName (Split-Path -Leaf $s.backup) -ErrorAction Stop }
 verify={ param($t,$s) return ((Test-Path -LiteralPath $s.backup) -and -not (Test-Path -LiteralPath $s.path)) }
 has={ param($t,$s) return (Test-Path -LiteralPath $s.backup) }
 undo={ param($t,$s) Restore-VdRenamed $s.path $s.backup }
 undone={ param($t,$s) return (Test-VdRestored $s.path $s.backup) } }

function Get-VdFree{ $d=Get-CimInstance -ClassName Win32_LogicalDisk -Filter ("DeviceID='"+$env:SystemDrive+"'") -ErrorAction Stop; return [int64]$d.FreeSpace }
Add-VdRepair 'recycle_cleanup' @{wave='A';user=$true;consent=$true;ok='verified'
 probe={ param($t) if((Get-VdFree) -ge 10GB){ return Fine 'enough_free_space' }; return Need @{free=(Get-VdFree)} }
 apply={ param($t,$s) Clear-RecycleBin -DriveLetter ($env:SystemDrive.Substring(0,1)) -Force -ErrorAction Stop }
 verify={ param($t,$s) return ((Get-VdFree) -gt [int64]$s.free) } }
Add-VdRepair 'update_cleanup' @{wave='A';admin=$true;approval=$true;ok='verified'
 probe={ param($t) if((Get-VdFree) -ge 10GB){ return Fine 'enough_free_space' }; return Need @{free=(Get-VdFree)} }
 apply={ param($t,$s) dism /Online /Cleanup-Image /StartComponentCleanup | Out-Null; if(-not (Test-VdExit)){ throw 'dism_failed' } }
 verify={ param($t,$s) return ((Get-VdFree) -gt [int64]$s.free) } }

# moves the daily scan to 13:00 lunch break; the previous time is restored by -Undo
Add-VdRepair 'schedule_scan' @{wave='A';admin=$true;approval=$true;ok='verified'
 probe={ param($t) $p=Get-MpPreference -ErrorAction Stop; $cur=[string]$p.ScanScheduleTime; if($cur -eq '13:00:00'){ return Fine 'already_at_lunch' }; return Need @{previous=$cur} }
 apply={ param($t,$s) Set-MpPreference -ScanScheduleTime '13:00:00' -ErrorAction Stop }
 verify={ param($t,$s) return ([string](Get-MpPreference).ScanScheduleTime -eq '13:00:00') }
 undo={ param($t,$s) Set-MpPreference -ScanScheduleTime ([string]$s.previous) -ErrorAction Stop }
 undone={ param($t,$s) return ([string](Get-MpPreference).ScanScheduleTime -eq [string]$s.previous) } }

# ===== wave B: higher risk, always needs a technician's approval =====
Add-VdRepair 'winsock_reset' @{wave='B';admin=$true;consent=$true;ok='needs_user_confirmation'
 probe={ param($t) return Need @{} }
 apply={ param($t,$s) netsh winsock reset | Out-Null; if(-not (Test-VdExit)){ throw 'winsock_reset_failed' } }
 verify={ param($t,$s) return $true } }

# SoftwareDistribution is renamed, not deleted
function Get-VdSd{ return Join-Path $env:windir 'SoftwareDistribution' }
function Restart-VdUpdate([scriptblock]$Between){ try{ foreach($n in 'wuauserv','bits'){ Stop-Service -Name $n -Force -ErrorAction Stop }; & $Between } finally{ foreach($n in 'bits','wuauserv'){ Start-Service -Name $n -ErrorAction SilentlyContinue } } }
Add-VdRepair 'wu_reset' @{wave='B';admin=$true;ok='needs_user_confirmation'
 probe={ param($t) $d=Get-VdSd; if(-not (Test-Path -LiteralPath $d)){ return Block 'update_folder_missing' }; return Need @{path=$d;backup=($d+'.vdbak-'+(Get-Date -Format 'yyyyMMddHHmmss'))} }
 apply={ param($t,$s) Restart-VdUpdate { Rename-Item -LiteralPath $s.path -NewName (Split-Path -Leaf $s.backup) -ErrorAction Stop } }
 verify={ param($t,$s) return ((Test-Path -LiteralPath $s.backup) -and (Get-VdSvc 'wuauserv').status -eq 'Running') }
 has={ param($t,$s) return (Test-Path -LiteralPath $s.backup) }
 undo={ param($t,$s) Restart-VdUpdate { Restore-VdRenamed $s.path $s.backup } }
 undone={ param($t,$s) return (Test-VdRestored $s.path $s.backup) } }

Add-VdRepair 'sfc' @{wave='B';admin=$true;ok='needs_user_confirmation'
 probe={ param($t) return Need @{} }
 apply={ param($t,$s) sfc /scannow | Out-Null; $script:VdCode=$LASTEXITCODE }
 verify={ param($t,$s) return ($script:VdCode -eq 0) } }
Add-VdRepair 'dism' @{wave='B';admin=$true;ok='verified'
 probe={ param($t) return Need @{} }
 apply={ param($t,$s) dism /Online /Cleanup-Image /RestoreHealth | Out-Null; $script:VdCode=$LASTEXITCODE }
 verify={ param($t,$s) return ($script:VdCode -eq 0 -or $script:VdCode -eq 3010) } }

# queued documents are moved aside, not deleted
function Get-VdSpool{ return Join-Path $env:windir 'System32\spool\PRINTERS' }
Add-VdRepair 'queue_purge' @{wave='B';admin=$true;ok='needs_user_confirmation'
 probe={ param($t) $f=@(Get-ChildItem -LiteralPath (Get-VdSpool) -File -Force -ErrorAction Stop); if($f.Count -eq 0){ return Fine 'queue_empty' }; $shared=@(Get-CimInstance -ClassName Win32_Share -ErrorAction Stop | Where-Object{ [int64]$_.Type -eq 1 }); if($shared.Count -gt 0){ return Block 'shares_printers' }; return Need @{folder=('spool-'+[guid]::NewGuid().ToString('N'));files=$f.Count} }
 apply={ param($t,$s) $backup=Join-Path (Get-VdStateDir $true) $s.folder; New-Item -ItemType Directory -Path $backup -Force | Out-Null; Stop-Service -Name Spooler -Force -ErrorAction Stop; try{ foreach($x in @(Get-ChildItem -LiteralPath (Get-VdSpool) -File -Force)){ Move-Item -LiteralPath $x.FullName -Destination $backup -ErrorAction Stop } } finally{ Start-Service -Name Spooler -ErrorAction Stop } }
 verify={ param($t,$s) return (@(Get-ChildItem -LiteralPath (Get-VdSpool) -File -Force).Count -eq 0 -and (Test-VdStays 'Spooler')) }
 has={ param($t,$s) $saved=@(Get-ChildItem -LiteralPath (Join-Path (Get-VdStateDir $true) $s.folder) -File -Force -ErrorAction SilentlyContinue).Count; $back=@(Get-ChildItem -LiteralPath (Get-VdSpool) -File -Force -ErrorAction SilentlyContinue).Count; return (($saved+$back) -ge [int]$s.files) }
 undo={ param($t,$s) Stop-Service -Name Spooler -Force -ErrorAction Stop; try{ foreach($x in @(Get-ChildItem -LiteralPath (Join-Path (Get-VdStateDir $true) $s.folder) -File -Force -ErrorAction SilentlyContinue)){ Move-Item -LiteralPath $x.FullName -Destination (Get-VdSpool) -ErrorAction Stop } } finally{ Start-Service -Name Spooler -ErrorAction Stop } }
 undone={ param($t,$s) return (@(Get-ChildItem -LiteralPath (Join-Path (Get-VdStateDir $true) $s.folder) -File -Force -ErrorAction SilentlyContinue).Count -eq 0 -and (Get-VdSvc 'Spooler').status -eq 'Running') } }

# one stored credential, named by the technician; the employee types the password again (nothing is read or saved)
function Test-VdCred([string]$Name){ return (@(cmdkey /list | Where-Object{ [string]$_ -match ('target='+[regex]::Escape($Name)+'\s*$') }).Count -gt 0) }
Add-VdRepair 'credentials_clear' @{wave='B';user=$true;consent=$true;target='^[A-Za-z0-9\.\-_:=/]{3,200}$';ok='needs_user_confirmation'
 probe={ param($t) if(-not (Test-VdCred $t)){ return Fine 'no_such_credential' }; return Need @{} }
 apply={ param($t,$s) cmdkey "/delete:$t" | Out-Null; if(-not (Test-VdExit)){ throw 'delete_failed' } }
 verify={ param($t,$s) return (-not (Test-VdCred $t)) } }

# only an OST (a server copy), never a PST
Add-VdRepair 'ost_rebuild' @{wave='B';user=$true;consent=$true;target=$VdName;ok='needs_user_confirmation'
 probe={ param($t) if($t -notlike '*.ost'){ return Block 'only_ost_files' }; $f=Join-Path $env:LOCALAPPDATA ('Microsoft\Outlook\'+$t); if(-not (Test-Path -LiteralPath $f)){ return Fine 'no_such_ost' }; if(@(Get-Process -Name OUTLOOK -ErrorAction SilentlyContinue).Count -gt 0){ return Block 'close_outlook_first' }; return Need @{path=$f;backup=($f+'.vdbak-'+(Get-Date -Format 'yyyyMMddHHmmss'))} }
 apply={ param($t,$s) Rename-Item -LiteralPath $s.path -NewName (Split-Path -Leaf $s.backup) -ErrorAction Stop }
 verify={ param($t,$s) return ((Test-Path -LiteralPath $s.backup) -and -not (Test-Path -LiteralPath $s.path)) }
 has={ param($t,$s) return (Test-Path -LiteralPath $s.backup) }
 undo={ param($t,$s) Restore-VdRenamed $s.path $s.backup }
 undone={ param($t,$s) return (Test-VdRestored $s.path $s.backup) } }

# Defender does the cleaning; this never changes exclusions or protection settings
Add-VdRepair 'adware_clean' @{wave='B';admin=$true;ok='verified'
 probe={ param($t) $st=Get-MpComputerStatus -ErrorAction Stop; if(-not $st.AntivirusEnabled){ return Block 'defender_not_active_use_company_av' }; return Need @{} }
 apply={ param($t,$s) Update-MpSignature -ErrorAction SilentlyContinue; Start-MpScan -ScanType QuickScan -ErrorAction Stop }
 verify={ param($t,$s) return (@(Get-MpThreat -ErrorAction Stop | Where-Object{ $_.IsActive }).Count -eq 0) } }

Add-VdRepair 'driver_reinstall' @{wave='B';admin=$true;consent=$true;target=$VdDevice;ok='needs_user_confirmation'
 probe={ param($t) $d=Get-PnpDevice -InstanceId $t -ErrorAction Stop; if([string]$d.Status -eq 'OK'){ return Fine 'device_ok' }; if([string]$d.Status -ne 'Error'){ return Block 'device_state_unclear' }; if([string]$d.Class -notin 'MEDIA','Camera','Image','Biometric','SmartCardReader'){ return Block 'device_class_not_allowed' }; if((Get-VdProblem $t) -eq 22){ return Block 'device_disabled_on_purpose_use_driver_enable' }; return Need @{} }
 apply={ param($t,$s) pnputil /remove-device $t | Out-Null; if(-not (Test-VdExit)){ throw 'remove_failed' }; pnputil /scan-devices | Out-Null }
 verify={ param($t,$s) Start-Sleep -Seconds 5; return ([string](Get-PnpDevice -InstanceId $t -ErrorAction Stop).Status -eq 'OK') } }

# winget, allow-listed package ids only
$VdWingetNotFound=-1978335212
function Test-VdInstalled([string]$Pkg){ winget list --id $Pkg --exact --accept-source-agreements | Out-Null; if($LASTEXITCODE -eq 0){ return $true }; if($LASTEXITCODE -eq $VdWingetNotFound){ return $false }; throw 'winget_unreadable' }
function Invoke-VdWinget([string]$Verb,[string]$Pkg,[string[]]$Extra=@()){ winget $Verb --id $Pkg --exact --silent --accept-source-agreements @Extra | Out-Null; if(-not (Test-VdExit)){ throw ('winget_'+$Verb+'_failed') } }
Add-VdRepair 'app_repair' @{wave='B';admin=$true;consent=$true;target='^[A-Za-z0-9\.\+\-]{3,100}$';allow=$true;ok='needs_user_confirmation'
 probe={ param($t) if(-not (Test-VdInstalled $t)){ return Block 'not_installed' }; return Need @{} }
 apply={ param($t,$s) Invoke-VdWinget 'repair' $t }
 verify={ param($t,$s) return (Test-VdInstalled $t) } }
Add-VdRepair 'app_reinstall' @{wave='B';admin=$true;consent=$true;target='^[A-Za-z0-9\.\+\-]{3,100}$';allow=$true;ok='needs_user_confirmation'
 probe={ param($t) if(-not (Test-VdInstalled $t)){ return Block 'not_installed' }; return Need @{} }
 apply={ param($t,$s) Invoke-VdWinget 'install' $t @('--force','--accept-package-agreements') }
 verify={ param($t,$s) return (Test-VdInstalled $t) } }
Add-VdRepair 'catalog_install' @{wave='B';admin=$true;target='^[A-Za-z0-9\.\+\-]{3,100}$';allow=$true;ok='needs_user_confirmation'
 probe={ param($t) if(Test-VdInstalled $t){ return Fine 'already_installed' }; return Need @{} }
 apply={ param($t,$s) Invoke-VdWinget 'install' $t @('--accept-package-agreements') }
 verify={ param($t,$s) return (Test-VdInstalled $t) } }

# ---------- one flow for every repair ----------
function Invoke-VdWave([string]$RepairId,[string]$Mode='plan',[string]$On='',[bool]$HasConsent=$false,[bool]$IsApproved=$false){
 $d=$null; if(@($script:VdRepairs.Keys) -ccontains $RepairId){ $d=$script:VdRepairs[$RepairId] }
 $r=$(if($null -eq $d){ New-VdResult 'blocked' 'unknown_repair' } else { Invoke-VdFlow $RepairId $d $Mode $On $HasConsent $IsApproved })
 $r['schema']='velodesk-repair-result/1'; $r['repair']=$RepairId; $r['mode']=$Mode; return $r }
function Invoke-VdFlow([string]$RepairId,$d,[string]$Mode,[string]$On,[bool]$HasConsent,[bool]$IsApproved){
 if($d.target){ if($On -cnotmatch $d.target){ return New-VdResult 'blocked' 'target_missing_or_invalid' }; if($d.allow -and $VdAppAllow -cnotcontains $On){ return New-VdResult 'blocked' 'package_not_allowed' } }
 $admin=[bool]$d.admin
 if($Mode -ne 'plan'){
  if($admin -and -not (Test-VdElevated)){ return New-VdResult 'blocked' 'needs_administrator' }
  if($d.user -and (Test-VdElevated)){ return New-VdResult 'blocked' 'run_as_the_employee_not_elevated' }
  if($d.consent -and -not $HasConsent){ return New-VdResult 'blocked' 'consent_required' }
  if(($d.wave -eq 'B' -or $d.approval) -and -not $IsApproved){ return New-VdResult 'blocked' 'approval_required' } }
 try{
  if($Mode -eq 'undo'){
   if(-not $d.undo){ return New-VdResult 'nothing_to_undo' 'this_repair_has_no_undo' }
   $f=Get-VdStatePath $RepairId $admin $On; if(-not (Test-Path -LiteralPath $f)){ return New-VdResult 'nothing_to_undo' 'no_saved_state' }
   $saved=Get-Content -Raw -LiteralPath $f | ConvertFrom-Json; if([string]$saved.target -cne $On){ return New-VdResult 'blocked' 'saved_state_is_for_another_target' }
   if($d.has -and -not (& $d.has $On $saved.state)){ return New-VdResult 'rollback_failed' 'nothing_left_to_restore_from' }
   & $d.undo $On $saved.state; if(-not (& $d.undone $On $saved.state)){ return New-VdResult 'rollback_failed' 'undo_not_verified' }
   Microsoft.PowerShell.Management\Remove-Item -LiteralPath $f -Force; return New-VdResult 'undone' 'previous_state_restored' }
  $p=& $d.probe $On
  if($p.block){ return New-VdResult 'blocked' $p.block }
  if(-not $p.need){ return New-VdResult 'not_needed' $p.reason }
  if($Mode -ne 'execute'){ return New-VdResult 'planned' 'condition_met' $p.state }
 }catch{ return New-VdResult $(if($Mode -eq 'undo'){'rollback_failed'}else{'blocked'}) ('probe_or_undo_error: '+[string]$_.Exception.Message) }
 # state is saved BEFORE the change, so a half-applied repair can still be undone
 $f=$null; if($d.undo){ try{ $f=Get-VdStatePath $RepairId $admin $On; if(Test-Path -LiteralPath $f){ Microsoft.PowerShell.Management\Rename-Item -LiteralPath $f -NewName ((Split-Path -Leaf $f)+'.old-'+(Get-Date -Format 'yyyyMMddHHmmssfff')) -ErrorAction Stop }; @{target=$On;state=$p.state} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $f -Encoding UTF8 -ErrorAction Stop }catch{ return New-VdResult 'blocked' ('cannot_save_state: '+[string]$_.Exception.Message) } }
 $ok=$false; $why='not_verified'; try{ & $d.apply $On $p.state; $ok=[bool](& $d.verify $On $p.state) }catch{ $why=[string]$_.Exception.Message }
 if($ok){ return New-VdResult $d.ok 'applied' $p.state }
 if(-not $d.undo){ return New-VdResult 'failed' $why $p.state }
 try{ & $d.undo $On $p.state; if(-not (& $d.undone $On $p.state)){ return New-VdResult 'rollback_failed' $why $p.state }; Microsoft.PowerShell.Management\Remove-Item -LiteralPath $f -Force; return New-VdResult 'rolled_back' $why $p.state }catch{ return New-VdResult 'rollback_failed' $why $p.state } }

if($MyInvocation.InvocationName -ne '.'){
 $mode='plan'; if($Execute){ $mode='execute' }; if($Undo){ $mode='undo' }; if($Execute -and $Undo){ Write-Output '{"status":"blocked","reason":"execute_and_undo"}'; exit 2 }
 Invoke-VdWave $Id $mode $Target ([bool]$Consent) ([bool]$Approved) | ConvertTo-Json -Depth 6 -Compress
}
