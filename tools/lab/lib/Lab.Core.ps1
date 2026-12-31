# VeloLab core. Compatible with Windows PowerShell 5.1 and PowerShell 7 (no ternary, no ??, no &&).
# SAFETY MODEL: steps are REGISTERED with New-LabStep (metadata + scriptblocks). Nothing is executed unless
# Invoke-LabApply runs after every guard passed. Mutating commands may appear ONLY inside -Action/-Revert blocks
# (checked statically by Test-LabStaticSafety.ps1).
Set-StrictMode -Version 2.0
$script:LabSteps = New-Object System.Collections.ArrayList

function New-LabStep {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$Id,
    [Parameter(Mandatory)][ValidateSet('host','vm','ad','gpo','infra','join','fault','evidence')][string]$Phase,
    [Parameter(Mandatory)][string]$Target,
    [Parameter(Mandatory)][string]$Description,
    [ValidateSet('read','low','medium','high')][string]$Risk = 'low',
    [Parameter(Mandatory)][scriptblock]$Action,
    [scriptblock]$Revert = $null,
    [string]$Evidence = '',
    [string[]]$Needs = @()
  )
  # Registration only. This function never runs $Action or $Revert.
  [void]$script:LabSteps.Add([pscustomobject]@{
    Id = $Id; Phase = $Phase; Target = $Target; Description = $Description; Risk = $Risk
    Action = $Action; Revert = $Revert; Evidence = $Evidence; Needs = $Needs })
}

function Get-LabSteps { return ,$script:LabSteps.ToArray() }
function Clear-LabSteps { $script:LabSteps.Clear() }

function Get-LabSha256Text([string]$Text) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Text)) } finally { $sha.Dispose() }
  return (($bytes | ForEach-Object { $_.ToString('x2') }) -join '')
}

# Random lab password (used at APPLY time only; never stored in the repo, never in the plan).
function New-LabPassword([int]$Length = 20) {
  if ($Length -lt 12) { throw 'password length must be at least 12' }
  $classes = @('ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!@#%+=')
  $all = ($classes -join '').ToCharArray()
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $buf = New-Object byte[] 4
    $pick = { param($set) $rng.GetBytes($buf); return $set[[int]([BitConverter]::ToUInt32($buf, 0) % $set.Length)] }
    $chars = New-Object System.Collections.ArrayList
    foreach ($cl in $classes) { [void]$chars.Add((& $pick $cl.ToCharArray())) }          # one of each class
    while ($chars.Count -lt $Length) { [void]$chars.Add((& $pick $all)) }
    for ($i = $chars.Count - 1; $i -gt 0; $i--) {                                         # Fisher-Yates with the same RNG
      $rng.GetBytes($buf); $j = [int]([BitConverter]::ToUInt32($buf, 0) % ($i + 1))
      $t = $chars[$i]; $chars[$i] = $chars[$j]; $chars[$j] = $t }
    return (-join $chars)
  } finally { $rng.Dispose() }
}

function Get-LabProfileVms($Config, [string]$Profile) {
  if (-not $Config.Profiles.ContainsKey($Profile)) { throw ("Unknown profile '{0}'. Known: {1}" -f $Profile, (($Config.Profiles.Keys | Sort-Object) -join ', ')) }
  $names = $Config.Profiles[$Profile].Vms
  return @($Config.Vms | Where-Object { $names -contains $_.Name })
}

# Does the planned lab fit the host? Pure arithmetic on estimates. HostSpec = $null means UNKNOWN (never "fits").
function Get-LabFit($Config, $Vms, $HostSpec) {
  $startRam = 0; $maxRam = 0; $disk = 0
  foreach ($v in $Vms) { $startRam += $v.RamStartGb; $maxRam += $v.RamMaxGb; $disk += $v.DiskGb }
  $needRam  = $startRam + $Config.HostReserveRamGb
  $worstRam = $maxRam + $Config.HostReserveRamGb
  $needDisk = [math]::Ceiling($disk * $Config.DiskFactor + $Config.GoldenImagesGb)
  $res = [ordered]@{ estimate = $true; needRamGbMin = $needRam; needRamGbWorstCase = $worstRam; needDiskGb = $needDisk; fits = $null; reasons = @() }
  if ($null -eq $HostSpec) { $res.reasons = @('host spec not given: fit is UNKNOWN'); return $res }
  $reasons = New-Object System.Collections.ArrayList
  if ([double]$HostSpec.ram_gb  -lt $needRam)  { [void]$reasons.Add(("RAM {0} GB < minimum {1} GB" -f $HostSpec.ram_gb, $needRam)) }
  if ([double]$HostSpec.disk_gb -lt $needDisk) { [void]$reasons.Add(("free disk {0} GB < {1} GB" -f $HostSpec.disk_gb, $needDisk)) }
  if ([double]$HostSpec.cores   -lt 4)         { [void]$reasons.Add(("{0} cores < 4" -f $HostSpec.cores)) }
  $res.fits = ($reasons.Count -eq 0)
  if ($res.fits -and [double]$HostSpec.ram_gb -lt $worstRam) { [void]$reasons.Add('dynamic memory could exceed host RAM in the worst case (warning)') }
  $res.reasons = @($reasons)
  return $res
}

