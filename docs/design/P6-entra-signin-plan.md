# P6 plan: employees sign in with their company's Microsoft account (Entra) — preparation only

Status: **plan, nothing wired**. Evidence level of every piece below: [simulated] (an in-process identity provider). No real Entra tenant has ever been contacted.

## What already exists in the repo (read, not run against Entra)
| Piece | File | State |
|---|---|---|
| OIDC relying party: code flow + PKCE S256 + state + nonce, RS256 only, key by `kid`, identity = `tid`+`oid` (never e-mail) | `lib/identity/oidc.mjs` | built "on the side", imported only by login-service |
| Login flow: start + callback, pending logins in the CAS store, single use, expiry; auto-provisioning OFF by default (only an already provisioned person gets a session; if ON, only role `employee`) | `lib/identity/login-service.mjs` | built, not wired |
| Entra tenant -> company only through an **owner-signed binding** (one tenant = one company), re-verified on every read | `lib/identity/tenant-binding.mjs` | built, not wired |
| Sessions, revoke-all | `lib/identity/session.mjs` | in use by the local login |
| Local login (invite + TOTP) | `lib/platform/accounts.mjs`, `auth-local.mjs` | in use |

## What is missing (the real work)
1. **Routes**: `/api/auth/entra/start` and `/api/auth/entra/callback` in the composition root (`lib/platform/app.mjs`), same Origin/CSRF/limiter rules as `/api/auth`.
2. **Login page**: a "Sign in with Microsoft" button next to the local form (3 languages).
3. **Company setup screen** (company admin + owner): enter the Entra tenant id; the **owner signs the binding** (existing mechanism). Without a binding the button for that company does nothing.
4. **Person mapping**: `oid` -> person. Decision needed: provision employees ahead of time (safest, default) or allow auto-provisioning of `employee` only.
5. **Offboarding**: today nothing tells us that Entra disabled a user. Sessions last up to their expiry. Options: short session lifetime for Entra logins (simple), or a later read-only Graph sync (needs Graph permissions, later phase).
6. **Roles stay ours**: Entra proves *who*, never *what role*. Technicians and company admins keep local accounts with TOTP; owner keeps local + recovery codes.
7. **MFA expectation**: we do not trust that Entra enforced MFA unless the token's `amr`/`acr` says so (`authenticationFromClaims` exists); sensitive actions keep our own step-up.

## What the client's Microsoft administrator must do (the part only the client can do)
- Register one **app registration** (single tenant) for VeloDesk: redirect URI `https://<our host>/api/auth/entra/callback`, scopes `openid profile` only (**no Graph permissions in this phase**), a client secret or certificate we get through a safe channel and store only in the server environment.
- Tell us the **tenant id**. We never infer it.
- Optionally assign users/groups to the app so only listed employees can sign in.

## Security rules for the build (non-negotiable)
- Only RS256; keys only from the provider's published set; a token for another tenant (`tid` not bound to the company) is refused.
- Identity is `tid`+`oid`; e-mail is display only.
- The refusal path is read-only (the earlier BIZ-001 bug); every refusal answers alike.
- Client secret never in the repository, never logged; rotation documented.
- Tests required before enabling: wrong tenant, replayed state, wrong nonce, expired token, `alg=none`, unlisted user, disabled company, binding edited in storage.

## Order of work
| Step | Needs Windows/M365? | Acceptance (recorded evidence) |
|---|---|---|
| E1 wire routes + button, simulated IdP | no | tests for the 8 cases above pass locally and on windows-2025 |
| E2 company setup + owner-signed binding screen | no | binding created, edited-in-storage refused |
| E3 session policy for Entra logins (short lifetime) | no | test: session ends at the limit |
| E4 first real sign-in against a free **Microsoft 365 developer tenant** (availability/terms not verified) | **yes (M365 tenant)** | one real login recorded, wrong-tenant login refused |
| E5 read-only Graph sync for offboarding | yes | later phase |

## Owner decisions
1. Pre-provision employees (recommended) or auto-provision `employee`?
2. Entra session lifetime (suggest 8 hours; not tested).
3. Who may press "sign the binding": only the platform owner (the existing rule).
