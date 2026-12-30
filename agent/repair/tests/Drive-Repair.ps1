# SIMULATION driver: dot-sources the real repair script and shadows every system cmdlet with a fake "world" read from JSON. File operations are real, inside the test's own temp folder.
param([Parameter(Mandatory=$true)][string]$Scenario)
$s=Get-Content -Raw -LiteralPath $Scenario | ConvertFrom-Json
if($s.env){ foreach($p in $s.env.PSObject.Properties){ Set-Item -Path ('env:'+$p.Name) -Value ([string]$p.Value) } }
. (Join-Path $PSScriptRoot '../VeloDesk-Repair.ps1')
$script:W=$s.world; $script:Calls=New-Object System.Collections.ArrayList
function Log([string]$x){ [void]$script:Calls.Add($x) }
function Test-VdElevated{ return [bool]$W.elevated }
function Start-Sleep{ param($Seconds) if($W.dieAfterStart){ foreach($p in $W.services.PSObject.Properties){ if($p.Name -eq $W.dieAfterStart){ $p.Value.status='Stopped' } } } }
function Get-Service{ param($Name,$ErrorAction) $v=$W.services.$Name; if($null -eq $v){ throw "no service $Name" }; return [pscustomobject]@{Status=$v.status;StartType=$v.startType} }
function Start-Service{ param($Name,$ErrorAction) Log "start:$Name"; if($W.startFails -eq $Name){ throw 'start failed' }; $W.services.$Name.status='Running' }
function Stop-Service{ param($Name,[switch]$Force,$ErrorAction) Log "stop:$Name"; $W.services.$Name.status='Stopped' }
function Get-CimInstance{ param($ClassName,$Filter,$ErrorAction)
 switch($ClassName){
  'Win32_OperatingSystem'{ return [pscustomobject]@{ProductType=$W.productType} }
  'Win32_Share'{ return @($W.shares | ForEach-Object{ [pscustomobject]@{Type=$_} }) }
  'Win32_ComputerSystem'{ return [pscustomobject]@{PartOfDomain=$false;Domain='WORKGROUP'} }
  'Win32_LogicalDisk'{ $free=$W.disk.free; if($script:Deleted -and $W.disk.freeAfter){ $free=$W.disk.freeAfter }; return [pscustomobject]@{FreeSpace=$free;Size=$W.disk.size} }
 } }
function Get-PhysicalDisk{ param($ErrorAction) return @($W.disks | ForEach-Object{ [pscustomobject]@{HealthStatus=$_} }) }
function Get-NetAdapter{ param([switch]$Physical,$ErrorAction) return @($W.adapters | ForEach-Object{ [pscustomobject]@{Name=$_.name;Status='Up';ifIndex=$_.index} }) }
function Find-Adapter($i){ return @($W.adapters | Where-Object{ $_.index -eq $i })[0] }
function Get-NetIPAddress{ param($InterfaceIndex,$AddressFamily,$ErrorAction) return [pscustomobject]@{IPAddress=(Find-Adapter $InterfaceIndex).ip} }
function Get-NetIPInterface{ param($InterfaceIndex,$AddressFamily,$ErrorAction) if((Find-Adapter $InterfaceIndex).noIpv4){ Write-Error -Message 'No matching MSFT_NetIPInterface' -Category ObjectNotFound -ErrorAction Stop }; $d='Disabled'; if((Find-Adapter $InterfaceIndex).dhcp){$d='Enabled'}; return [pscustomobject]@{Dhcp=$d} }
function Get-NetRoute{ param($InterfaceIndex,$DestinationPrefix,$ErrorAction) if((Find-Adapter $InterfaceIndex).gateway){ return [pscustomobject]@{NextHop='10.0.0.1'} } }
function Test-Connection{ param($ComputerName,$Count,[switch]$Quiet,$ErrorAction) if($W.pingThrows){ throw 'icmp blocked' }; return ($W.gatewayReplies -ne $false) }
function ipconfig{ Log ('ipconfig:'+($args -join ' ')); if($W.renewWorks){ $n=$args[1]; $a=@($W.adapters | Where-Object{ $_.name -eq $n })[0]; $a.ip='10.0.0.20'; $a.gateway=$true } }
function w32tm{ if($args[0] -eq '/resync'){ Log 'resync'; if($W.resyncWorks){ $W.skew=0.2 }; return }; if($null -eq $W.skew){ return 'error: 0x800705B4' }; return ('12:00:00, +{0}s' -f ([double]$W.skew).ToString('00.0000000',[Globalization.CultureInfo]::InvariantCulture)) }
function Get-Process{ param($Name,$ErrorAction) if($W.teamsRunning){ return [pscustomobject]@{Id=4242} } }
function Stop-Process{ param($Id,[switch]$Force,$ErrorAction) Log "kill:$Id"; $W.teamsRunning=$false }
function Rename-Item{ param($LiteralPath,$NewName,$ErrorAction) Log "rename:$NewName"; if($W.locked -and $LiteralPath.Replace('\','/') -like ('*'+$W.locked)){ throw 'locked' }; Microsoft.PowerShell.Management\Rename-Item -LiteralPath $LiteralPath -NewName $NewName -ErrorAction Stop }
function Remove-Item{ param($LiteralPath,[switch]$Force,$ErrorAction) $script:Deleted=$true; Microsoft.PowerShell.Management\Remove-Item -LiteralPath $LiteralPath -Force:$Force -ErrorAction Stop }
$max=60
$r=Invoke-VdRepair ([string]$s.repair) ([string]$s.mode) ([bool]$s.consent) $max
@{result=$r;calls=@($script:Calls)} | ConvertTo-Json -Depth 8 -Compress
