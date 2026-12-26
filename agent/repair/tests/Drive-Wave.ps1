# SIMULATION driver for VeloDesk-Wave.ps1: every system cmdlet is a fake over a "world" read from JSON. File operations are real, in the test's temp folders.
# Input: a JSON array of {name, repair, target, mode, consent, approved, root, world}. Scenarios with the same "root" share files and saved state (execute, then undo).
param([Parameter(Mandatory=$true)][string]$Scenarios)
. (Join-Path $PSScriptRoot '../VeloDesk-Wave.ps1')
function Log([string]$x){ [void]$script:Calls.Add($x) }
function Ok{ $global:LASTEXITCODE=0 }
function Fails([string]$op){ return (@($W.fail) -contains $op) }
function Code([string]$op){ if(Fails $op){ $global:LASTEXITCODE=1 } else { $global:LASTEXITCODE=0 } }
function P($o,[string]$n){ if($null -eq $o){ return $null }; $p=$o.PSObject.Properties[$n]; if($p){ return $p.Value }; return $null }
function Put($o,[string]$n,$v){ if($o.PSObject.Properties[$n]){ $o.$n=$v } else { $o | Add-Member -NotePropertyName $n -NotePropertyValue $v } }
function Test-VdElevated{ return [bool]$W.elevated }
function Test-VdStateTrusted{ param($Dir) return (-not $W.untrustedState) }
function Start-Sleep{ param($Seconds) }
function Get-VdReg{ param($Path,$Name) return (P $W.reg ($Path+'|'+$Name)) }
function Set-VdReg{ param($Path,$Name,$Value,$Type) Log "reg-set:$Name=$Value"; if(-not (Fails 'reg')){ Put $W.reg ($Path+'|'+$Name) $Value } }
function Remove-VdReg{ param($Path,$Name) Log "reg-del:$Name"; $W.reg.PSObject.Properties.Remove($Path+'|'+$Name) }
function Get-Service{ param($Name,$ErrorAction) $v=P $W.services $Name; if($null -eq $v){ throw "no service $Name" }; return [pscustomobject]@{Status=$v.status;StartType=$v.startType} }
function Start-Service{ param($Name,$ErrorAction) Log "start:$Name"; if(-not (Fails "start:$Name")){ (P $W.services $Name).status='Running' } }
function Stop-Service{ param($Name,[switch]$Force,$ErrorAction) Log "stop:$Name"; (P $W.services $Name).status='Stopped' }
function Test-NetConnection{ param($ComputerName,$Port,$InformationLevel,$WarningAction) if($W.tcpPorts){ return (@($W.tcpPorts) -contains $Port) }; return [bool]$W.tcpAnswers }
function Test-Connection{ param($ComputerName,$Count,[switch]$Quiet) return [bool]$W.pingAnswers }
function Get-NetIPInterface{ param($InterfaceAlias,$AddressFamily,$ErrorAction) return [pscustomobject]@{Dhcp=$W.nic.dhcp} }
function Set-NetIPInterface{ param($InterfaceAlias,$AddressFamily,$Dhcp,$ErrorAction) Log "dhcp:$Dhcp"; $W.nic.dhcp=$Dhcp }
function Get-NetIPAddress{ param($InterfaceAlias,$AddressFamily,$ErrorAction) return [pscustomobject]@{IPAddress=$W.nic.ip;PrefixLength=24} }
function Get-NetNeighbor{ param($IPAddress,$ErrorAction) if($W.neighbor){ return [pscustomobject]@{State=$W.neighbor} } }
function Get-NetRoute{ param($InterfaceAlias,$DestinationPrefix,$ErrorAction) if($W.nic.gateway){ return [pscustomobject]@{NextHop=$W.nic.gateway} } }
function Remove-NetRoute{ param($InterfaceAlias,$DestinationPrefix,[switch]$Confirm,$ErrorAction) Log 'route-del'; $W.nic.gateway='' }
function Get-DnsClientServerAddress{ param($InterfaceAlias,$AddressFamily,$ErrorAction) return [pscustomobject]@{ServerAddresses=@($W.nic.dns)} }
function Remove-NetIPAddress{ param($InterfaceAlias,$AddressFamily,[switch]$Confirm,$ErrorAction) Log 'ip-del'; $W.nic.ip='' }
function Set-DnsClientServerAddress{ param($InterfaceAlias,[switch]$ResetServerAddresses,$ServerAddresses,$ErrorAction) if($ResetServerAddresses){ Log 'dns-reset'; $W.nic.dns=@() } else { if($W.dnsFailOnce){ $W.dnsFailOnce=$false; throw 'dns_set_failed' }; if($W.dnsIgnore){ return }; Log ('dns-set:'+($ServerAddresses -join ',')); $W.nic.dns=@($ServerAddresses) } }
function New-NetIPAddress{ param($InterfaceAlias,$IPAddress,$PrefixLength,$DefaultGateway,$ErrorAction) Log "ip-set:$IPAddress"; $W.nic.ip=$IPAddress; $W.nic.gateway=$DefaultGateway }
function ipconfig{ Log 'renew'; if($W.renewWorks){ $W.nic.ip='10.0.0.50'; $W.nic.gateway='10.0.0.1' } else { $W.nic.ip='169.254.1.2' } }
function netsh{ $line=$args -join ' '; Log "netsh:$line"; Ok
 if($line -like 'wlan show profile*'){ if(@($W.profiles) -notcontains ($args[3] -replace '^name=','')){ $global:LASTEXITCODE=1 } }
 elseif($line -like 'wlan export*'){ if(Fails 'export'){ $global:LASTEXITCODE=1; return }; Set-Content -LiteralPath (Join-Path ($args[4] -replace '^folder=','') 'p.xml') -Value ($args[3] -replace '^name=','') }
 elseif($line -like 'wlan delete*'){ $n=$args[3] -replace '^name=',''; $W.profiles=@($W.profiles | Where-Object{ $_ -ne $n }) }
 elseif($line -like 'wlan add*'){ $W.profiles=@($W.profiles)+@([string](Get-Content -LiteralPath ($args[3] -replace '^filename=','') -TotalCount 1)) } # [string]: 5.1 would serialize the PSPath note properties
 elseif($line -like 'winsock*'){ Code 'winsock' } }
