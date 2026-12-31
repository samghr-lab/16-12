# M1 security review — foundation (store, isolation, deployment, backup, monitoring)
Scope: code in this branch only. Evidence tier: **T0 simulated** (real PostgreSQL 16 on Linux, loopback, throw-away cluster) plus a T1 Windows CI run of the M1 tests when m1-ci has been run. Nothing was run against a managed provider, Cloudflare, or a real network. Docker image: **not built** (no Docker daemon here).

| # | Threat | Control in code | Test | Residual / owner action |
|---|---|---|---|---|
| 1 | Cross-company read/write by a logic bug **or SQL injected into a `vd_app` session** | Row level security FORCED; the declared company must be PROVEN with an HMAC (`VD_RLS_KEY`, migration 002), bound to backend pid + transaction start; the policy compares rows with the proven value only; `tenant_id` is GENERATED from the key; no TEMP/CREATE privilege, schema-qualified names | RLS-1..8, RLS-13, RLS-14, RLS-16, MIG-6 | NOT covered: a compromised server process (holds the key), a database admin/owner, injection acting inside its own company, and denial of service through session settings on a pooled connection. Transaction-mode poolers and managed providers are untested. |
| 2 | Runtime role escalates (disable RLS, change grants, switch role) | Roles: no superuser, no BYPASSRLS, not table owner; DML only | RLS-9, RLS-12, MIG-5 | On a managed provider verify the provider's built-in roles (e.g. a service/admin role that bypasses RLS) are not used by the server and that its auto-generated REST/Data API is **disabled or has no grants on `vd_kv`** (owner action; provider behaviour not verified here). |
| 3 | Owner/migration credential leak exposes data | Owner role sees no row (FORCE RLS) but can change DDL | RLS-12 | Keep the owner password out of the server; use it only from CI/operator. |
| 4 | Backup role abuse | `vd_backup` (daily job) is READ-ONLY. Restore needs insert, so it is a separate `vd_restore` role held by the operator only (read + insert, never update/delete) | RLS-11, BAK-2, BAK-4 | Backup bundles contain every company (sealed). Protect `VD_BACKUP_SECRET` and the bundle storage; copy off-host is an owner decision. |
| 5 | Database traffic interception | Remote DB needs TLS 1.2+ with certificate and host verification; weaker `sslmode` refused at start; admin user names refused | APG-3 | Needs the provider's CA (`VD_PG_CA`) at deployment. |
| 6 | Stolen database dump | Records are AES-256-GCM sealed by the application (key not in the database); keys rotate without loss | APG-1, ROT-2..4 | Key NAMES (and company ids) are plaintext metadata. Keys must be held outside the database host; offline copy is an owner action. |
| 7 | Silent failure serving stale/empty data | Every DB error rejects (callers deny), including a backend killed between two statements (the review found this crashed the process; fixed with a client error listener); no write retries; server refuses to start without the database; `/readyz` fails when RLS is off, the tenant policy is missing/changed, or the connected role is superuser/BYPASSRLS | APG-2, H-2, H-2b, R-1, C-postgres crash test | The check reads catalog state; it does not prove the policy logic (the RLS tests do). |
| 8 | Lost/rolled-back backup unnoticed | Bundles verified after writing; age monitored; restore drill into a separate database | BAK-1, BAK-4, H-5 | The drill has only been run on a local cluster. Do a real one before storing customer data. |
| 9 | Alert pipeline silently dead | Delivery failure returns non-zero and keeps the alert state; https-only webhook/ntfy, no redirects; ntfy topic must be strong (>=20 chars, >=12 distinct, mixed classes, no common words); corrupt state file tolerated | N-2..N-5 | Alerts leave the host (check names, reasons, host name; no customer data). External probe on `/readyz` is an owner action. The backup-age check is a freshness signal (structure + not future-dated), not proof of authenticity: only the drill proves a bundle restores. |
| 10 | Supply chain | Lockfile, `npm ci --ignore-scripts`, dependabot (npm, actions, docker), `npm audit` in CI, SHA-pinned actions | D-5, D-6 | Base image tags must be pinned by digest before first deployment (stated in Dockerfile). |
| 11 | Unreviewed changes to security-critical paths | CODEOWNERS; branch-protection payload | D-6, D-7 | LIGHT payload approved by the owner 2026-12-22 (no mandatory review, no required checks because workflows are path-filtered). One reviewer only: no separation of duties until a second reviewer exists. |
| 12 | Container breakout / privilege | Non-root user, read-only root FS, cap_drop ALL, no-new-privileges, no published ports (tunnel only) | D-1, D-3 | Untested at runtime (no Docker daemon). |

Known gaps carried forward (not new): global registries (person/device/fingerprint/enrolment keys) are still not per-company namespaces; their isolation relies on the record's own company check (S2 report). `VD_OPS=1` stays simulation-only and is refused with `VD_ENV=production`.

## Independent review of PR #17 (a fresh agent with no prior context, 2026-12-22)
It tried ~130 attacks on a real PostgreSQL; company isolation through the store API and the three roles held. Confirmed findings and what was done:

| Finding | Status |
|---|---|
| W1 SQL injection can declare another company | Fixed 2026-12-22 (company proof, row 1, test RLS-14) |
| W2 `/readyz`/ping did not detect a superuser/BYPASSRLS role or a replaced policy | Fixed (ping checks role flags and policy shape; readiness and health use it); tests H-2b |
| W3 process crash when a connection dies between two statements | Fixed (error listener on the checked-out client); tested in a child process |
| W4 backup role could INSERT into production | Fixed: backup is read-only, separate `vd_restore` role; tests RLS-11, BAK-4 |
| ntfy topic check too weak | Fixed (`topicStrong`) |
| forged/future backup file counted as fresh | Fixed (structural check); still not authenticity |
| `keys` check measured the monitor's own env and pushed master keys into health.env | Fixed: monitor holds no keys by default; message says what it checks |
| corrupt alert state file crashed the monitor | Fixed |
| `vd_app` could connect to `postgres`/`template1` | Fixed in `provision()` (self-hosted/test clusters); a managed provider needs its own check |
| systemd health unit could not write its state file | Fixed: WorkingDirectory, env examples with a state path inside ReadWritePaths |
| `[::1]` passed with brackets to the driver | Fixed |
Not covered by the review: Docker/systemd/Cloudflare runtime, Windows, a managed provider, the full app HTTP API with Postgres, the file store. Single-statement backup/restore of a very large table under the 15 s statement timeout was not measured.

## Independent review of W1 (a fresh agent, 2026-12-22)
The HMAC proof held (switching, mid-statement, replay, forgery, reading or replacing the key/function). One finding: where PUBLIC still has TEMPORARY, injected SQL could plant a temp view/type that captured a later company's queries on the same pooled connection, and readiness stayed green. Fixed: migration revokes TEMPORARY, the store qualifies every name, ping/readiness fail when TEMP or CREATE is possible (RLS-16). Not covered: transaction poolers, a real managed provider.
