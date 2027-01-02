# Statement of Applicability: platform scope (DRAFT v0.1, 2026-12-20)

Control numbers and names follow ISO/IEC 27001:2022 Annex A as the author recalls them; **not verified against the standard**. "Evidence" means code and local tests in this repo unless stated; nothing here was verified in production. Status values: `in code (local)`, `partial`, `gap`, `org` (needs a written process or a decision, not code), `n/a pending hosting`.

## Technological controls (Annex A 8)
| # | Control | Status | Evidence / gap |
|---|---|---|---|
| 8.1 | User endpoint devices | partial | Device Agent + signed device identity; T1 on GitHub `windows-2025` only |
| 8.2 | Privileged access rights | in code (local) | roles employee/technician/lead; approver != requester; staff-only routes |
| 8.3 | Information access restriction | in code (local) | tenant scoped store, tenant from session |
| 8.4 | Access to source code | partial | public repo; no CODEOWNERS file; branch protection not evidenced |
| 8.5 | Secure authentication | partial | session cookie, CSRF, TOTP module; staff MFA enforcement not decided; OIDC not tested on real tenant |
| 8.6 | Capacity management | gap | no load or capacity test |
| 8.7 | Protection against malware | gap | not in platform; Authenticode workflow exists for agent signing (T1 only) |
| 8.8 | Technical vulnerabilities | gap | no dependabot/audit process |
| 8.9 | Configuration management | partial | frozen manifests, seal, hash pins; no production config baseline |
| 8.10 | Information deletion | gap | retention rules for tickets/telemetry not defined |
| 8.11 | Data masking | partial | typed-text-only sanitisation, whitelisted fields |
| 8.12 | Data leakage prevention | partial | secret-scan test; no egress control (hosting) |
| 8.13 | Information backup | partial | `lib/store/backup.mjs` local tests; not scheduled, no real restore drill |
| 8.14 | Redundancy | n/a pending hosting | |
| 8.15 | Logging | in code (local) | hash-chained audit, audit-before-action; no off-host copy |
| 8.16 | Monitoring activities | partial | sec-monitor 7 rules -> tickets; simulated; not wired into `app.mjs` |
| 8.17 | Clock synchronisation | n/a pending hosting | code uses server clock; skew checks on connector snapshots |
| 8.18 | Privileged utility programs | in code (local) | no remote access or remote control feature (tests/p34); no shell exec in platform code (scan) |
| 8.19 | Software installation on operational systems | partial | patch flow with approval, catalog-only KB ids; simulated |
| 8.20 | Network security | n/a pending hosting | non-loopback HOST refused without TLS |
| 8.21 | Network services security | n/a pending hosting | |
| 8.22 | Segregation of networks | n/a pending hosting | |
| 8.23 | Web filtering | out of scope | customer endpoint concern |
| 8.24 | Use of cryptography | partial | ECDSA P-256 signing, encrypted store with keyring; key management process not written |
| 8.25 | Secure development life cycle | partial | tests, CI, frozen-item rules; no written SDLC |
| 8.26 | Application security requirements | partial | design docs `docs/design/B1-B4`; no consolidated requirements list |
| 8.27 | Secure architecture principles | partial | audit-first, deny by default, read-only identity access |
| 8.28 | Secure coding | partial | static scan workflow `s5-static-scan.yml`; no coding standard |
| 8.29 | Security testing | partial | 1343 local tests; no independent pen test |
| 8.30 | Outsourced development | org | AI-assisted code: review rule to be written |
| 8.31 | Separation of dev/test/prod | gap | no production environment exists |
| 8.32 | Change management | partial | PR flow, owner approval for merges; not written as a procedure |
| 8.33 | Test information | in code (local) | synthetic data only, labelled simulated |
| 8.34 | Protection during audit testing | org | no procedure |

## Other Annex A themes (organisational 37, people 8, physical 7)
With platform-only scope these split three ways:
- **Needed for the platform and not written** (all `org`): information security policy (5.1), roles and responsibilities (5.2), segregation of duties (5.3, see R10), threat intelligence (5.7), information security in project management (5.8), asset inventory (5.9), access control policy and identity management (5.15-5.18), supplier relationships and cloud services (5.19-5.23), incident management (5.24-5.28), business continuity (5.29-5.30), legal and privacy (5.31, 5.34), records (5.33), independent review (5.35), compliance checks (5.36), documented operating procedures (5.37).
- **Inherited from the hosting provider** once chosen (physical 7.x, most network/availability items): `n/a pending hosting`.
- **Company-level, excluded by scope** (most of people 6.x and some physical 7.x such as clear desk, remote working): to be justified as excluded in the final SoA, or the scope widened.

## Mandatory clauses 4-10 (platform scope)
| Clause | Status |
|---|---|
| 4 Context, interested parties, scope | scope draft written (01-scope.md); interested parties list missing |
| 5 Leadership, policy, roles | missing; single person holds all roles |
| 6 Risk assessment and treatment, objectives | risk register draft (02); methodology and treatment plan to be approved |
| 7 Support: competence, awareness, documented information | missing |
| 8 Operation | partly in code; procedures not written |
| 9 Monitoring, internal audit, management review | missing; internal audit needs a second person |
| 10 Nonconformity and improvement | missing |

## What this document does not prove
No control was operated over time, no audit was done, and no real environment was tested. Certification needs months of operating evidence from a running service.
