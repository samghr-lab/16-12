# Risk register: platform scope (DRAFT v0.1, 2026-12-20)

Method (proposed, owner to confirm): likelihood 1-3 x impact 1-3 = score; score >= 6 needs a treatment plan; owner accepts residual risk in writing. Scores below are the author's first estimate, not an assessment with the owner.

| ID | Risk | L | I | Score | Existing control in code (local tests only) | Gap / treatment |
|---|---|---|---|---|---|---|
| R1 | Cross-tenant data access | 2 | 3 | 6 | `scopedStore`, tenant taken from session, never from body; tenant-isolation tests | no pen test; real deployment unverified |
| R2 | Stolen session / weak login | 2 | 3 | 6 | `__Host-` cookie, CSRF + same-Origin on writes, TOTP module, rate limit | TOTP enforcement policy for staff not decided; no real OIDC test (T3) |
| R3 | Compromised device identity / forged agent results | 2 | 3 | 6 | device-signature auth, signed results, `dv_` ids | key storage on real hardware unverified; revocation drill not done |
| R4 | Over-privileged automation (patch, offboard) | 2 | 3 | 6 | strict audit-before-action, approver != requester, 24 h approval expiry, no remote access or remote control feature exists | executors are simulations; real behaviour unknown |
| R5 | Audit log loss or tampering | 1 | 3 | 3 | hash-chained audit, audit down = no action | no off-host copy or retention rule |
| R6 | Secrets in Git / CI | 2 | 3 | 6 | secret-scan test, SHA-pinned Actions, `contents: read` | no secret scanning at push level; key management process not written |
| R7 | Vulnerable dependencies / supply chain | 2 | 2 | 4 | pinned Actions, seal/manifest for tracked files | no dependency vulnerability process; unverified |
| R8 | Data loss | 2 | 3 | 6 | `lib/store/backup.mjs` (export, verify, restore with dry-run, retention 7-90 days), local tests only | not scheduled, no off-host target, no real restore drill; needs hosting/DB decision |
| R9 | Misleading output from AI/forecast acted on | 2 | 2 | 4 | forecast gate (48 points, R2 >= 0.6), autonomy capped at level 3, tickets only for security rules | accuracy on real data unmeasured |
| R10 | Single person holds every role | 3 | 2 | 6 | approvals require a second actor in code | organisational: needs a second reviewer for changes and internal audit |
| R11 | Privacy of customer identity data (sign-in data, hardware, software lists) | 2 | 3 | 6 | read-only Graph, field whitelist, no secrets stored | data-retention and customer contract terms not written |
| R12 | Unmanaged public exposure at deployment | 2 | 3 | 6 | non-loopback HOST refused without TLS | hosting not chosen; no deployment hardening checklist |

Residual-risk acceptance: none signed yet.