function ConvertTo-LabPlan($Config, [string]$Profile, [int]$UserCount, [int]$Seed, $HostSpec, $Steps, $Users) {
  $vms = Get-LabProfileVms $Config $Profile
  $stepMeta = @($Steps | ForEach-Object {
    [ordered]@{
      id = $_.Id; phase = $_.Phase; target = $_.Target; description = $_.Description; risk = $_.Risk
      hasRevert = ($null -ne $_.Revert); evidence = $_.Evidence; needs = @($_.Needs)
      actionSha256 = (Get-LabSha256Text $_.Action.ToString()) } })
  $byPhase = [ordered]@{}
  foreach ($s in $Steps) { if ($byPhase.Contains($s.Phase)) { $byPhase[$s.Phase] = $byPhase[$s.Phase] + 1 } else { $byPhase[$s.Phase] = 1 } }
  $special = [ordered]@{}
  foreach ($u in $Users) { foreach ($f in $u.flags) { if ($special.Contains($f)) { $special[$f] = $special[$f] + 1 } else { $special[$f] = 1 } } }
  return [ordered]@{
    schema = 'velolab-plan/1'; mode = 'plan'; executed = $false
    tier = 'T0 plan only: nothing here ran on Windows, Hyper-V or Active Directory'
    profile = $Profile; seed = $Seed; domain = $Config.Domain.Fqdn
    host = [ordered]@{ spec = $HostSpec; fit = (Get-LabFit $Config $vms $HostSpec) }
    vms = @($vms | ForEach-Object { [ordered]@{ name = $_.Name; role = $_.Role; os = $_.Os; ram = ('{0}-{1} GB' -f $_.RamStartGb, $_.RamMaxGb); vtpm = $_.Tpm; domainJoined = $_.Domain; ou = $_.Ou } })
    counts = [ordered]@{ steps = $Steps.Count; byPhase = $byPhase; users = $Users.Count; userFlags = $special; gpos = @($Config.Gpos).Count; faults = @($Config.Faults).Count }
    gpoExpectations = @($Config.GpoExpectations | Where-Object { $names = @($vms | ForEach-Object { $_.Name }); $names -contains $_.Computer })   # only computers that exist in this profile
    faults = @($Config.Faults)
    steps = $stepMeta
    needsFromOwner = @(
      'a Hyper-V host (Windows Server or Windows 11 Pro/Enterprise) with the Hyper-V role; its RAM/disk/cores/Windows version',
      'two sysprepped golden VHDX files (Windows Server 2025 and Windows 11) and their licences/evaluation terms',
      'an elevated PowerShell session on the host; VELOLAB_APPLY=1; the host name passed as -ConfirmHost',
      'a secrets directory OUTSIDE the repository (VELOLAB_SECRETS_DIR) and an evidence directory (VELOLAB_EVIDENCE_DIR)')
    warnings = @('passwords are generated at apply time and never appear in this plan',
                 'registry paths in GPO settings are unverified: confirm each with gpresult and the real effect',
                 'sizes are estimates, not measurements')
  }
}

