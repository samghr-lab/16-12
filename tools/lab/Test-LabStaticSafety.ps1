<# Static safety check for the lab scripts (T0): parses every .ps1 and verifies that
   (1) there are no parse errors;
   (2) mutating / external commands appear ONLY inside -Action/-Revert blocks of New-LabStep (or -Inject/-Revert of Add-LabFault) (or inside the two helper functions);
   (3) Invoke-LabVm / Wait-LabVm are called ONLY from such blocks.
   Exit code 0 = clean, 1 = violations (printed as JSON). This is a source scan: it catches mistakes, not deliberate obfuscation. #>
param([Parameter(Mandatory)][string]$Root)
$ErrorActionPreference = 'Stop'
$guarded = @(
  'New-VM','Set-VM','Set-VMFirmware','Set-VMProcessor','Set-VMMemory','Set-VMKeyProtector','Enable-VMTPM','Add-VMHardDiskDrive','Start-VM','Stop-VM','Remove-VM','Checkpoint-VM','Restore-VMCheckpoint',
  'New-VHD','New-VMSwitch','Remove-VMSwitch','Connect-VMNetworkAdapter','Disconnect-VMNetworkAdapter','New-NetNat','Remove-NetNat','New-NetIPAddress','Set-DnsClientServerAddress',
  'New-NetFirewallRule','Remove-NetFirewallRule','Set-NetFirewallRule','Install-WindowsFeature','Install-ADDSForest','Install-ADDSDomainController',
  'New-ADOrganizationalUnit','New-ADUser','New-ADGroup','Add-ADGroupMember','Set-ADUser','Set-ADAccountPassword','Disable-ADAccount','Enable-ADAccount','Unlock-ADAccount','Remove-ADUser','Set-ADDefaultDomainPasswordPolicy',
  'New-GPO','Set-GPRegistryValue','New-GPLink','Set-GPLink','Set-GPPermission','Set-GPInheritance','Add-DhcpServerInDC','Add-DhcpServerv4Scope','Set-DhcpServerv4OptionValue',
  'Add-DnsServerResourceRecordA','Add-DnsServerPrimaryZone','Stop-Service','Start-Service','Restart-Service','Set-Service','Restart-Computer','Rename-Computer','Add-Computer','Remove-Computer','Set-Date',
  'Add-Printer','Add-PrinterPort','Set-Printer','Remove-PrintJob','New-SmbShare','Add-Content','Set-Content','Out-File','Remove-Item','New-Item','Copy-Item','Move-Item','Set-ItemProperty','New-ItemProperty',
  'Start-Process','Invoke-Expression','iex','Invoke-WebRequest','Invoke-RestMethod','Invoke-Command','Copy-VMFile','Set-ExecutionPolicy','Set-Variable','New-PSSession',
  'Invoke-LabVm','Wait-LabVm')
$helperFunctions = @('Invoke-LabVm', 'Wait-LabVm')   # these two wrap Invoke-Command and are themselves only called from step blocks
$owners = @{ 'New-LabStep' = @('Action', 'Revert'); 'Add-LabFault' = @('Inject', 'Revert') }   # the only recognised owners of step blocks
$P = [System.Management.Automation.Language.Parser]
$violations = New-Object System.Collections.ArrayList
$files = @(Get-ChildItem -Path $Root -Recurse -Filter '*.ps1' | Where-Object { $_.Name -ne 'Test-LabStaticSafety.ps1' })
foreach ($f in $files) {
  $tokens = $null; $errs = $null
  $ast = $P::ParseFile($f.FullName, [ref]$tokens, [ref]$errs)
  foreach ($e in $errs) { [void]$violations.Add([ordered]@{ file = $f.Name; line = $e.Extent.StartLineNumber; problem = ('parse error: ' + $e.Message) }) }
  $cmds = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true)
  foreach ($c in $cmds) {
    $name = $c.GetCommandName(); if (-not $name) { continue }
    if ($guarded -notcontains $name) { continue }
    # inside one of the two helper functions? then only the helper's own body is exempt
    $fn = $c.Parent; while ($fn -and -not ($fn -is [System.Management.Automation.Language.FunctionDefinitionAst])) { $fn = $fn.Parent }
    if ($fn -and ($helperFunctions -contains $fn.Name) -and ($name -eq 'Invoke-Command' -or $helperFunctions -notcontains $name)) { continue }
    $ok = $false; $n = $c.Parent
    while ($n -and -not $ok) {
      if ($n -is [System.Management.Automation.Language.ScriptBlockExpressionAst]) {
        $el = $n; while ($el.Parent -and -not ($el.Parent -is [System.Management.Automation.Language.CommandAst])) { $el = $el.Parent }
        $owner = $el.Parent
        if ($owner -is [System.Management.Automation.Language.CommandAst] -and $owners.ContainsKey([string]$owner.GetCommandName())) {
          $idx = $owner.CommandElements.IndexOf($el)
          if ($idx -gt 0) { $prev = $owner.CommandElements[$idx - 1]
            if ($prev -is [System.Management.Automation.Language.CommandParameterAst] -and ($owners[[string]$owner.GetCommandName()] -contains $prev.ParameterName)) { $ok = $true } }
        }
      }
      $n = $n.Parent
    }
    if (-not $ok) { [void]$violations.Add([ordered]@{ file = $f.Name; line = $c.Extent.StartLineNumber; problem = ("'{0}' outside an -Action/-Revert block" -f $name) }) }
  }
}
$result = [ordered]@{ filesChecked = $files.Count; violations = @($violations) }
$result | ConvertTo-Json -Depth 5
if ($violations.Count -gt 0) { exit 1 } else { exit 0 }
