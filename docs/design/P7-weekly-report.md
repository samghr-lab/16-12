# P7 weekly report

## Week of 2026-12-17 (round 1, branch `p7/resident-agent`)

**Done (implemented)**
- Agent contract source scans `tests/p7-agent-contract.test.mjs` (P7-C0..C5).
- Windows validation workflows now also run on this branch.
- Handoff board `P7-handoff.md` (Claude A / Claude B lanes).

**Tested**
- T0 (Linux): contract scans 6/6, mutation-checked (3 injected violations each failed the right test).
- T1 (real Windows Server 2025, PS 5.1): `s5-windows` 17 PASS / 0 FAIL; `s5-windows-p4567` 35 PASS / 0 FAIL / 2 BLOCKED.

**Failed**
- Nothing failed in this round. Earlier real failure still open: restore point on the runner.

**Blocked / not tested**
- W4-5 TPM-backed key: no TPM on the runner (needs T2 VM with vTPM).
- Windows 11, domain join, real GPO, WDAC, DNS/DHCP servers, Kerberos: T2, no host yet.
- Entra/Graph: T3, no tenant yet; OIDC client is simulated only.
- Single green runs are not proof against flakiness (S5 flickers were seen by the other Claude).

**Checked, already covered (no new code needed)**
- S6 audit-before-action: `S5-10` (no durable audit -> nothing queued, no execution request leaves). Code: `orders.mjs` strict audit before `order_delivered`.
- S3 replay / revoked / wrong-device: `S5-02`, `S5-06`, `S5-07` (T0) plus W7-3/W7-3b on real Windows (T1).

**Remaining in round 1**
- Telemetry (CPU/RAM/disk/services): the watch report today accepts only 6 fixed kinds (apipa, disk_low, smart_bad, spooler_stopped, tuntrust_down, apipa_self_heal). New metrics need a new read-only probe design plus an agent change; to be proposed before coding.
- Register updates per change.

**Not merged:** PR #9 (roadmap + register), PR #1 (import to main). `main` untouched.

## 2026-12-18: building by simulation (owner order: "build the platform even without real experiments, simulation only")
Rule kept: everything below is labelled **[simulated, T0]**; nothing is reported as real.
- `lib/platform/mon-telemetry.mjs` (Block 3, read-only): typed/bounded CPU, RAM, disk, uptime, services; thresholds warn/crit; stale device = warn/crit (silence is not health); tenant-scoped; synthetic vs agent source always shown.
- `lib/platform/mon-synthetic-fleet.mjs`: seeded load generator, source `synthetic` (500 devices tested).
- `tests/p7-telemetry.test.mjs` 7/7; mutation-checked (removing the history bound fails P7-T6).
- NOT done: no HTTP route, no Device Agent probe that produces these numbers, no UI. Real values need the agent change (T1 test) and real devices (T2).

### Service Desk slice: SLA + alert to ticket (simulated, T0)
- `lib/platform/sd-sla.mjs`: pure SLA clock (P1-P4 default targets, pending owner decision), ok / at_risk (75%) / breached, terminal states stop the clock, `nextActions` returns recommendations only.
- `lib/platform/mon-alert-tickets.mjs`: alert -> `native-desk.openRaw` (channel "Monitoring alert"), one open ticket per device+metric, crit=P1, warn=P3, priority raised without a duplicate, new ticket after close, text built only from typed numbers. `native-desk.mjs` untouched.
- `tests/p7-sla-alert-tickets.test.mjs` 6/6; mutation-checked (removing escalate fails S2). One test of mine was wrong (S2) and was corrected, not the code.
- Not done: nothing yet CALLS nextActions on a schedule, no auto-assign, no notification channel, no UI, SLA stored per ticket not persisted (computed on demand), the other 7 ticket sources.

### SLA sweep (simulated, T0)
- `lib/platform/sd-sla-sweep.mjs` is shaped as `core` for the EXISTING `createReconcileScheduler` (lease, back-off, per-company isolation, strict run audit reused, not rebuilt). Per ticket: SLA -> recommendations -> strict audit first, then act (audit down = no action). Breached L1 -> `desk.escalateForSla` (state machine decides); notices recorded once per ticket+action in an outbox, delivery retried independently.
- Small edits to non-frozen files: `lib/platform/native-desk.mjs` (+ `escalateForSla`), `lib/business/escalation.mjs` (+ reason `sla_breach`).
- `tests/p7-sla-sweep.test.mjs` 7 tests; two mutations caught (delivery pass disabled; escalate disabled earlier). A real gap was found by my own test (undelivered notices were never retried) and fixed.
- Full local suite on this tip: 1205 tests, 1199 pass, 0 fail, 6 skipped (Linux, pwsh 7; single run).
- Not done: no trigger wired to run the scheduler, no real notification channel (outbox only), no auto-assign, no UI.

