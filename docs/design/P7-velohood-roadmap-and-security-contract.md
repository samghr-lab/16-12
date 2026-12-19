# P7: VeloHood vision as the target, with a security contract that every block must keep

Status: **plan / contract; no feature code in this document.** Source of the target: the owner's vision text of 2026-12-17 (7 blocks). Evidence levels: [simulated] = tests in one process, [windows-ci] = windows-2025 runner, [lab] = owner's lab machine, [field] = a real client. Nothing below is [lab] or [field] yet.

## 1. Security contract (non-negotiable; a block is not "done" if one line is broken)
| # | Invariant | How it is enforced / proven |
|---|---|---|
| S1 | **No arbitrary command from the server.** The agent executes only items of a **signed catalog** (id + fixed parameters schema); the server cannot send script text | test: a server-signed task with an unknown id or extra field is refused; static scan: the agent has no `Invoke-Expression`/`iex`, `-EncodedCommand`, or dynamic scriptblock from the network |
| S2 | **Outbound only.** The agent polls over HTTPS; it never listens on a port | static scan + test |
| S3 | **Per-device identity.** Each device has its own key and enrolment; a token of device A is useless for device B; revocation takes effect on the next poll | tests: cross-device replay refused, revoked device refused |
| S4 | **Approval before sensitive fixes**; the approver's identity and time are recorded; policy decides what may run automatically | tests per fix card; only `dns` may be automatic today |
| S5 | **Dry Run, then Before/After** for every remediation; rollback path defined and tested before a card leaves `classified` | per-card test + a recorded real-Windows run |
| S6 | **Audit log for every change**, written *before* the change (strict sink: no durable record, no action); append-only with hash chain | tests: sink down => action refused |
| S7 | **Tenant isolation in the server** on every read and write, never only in the UI | tests: cross-tenant access refused (existing pattern) |
| S8 | **Least privilege toward Microsoft.** Graph starts **read-only** (users, groups, sign-in status); writes (disable account) only later, behind approval, with a separate app registration and separate secret | permission list reviewed by the owner before consent; no write scope in the first registration |
| S9 | **Local Windows management and Graph are separate modules** that cannot import each other | static import-separation test (same pattern as `agent-separation`) |
| S10 | **No secrets in Git** (Microsoft secrets, API keys, owner key, store keys); only placeholders and `.env.example` | secret scan test in CI; secrets only in the server environment |
| S11 | **Prediction only with enough data**; otherwise the product says "threshold alert", never "predicts" | rule + test of the wording; minimum-history gate |
| S12 | **Autonomy level is per fix card**, raised only with recorded real-Windows evidence; Level 5 never means unconstrained permissions | maturity table checked by a test |
| S13 | **Frozen items stay byte-identical** (trees v10, `/demo`, `lib/fix`, result-v3, the v3 agent, the pinned EndpointAgent); new work goes in new files | existing guards + the unfreeze plan (PR 8) |

## 2. Honest scope statement
The vision has 7 blocks and 6 extra modules. That is a team-sized product. It is built in the order below; each round ends only with recorded evidence. Time estimates are not given because none can be supported.

## 3. Rounds (dependencies first)
| Round | Content | Done when | Needs from the owner |
|---|---|---|---|
| A | **Windows 7 agent** (`agent/win7`, new, PowerShell 2.0 compatible) + device channel + Audit log | S1-S3, S5, S6 tests [simulated] and a PS 2.0 static compatibility scan; install script with **Dry Run**; run on the test PC is [lab], by the owner | run the install Dry Run on the HP PC and send the output |
| B | Asset inventory from agent reports + tickets from device events (source 5) | inventory page + tickets with device/employee link [simulated] | none |
| C | **Graph, read-only**: users, groups, sign-in status; periodic sync; audit of every sync | against a mock Graph [simulated]; one real tenant read is [lab] | an Entra tenant + app registration (read-only scopes), secret via server env |
| D | Monitoring time series (CPU, RAM, disk, services, DNS) and threshold alerts; prediction only after the data gate | S11 tests | none |
| E | Other ticket sources (manager, e-mail, API), SLA, auto-assign, escalation, recurring-problem report | [simulated] | e-mail channel choice |
| F | On-prem AD connector (outbound, read-only first) | [lab] only | Windows Server lab |
| G | Deprovisioning, patch management, remote sessions, security monitoring, reports | each behind S4-S6 | per item |

## 4. Windows 7 specifics (what must be true; all unverified on the test PC)
- Windows 7 SP1 and PowerShell 2.0 have **no** `ConvertFrom-Json`, `Invoke-RestMethod`, `Get-CimInstance`, `Test-NetConnection`, `Get-NetAdapter`; the agent uses `System.Net.WebRequest`, WMI (`Get-WmiObject`) and a small JSON writer/parser on `System.Web.Script.Serialization` (.NET 3.5).
- **TLS 1.2** is not available to .NET 3.5 by default. Decision taken: require **.NET Framework 4.x**, the Windows 7 TLS 1.2 update and the SChannel registry settings; the installer **checks** them and refuses to run if missing. Exact KB numbers and registry values are to be written from Microsoft documentation and confirmed on the PC; not claimed here.
- Per-device signing: CNG/ECDSA is not usable from the CLR 2.0 host, so the first design uses **HMAC-SHA256 over a per-device secret** issued at enrolment and stored with a protected ACL (DPAPI machine scope). This is weaker than a non-exportable key and is declared as such; the server treats Win7 devices as a lower trust class (no automatic remediation, approval always required).
- Windows 7 is out of Microsoft support: it cannot be an Intune device; the report must say so. Management from the platform is through our agent only.
- Never run on the test PC without the owner: the installer has `-DryRun` (default on), prints what it would change, and changes nothing.

## 5. Not decided here
Product name (VeloHood in the vision, VeloDesk in the repository); whether Win7 devices may ever run automatic fixes; retention period of audit logs.
