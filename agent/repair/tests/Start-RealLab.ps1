# CI entry: runs Real-Lab.ps1 elevated (machine repairs) and again as a new standard user (employee repairs).
if($env:GITHUB_ACTIONS -ne 'true'){ throw 'only on a throw-away CI runner' }
$root='C:\vdlab'; New-Item -ItemType Directory -Path "$root\out" -Force | Out-Null
$src=Split-Path -Parent $PSScriptRoot
Copy-Item (Join-Path $src 'VeloDesk-Wave.ps1'),(Join-Path $PSScriptRoot 'Real-Lab.ps1') $root -Force
icacls $root /grant '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
icacls "$root\out" /grant '*S-1-5-32-545:(OI)(CI)M' | Out-Null

$ps=(Get-Command powershell.exe).Source
& $ps -NoProfile -ExecutionPolicy Bypass -File "$root\Real-Lab.ps1" -As admin

# a throw-away account on a throw-away machine; the password exists only in this process
$pw='Vd1!'+[guid]::NewGuid().ToString('N').Substring(0,16)
$sec=ConvertTo-SecureString $pw -AsPlainText -Force
New-LocalUser -Name vdemployee -Password $sec -AccountNeverExpires | Out-Null
Add-LocalGroupMember -SID 'S-1-5-32-545' -Member vdemployee
$cred=New-Object Management.Automation.PSCredential("$env:COMPUTERNAME\vdemployee",$sec)
# the child must not inherit the admin's profile paths
$cmd="`$env:GITHUB_ACTIONS='true'; `$p=[Environment]::GetFolderPath('LocalApplicationData'); if(`$p){ `$env:LOCALAPPDATA=`$p }; & '$root\Real-Lab.ps1' -As user"
$enc=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd))
try{ $proc=Start-Process -FilePath $ps -ArgumentList "-NoProfile -ExecutionPolicy Bypass -EncodedCommand $enc" -Credential $cred -LoadUserProfile -WorkingDirectory $root -Wait -PassThru -RedirectStandardOutput "$root\out\user.stdout" -RedirectStandardError "$root\out\user.stderr"; "standard user process exit: $($proc.ExitCode)" }catch{ "could not start as the standard user: $($_.Exception.Message)" }
Remove-LocalUser -Name vdemployee -ErrorAction SilentlyContinue

$rows=@(Get-Content "$root\out\admin.txt","$root\out\user.txt" -ErrorAction SilentlyContinue)
"RESULTS (context|repair|result|detail)"; $rows
if(-not (Test-Path "$root\out\user.txt")){ Get-Content "$root\out\user.stdout","$root\out\user.stderr" -ErrorAction SilentlyContinue; throw 'the employee-context run produced no results' }
$fail=@($rows | Where-Object{ ($_ -split '\|')[2] -eq 'FAIL' })
"PASS=$(@($rows | Where-Object{ ($_ -split '\|')[2] -eq 'PASS' }).Count) FAIL=$($fail.Count) SKIP=$(@($rows | Where-Object{ ($_ -split '\|')[2] -eq 'SKIP' }).Count)"
if($fail.Count){ throw 'real repair execution has failures' }
exit 0
