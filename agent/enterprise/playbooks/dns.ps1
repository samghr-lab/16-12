# dns: clear the resolver cache. Nothing to restore.
@{ scope='device'; restorePoint=$false; summary='flush the DNS resolver cache'
 preconditions={ param($p) if(-not (Get-VdeNameFail)){'names_resolve_or_no_ip_connectivity'} }
 snapshot={ param($p) @{} }
 apply={ param($p,$s) Clear-DnsClientCache -ErrorAction Stop }
 verify={ param($p,$s)   # without IP connectivity the name check says nothing: unknown, never success
  if(-not (Test-VdeTcp '1.1.1.1' 443)){ return $null }
  $fail=Get-VdeNameFail
  if(-not (Test-VdeTcp '1.1.1.1' 443)){ return $null }
  -not $fail }
 rollback=$null }
