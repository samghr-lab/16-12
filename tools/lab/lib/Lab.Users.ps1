# Deterministic user/group generator (same Seed + Count => identical output). Pure: touches nothing.
Set-StrictMode -Version 2.0

function New-LabUserList {
  param($Config, [int]$Count = 300, [int]$Seed = 1)
  if ($Count -lt 50) { throw 'UserCount must be at least 50 (the special account states need enough regular users)' }
  $rng = New-Object System.Random($Seed)
  $first = 'Mohamed','Ahmed','Sami','Ines','Amel','Youssef','Nour','Karim','Leila','Hichem','Rania','Marie','Pierre','Sofia','Omar','Salma','Walid','Hedi','Mariem','Anis','Sarra','Fares','Ons','Bilel','Dorra','Aymen','Emna','Slim','Yasmine','Nabil','Jihen','Rami','Lina','Tarek','Hana','Louis','Claire','Adam','Maya','Zied'
  $last  = 'Gharbi','Ben Salah','Trabelsi','Mansour','Jlassi','Ben Ali','Haddad','Bouazizi','Chaabane','Dridi','Khelifi','Mejri','Sassi','Ayari','Brahmi','Cherif','Dhaouadi','Ferchichi','Guesmi','Hamdi','Jebali','Karray','Laabidi','Mabrouk','Nasri','Ouni','Rezgui','Souissi','Tlili','Zouari','Martin','Bernard','Dubois','Moreau','Laurent','Garcia','Roux','Fontaine','Girard','Lambert'
  $titles = @{ Finance='Accountant'; Sales='Sales Representative'; HR='HR Officer'; IT='IT Technician'; Operations='Operator'; Support='Support Agent'; Management='Manager' }
  $total = 0; foreach ($d in $Config.Departments) { $total += $d.Weight }
  $users = New-Object System.Collections.ArrayList; $used = @{}

  # service and admin accounts first (fixed, not random)
  $fixed = @(
    @{ sam='svc.backup';  dept='ServiceAccounts'; ou='ServiceAccounts'; flags=@('service') },
    @{ sam='svc.print';   dept='ServiceAccounts'; ou='ServiceAccounts'; flags=@('service') },
    @{ sam='svc.monitor'; dept='ServiceAccounts'; ou='ServiceAccounts'; flags=@('service') },
    @{ sam='adm.helpdesk'; dept='Admins'; ou='Admins'; flags=@('admin','helpdesk') },
    @{ sam='adm.domain';   dept='Admins'; ou='Admins'; flags=@('admin','privileged') } )
  foreach ($f in $fixed) {
    $used[$f.sam] = $true
    [void]$users.Add([ordered]@{ sam=$f.sam; given=$f.sam; surname='Lab'; upn=($f.sam + '@' + $Config.Domain.Fqdn); dept=$f.dept; ou=$f.ou; title='Lab account'; groups=@(); flags=@($f.flags) })
  }

  $regular = $Count - $users.Count
  $made = 0
  foreach ($d in $Config.Departments) {
    $n = [int][math]::Round($regular * $d.Weight / $total)
    if ($d.Name -eq $Config.Departments[$Config.Departments.Count - 1].Name) { $n = $regular - $made }
    for ($i = 0; $i -lt $n; $i++) {
      $g = $first[$rng.Next($first.Count)]; $s = $last[$rng.Next($last.Count)]
      $base = (($g + '.' + $s).ToLower() -replace '[^a-z\.]', ''); if ($base.Length -gt 17) { $base = $base.Substring(0, 17) }
      $sam = $base; $k = 1; while ($used.ContainsKey($sam)) { $k++; $sam = $base + $k }
      $used[$sam] = $true
      $grp = @('G-' + $d.Name); if ($rng.Next(100) -lt 40) { $grp += 'G-VPN-Users' }
      [void]$users.Add([ordered]@{ sam=$sam; given=$g; surname=$s; upn=($sam + '@' + $Config.Domain.Fqdn); dept=$d.Name; ou=('Users/' + $d.Name); title=$titles[$d.Name]; groups=$grp; flags=@() })
    }
    $made += $n
  }

  # special states (deterministic selection without replacement among REGULAR users)
  $idx = @(); for ($i = 0; $i -lt $users.Count; $i++) { if ($users[$i].flags.Count -eq 0) { $idx += $i } }
  for ($i = $idx.Count - 1; $i -gt 0; $i--) { $j = $rng.Next($i + 1); $t = $idx[$i]; $idx[$i] = $idx[$j]; $idx[$j] = $t }
  $plan = @( @('locked', [math]::Max(3, [int]($Count * 0.02))), @('pwd-must-change', [math]::Max(3, [int]($Count * 0.02))),
             @('disabled', [math]::Max(5, [int]($Count * 0.03))), @('never-logged-on', [math]::Max(5, [int]($Count * 0.04))),
             @('server-admin', [math]::Max(2, [int]($Count * 0.01))) )
  $p = 0
  foreach ($e in $plan) {
    for ($c = 0; $c -lt $e[1]; $c++) {
      if ($p -ge $idx.Count) { throw 'not enough regular users for the special states' }
      $u = $users[$idx[$p]]; $p++
      $u.flags = @($u.flags) + $e[0]
      if ($e[0] -eq 'server-admin') { $u.groups = @($u.groups) + 'G-Server-Admins' }
    }
  }
  return ,$users.ToArray()
}
