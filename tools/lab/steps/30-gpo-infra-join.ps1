# Phases gpo, infra, join. [UNRUN on Windows] GPO registry paths are UNVERIFIED: confirm each with gpresult AND the real effect.
Set-StrictMode -Version 2.0
function Add-LabGpoInfraJoinSteps($Config, $Vms) {
  $fqdn = $Config.Domain.Fqdn; $nb = $Config.Domain.NetBios; $net = $Config.Network
  $gpos = @($Config.Gpos)
  $restricted = @($Config.RestrictedComputers)

  foreach ($g in $gpos) {
    $gp = $g
    New-LabStep -Id ('G-' + $gp.Name) -Phase gpo -Target 'DC1' -Risk medium -Needs @('A03-policy-ous-groups') `
      -Description ('Create GPO {0}, set {1} registry value(s), link it to {2}{3}' -f $gp.Name, @($gp.Settings).Count, $gp.LinkTo, $(if ($gp.Enforced) { ' (ENFORCED)' } else { '' })) `
      -Evidence 'Get-GPO; Get-GPInheritance; gpresult /h on the target client' `
      -Action ({ param($c)
        $targetDn = ConvertTo-LabDn $gp.LinkTo $fqdn
        Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -ArgumentList @($gp.Name, $targetDn, [bool]$gp.Enforced, (@($gp.Settings) | ConvertTo-Json -Depth 4 -Compress), $(if ($gp.ContainsKey('SecurityFilterGroup')) { $gp.SecurityFilterGroup } else { '' })) -Script {
          param($name, $dn, $enforced, $settingsJson, $filterGroup)
          New-GPO -Name $name | Out-Null
          foreach ($s in ($settingsJson | ConvertFrom-Json)) { Set-GPRegistryValue -Name $name -Key $s.Key -ValueName $s.Name -Type $s.Type -Value $s.Value | Out-Null }
          $enf = 'No'; if ($enforced) { $enf = 'Yes' }
          New-GPLink -Name $name -Target $dn -Enforced $enf | Out-Null
          if ($filterGroup) {
            # Security filtering: keep READ for Authenticated Users (computer policy still needs it), APPLY only for the group.
            Set-GPPermission -Name $name -TargetName 'Authenticated Users' -TargetType Group -PermissionLevel GpoRead -Replace | Out-Null
            Set-GPPermission -Name $name -TargetName $filterGroup -TargetType Group -PermissionLevel GpoApply | Out-Null
          }
        }
      }.GetNewClosure())
  }

  New-LabStep -Id 'I01-dhcp' -Phase infra -Target 'SRV-INFRA' -Risk medium -Needs @('A01-forest', 'V-SRV-INFRA-guest') `
    -Description 'Install DHCP on SRV-INFRA, authorize it in AD, create the lab scope (100-200) with router/DNS/domain options' -Evidence 'Get-DhcpServerv4Scope; Get-DhcpServerv4Lease' `
    -Action ({ param($c)
      $dns = @($Vms | Where-Object { $_.Role -like 'dc-*' } | ForEach-Object { $_.Ip })
      Invoke-LabVm -VmName 'SRV-INFRA' -Credential $c.DomainCred -ArgumentList @($fqdn, $net.Subnet, $net.Gateway, $dns) -Script {
        param($d, $subnet, $gw, $dnsServers)
        Install-WindowsFeature DHCP -IncludeManagementTools | Out-Null
        Add-DhcpServerInDC -DnsName ($env:COMPUTERNAME + '.' + $d)
        Add-DhcpServerv4Scope -Name 'velolab' -StartRange ($subnet + '.100') -EndRange ($subnet + '.200') -SubnetMask '255.255.255.0' -State Active
        Set-DhcpServerv4OptionValue -ScopeId ($subnet + '.0') -Router $gw -DnsServer $dnsServers -DnsDomain $d
      }
    }.GetNewClosure())

  New-LabStep -Id 'I02-file-print' -Phase infra -Target 'SRV-INFRA' -Risk low -Needs @('A01-forest', 'V-SRV-INFRA-guest') `
    -Description 'Create a file share and a shared TCP/IP print queue (no physical printer: used for spooler and queue faults)' -Evidence 'Get-SmbShare; Get-Printer' `
    -Action ({ param($c)
      Invoke-LabVm -VmName 'SRV-INFRA' -Credential $c.DomainCred -ArgumentList @($nb, $net.Subnet) -Script {
        param($n, $subnet)
        $null = [System.IO.Directory]::CreateDirectory('C:\Shares\Shared')
        New-SmbShare -Name 'Shared' -Path 'C:\Shares\Shared' -FullAccess ($n + '\G-IT') | Out-Null
        Add-PrinterPort -Name ('IP_' + $subnet + '.250') -PrinterHostAddress ($subnet + '.250')
        Add-Printer -Name 'LAB-PRINT01' -DriverName 'Microsoft PS Class Driver' -PortName ('IP_' + $subnet + '.250') -Shared -ShareName 'LABPRINT01'
      }
    }.GetNewClosure())

  foreach ($vm in @($Vms | Where-Object { $_.Os -eq 'Win11' })) {
    $v = $vm
    if ($v.Domain) {
      New-LabStep -Id ('J-' + $v.Name + '-join') -Phase join -Target $v.Name -Risk medium -Needs @('V-' + $v.Name + '-guest', 'I01-dhcp', 'A03-policy-ous-groups') `
        -Description ('Join {0} to {1} in OU {2}' -f $v.Name, $fqdn, $v.Ou) -Evidence 'nltest /sc_query; whoami /fqdn; Get-Tpm' `
        -Action ({ param($c)
          $ouDn = ConvertTo-LabDn $v.Ou $fqdn
          Invoke-LabVm -VmName $v.Name -Credential $c.LocalCred -ArgumentList @($fqdn, $nb, $ouDn, $c.Secrets.localAdmin) -Script {
            param($d, $n, $ou, $pw)
            $cred = New-Object System.Management.Automation.PSCredential(($n + '\Administrator'), (ConvertTo-SecureString $pw -AsPlainText -Force))
            Add-Computer -DomainName $d -OUPath $ou -Credential $cred -Force -Restart
          }
          Start-Sleep -Seconds 30
          Wait-LabVm -VmName $v.Name -Credential $c.LocalCred
        }.GetNewClosure())
    } else {
      New-LabStep -Id ('J-' + $v.Name + '-workgroup-dns') -Phase join -Target $v.Name -Risk low -Needs @('V-' + $v.Name + '-guest') `
        -Description ('{0} stays in a WORKGROUP; it only gets the lab DNS server so it can resolve names' -f $v.Name) -Evidence 'ipconfig /all; (Get-CimInstance Win32_ComputerSystem).PartOfDomain' `
        -Action ({ param($c)
          Invoke-LabVm -VmName $v.Name -Credential $c.LocalCred -ArgumentList @(($Vms | Where-Object { $_.Name -eq 'DC1' }).Ip) -Script {
            param($dns)
            Set-DnsClientServerAddress -InterfaceAlias 'Ethernet' -ServerAddresses $dns
          }
        }.GetNewClosure())
    }
  }

  New-LabStep -Id 'J-restricted-group' -Phase join -Target 'DC1' -Risk low -Needs @('A03-policy-ous-groups') `
    -Description ('Add computer account(s) {0} to G-Restricted-Devices (the security-filter target of GPO-USB-Restricted)' -f ($restricted -join ', ')) -Evidence 'Get-ADGroupMember G-Restricted-Devices' `
    -Action ({ param($c)
      Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -ArgumentList @(,$restricted) -Script {
        param($names)
        foreach ($n in $names) { Add-ADGroupMember -Identity 'G-Restricted-Devices' -Members (Get-ADComputer -Identity $n) }
      }
    }.GetNewClosure())
}