# ---- APPLY side (the ONLY place that runs step blocks) -------------------------------------------------------
function Test-LabApplyGuards([string]$ConfirmHost, $Fit) {
  $problems = New-Object System.Collections.ArrayList
  if ($env:VELOLAB_APPLY -ne '1') { [void]$problems.Add('VELOLAB_APPLY is not 1') }
  if ([string]::IsNullOrEmpty($ConfirmHost) -or $ConfirmHost -ne [System.Environment]::MachineName) { [void]$problems.Add('-ConfirmHost must equal this machine name') }
  if ($env:OS -ne 'Windows_NT') { [void]$problems.Add('not a Windows host') }
  elseif (-not (Get-Command Get-VM -ErrorAction SilentlyContinue)) { [void]$problems.Add('Hyper-V PowerShell module not available') }
  if ($null -eq $Fit -or $Fit.fits -ne $true) { [void]$problems.Add('the plan is not known to fit the host (give -HostSpecJson)') }
  foreach ($e in 'VELOLAB_SECRETS_DIR','VELOLAB_EVIDENCE_DIR','VELOLAB_GOLDEN_SERVER','VELOLAB_GOLDEN_WIN11') { if (-not (Get-Item "env:$e" -ErrorAction SilentlyContinue)) { [void]$problems.Add("environment variable $e is not set") } }
  return @($problems)
}

# Run a script inside a VM through PowerShell Direct. Called ONLY from inside -Action/-Revert blocks.
function Invoke-LabVm {
  param([Parameter(Mandatory)][string]$VmName, [Parameter(Mandatory)][scriptblock]$Script, [pscredential]$Credential, [object[]]$ArgumentList = @())
  Invoke-Command -VMName $VmName -Credential $Credential -ScriptBlock $Script -ArgumentList $ArgumentList -ErrorAction Stop
}

function Invoke-LabApply($Steps, [string[]]$Phases, $Context, [string]$LogPath) {
  foreach ($s in $Steps) {
    if ($Phases -notcontains $s.Phase) { continue }
    $t0 = Get-Date
    $entry = [ordered]@{ id = $s.Id; phase = $s.Phase; start = $t0.ToString('o'); result = 'ok'; error = $null }
    try { & $s.Action $Context | Out-Null } catch { $entry.result = 'FAILED'; $entry.error = $_.Exception.Message }
    $entry.end = (Get-Date).ToString('o')
    [System.IO.File]::AppendAllText($LogPath, (($entry | ConvertTo-Json -Compress) + [Environment]::NewLine))
    if ($entry.result -ne 'ok') { throw ("Step {0} failed: {1} (stopped; later steps NOT run)" -f $s.Id, $entry.error) }
  }
}

# 'Workstations/Finance' -> 'OU=Finance,OU=Workstations,DC=velo-lab,DC=test' ; '' or 'DOMAIN' -> domain DN. Pure function.
function ConvertTo-LabDn([string]$Path, [string]$Fqdn) {
  $dc = (($Fqdn.Split('.') | ForEach-Object { 'DC=' + $_ }) -join ',')
  if ([string]::IsNullOrEmpty($Path) -or $Path -eq 'DOMAIN') { return $dc }
  $parts = $Path.Split('/'); [array]::Reverse($parts)
  return ((($parts | ForEach-Object { 'OU=' + $_ }) -join ',') + ',' + $dc)
}

# Wait until PowerShell Direct answers. Called ONLY from inside -Action/-Revert blocks.
function Wait-LabVm {
  param([Parameter(Mandatory)][string]$VmName, [Parameter(Mandatory)][pscredential]$Credential, [int]$TimeoutSec = 600)
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    try { Invoke-Command -VMName $VmName -Credential $Credential -ScriptBlock { 1 } -ErrorAction Stop | Out-Null; return } catch { Start-Sleep -Seconds 10 }
  }
  throw "VM $VmName did not answer PowerShell Direct within $TimeoutSec s"
}

# Run ONE fault step (inject or revert). Used only by -Mode Fault after the same guards as Apply.
function Invoke-LabFault($Steps, [string]$FaultId, [string]$Which, $Context, [string]$LogPath) {
  $s = @($Steps | Where-Object { $_.Phase -eq 'fault' -and $_.Id -eq $FaultId })
  if ($s.Count -ne 1) { throw "unknown fault id '$FaultId' for this profile" }
  $block = $s[0].Action; if ($Which -eq 'Revert') { $block = $s[0].Revert }
  $entry = [ordered]@{ id = $FaultId; action = $Which; start = (Get-Date).ToString('o'); result = 'ok'; error = $null }
  try { & $block $Context | Out-Null } catch { $entry.result = 'FAILED'; $entry.error = $_.Exception.Message }
  $entry.end = (Get-Date).ToString('o')
  [System.IO.File]::AppendAllText($LogPath, (($entry | ConvertTo-Json -Compress) + [Environment]::NewLine))
  if ($entry.result -ne 'ok') { throw ("Fault {0} {1} failed: {2}" -f $FaultId, $Which, $entry.error) }
}
