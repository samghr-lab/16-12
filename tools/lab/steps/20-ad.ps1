# Phase ad: forest, replica DC, password policy, OUs, groups, users and special account states. [UNRUN on Windows]
Set-StrictMode -Version 2.0
function Add-LabAdSteps($Config, $Vms, $Users) {
  $fqdn = $Config.Domain.Fqdn; $nb = $Config.Domain.NetBios
  $dc2 = @($Vms | Where-Object { $_.Name -eq 'DC2' }).Count -gt 0
  $ous = New-Object System.Collections.ArrayList
  foreach ($o in $Config.OuTree) { [void]$ous.Add($o) }
  foreach ($d in $Config.Departments) { [void]$ous.Add('Users/' + $d.Name) }
  $groups = @($Config.Departments | ForEach-Object { 'G-' + $_.Name }) + @('G-VPN-Users','G-Server-Admins','G-Helpdesk','G-Restricted-Devices')

  New-LabStep -Id 'A01-forest' -Phase ad -Target 'DC1' -Risk high -Needs @('V-DC1-guest') `
    -Description ('Promote DC1 to the first domain controller of the new forest {0}' -f $fqdn) -Evidence 'dcdiag /q; Get-ADForest; Get-ADDomain' `
    -Action ({ param($c)
      Invoke-LabVm -VmName 'DC1' -Credential $c.LocalCred -ArgumentList @($fqdn, $nb, $c.Secrets.dsrm) -Script {
        param($d, $n, $pw)
        Install-WindowsFeature AD-Domain-Services, DNS, GPMC -IncludeManagementTools | Out-Null
        Install-ADDSForest -DomainName $d -DomainNetbiosName $n -InstallDns -Force -SafeModeAdministratorPassword (ConvertTo-SecureString $pw -AsPlainText -Force)
      }
      Start-Sleep -Seconds 60
      Wait-LabVm -VmName 'DC1' -Credential $c.DomainCred -TimeoutSec 1200
    }.GetNewClosure())

  if ($dc2) {
    New-LabStep -Id 'A02-replica-dc' -Phase ad -Target 'DC2' -Risk high -Needs @('A01-forest','V-DC2-guest') `
      -Description 'Promote DC2 as a replica domain controller (second DC, AD-integrated DNS)' -Evidence 'repadmin /replsummary; dcdiag /q' `
      -Action ({ param($c)
        Invoke-LabVm -VmName 'DC2' -Credential $c.LocalCred -ArgumentList @($fqdn, $nb, $c.Secrets.dsrm, $c.Secrets.localAdmin) -Script {
          param($d, $n, $dsrm, $adminPw)
          $cred = New-Object System.Management.Automation.PSCredential(($n + '\Administrator'), (ConvertTo-SecureString $adminPw -AsPlainText -Force))
          Install-WindowsFeature AD-Domain-Services, DNS, GPMC -IncludeManagementTools | Out-Null
          Install-ADDSDomainController -DomainName $d -Credential $cred -InstallDns -Force -SafeModeAdministratorPassword (ConvertTo-SecureString $dsrm -AsPlainText -Force)
        }
        Start-Sleep -Seconds 60
        Wait-LabVm -VmName 'DC2' -Credential $c.DomainCred -TimeoutSec 1200
      }.GetNewClosure())
  }

  New-LabStep -Id 'A03-policy-ous-groups' -Phase ad -Target 'DC1' -Risk medium -Needs @('A01-forest') `
    -Description 'Set the domain lockout/password policy, create the OU tree and the security groups' -Evidence 'Get-ADDefaultDomainPasswordPolicy; Get-ADOrganizationalUnit -Filter *' `
    -Action ({ param($c)
      Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -ArgumentList @($fqdn, @($ous), @($groups)) -Script {
        param($d, $ouList, $groupList)
        $root = (($d.Split('.') | ForEach-Object { 'DC=' + $_ }) -join ',')
        Set-ADDefaultDomainPasswordPolicy -Identity $d -LockoutThreshold 5 -LockoutDuration '00:30:00' -LockoutObservationWindow '00:30:00' -MaxPasswordAge '90.00:00:00' -MinPasswordLength 12
        foreach ($p in $ouList) {
          $parts = $p.Split('/'); $leaf = $parts[$parts.Count - 1]
          $parentParts = @(); if ($parts.Count -gt 1) { $parentParts = $parts[0..($parts.Count - 2)] }
          [array]::Reverse($parentParts)
          $path = ((($parentParts | ForEach-Object { 'OU=' + $_ }) + $root) -join ',')
          New-ADOrganizationalUnit -Name $leaf -Path $path -ProtectedFromAccidentalDeletion $false
        }
        foreach ($g in $groupList) { New-ADGroup -Name $g -GroupScope Global -Path ('OU=Groups,' + $root) }
      }
    }.GetNewClosure())

  New-LabStep -Id 'A04-users' -Phase ad -Target 'DC1' -Risk medium -Needs @('A03-policy-ous-groups') `
    -Description ('Create {0} generated users (random passwords from the secrets store) and their group memberships' -f $Users.Count) -Evidence 'Get-ADUser -Filter * | Measure-Object' `
    -Action ({ param($c)
      $userJson = ($c.Users | ConvertTo-Json -Depth 5 -Compress)
      $pwJson = ($c.UserSecrets | ConvertTo-Json -Compress)
      Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -ArgumentList @($fqdn, $userJson, $pwJson) -Script {
        param($d, $uj, $pj)
        $root = (($d.Split('.') | ForEach-Object { 'DC=' + $_ }) -join ',')
        $pw = $pj | ConvertFrom-Json
        foreach ($u in ($uj | ConvertFrom-Json)) {
          $path = 'OU=' + (($u.ou.Split('/'))[-1]) + ',' + $(if ($u.ou -like 'Users/*') { 'OU=Users,' } else { '' }) + $root
          New-ADUser -Name $u.sam -SamAccountName $u.sam -UserPrincipalName $u.upn -GivenName $u.given -Surname $u.surname -Title $u.title -Department $u.dept `
            -Path $path -AccountPassword (ConvertTo-SecureString $pw.($u.sam) -AsPlainText -Force) -Enabled $true
          foreach ($g in @($u.groups)) { Add-ADGroupMember -Identity $g -Members $u.sam }
          if (@($u.flags) -contains 'privileged') { Add-ADGroupMember -Identity 'Domain Admins' -Members $u.sam }
          if (@($u.flags) -contains 'helpdesk') { Add-ADGroupMember -Identity 'G-Helpdesk' -Members $u.sam }
        }
      }
    }.GetNewClosure())

  New-LabStep -Id 'A05-special-states' -Phase ad -Target 'DC1' -Risk medium -Needs @('A04-users') `
    -Description 'Put selected users into locked / must-change-password / disabled states (never-logged-on needs no action)' `
    -Evidence 'Search-ADAccount -LockedOut; Search-ADAccount -AccountDisabled' `
    -Action ({ param($c)
      $flagged = @($c.Users | Where-Object { $_.flags.Count -gt 0 } | ForEach-Object { @{ sam = $_.sam; flags = @($_.flags) } })
      Invoke-LabVm -VmName 'DC1' -Credential $c.DomainCred -ArgumentList @($fqdn, ($flagged | ConvertTo-Json -Depth 4 -Compress)) -Script {
        param($d, $fj)
        Add-Type -AssemblyName System.DirectoryServices.AccountManagement
        $ctx = New-Object System.DirectoryServices.AccountManagement.PrincipalContext('Domain', $d)
        foreach ($u in ($fj | ConvertFrom-Json)) {
          $f = @($u.flags)
          if ($f -contains 'disabled') { Disable-ADAccount -Identity $u.sam }
          if ($f -contains 'pwd-must-change') { Set-ADUser -Identity $u.sam -Replace @{ pwdLastSet = 0 } }   # APPROXIMATION: "must change", not true expiry
          if ($f -contains 'locked') { 1..6 | ForEach-Object { [void]$ctx.ValidateCredentials($u.sam, 'wrong-password-' + $_) } }
        }
      }
    }.GetNewClosure())
}
