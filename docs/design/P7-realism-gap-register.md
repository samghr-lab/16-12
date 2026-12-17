# P7: Realism Gap Register (initial, honest)

Rule: an item is closed only with recorded evidence (operation, environment, real result, logs, errors, confidence). Today **nothing below is run in a lab**; every status is "not run" unless stated.

## Environment tiers (what each can and cannot prove)
| Tier | Where | Can prove | Cannot prove |
|---|---|---|---|
| T0 | this cloud container (Linux, pwsh 7, Node) | logic, parsing, policy decisions with injected fakes | any Windows or Microsoft behaviour |
| T1 | GitHub Actions `windows-2025` (real Windows Server 2025, PS 5.1, no domain) | real Windows APIs, CNG keys, services, restore points, Event Log, Defender status on a Server image, firewall rules | AD, GPO from a domain, Kerberos, Entra, Intune, Windows 11 client behaviour, reboots across a job |
| T2 | the owner's borrowed host with Hyper-V (not available yet) | real DC(s), AD DS, GPO, DNS, DHCP, Kerberos/LDAP/NTLM, Windows 11 domain-joined VMs (vTPM), BitLocker, LAPS, firewall, WMI, reboot/recovery | Entra/Intune/Conditional Access (need a tenant) |
| T3 | a real Microsoft Entra tenant (free Entra via Azure account; Intune/CA/Defender-for-Endpoint may need licences) | Graph, OAuth/OIDC, MFA, Entra join, Conditional Access (licence-dependent), Entra Connect Sync (needs T2 too) | features that need paid licences we do not hold |

## Register
Columns: item | highest tier that can run it | status today | evidence so far | external requirement | how to close
| Item | Tier | Status | Evidence | Needs | Close by |
|---|---|---|---|---|---|
| Windows Server 2025 services/Event Log/firewall | T1 | partly run (CI) | windows-package, endpoint-agent green | none | add per-feature tests |
| Windows 11 client behaviour | T2 | not run | none | Hyper-V host, vTPM, Win11 ISO | build Win11 VMs |
| AD DS (several DCs, OUs, 100s of users, groups) | T2 | not run | none | Hyper-V host (RAM: each DC ~2-4 GB) | scripted forest + user generator |
| Group Policy (real GPOs, ordering, conflicts) | T2 | not run | none | domain-joined Win11 VMs | GPO set + `gpresult` evidence |
| DNS / DHCP server | T2 | not run | none | DC/DHCP VM | fault injection, lease tests |
| Kerberos / LDAP / NTLM | T2 | not run | none | domain | protocol captures + failure cases |
| Entra ID, Graph, OAuth/OIDC, MFA | T3 | not run (OIDC client only simulated, T0) | none real | tenant + app registration | real sign-in + read-only Graph |
| Conditional Access | T3 | not run | none | tenant with the right licence | not claimed until run |
| Hybrid identity, Entra Connect Sync | T2+T3 | not run | none | DC + tenant | install Connect on a VM |
| Intune | T3 | not run | none | tenant with Intune licence | enrol a Win11 VM |
| Microsoft Defender | T1/T2 | not run | none | Defender state on the VM | status read + tamper-safe tests |
| BitLocker / vTPM | T2 | not run | none | VM with vTPM | key-protector tests |
| Windows LAPS | T2 | not run | none | domain + schema update | password rotation test |
| RBAC | T0/T2 | partly (T0 server-side RBAC) | unit tests | real AD groups | map AD groups to roles |
| PowerShell / WMI / Registry | T1 | partly | agent tests on windows-2025 | none | broaden per remediation |
| Software deployment | T2 | not run | none | GPO or Intune | pilot package |
| Backup / recovery (restore point, data restore) | T1/T2 | restore point failed on the runner (real result) | CI log | VM snapshots | VM-level restore tests |
| Network faults (outage, loss) | T2 | not run | none | virtual switch fault injection | scripted faults |
| High load (hundreds of devices) | T0 + synthetic | not run | none | load generator | synthetic agents (declared as synthetic) |
| Reboot / recovery of devices | T2 | not run (a runner cannot be rebooted across steps) | none | VMs | reboot cases |

## Declared limits (stated now, not discovered later)
- "Hundreds or thousands of employees" is achievable for **AD objects** (scripted users, groups, OUs). It is **not** achievable for real Windows 11 devices: a host runs a few VMs. Larger device counts are **synthetic agents** and will be labelled as such in every report.
- A mock of Microsoft Graph, a mock of AD or a software GPO model is never reported as the real service. Where only a mock exists the item stays "simulated" in this register.
- Entra, Intune, Conditional Access and Defender for Endpoint depend on tenant licences; whatever the licence does not allow stays open.
- Nested virtualization or Hyper-V on hosted runners is not verified; it is not assumed.

## Per-test record (mandatory fields)
operation | environment tier | actual result | logs path | errors | evidence (file/hash) | confidence (high = T2/T3 real run, medium = T1 real run, low = T0 simulated)
