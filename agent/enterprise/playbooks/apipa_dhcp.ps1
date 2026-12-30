# apipa_dhcp: release and renew ONLY the DHCP adapters that hold a 169.254 address. Static and healthy adapters are never touched; a disabled DHCP service is refused (escalate), never re-enabled.
@{ scope='device'; restorePoint=$false; summary='renew the lease of the self-assigned DHCP adapters only'
 preconditions={ param($p)
  if((Get-VdeApipa) -ne $true){'no_self_assigned_address'}
  else {
   $svc=Get-VdeServiceWord 'Dhcp'
   if($svc -eq 'disabled'){'dhcp_service_disabled_escalate'}
   elseif($null -eq $svc){'dhcp_service_state_unknown'}
   else {
    $names=@(Get-NetAdapter -Physical | Where-Object{$_.Status -eq 'Up' -and (Get-NetIPInterface -InterfaceIndex $_.ifIndex -AddressFamily IPv4).Dhcp -eq 'Enabled' -and @(Get-NetIPAddress -InterfaceIndex $_.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object{$_.IPAddress -like '169.254.*'}).Count -gt 0} | ForEach-Object{[string]$_.Name})
    if($names.Count -eq 0){'static_address_adapter'}
    elseif(@($names | Where-Object{$_ -match '[*?]'}).Count -gt 0){'adapter_name_has_wildcard'}   # ipconfig would treat it as a pattern
   } } }
 snapshot={ param($p)
  $names=@(Get-NetAdapter -Physical | Where-Object{$_.Status -eq 'Up' -and (Get-NetIPInterface -InterfaceIndex $_.ifIndex -AddressFamily IPv4).Dhcp -eq 'Enabled' -and @(Get-NetIPAddress -InterfaceIndex $_.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object{$_.IPAddress -like '169.254.*'}).Count -gt 0} | ForEach-Object{[string]$_.Name})
  @{ dhcpService=(Get-VdeServiceWord 'Dhcp'); adapters=$names } }
 apply={ param($p,$s)
  if($s.dhcpService -ne 'running'){ Start-Service -Name Dhcp -ErrorAction Stop }
  foreach($n in $s.adapters){ & ipconfig.exe /release $n | Out-Null; & ipconfig.exe /renew $n | Out-Null } }
 verify={ param($p,$s)
  Start-Sleep -Seconds 5
  $unknown=$false
  $found=@(Get-NetAdapter -Physical | Where-Object{ $s.adapters -contains $_.Name })
  if($found.Count -lt @($s.adapters).Count){ return $null }   # a renewed adapter is gone: unknown
  foreach($a in $found){
   $ips=@(Get-NetIPAddress -InterfaceIndex $a.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object{$_.AddressState -eq 'Preferred'})
   if($ips.Count -eq 0){ $unknown=$true } elseif(@($ips | Where-Object{$_.IPAddress -like '169.254.*'}).Count -gt 0){ return $false } }
  if($unknown){ return $null }
  foreach($a in $found){   # an address alone proves nothing: each renewed adapter needs a gateway that replies, else unknown (ping may be blocked)
   $replied=$false
   try{
    foreach($g in @(Get-NetRoute -InterfaceIndex $a.ifIndex -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | ForEach-Object{[string]$_.NextHop} | Where-Object{$_ -and $_ -ne '0.0.0.0'})){
     if(@(Test-Connection -ComputerName $g -Count 2 -Quiet -ErrorAction SilentlyContinue) -contains $true){ $replied=$true; break } }
   }catch{ return $null }
   if(-not $replied){ return $null } }
  $true }
 rollback={ param($p,$s) foreach($n in $s.adapters){ & ipconfig.exe /renew $n | Out-Null } } }