### Auto-assign (simulated, T0)
- `lib/platform/sd-assign.mjs`: pure `pick` (active technician/lead only, not on leave; skill match beats load, then lowest open load, then stable id; P1 without a skilled person goes to a lead; nobody eligible = recorded "unassigned") and `createAssigner` (one assignment record per ticket, idempotent, replaces an assignee who went on leave, strict audit before write, ticket record untouched). Assignment grants no permission.
- `tests/p7-assign.test.mjs` 6/6; mutation-checked (skill preference off, leave check off).
- Not done: the roster is INJECTED; no adapter to the real person registry yet; nothing calls `assign` automatically (e.g. after `escalateForSla`); no UI; no fairness over time or working hours.

### Ticket intake, 8 sources (simulated, T0)
- `lib/platform/sd-intake.mjs`: employee, technician, manager, ai, device monitoring, network monitoring, email, api through ONE intake. Actor comes from the authentication layer, not the payload; per-source allowed actors; text cleaned and bounded; no priority from requesters; dedupe (AI conversation, monitoring fault, Message-ID, API idempotency key); strict audit before the ticket; email without DKIM+(SPF or DMARC) pass or from an unknown sender is QUARANTINED (no ticket, listed for staff); machine mail (Auto-Submitted) is dropped to avoid loops.
- Declared mapping: "manager" = a lead acting for an employee (no manager role exists in the code).
- `tests/p7-intake.test.mjs` 8/8; three mutations caught (DKIM check off, loop guard off, API tenant check off). My own bug found by the tests: the HTML-stripper deleted `<...>` from Message-ID; fixed with a separate id cleaner.
- Not done: no real mail ingestion (IMAP/Graph mail is T3), no API gateway/keys, no network monitor feeding it, not wired to HTTP, no auto-assign/SLA call after intake, no UI.

### Service Desk wired end to end (simulated, T0)
- `lib/platform/sd-service.mjs` composes intake -> native desk -> SLA sweep -> assign (no new decision logic). `tick()` = SLA sweep then assignment of open L2 tickets; `core` plugs into the existing `createReconcileScheduler`.
- `tests/p7-desk-service.test.mjs` 7 tests: telemetry -> alert -> P1 ticket -> 16 min -> escalated -> lead notified -> assigned to the skilled technician; stability on repeated ticks; leave/unavailable; human P3 timing; audit-down fail closed; scheduler + 300-device synthetic fleet deduplicated; P1 with no skilled person and no lead stays unassigned. One mutation caught (assigning L1 tickets).
- Two of my first-draft tests were wrong (roster without a skilled person for a P1); the code followed the rule; tests fixed.
- All P7 tests together: 47 pass / 0 fail (T0). Not run on Windows (no platform file touched here beyond the earlier native-desk/escalation edits, full suite was green then).
- Still not done: HTTP routes and UI for this desk, the real person-registry roster, a real scheduler trigger, real notification channel, recurring-problem report, Identity block, the Device Agent probe that produces telemetry.

### Recurring-problem report (simulated, T0)
- `lib/platform/sd-recurring.mjs`: pure, read-only. Same device+category >= 3 tickets in 30 days = recurring; same category on >= 5 DIFFERENT devices = widespread (pointer to a common cause, not proof). Frequency only: no cause, no prediction; output has ids and counts only (no free text). Thresholds are defaults for the owner to decide.
- `tests/p7-recurring.test.mjs` 6/6 incl. real native-desk records with closed tickets; one mutation caught (widespread counting tickets instead of devices). Test R5 found a real nondeterminism (ticket id order followed input order); fixed.
- Not done: no route, no UI, no scheduled delivery.

### Identity block, part 1: offboarding executor on a SIMULATED directory (T0)
- `lib/identity/directory-sim.mjs`: in-memory stand-in for Entra/AD, every result `kind:"simulated"`. Failure modes chosen on purpose: read-after-write lag, throttling, outage per source, and the hybrid rule (a synced account disabled in Entra is reverted by the next sync cycle).
- `lib/platform/id-offboard-executor.mjs`: executes the EXISTING contract `lib/business/offboarding.mjs` (unchanged): `verifyRequest`, steps in order, each step recorded ONLY from a read-back at the source; strict audit before every action; no run without an injected `authorize` (approval + permit); resumable and idempotent; leftover access gives `incomplete_handover`; the 1 h access-token residual is returned, "no active sessions" is never claimed; synced accounts are disabled in AD.
- `tests/p7-offboard-executor.test.mjs` 7/7; three mutations caught (always-Entra, authorize removed, read-back not required).
- Realism Gap Register: Entra/Graph and AD rows stay "not run". A simulated directory is NOT evidence about Entra or AD; real behaviour (token lifetime, CAE, sync timing, Graph throttling) is T2/T3.
- Not done: no real connector, no Graph/LDAP code, no HTTP route/UI, the permit/approval service is only an injected callback here, directory import/sync and anomaly detection are next.

