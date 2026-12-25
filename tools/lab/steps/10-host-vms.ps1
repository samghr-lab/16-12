# Phase host + vm. Every mutating command sits inside an -Action/-Revert block. [UNRUN on Windows]
Set-StrictMode -Version 2.0
function Add-LabHostAndVmSteps($Config, $Vms) {
  $net = $Config.Network; $fqdn = $Config.Domain.Fqdn
  New-LabStep -Id 'H01-switch-nat' -Phase host -Target 'host' -Risk medium -Needs @('Hyper-V role') `
    -Description 'Create the internal Hyper-V switch and the NAT for the lab subnet' -Evidence 'Get-VMSwitch; Get-NetNat' `
    -Action ({ param($c)
      New-VMSwitch -Name $net.Switch -SwitchType Internal | Out-Null
      New-NetIPAddress -InterfaceAlias ('vEthernet (' + $net.Switch + ')') -IPAddress $net.Gateway -PrefixLength $net.Prefix | Out-Null
      New-NetNat -Name $net.NatName -InternalIPInterfaceAddressPrefix ($net.Subnet + '.0/' + $net.Prefix) | Out-Null
    }.GetNewClosure()) `
    -Revert ({ param($c) Remove-NetNat -Name $net.NatName -Confirm:$false; Remove-VMSwitch -Name $net.Switch -Force }.GetNewClosure())

  foreach ($vm in $Vms) {
    $v = $vm
    New-LabStep -Id ('V-' + $v.Name + '-create') -Phase vm -Target $v.Name -Risk medium -Needs @('golden VHDX for ' + $v.Os) `
      -Description ('Create Gen2 VM {0} ({1}, {2}-{3} GB RAM, vTPM={4}) from a differencing disk' -f $v.Name, $v.Os, $v.RamStartGb, $v.RamMaxGb, $v.Tpm) `
      -Evidence 'Get-VM; Get-VMFirmware; Get-VMSecurity' `
      -Action ({ param($c)
        $golden = if ($v.Os -eq 'Win11') { $c.GoldenWin11 } else { $c.GoldenServer }
        $vhd = Join-Path $c.VmRoot ($v.Name + '.vhdx')
        New-VHD -Path $vhd -ParentPath $golden -Differencing | Out-Null
        New-VM -Name $v.Name -Generation 2 -MemoryStartupBytes ([int64]$v.RamStartGb * 1GB) -VHDPath $vhd -SwitchName $net.Switch | Out-Null
        Set-VMMemory -VMName $v.Name -DynamicMemoryEnabled $true -MinimumBytes 1GB -MaximumBytes ([int64]$v.RamMaxGb * 1GB)
        Set-VMProcessor -VMName $v.Name -Count $v.Cpu
        Set-VMFirmware -VMName $v.Name -EnableSecureBoot On
        if ($v.Tpm) { Set-VMKeyProtector -VMName $v.Name -NewLocalKeyProtector; Enable-VMTPM -VMName $v.Name }
        Start-VM -Name $v.Name
      }.GetNewClosure()) `
      -Revert ({ param($c)
        Stop-VM -Name $v.Name -TurnOff -Force -ErrorAction SilentlyContinue
        Remove-VM -Name $v.Name -Force
        Remove-Item -LiteralPath (Join-Path $c.VmRoot ($v.Name + '.vhdx')) -Force
      }.GetNewClosure())

    New-LabStep -Id ('V-' + $v.Name + '-guest') -Phase vm -Target $v.Name -Risk medium -Needs @('V-' + $v.Name + '-create') `
      -Description ('Inside {0}: rename the computer, set the static address (servers) and restart' -f $v.Name) -Evidence 'hostname; ipconfig /all' `
      -Action ({ param($c)
        Wait-LabVm -VmName $v.Name -Credential $c.LocalCred
        Invoke-LabVm -VmName $v.Name -Credential $c.LocalCred -ArgumentList @($v.Name, $v.Ip, $net.Gateway, $net.Prefix, ($Vms | Where-Object { $_.Role -like 'dc-*' } | ForEach-Object { $_.Ip })) -Script {
          param($name, $ip, $gw, $prefix, $dns)
          if ($ip -ne 'dhcp') {
            New-NetIPAddress -InterfaceAlias 'Ethernet' -IPAddress $ip -PrefixLength $prefix -DefaultGateway $gw | Out-Null
            Set-DnsClientServerAddress -InterfaceAlias 'Ethernet' -ServerAddresses $dns
          }
          Rename-Computer -NewName $name -Force -Restart
        }
        Start-Sleep -Seconds 20
        Wait-LabVm -VmName $v.Name -Credential $c.LocalCred
      }.GetNewClosure())
  }
}
