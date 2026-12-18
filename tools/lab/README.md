# VeloLab (T2): the realistic test lab, as code

**Status: PLAN ONLY.** Everything here is written and parsed; nothing has ever been executed against Hyper-V, Active Directory,
Group Policy, DNS/DHCP or a Windows 11 VM. The default mode builds a plan and runs nothing else. See
`docs/design/P7-realism-gap-register.md` for the row-by-row evidence (rows L1 to L10).

## What it will build (on the owner's Hyper-V host)
- One forest (`velo-lab.test`) with 2 domain controllers (32 GB profile) or 1 (16 GB profile), AD-integrated DNS.
- A DHCP + file + print server (`SRV-INFRA`), a shared TCP/IP print queue without a physical printer.
- Windows 11 clients with a virtual TPM: domain-joined (Finance / Sales / Kiosk OUs) and one WORKGROUP client.
- 50 to 1000 generated users (deterministic per `-Seed`): departments, groups, service and admin accounts, and special states
  (locked, must-change-password, disabled, never-logged-on, server-admin, privileged).
- 7 GPOs with deliberate conflicts (closest-OU wins, Enforced beats a lower link, security filtering, an unlinked GPO fault).
- 14 fault injections, each with a revert, that map to VeloDesk cards where one exists (`dns`, `network`, `printer`, ...).
- Read-only evidence captures (dcdiag, repadmin, gpresult, Get-Tpm, DHCP leases) written outside the repository.

## Safety model
1. Steps are only REGISTERED (`New-LabStep`). Only `Invoke-LabApply` / `Invoke-LabFault` run them.
2. `Test-LabStaticSafety.ps1` proves, by AST scan, that mutating commands appear only inside `-Action` / `-Revert` blocks
   (it catches mistakes, NOT deliberate obfuscation). Run by `tests/p7-lab-t2.test.mjs`.
3. Apply/Fault need ALL of: `VELOLAB_APPLY=1`, `-ConfirmHost <this machine name>`, a Windows host with the Hyper-V module,
   `-HostSpecJson` proving the plan fits, `VELOLAB_SECRETS_DIR` OUTSIDE the repo, `VELOLAB_EVIDENCE_DIR`, the two golden VHDX
   paths and `VELOLAB_GOLDEN_ADMIN_PASSWORD`. Any missing item refuses BEFORE anything runs and creates nothing.
4. Passwords are generated at apply time (`New-LabPassword`) into the secrets directory; the plan never contains one.
5. Each step in the plan carries the SHA-256 of its action source, so the reviewed plan can be compared with what runs.

## Use (owner, on the lab host)
```
pwsh tools/lab/New-VeloLab.ps1 -Mode Plan  -HostSpecJson '{"ram_gb":32,"disk_gb":500,"cores":8}'     # always safe
# review plan.json, then (elevated, host only):
$env:VELOLAB_APPLY='1'; ...other VELOLAB_* variables...
pwsh tools/lab/New-VeloLab.ps1 -Mode Apply -ConfirmHost $env:COMPUTERNAME -HostSpecJson '...'
pwsh tools/lab/New-VeloLab.ps1 -Mode Fault -FaultId F01 -FaultAction Inject  -ConfirmHost ... -HostSpecJson '...'
pwsh tools/lab/New-VeloLab.ps1 -Mode Fault -FaultId F01 -FaultAction Revert  -ConfirmHost ... -HostSpecJson '...'
```

## Known limits (declared now, not discovered later)
- **Unrun.** The step bodies were only parsed (PowerShell 7). Compatibility with Windows PowerShell 5.1, the usual host shell, is
  not checked beyond avoiding PowerShell 7-only syntax by search.
- **Estimates, not measurements:** RAM/disk figures in `lab.config.psd1`.
- **GPO registry paths and values are unverified**; the predictions in `GpoExpectations` are predictions. T2 must compare them
  with `gpresult` AND the real effect on the client. A comparer script is NOT written yet.
- **"Password expired" is approximated** by `pwdLastSet = 0` (must change at next logon). True expiry needs elapsed time.
- **"Inactive account" cannot be faked:** `lastLogon*` is not writable. The lab only offers "never logged on".
- **Not covered here:** Entra / Hybrid join / Entra Connect / Intune / Conditional Access / BitLocker / LAPS / Defender
  (T3 or later; see the register). Hundreds of REAL Windows 11 devices are impossible on one host: extra "devices" would be
  synthetic agents and must be called that.
- Golden images (sysprepped Windows Server 2025 and Windows 11) and their licensing are the owner's to provide.
