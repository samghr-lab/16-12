<#
 VeloLab (T2) orchestrator.  DEFAULT MODE IS PLAN: it reads the configuration, builds the step list and writes plan.json
 and users.plan.json. It runs NOTHING else. Apply/Fault need the owner's host and every guard in Test-LabApplyGuards.
 [UNRUN on Windows: written and parsed, never executed against Hyper-V or Active Directory.]
#>
[CmdletBinding()]
param(
  [ValidateSet('Plan', 'Apply', 'Fault')][string]$Mode = 'Plan',
  [string]$Profile = 'host-32gb',
  [int]$UserCount = 300,
  [int]$Seed = 20261218,
  [string]$HostSpecJson = '',          # e.g. '{"ram_gb":32,"disk_gb":500,"cores":8}'
  [string]$OutDir = '',
  [string]$ConfirmHost = '',
  [string]$FaultId = '',
  [ValidateSet('Inject', 'Revert')][string]$FaultAction = 'Inject'
)
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $here 'lib/Lab.Core.ps1')
. (Join-Path $here 'lib/Lab.Users.ps1')
foreach ($f in (Get-ChildItem -Path (Join-Path $here 'steps') -Filter '*.ps1' | Sort-Object Name)) { . $f.FullName }

$config = Import-PowerShellDataFile -Path (Join-Path $here 'lab.config.psd1')
$hostSpec = $null
if ($HostSpecJson) {
  $hostSpec = $HostSpecJson | ConvertFrom-Json
  foreach ($k in 'ram_gb', 'disk_gb', 'cores') { if (-not ($hostSpec.PSObject.Properties.Name -contains $k)) { throw "HostSpecJson needs '$k'" } }
}
if (-not $OutDir) { $OutDir = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), ('velolab-' + $Mode.ToLower() + '-' + $Seed)) }

$vms = Get-LabProfileVms $config $Profile
$users = New-LabUserList -Config $config -Count $UserCount -Seed $Seed
Clear-LabSteps
Add-LabHostAndVmSteps $config $vms
Add-LabAdSteps $config $vms $users
Add-LabGpoInfraJoinSteps $config $vms
Add-LabFaultAndEvidenceSteps $config $vms
$steps = Get-LabSteps
$ids = @($steps | ForEach-Object { $_.Id }); if (@($ids | Sort-Object -Unique).Count -ne $ids.Count) { throw 'duplicate step ids' }
$plan = ConvertTo-LabPlan $config $Profile $UserCount $Seed $hostSpec $steps $users

if ($Mode -eq 'Plan') {
  $null = [System.IO.Directory]::CreateDirectory($OutDir)
  [System.IO.File]::WriteAllText((Join-Path $OutDir 'plan.json'), ($plan | ConvertTo-Json -Depth 10))
  [System.IO.File]::WriteAllText((Join-Path $OutDir 'users.plan.json'), ($users | ConvertTo-Json -Depth 6))
  Write-Host ("PLAN ONLY. Nothing was executed. steps={0} users={1} profile={2} fits={3}" -f $steps.Count, $users.Count, $Profile, $plan.host.fit.fits)
  Write-Host ("Written: {0}" -f $OutDir)
  return
}

# ---- Apply / Fault: every guard must pass; any problem stops BEFORE anything runs ----
$problems = Test-LabApplyGuards $ConfirmHost $plan.host.fit
$repoRoot = (Resolve-Path (Join-Path $here '../..')).Path
if ($env:VELOLAB_SECRETS_DIR -and ([System.IO.Path]::GetFullPath($env:VELOLAB_SECRETS_DIR)).StartsWith($repoRoot)) { $problems = @($problems) + 'VELOLAB_SECRETS_DIR must be OUTSIDE the repository' }
if (-not $env:VELOLAB_GOLDEN_ADMIN_PASSWORD) { $problems = @($problems) + 'VELOLAB_GOLDEN_ADMIN_PASSWORD is not set (local Administrator password inside the golden images)' }
if ($Mode -eq 'Fault' -and -not $FaultId) { $problems = @($problems) + '-FaultId is required in Fault mode' }
if (@($problems).Count -gt 0) { throw ("{0} REFUSED:`n - {1}" -f $Mode, (@($problems) -join "`n - ")) }

$null = [System.IO.Directory]::CreateDirectory($OutDir)
$secrets = [ordered]@{ localAdmin = $env:VELOLAB_GOLDEN_ADMIN_PASSWORD; dsrm = (New-LabPassword 20); faultUser = (New-LabPassword 20) }
$userSecrets = @{}; foreach ($u in $users) { $userSecrets[$u.sam] = (New-LabPassword 20) }
$secretFile = Join-Path $env:VELOLAB_SECRETS_DIR 'lab-secrets.json'
[System.IO.File]::WriteAllText($secretFile, (([ordered]@{ secrets = $secrets; users = $userSecrets }) | ConvertTo-Json -Depth 4))
$securePw = ConvertTo-SecureString $secrets.localAdmin -AsPlainText -Force
$ctx = @{
  Config = $config; Vms = $vms; Users = $users; Secrets = $secrets; UserSecrets = $userSecrets
  VmRoot = (Join-Path $env:VELOLAB_SECRETS_DIR '..\vms'); EvidenceDir = $env:VELOLAB_EVIDENCE_DIR
  GoldenServer = $env:VELOLAB_GOLDEN_SERVER; GoldenWin11 = $env:VELOLAB_GOLDEN_WIN11
  LocalCred = (New-Object System.Management.Automation.PSCredential('.\Administrator', $securePw))
  DomainCred = (New-Object System.Management.Automation.PSCredential(($config.Domain.NetBios + '\Administrator'), $securePw)) }
$log = Join-Path $OutDir 'apply-log.jsonl'
if ($Mode -eq 'Apply') { Invoke-LabApply $steps @('host', 'vm', 'ad', 'gpo', 'infra', 'join', 'evidence') $ctx $log }
else { Invoke-LabFault $steps $FaultId $FaultAction $ctx $log }
Write-Host ("{0} finished. Log: {1}" -f $Mode, $log)