function icacls{ Log 'icacls' }
function Get-PnpDevice{ param($InstanceId,$ErrorAction) return [pscustomobject]@{Status=$W.device.status;Class=$W.device.class} }
function Get-PnpDeviceProperty{ param($InstanceId,$KeyName,$ErrorAction) return [pscustomobject]@{Data=$W.device.problem} }
function Enable-PnpDevice{ param($InstanceId,[switch]$Confirm,$ErrorAction) Log 'enable'; if(-not (Fails 'enable')){ $W.device.status='OK' } }
function Disable-PnpDevice{ param($InstanceId,[switch]$Confirm,$ErrorAction) Log 'disable'; $W.device.status='Error' }
function pnputil{ Log ('pnputil:'+$args[0]); Ok; if($args[0] -eq '/scan-devices' -and -not (Fails 'scan')){ $W.device.status='OK' } }
function powercfg{ Ok; if($args[0] -eq '/getactivescheme'){ return "Power Scheme GUID: $($W.plan)  (x)" }; Log ('plan:'+$args[1]); if(-not (Fails 'plan')){ $W.plan=$args[1] } }
function Get-Printer{ param($Name,$ErrorAction) $p=@($W.printers | Where-Object{ $_.name -eq $Name }); if($p.Count -ne 1){ throw 'no printer' }; return [pscustomobject]@{PortName=$p[0].port} }
function Set-Printer{ param($Name,$PortName,$ErrorAction) Log "port:$PortName"; if(-not (Fails 'port')){ @($W.printers | Where-Object{ $_.name -eq $Name })[0].port=$PortName } }
function Get-PrinterPort{ param($Name,$ErrorAction) }
function Add-PrinterPort{ param($Name,$PrinterHostAddress,$ErrorAction) Log "add-port:$Name" }
function Get-CimInstance{ param($ClassName,$Filter,$ErrorAction)
 switch($ClassName){
  'Win32_OperatingSystem'{ return [pscustomobject]@{ProductType=$W.productType;LastBootUpTime=(Get-Date).AddDays(-[double]$W.uptimeDays)} }
  'Win32_Share'{ return @($W.shares | ForEach-Object{ [pscustomobject]@{Type=$_} }) }
  'Win32_LogicalDisk'{ return [pscustomobject]@{FreeSpace=[int64]$W.free} }
  'Win32_Printer'{ return @($W.printers | ForEach-Object{ [pscustomobject]@{Name=$_.name;Default=[bool]$_.default} }) }
  'Win32_TCPIPPrinterPort'{ return [pscustomobject]@{Name='IP_10.0.0.9';SNMPEnabled=[bool]$W.snmp} }
 } }
