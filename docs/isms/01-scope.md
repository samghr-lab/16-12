# ISMS scope: VeloHood platform only (DRAFT v0.1, 2026-12-20)

Owner decision (2026-12-20): the ISO/IEC 27001:2022 scope is the **platform only**, not VeloDesk IT as a company.
Status: draft for owner review. Nothing here is certified or audited. Clause and Annex A references are from the author's knowledge of the 2022 edition and have **not** been checked against the standard text.

## In scope
- The platform code in this repository: `lib/` (identity, authority, business, store, platform), `public/` apps that ship with it, the Device Agent (`agent/device/`) and the build/CI pipeline (`.github/workflows/`).
- Data the platform processes: tenant records, tickets, device identities and telemetry/inventory, audit chain, sessions.
- Supporting processes that exist only because of the platform: change control, release, access to the repository, incident handling for the platform.

## Out of scope (stated explicitly)
- VeloDesk IT as a company: HR, contracts, offices, personal devices of the owner.
- Customer environments (Entra tenants, AD, endpoints). The platform reads from them; their security belongs to the customer.
- The pinned EndpointAgent core and the 8 fixes (`lib/fix/`): frozen, in scope only as shipped artifacts with a hash pin.
- Hosting provider and database: **not chosen yet**. Until chosen, physical, network and backup controls cannot be assigned.

## Interfaces and dependencies
| Interface | Direction | Note |
|---|---|---|
| Customer Entra (Microsoft Graph) | read-only, `User.Read.All`, `Group.Read.All`, `AuditLog.Read.All` | simulated only so far |
| Customer AD | outbound-only signed snapshots from a connector | simulated only so far |
| Endpoints (Device Agent) | agent to platform, device-signature auth | tested on GitHub `windows-2025` only |
| GitHub | source and CI | public repo, no secrets in Git |
| AI providers | via `ai-providers.mjs` | keys owner-held |

## Roles
- Owner / ISMS manager / risk owner: Samer Gharbi (single person; segregation of duties is a known weakness, see risk R10).

## Not yet decided
Hosting, database, backup target, product name (decided 2026-12-20: VeloHood; the repository, file names and the company VeloDesk IT keep their names), and who audits internally (an independent person is required for clause 9.2).
