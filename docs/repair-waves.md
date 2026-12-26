# Repair waves A to D

Evidence: [simulated]. Nothing here is proven on Windows 10/11, a real Active Directory or a Microsoft tenant.

| Wave | Script | Directory (simulated) | Written steps |
|---|---|---|---|
| done (phase 2 + DNS) | 8 | - | - |
| A: on the device, low risk | 22 | - | 11 |
| B: on the device, higher risk | 12 | - | 19 |
| C: needs directory, mail, files or server | - | 24 | - |
| D: never automatic | - | - | 14 |

Total 110 actions of the decision trees. Source of truth: `lib/platform/action-routes.mjs`.

## Waves A and B
`agent/repair/VeloDesk-Wave.ps1 -Id <repair> [-Target x] [-Execute] [-Consent] [-Approved] [-Undo]`. Default is a read-only plan.
Wave B and configuration changes need `-Approved`. Session-touching repairs need `-Consent`. State is saved before the change, one slot per repair and target; elevated repairs keep it where only administrators can write. Every undo is checked. Repairs of the employee's own profile refuse an elevated run.
Restarts are written steps only, because a scheduled restart closes applications by force.
The script is a manual tool: no agent, service or ticket runs it. The switches record a decision, they do not authenticate anyone.

Known limits: only the repairs that declare an undo have one (see the script); only the latest run per repair and target can be undone. `ip_auto` does not save route metrics. `driver_reinstall` covers media, camera, imaging, biometric and smart-card devices only. `snmp_status_disable`, `onedrive_reset`, `app_repair` (needs a recent winget) and `schedule_scan` are the ones most likely to behave differently on real Windows.

## Wave C
`lib/platform/directory-sim.mjs` is a fictional company in memory. `node tools/directory-demo.mjs` shows it. Privileged accounts are refused; account recovery needs identity verification; the approver is never the requester. Passing `approvedBy` is a parameter here, not an authenticated approval: a real connector must take it from the platform's approval flow. It is not connected to tickets yet.

## Before any of this runs for a company
1. Each script repair on a Windows 10/11 test device, healthy and broken.
2. A real AD connector and Entra consent for wave C.
3. A signed agent and the approval flow binding the approval to the exact repair and target.

## Real execution on a CI runner

The `real-lab` job (`agent/repair/tests/Real-Lab.ps1`) breaks a throw-away windows-2025 runner, repairs it, checks the system itself and undoes the repair, with no fakes. Passing there covers: `hosts_clean`, `service_restart:wuauserv`, `service_restart:WlanSvc`, `power_plan_set`, `queue_purge`, `wu_reset`, `schedule_scan`, and as a standard user `privacy_permission_grant`, `proxy_off`, `startup_disable`, `addin_disable`, `browser_clean`, `ost_rebuild`, `credentials_clear` (no undo). The other 20 are not run there. It is Windows Server, with seeded faults and no Office, Edge profile or printer in use: it is not evidence for Windows 10/11.