### Correction: edition-boundary guard (found by the full suite, not by my P7 tests)
- `tests/edition-boundary.test.mjs` (unchanged guard) failed on my previous commits: files outside `lib/business/` and `lib/platform/` may not reach Business modules, and `desk-service` and `offboard-executor` did. I had only run the P7 tests plus the full suite BEFORE those files existed; the earlier "1205 / 0 fail" does not cover them.
- Fix: all Service Desk, monitoring and offboarding-executor modules now live in `lib/platform/` (the Business composition layer), flat names `sd-*`, `mon-*`, `id-offboard-executor`. `lib/identity/directory-sim.mjs` stays in `lib/identity/` (nothing Business imports it). The guard was not modified.

### Identity block, part 2: directory import and anomaly detection (simulated, T0)
- `lib/platform/id-sync.mjs`: READ-ONLY and PROPOSAL-ONLY. Matching by directory id then email (duplicate emails are never auto-matched, reported). Proposals: create_person, review_missing_account, review_disabled_account. Explainable rules, each with the numbers that triggered it: dormant (90/180 days), never signed in, privileged role without MFA, orphaned account, offboarded-but-still-enabled, admin burst. No free text from the directory reaches the output.
- Outage guard: an empty or collapsed directory (an outage looks like that) gives `suspicious_shrink` and NO review proposals, so a Graph failure can never propose deprovisioning everyone. Audit is strict; source errors are reported.
- `tests/p7-id-sync.test.mjs` 6/6; three mutations caught (shrink guard, MFA rule, proposal gate). Boundary guard passes (15/15 with it).
- Thresholds and the privileged-role list are defaults for the owner to decide. Real Entra data (sign-in activity needs Graph permissions and licences, MFA registration state needs separate APIs) is T3 and untested; "prediction" is NOT claimed: these are plain rules.
- Not done: no route/UI, no scheduled run, proposals do not create tickets yet, no Graph/LDAP connector.

### Ops HTTP surface (simulated services, T0)
- `lib/platform/ops-http.mjs`: pure handler like `desk-http.mjs`, injected `authorize` and `opsFor`. Routes: POST intake (sources employee/technician/manager only, bounded by the session role), GET fleet / recurring / quarantine / ticket status (staff), POST tick and identity sync, GET identity last (lead only). Tenant always from the session; fixed error codes; 500 never leaks messages; fleet rows always carry `source` (synthetic vs agent).
- NOT wired into `app.mjs` on purpose: the only data today is simulated, and a simulated feed must not be reachable in a production composition without a reviewed decision. Wiring is an owner decision.
- `tests/p7-ops-http.test.mjs` 7/7; 3 of 4 mutations caught (staff gate, lead gate, 503 mapping). The 4th (removing the HTTP-level source whitelist) SURVIVED because the intake service enforces the same rule one layer down (still 403): two layers by design, so the HTTP-level check is not independently proven.
- Not tested: real sessions, CSRF/Origin (that lives in `sessionAuthorizer`, reused unchanged when wired), browser, a socket, load.