function Set-CimInstance{ param($InputObject,$Property,$ErrorAction) Log "snmp:$($Property.SNMPEnabled)"; $W.snmp=$Property.SNMPEnabled }
function Invoke-CimMethod{ param($InputObject,$MethodName,$ErrorAction) Log "default:$($InputObject.Name)"; foreach($p in $W.printers){ Put $p 'default' ($p.name -eq $InputObject.Name) } }
function Get-PrintJob{ param($PrinterName,$ErrorAction) return @($W.jobs | ForEach-Object{ [pscustomobject]@{Id=$_.id;JobStatus=$_.status;UserName=$env:USERNAME} }) }
function Remove-PrintJob{ param($PrinterName,$ID,$ErrorAction) Log "job-del:$ID"; $W.jobs=@($W.jobs | Where-Object{ $_.id -ne $ID }) }
function Get-Process{ param($Name,$ErrorAction) foreach($p in @($W.processes | Where-Object{ $_.name -eq $Name })){ [pscustomobject]@{Id=$p.id;Responding=[bool]$p.responding} } }
function Stop-Process{ param($Id,[switch]$Force,$ErrorAction) Log "kill:$Id"; $W.processes=@($W.processes | Where-Object{ $_.id -ne $Id }) }
function Start-Process{ param($FilePath,$ArgumentList,$ErrorAction) $n=[IO.Path]::GetFileNameWithoutExtension(($FilePath -replace '\\','/')); Log ("run:$n $ArgumentList").Trim(); if($n -eq 'OneDrive' -and -not (Fails 'onedrive')){ $W.processes=@($W.processes)+@([pscustomobject]@{name='OneDrive';id=9;responding=$true}) } }
function shutdown{ Log ('shutdown:'+$args[0]); Ok }
function Test-VdRebootPending{ return [bool]$W.rebootPending }
function Clear-RecycleBin{ param($DriveLetter,[switch]$Force,$ErrorAction) Log 'recycle'; $W.free=[int64]$W.free+[int64]$W.gain }
function dism{ Log ('dism:'+$args[2]); Code 'dism'; if($LASTEXITCODE -eq 0 -and $W.gain){ $W.free=[int64]$W.free+[int64]$W.gain } }
function sfc{ Log 'sfc'; Code 'sfc' }
function Get-MpPreference{ param($ErrorAction) return [pscustomobject]@{ScanScheduleTime=$W.scanTime} }
function Set-MpPreference{ param($ScanScheduleTime,$ErrorAction) Log "scan:$ScanScheduleTime"; $W.scanTime=$ScanScheduleTime }
function Get-MpComputerStatus{ param($ErrorAction) return [pscustomobject]@{AntivirusEnabled=[bool]$W.defender} }
function Update-MpSignature{ param($ErrorAction) Log 'sig' }
function Start-MpScan{ param($ScanType,$ErrorAction) Log "mpscan:$ScanType" }
function Get-MpThreat{ param($ErrorAction) if($W.threatRemains){ return [pscustomobject]@{IsActive=$true} } }
function cmdkey{ Ok; $x=[string]$args[0]; if($x -eq '/list'){ 'Informations d''identification :'; foreach($c in @($W.creds)){ "    Cible : Domain:target=$c"; '    Type : x' }; return }; $n=$x -replace '^/delete:',''; Log "cmdkey-del:$n"; $W.creds=@($W.creds | Where-Object{ $_ -ne $n }) }
function winget{ $verb=$args[0]; $pkg=$args[2]; Ok; if($verb -eq 'list'){ if(Fails 'winget-list'){ $global:LASTEXITCODE=1 } elseif(@($W.packages) -notcontains $pkg){ $global:LASTEXITCODE=-1978335212 }; return }; Log "winget:$verb $pkg"; Code 'winget'; if($LASTEXITCODE -eq 0){ if($verb -eq 'install'){ $W.packages=@($W.packages)+@($pkg) }; if($verb -eq 'uninstall'){ $W.packages=@($W.packages | Where-Object{ $_ -ne $pkg }) } } }
function Rename-Item{ param($LiteralPath,$NewName,$ErrorAction) if($W.lockOnce -and ($LiteralPath -replace '\\','/').EndsWith([string]$W.lockOnce)){ $W.lockOnce=''; throw 'locked' }; Microsoft.PowerShell.Management\Rename-Item -LiteralPath $LiteralPath -NewName $NewName -ErrorAction Stop }
# every file outside the saved state, byte for byte (folders renamed aside by an undo are ignored)
function Snap([string]$Root){ $m=@{}; foreach($f in @(Get-ChildItem -LiteralPath $Root -Recurse -File -Force)){ $rel=$f.FullName.Substring($Root.Length+1) -replace '\\','/'; if($rel -like 'state/*' -or $rel -like '*.vdnew-*'){ continue }; $m[$rel]=[Convert]::ToBase64String([IO.File]::ReadAllBytes($f.FullName)) }; return $m }

