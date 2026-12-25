# P7 / T3 prep: OAuth / OIDC / Graph failure test plan

**Status.** A plan. Part A is already covered by existing tests (simulated provider, T0). Part B has NO client to test yet: there is no Graph
client in the repository, so every B-row says what the future client MUST do, and which test will prove it. The mock (`tools/mock-graph`) can
reproduce the failures; its own tests (`tests/p7-graph-mock.test.mjs`) only prove that the MOCK behaves as described. Nothing here is T3
evidence until a real tenant is used.

Evidence tags: **[sim]** simulated provider or mock (T0), **[T3]** needs a real tenant, **[todo]** test to be written when the code exists.

## Standing invariants for any Graph sync (a failure must never break these)
- **I1** Never deprovision, disable or delete anything from a read that failed, was partial, looped, or returned an unexpectedly EMPTY result.
- **I2** The sync is read-only: no write verb is ever sent (S8). A future write path is a different module and registration.
- **I3** Every run writes an audit record BEFORE it changes local state: what was read, counts, complete or incomplete, and why.
- **I4** No secret, token or certificate appears in logs, errors or the audit record (S10).
- **I5** `Retry-After` is honoured; no hot loop; bounded retries.
- **I6** One failed run leaves local state exactly as before (transaction or compare-and-swap).

## Part A: employee sign-in (OIDC). Already tested [sim]; T3 adds what a simulation cannot know
| ID | Failure | Required behaviour | Covered by |
|---|---|---|---|
| A01 | wrong or missing `state`; provider returns an error; expired pending request; missing code | refuse; no session | OIDC-03 [sim] |
| A02 | wrong PKCE verifier; authorisation code reused | refuse | OIDC-02 [sim] |
| A03 | `alg: none`, HS256 keyed with the public key, tampered payload, unknown or foreign `kid`, `jku/jwk/x5u/x5c/crit` | refuse, never follow | OIDC-04, 05, 06 [sim] |
| A04 | wrong `iss` / `aud` / `azp`, expired, `nbf`/`iat` in the future, wrong `nonce` | refuse | OIDC-07 [sim] |
| A05 | key rotation, withdrawn key, weak keys in the key set | one rate-limited refetch; weak keys never used | OIDC-08, 09 [sim] |
| A06 | discovery with a different issuer, non-https endpoints, provider down | fail closed | OIDC-10, 11 [sim] |
| A07 | e-mail used as identity; `oid` / `tid` not GUIDs | refuse; identity is `tid` + `oid` only | OIDC-12 [sim] |
| A08 | personal Microsoft account (consumer tenant) or a different company's tenant tries to sign in | refuse: `tid` must equal the company's bound tenant | [T3] real tokens differ from synthetic ones |
| A09 | guest (B2B) user | refuse or restrict per policy; define it first | [todo] decision needed |
| A10 | user disabled in Entra between sign-in and callback | no new session after the next check; define the lag (session lifetime) | [T3] |
| A11 | Conditional Access or MFA blocks the sign-in at the provider | provider error screen; platform shows a generic refusal, no loop | [T3] |
| A12 | `oid` not yet linked to an employee record | the one-time link-code flow, never e-mail matching | [todo] flow not built |
| A13 | link code replayed, expired, wrong company, brute-forced | refuse; rate-limited; audited | [todo] |
| A14 | `amr` / MFA claim absent when policy needs it | refuse | [T3] which claims Entra really sends |

## Part B: Graph read sync (client-credentials app)
| ID | Failure | Required behaviour | Tier |
|---|---|---|---|
| F-B01 | wrong client id / tenant id | token request fails; nothing else is attempted; generic error, no secret in the message | [sim] mock G2 + [todo] client |
| F-B02 | certificate or secret expired or wrong | same as B01; the audit record says "credential" not "network" | [T3] T3-R7 |
| F-B03 | token expires in the middle of a multi-page read | fetch a new token once; if it fails the read is INCOMPLETE (I1) | [sim] G2 + [todo] |
| F-B04 | consent revoked or one permission removed | 403 on that endpoint; the run is INCOMPLETE; an alert, not a silent skip | [sim] G2 + [T3] T3-R3 |
| F-B05 | permission present but no licence (sign-in logs on a free tenant) | 403 is classified "licence", not retried; the feature reports "unavailable" | [sim] G8 + [T3] T3-R5 |
| F-B06 | 429 with `Retry-After` | wait the stated time; bounded retries; then INCOMPLETE | [sim] G6 + [todo] |
| F-B07 | 5xx on one page in the middle | INCOMPLETE; local state untouched; nothing deprovisioned (I1) | [sim] G7 + [todo] |
| F-B08 | persistent 5xx / timeout | stop after the bounded retries; alert | [sim] G7 + [todo] |
| F-B09 | `@odata.nextLink` repeats or never ends | detect the loop; INCOMPLETE | [sim] G4 (spec) + [todo] |
| F-B10 | the tenant returns ZERO users on a successful call | suspicious: do not treat as "everyone left"; require a human decision above a mass-removal threshold | [sim] G7 + [todo] |
| F-B11 | a large drop in users between two runs (for example more than a set percentage) | hold the changes for review (I1) | [todo] |
| F-B12 | a user disabled, renamed (UPN), deleted, or turned into a guest between two runs | each is detected as a distinct change and audited | [sim] G10 + [todo] |
| F-B13 | nested groups; a user in many groups | membership is resolved with a documented depth; no infinite recursion | [sim] G10 (nested group) + [todo] |
| F-B14 | response has missing or extra fields | tolerate extra; a missing REQUIRED field fails the item, not silently defaults | [todo] |
| F-B15 | a write verb is attempted by mistake | impossible by construction: the client has no write method; the registration returns 403 | [sim] G3 + [T3] T3-R4 |
| F-B16 | the sync is interrupted (process killed) halfway | next run starts clean; local state consistent (I6) | [todo] |
| F-B17 | clock skew between our server and Microsoft | certificate-assertion token requests may fail; define the allowed skew and monitor it | [T3] |
| F-B18 | very large tenant (tens of thousands of users) | paged, bounded memory, bounded time; not rehearsed at that size | [todo]; the mock supports `userCount` |

## What decides "done" for this plan
- A row moves from `[todo]` to `[sim]` only when a test exists and passes against the mock WITH a client that really implements the behaviour.
- A row moves to `[T3]`-evidenced only with a recorded run on a real tenant: date, tenant (non-secret id), request, response, and the person who ran it.
- Every row stays in the register with its tier. A `[sim]` pass is never reported as a Microsoft behaviour.
