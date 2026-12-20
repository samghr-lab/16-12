# Phases fault and evidence. Faults run ONLY through -Mode Fault (never inside -Mode Apply). [UNRUN on Windows]
Set-StrictMode -Version 2.0
function Add-LabFaultAndEvidenceSteps($Config, $Vms) {
  $fqdn = $Config.Domain.Fqdn; $nb = $Config.Domain.NetBios
  $has = @{}; foreach ($v in $Vms) { $has[$v.Name] = $true }
  $users = @{ locked = 'lab.fault.user1'; expired = 'lab.fault.user2' }   # created by F06/F07 themselves, not part of the generated list

  function Add-LabFault([string]$Id, [string]$Target, [string]$Title, [string]$Risk, [scriptblock]$Inject, [scriptblock]$Revert) {
    if (-not $has.ContainsKey($Target)) { return }
    New-LabStep -Id $Id -Phase fault -Target $Target -Risk $Risk -Description $Title -Evidence 'observe the symptom, then the VeloDesk detection (if any), then revert' -Action $Inject -Revert $Revert
  }

  if ($has.ContainsKey('DC1')) {
    Add-LabFault -Id 'F01' -Target 'DC1' -Title 'DNS server service stopped on DC1 (clients should fall back to DC2)' -Risk 'medium' `
      -Inject ({ param($c) Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -Script { Stop-Service -Name DNS -Force } }.GetNewClosure()) `
      -Revert ({ param($c) Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -Script { Start-Service -Name DNS } }.GetNewClosure())
    Add-LabFault -Id 'F06' -Target 'DC1' -Title 'A user account is locked out (bad-password attempts)' -Risk 'low' `
      -Inject ({ param($c) Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -ArgumentList @($c.Secrets.faultUser, $fqdn) -Script {
           param($pw, $d)
           $sam = 'lab.fault.user1'
           New-ADUser -Name $sam -SamAccountName $sam -AccountPassword (ConvertTo-SecureString $pw -AsPlainText -Force) -Enabled $true
           Add-Type -AssemblyName System.DirectoryServices.AccountManagement
           $ctx = New-Object System.DirectoryServices.AccountManagement.PrincipalContext('Domain', $d)
           1..6 | ForEach-Object { [void]$ctx.ValidateCredentials($sam, 'wrong-' + $_) } } }.GetNewClosure()) `
      -Revert ({ param($c) Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -Script { Unlock-ADAccount -Identity 'lab.fault.user1'; Remove-ADUser -Identity 'lab.fault.user1' -Confirm:$false } }.GetNewClosure())
    Add-LabFault -Id 'F07' -Target 'DC1' -Title 'A user must change the password at next logon (approximates an expired password)' -Risk 'low' `
      -Inject ({ param($c) Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -ArgumentList @($c.Secrets.faultUser) -Script {
           param($pw)
           $sam = 'lab.fault.user2'
           New-ADUser -Name $sam -SamAccountName $sam -AccountPassword (ConvertTo-SecureString $pw -AsPlainText -Force) -Enabled $true
           Set-ADUser -Identity $sam -Replace @{ pwdLastSet = 0 } } }.GetNewClosure()) `
      -Revert ({ param($c) Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -Script { Remove-ADUser -Identity 'lab.fault.user2' -Confirm:$false } }.GetNewClosure())
    Add-LabFault -Id 'F08' -Target 'DC1' -Title 'Computer account W11-01 disabled (secure channel broken)' -Risk 'medium' `
      -Inject ({ param($c) Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -Script { Disable-ADAccount -Identity 'W11-01$' } }.GetNewClosure()) `
      -Revert ({ param($c) Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -Script { Enable-ADAccount -Identity 'W11-01$' } }.GetNewClosure())
    Add-LabFault -Id 'F12' -Target 'DC1' -Title 'GPO-Finance-Strict unlinked from its OU' -Risk 'medium' `
      -Inject ({ param($c) Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -ArgumentList @((ConvertTo-LabDn 'Workstations/Finance' $fqdn)) -Script { param($dn) Set-GPLink -Name 'GPO-Finance-Strict' -Target $dn -LinkEnabled No | Out-Null } }.GetNewClosure()) `
      -Revert ({ param($c) Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -ArgumentList @((ConvertTo-LabDn 'Workstations/Finance' $fqdn)) -Script { param($dn) Set-GPLink -Name 'GPO-Finance-Strict' -Target $dn -LinkEnabled Yes | Out-Null } }.GetNewClosure())
  }
  if ($has.ContainsKey('W11-01')) {
    Add-LabFault -Id 'F02' -Target 'W11-01' -Title 'Client points to a wrong DNS server' -Risk 'low' `
      -Inject ({ param($c) Invoke-LabVm -VmName 'W11-01' -Credential $c.DomainCred -Script { Set-DnsClientServerAddress -InterfaceAlias 'Ethernet' -ServerAddresses '10.20.0.250' } }.GetNewClosure()) `
      -Revert ({ param($c) Invoke-LabVm -VmName 'W11-01' -Credential $c.DomainCred -Script { Set-DnsClientServerAddress -InterfaceAlias 'Ethernet' -ResetServerAddresses } }.GetNewClosure())
    Add-LabFault -Id 'F03' -Target 'W11-01' -Title 'Client network adapter disconnected (cable cut)' -Risk 'low' `
      -Inject ({ param($c) Disconnect-VMNetworkAdapter -VMName 'W11-01' }.GetNewClosure()) `
      -Revert ({ param($c) Connect-VMNetworkAdapter -VMName 'W11-01' -SwitchName $Config.Network.Switch }.GetNewClosure())
    Add-LabFault -Id 'F05' -Target 'W11-01' -Title 'Client clock skewed by +10 minutes (Kerberos should fail)' -Risk 'medium' `
      -Inject ({ param($c) Invoke-LabVm -VmName 'W11-01' -Credential $c.DomainCred -Script { Stop-Service W32Time -Force; Set-Date -Adjust ([TimeSpan]::FromMinutes(10)) } }.GetNewClosure()) `
      -Revert ({ param($c) Invoke-LabVm -VmName 'W11-01' -Credential $c.DomainCred -Script { Start-Service W32Time; w32tm /resync /force | Out-Null } }.GetNewClosure())
    Add-LabFault -Id 'F09' -Target 'W11-01' -Title 'Print Spooler stopped on the client' -Risk 'low' `
      -Inject ({ param($c) Invoke-LabVm -VmName 'W11-01' -Credential $c.DomainCred -Script { Stop-Service -Name Spooler -Force } }.GetNewClosure()) `
      -Revert ({ param($c) Invoke-LabVm -VmName 'W11-01' -Credential $c.DomainCred -Script { Start-Service -Name Spooler } }.GetNewClosure())
    Add-LabFault -Id 'F11' -Target 'W11-01' -Title 'Client system disk filled (leaves about 1 GB free)' -Risk 'medium' `
      -Inject ({ param($c) Invoke-LabVm -VmName 'W11-01' -Credential $c.DomainCred -Script {
           $free = (Get-PSDrive -Name C).Free; $fill = [int64]($free - 1GB)
           if ($fill -gt 0) { fsutil file createnew C:\velolab-fill.bin $fill | Out-Null } } }.GetNewClosure()) `
      -Revert ({ param($c) Invoke-LabVm -VmName 'W11-01' -Credential $c.DomainCred -Script { Remove-Item -LiteralPath C:\velolab-fill.bin -Force -ErrorAction SilentlyContinue } }.GetNewClosure())
  }
  if ($has.ContainsKey('SRV-INFRA')) {
    Add-LabFault -Id 'F04' -Target 'SRV-INFRA' -Title 'DHCP service stopped (new lease fails, client falls back to APIPA)' -Risk 'medium' `
      -Inject ({ param($c) Invoke-LabVm -VmName 'SRV-INFRA' -Credential $c.DomainCred -Script { Stop-Service -Name DHCPServer -Force } }.GetNewClosure()) `
      -Revert ({ param($c) Invoke-LabVm -VmName 'SRV-INFRA' -Credential $c.DomainCred -Script { Start-Service -Name DHCPServer } }.GetNewClosure())
    Add-LabFault -Id 'F10' -Target 'SRV-INFRA' -Title 'Stuck print job in the shared queue' -Risk 'low' `
      -Inject ({ param($c) Invoke-LabVm -VmName 'SRV-INFRA' -Credential $c.DomainCred -Script { Set-Printer -Name 'LAB-PRINT01' -PortName 'IP_10.20.0.250'; Add-Content -Path C:\velolab-test.txt -Value 'x'; Start-Process -FilePath print.exe -ArgumentList '/D:\\localhost\LABPRINT01 C:\velolab-test.txt' } }.GetNewClosure()) `
      -Revert ({ param($c) Invoke-LabVm -VmName 'SRV-INFRA' -Credential $c.DomainCred -Script { Get-PrintJob -PrinterName 'LAB-PRINT01' | Remove-PrintJob } }.GetNewClosure())
  }
  if ($has.ContainsKey('W11-02')) {
    Add-LabFault -Id 'F14' -Target 'W11-02' -Title 'Windows Update service stopped and disabled on a client' -Risk 'low' `
      -Inject ({ param($c) Invoke-LabVm -VmName 'W11-02' -Credential $c.DomainCred -Script { Stop-Service -Name wuauserv -Force; Set-Service -Name wuauserv -StartupType Disabled } }.GetNewClosure()) `
      -Revert ({ param($c) Invoke-LabVm -VmName 'W11-02' -Credential $c.DomainCred -Script { Set-Service -Name wuauserv -StartupType Manual; Start-Service -Name wuauserv } }.GetNewClosure())
  }
  if ($has.ContainsKey('DC2')) {
    Add-LabFault -Id 'F13' -Target 'DC2' -Title 'AD replication blocked between DC1 and DC2 (outbound firewall rule on DC2)' -Risk 'high' `
      -Inject ({ param($c) Invoke-LabVm -VmName 'DC2' -Credential $c.DomainCred -Script { New-NetFirewallRule -DisplayName 'VELOLAB-BLOCK-DC1' -Direction Outbound -RemoteAddress 10.20.0.10 -Action Block | Out-Null } }.GetNewClosure()) `
      -Revert ({ param($c) Invoke-LabVm -VmName 'DC2' -Credential $c.DomainCred -Script { Remove-NetFirewallRule -DisplayName 'VELOLAB-BLOCK-DC1' } }.GetNewClosure())
  }

  # Evidence: READ-ONLY commands (fixed script blocks, no string evaluation); output goes to VELOLAB_EVIDENCE_DIR on the host.
  foreach ($e in @(
      @{ Id = 'E-dcdiag';  Vm = 'DC1'; Script = { dcdiag /q | Out-String } },
      @{ Id = 'E-repadmin'; Vm = 'DC1'; Script = { repadmin /replsummary | Out-String } },
      @{ Id = 'E-adusers'; Vm = 'DC1'; Script = { (Get-ADUser -Filter *).Count } },
      @{ Id = 'E-gpresult-W11-01'; Vm = 'W11-01'; Script = { gpresult /scope computer /r | Out-String } },
      @{ Id = 'E-gpresult-W11-02'; Vm = 'W11-02'; Script = { gpresult /scope computer /r | Out-String } },
      @{ Id = 'E-gpresult-W11-03'; Vm = 'W11-03'; Script = { gpresult /scope computer /r | Out-String } },
      @{ Id = 'E-tpm-W11-01'; Vm = 'W11-01'; Script = { Get-Tpm | Format-List * | Out-String } },
      @{ Id = 'E-dhcp'; Vm = 'SRV-INFRA'; Script = { Get-DhcpServerv4Lease -ScopeId 10.20.0.0 | Format-Table -AutoSize | Out-String } } )) {
    if (-not $has.ContainsKey($e.Vm)) { continue }
    $ev = $e
    New-LabStep -Id $ev.Id -Phase evidence -Target $ev.Vm -Risk read -Description ('Capture read-only output on {0}: {1}' -f $ev.Vm, $ev.Script.ToString().Trim()) -Evidence $ev.Script.ToString().Trim() `
      -Action ({ param($c)
        $text = Invoke-LabVm -VmName $ev.Vm -Credential $c.DomainCred -Script $ev.Script
        [System.IO.File]::WriteAllText((Join-Path $c.EvidenceDir ($ev.Id + '.txt')), [string]$text)
      }.GetNewClosure())
  }
}