### Device Agent telemetry (code written; Windows evidence pending at the time of this entry)
- Design: `docs/design/P7-telemetry-agent-design.md`. Agent: `Get-VdTelemetry` (fixed read-only CIM/service reads, integers only because the pinned shared-core canonical JSON cannot serialise fractions) and `Send-VdTelemetry`, called once per cycle before `claim`, wrapped so a failure cannot stop the cycle. Platform: `POST /api/device/telemetry` in `device-http.mjs` (only when a telemetry service is injected; tenant+device from the authentication, `source` forced to `agent`). The pinned endpoint agent and the SHARED-CORE block are untouched (`build-device-agent --check` clean, S5-DM4 passes).
- `tests/p7-device-telemetry.test.mjs` 6 tests (route, and the REAL `Send-VdTelemetry` under pwsh 7 on Linux against a recording server: signature verified by the platform's own verifier, a changed body breaks it). 5 mutations caught after I fixed my own invalid mutation run (pwsh was not on PATH in that shell, so two agent tests had been silently skipped and two mutants looked like survivors).
- Local full suite: 1259 tests, 1253 pass, 0 fail, 6 skipped (Linux).
- T1 evidence: new workflow `s5-windows-telemetry` runs `tools/win-vm-test/Run-Telemetry.ps1` under real PS 5.1 (collector ranges, services, timing, and the Node transport tests against PS 5.1). Results are recorded below once read; a missing CIM value is reported BLOCKED, not PASS.
- Not done: the telemetry service is not injected into `app.mjs` (no wiring, owner decision), `onTelemetry` to alert-tickets is not composed anywhere yet, no T2 numbers on a real Windows 11 under load.

**T1 result (real Windows Server 2025 runner, Windows PowerShell 5.1), workflow `s5-windows-telemetry`:** `Run-Telemetry.ps1` reported PASS for T-1 (collector runs, canonical JSON parses), T-cpu_pct, T-mem_pct, T-disk_used_pct, T-uptime, T-svc, T-time (< 15 s) and T-node (the 6 Node transport tests against real PS 5.1, 0 skipped), FAIL=0, no BLOCKED. The artifact with the actual numbers could not be downloaded in this session (network allowlist), so the PASS lines come from the job log; the numeric values are not quoted here.
Limits of this evidence: a hosted VM at near-idle load; it shows the collector works and is bounded, NOT that the numbers are accurate under load or on Windows 11 (T2), nor on a domain-joined or GPO-restricted machine.

### Clarification of the T1 tally (re-read from the job log, 2026-12-19)
The `s5-windows-p4567` log contains two result tables: the phase 4-7 script and the hardening script. W7-2, W7-4 and W7-5 are NOT_RUN in the first (not executed there) and PASS in the second (executed end-to-end there); W8-3 (WDAC, EDR, domain-joined GPO) is NOT_RUN in both: **Not Tested**. Counted across both tables: 35 PASS, 2 BLOCKED (W4-5, TPM, listed twice), 4 NOT_RUN, 0 FAIL. Earlier entries said "35 PASS / 0 FAIL / 2 BLOCKED" without the NOT_RUN line; this is the complete tally. `s5-windows` re-run on the telemetry commit: 17 PASS, 0 FAIL (no regression).

### Asset inventory (simulated stores, real device registry logic; T0)
- `lib/platform/asset-inventory.mjs` (read-only) merges the device registry (new read-only `listByTenant` in `lib/identity/device.mjs`, no public key returned), ownership, telemetry and open tickets: per-device row and a summary (state, class, OS build, key storage, unowned, never reported, stale, critical, with open tickets). Honesty rules: hostname/osBuild/keyStorage are labelled self-reported and unattested; a device that never reported is health `unknown`, not `ok`; revoked devices keep their row but have no owner and are not counted as unowned; the note states it covers ENROLLED devices only (no network discovery: that module is not built).
- Route `GET /api/ops/assets` (staff) added to `ops-http.mjs`; still not wired into `app.mjs`.
- `tests/p7-asset-inventory.test.mjs` 5/5 + route test H8; four mutations caught (unknown->ok, revoked owner, closed tickets counted, attested=true). Two of my first-draft expectations were wrong (an unowned device really is unowned; bad tenant behaviour was undefined and is now `bad_tenant`); the code was right in the first case and defined in the second.
- All P7 tests plus the boundary guard: 92 pass, 0 fail (T0). Not done: UI, hardware inventory (CPU model, RAM size, serial: the agent does not collect them), software inventory, warranty/lifecycle, network discovery.

### 2026-12-19: second Claude's branches received; his review points handled
- PRs opened (not merged): #11 `p7/lab-t2` (9/9 re-run by me with pwsh on PATH; his first run in my shell had skipped 8 because the test looks for `pwsh` on PATH, not an env variable) and #12 `p7/entra-t3-prep` (11/11 re-run). Both only add new files; no frozen file touched; secret scan of both diffs found nothing. Everything in them is T0 and unexecuted on Windows/Hyper-V/tenant, as the author states. His Microsoft Learn statements (consent roles, P1/P2 for sign-in logs, certificates over secrets) are his reading and NOT re-checked by me.
- Review point 1 accepted: the contract scans are bypassable; label changed from `[source-proven]` to `[source-scan]` in `tests/p7-agent-contract.test.mjs` (comment only).
- Review point 2 accepted: evidence links added to the register on `p7/roadmap-security`.
- Review point 3 (session link trailer in commits of a public repo): NOT changed by me, needs the owner (see decisions).
- Review point 4: `S5-P1` intermittent, suspected fixed port 19443 (his lead, unproven). I have not touched the guard test; one failure was seen by him, none in my runs so far (single runs are not proof).