$out=@{}
foreach($s in @(Get-Content -Raw -LiteralPath $Scenarios | ConvertFrom-Json | ForEach-Object{ $_ })){
 $script:W=$s.world; $script:Calls=New-Object System.Collections.ArrayList
 $env:windir=Join-Path $s.root 'win'; $env:LOCALAPPDATA=Join-Path $s.root 'local'; $env:ProgramFiles=Join-Path $s.root 'pf'; $env:ProgramData=Join-Path $s.root 'pd'; $env:SystemDrive='C:'; $env:USERNAME='sim'
 $script:VdStateDir=Join-Path $s.root 'state'
 function Go([string]$m){ return Invoke-VdWave ([string]$s.repair) $m ([string]$s.target) ([bool]$s.consent) ([bool]$s.approved) }
 if([string]$s.mode -eq 'roundtrip'){
  $w0=$W | ConvertTo-Json -Depth 8 | ConvertFrom-Json; $f0=Snap $s.root
  $r=Go 'execute'; $mid=Snap $s.root
  if($s.append){ [IO.File]::AppendAllText((Join-Path $s.root 'win/System32/drivers/etc/hosts'),[string]$s.append) }
  if($s.failUndo){ Put $W 'fail' @($s.failUndo) }
  if($s.drop){ Get-ChildItem -LiteralPath $s.root -Recurse -Force | Where-Object{ $_.Name -like [string]$s.drop } | ForEach-Object{ Microsoft.PowerShell.Management\Remove-Item -LiteralPath $_.FullName -Recurse -Force } }
  $u=Go 'undo'
  $out[[string]$s.name]=@{result=$r;undo=$u;calls=@($script:Calls);before=$w0;after=$W;files=$f0;mid=$mid;filesAfter=(Snap $s.root)}
 } else { $r=Go ([string]$s.mode); $out[[string]$s.name]=@{result=$r;calls=@($script:Calls);stateDirExists=(Test-Path -LiteralPath $script:VdStateDir)} }
}
@{ids=@($VdRepairs.Keys);defs=@($VdRepairs.Keys | ForEach-Object{ $d=$VdRepairs[$_]; @{id=$_;wave=$d.wave;consent=[bool]$d.consent;approval=[bool]($d.approval -or $d.wave -eq 'B');admin=[bool]$d.admin;undo=[bool]$d.undo;checked=[bool]$d.undone;user=[bool]$d.user;target=[bool]$d.target} });results=$out} | ConvertTo-Json -Depth 10 -Compress
