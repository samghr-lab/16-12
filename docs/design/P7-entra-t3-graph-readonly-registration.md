# P7 / T3 prep: registering a READ-ONLY Microsoft Graph app (instructions, NOT executed)

**Status.** Written 2026-12-18. Nothing in this document has been run: no tenant exists yet, so there is no T3 evidence.
Facts about Microsoft were checked against Microsoft Learn on 2026-12-18 and are marked **[checked]**; anything marked
**[not checked]** must be verified in the portal / Graph Explorer when T3 starts. Permission names and licensing change: re-check the
pages listed at the end before you click anything.

Contract links: S8 (Graph read-only first; any write needs a SEPARATE registration and secret), S9 (Graph code and local Windows
management code never import each other), S10 (no secret in Git), S11 (nothing here is a claim of success until it is evidenced).

## 1. What you need first
| Need | Notes |
|---|---|
| A tenant you may experiment in | A free Microsoft Entra tenant created through an Azure free account is the documented alternative now that the free M365 developer sandbox is eligibility-based **[checked]**. It may ask for a payment card **[not checked]**. It gives users and groups, **not** Exchange, Teams or licences. |
| Someone who can register apps | Registering is not the same as consenting (see section 4). Required Entra role for registering: **[not checked]**. |
| Someone who can grant admin consent | Application permissions need an administrator; only a Privileged Role Administrator or a Global Administrator can consent to application permissions **[checked]**. |

## 2. Register the application (portal, nothing to install)
1. Microsoft Entra admin center, App registrations, New registration.
2. Name: `VeloDesk Graph Read (test)`. Supported account types: **single tenant** (this directory only).
3. Redirect URI: **none**. This is a daemon (client-credentials) app; no user signs in through it.
4. Write down, in the owner's private notes (not in Git): Application (client) ID and Directory (tenant) ID. These two are identifiers, not secrets.

## 3. Permissions: request the smallest set, as APPLICATION permissions, nothing else
Application permissions are powerful and are consented by an administrator; Microsoft's own guidance is to request only what the app needs **[checked]**.

| Permission (Microsoft Graph, Application) | Used for | Phase | Notes |
|---|---|---|---|
| `User.Read.All` | list users and their properties (enabled, member or guest) | 4 | **[checked]** exists; whether a narrower permission returns `accountEnabled` and `userType` is **[not checked]** |
| `Group.Read.All` | list groups | 4 | **[not checked]** against the current permissions reference |
| `GroupMember.Read.All` | list the members of a group | 4 | least-privileged way to list group members **[checked]** |
| `AuditLog.Read.All` **and** `Directory.Read.All` | sign-in activity | 5, OPTIONAL | both are required for the sign-in resource **[checked]**; reading sign-in logs through the API needs a Microsoft Entra ID P1 or P2 licence **[checked]**, so it will NOT work on a free tenant: expect 403 and record it |
| `UserAuthenticationMethod.Read.All` | MFA registration state | later, OPTIONAL | permission name seen in Microsoft Learn **[checked]**; the endpoint (it is a beta API) and its licence need are **[not checked]** |

**Do NOT add**, now or by accident: any `*.ReadWrite.*` permission, `Directory.ReadWrite.All`, `User.ReadWrite.All`, `Mail.*`, `Files.*`,
`RoleManagement.*`, `Application.ReadWrite.All`. A future write (provisioning, disabling a user) is a different registration with a
different secret (S8).

## 4. Admin consent
- An administrator opens the app's API permissions page and chooses "Grant admin consent". Record who, when, and the exact list shown afterwards.
- Revocation is the same screen. How long a token issued before the revocation keeps working is **[not checked]**: measure it in T3 (test T3-R3 below).

## 5. Credential: prefer a certificate; never put it in Git
- Microsoft recommends certificate credentials over client secrets, and client secrets should expire in under 12 months **[checked]**.
- Generate the key pair on the machine that will run the sync; upload only the PUBLIC certificate; record thumbprint and expiry date.
- The private key lives in the server's secret store, never in the repository, never in a chat, never in a log (S10). The mock in `tools/mock-graph` uses only
  placeholder tokens named `mock-token-*`.
- If a secret must be used for the first experiment: shortest expiry, one secret, deleted after the test, and not reused for any later registration.
- Put the rotation date in the owner's calendar. An expired credential is a failure we rehearse (test plan F-B02).

## 6. What to record after the registration (non-secret)
Tenant ID, client ID, certificate thumbprint and expiry, the consent date and the person who consented, and the exact permission list. These go into the
register as the evidence for row E1.

## 7. Verification checklist (T3: these are the tests; each needs a real tenant)
| # | Check | Expected | Result |
|---|---|---|---|
| T3-R1 | Acquire a token with the client-credentials flow; decode it (header/payload only) | `tid` is the tenant; `aud` is Graph; `roles` is EXACTLY the consented set and contains no `ReadWrite` | not run |
| T3-R2 | `GET /users?$top=1` | 200 | not run |
| T3-R3 | Remove one permission, then call again at once and after the token lifetime | measure how long the old token keeps working | not run |
| T3-R4 | `PATCH` a test user with the registered app | 403 (read-only proven in a real tenant) | not run |
| T3-R5 | `GET /auditLogs/signIns` on a free tenant | expected 403 for licence; record the real code and message | not run |
| T3-R6 | Page through more users than one page returns | `@odata.nextLink` is followed to the end; compare the count with the portal | not run |
| T3-R7 | Call with a wrong or expired certificate | token request fails; no Graph call is attempted | not run |

## 8. Out of scope here
Writing to Graph, Intune, Conditional Access evidence, Entra Connect Sync, device join: separate rows in the register, needing licences or a hybrid lab we may not have.

## Sources to re-check at T3 start (Microsoft Learn)
- https://learn.microsoft.com/en-in/graph/permissions-overview (consent roles, least privilege)
- https://learn.microsoft.com/graph/permissions-reference (exact permission names)
- https://learn.microsoft.com/en-us/graph/api/signin-get?view=graph-rest-1.0 and https://learn.microsoft.com/en-us/graph/api/resources/signin (sign-in permissions)
- https://learn.microsoft.com/en-sg/entra/identity/monitoring-health/howto-configure-prerequisites-for-reporting-api (licence for reporting APIs)
- https://learn.microsoft.com/de-at/entra/identity-platform/how-to-add-credentials (certificate versus secret)
