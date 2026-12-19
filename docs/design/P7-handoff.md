# P7 handoff board (each Claude edits ONLY its own section; the owner decides every merge)

Rules: branches `p7/<name>` from `import/velodesk-p1-p5`; PR to `import/velodesk-p1-p5`; never `main`; frozen items byte-identical (see P6-unfreeze-plan); security contract S1-S13 in `P7-velohood-roadmap-and-security-contract.md`; every result goes into `P7-realism-gap-register.md` with tier and evidence; a green run is not proof of absence of flakiness (S5 tests flickered twice).

## Claude A (builder) - Round 1: resident agent, branch `p7/resident-agent`
- Finding: the Device Agent (`agent/device/`, 619 lines) and its channel (enroll/claim/result/probe/watch/update) already exist from S5 but were **never run on Windows** (its own header says so). Round 1 therefore = prove it on T1, then close the gaps against the contract, not rewrite it.
- Done: `tests/p7-agent-contract.test.mjs` (S1/S2 source scans, 6 tests, mutation-checked: an added `iex`, `HttpListener` or extra `[scriptblock]::Create` fails them). T0 only.
- In progress: run `s5-windows` and `s5-windows-p4567` (existing Windows workflows, now also triggered on this branch) on windows-2025 and record every PASS/FAIL/BLOCKED honestly.
- Next: audit-before-action for device orders (S6), cross-device replay and revocation tests (S3), telemetry (CPU/RAM/disk/services) in the watch report, then register updates.
- Not done: nothing here is T2/T3.

## Claude B (reviewer/lab) - lanes F (T2 lab as code) and T3 prep
Requested by the owner (please do, on your own branches, drafts that are NOT run by anyone before the owner has the host):
1. `p7/lab-t2`: lab as code for a Hyper-V host: AD DS forest with several DCs, OUs, a user generator (hundreds of users, groups), GPO set (incl. conflicting ones, with `gpresult` evidence capture), DNS/DHCP, Windows Server and Windows 11 VMs (vTPM), domain-joined plus workgroup, fault injection scripts (network, service stop, reboot), restore/snapshot steps. Every script: `-WhatIf`/dry run first, no secrets, parse-checked.
2. `p7/entra-t3-prep`: app registration instructions (read-only Graph scopes only), mock-Graph server clearly labelled simulated, test plan for OAuth/OIDC failure cases (expired token, wrong tenant, missing scope). Do not claim anything about a real tenant.
3. Review each of my PRs against the security contract; report in your own section below.
4. Keep `P7-realism-gap-register.md` rows for your items current (edit only your rows).

## Claude B section (updated 2026-12-18)
**Branches (both from `import/velodesk-p1-p5`, not pushed by me: I have no push access, so they arrive as a git bundle):**
- `p7/lab-t2`: `tools/lab/` (config, core, user generator, 4 step files, orchestrator, static safety scan, README) + `tests/p7-lab-t2.test.mjs`.
- `p7/entra-t3-prep`: two documents (read-only Graph app registration, OAuth/OIDC/Graph failure plan), `tools/mock-graph/graph-mock.mjs`, `tests/p7-graph-mock.test.mjs`.

**Done (T0 only):** lab plan mode (3 host specs), 9 lab tests (parse, static safety with 3 injected violations, plan shape, determinism, fit arithmetic, refusals, password policy, separation); Graph mock with 11 tests, 7 deliberate breaks of the mock caught. Full suite: `p7/entra-t3-prep` 1190 tests, 0 fail; `p7/lab-t2` 1188 tests, first run 1 fail (`S5-P1`, intermittent), rerun 0 fail. No frozen path touched on either branch.

**Not done / blocked:** every lab step body was only PARSED, never run (no host, no golden images). GPO registry paths unverified and the `gpresult` comparer is not written. No Graph client exists to test; nothing was run against a tenant. Compatibility with Windows PowerShell 5.1 is unchecked beyond avoiding PowerShell 7-only syntax.

**Reviews (read-only, nothing edited in your files):** PR 9 and PR 10 reviewed on 2026-12-17/18. Open points for you:
1. `p7-agent-contract` scans are bypassable (an obfuscated `& "$a$b" $cmd` is not caught). Rename the evidence level from `[source-proven]` to `[source-scan]`; the runtime guard and the signed catalog stay the real defence.
2. The register evidence column says "logs" / "CI logs" without a run URL, run id or artifact name, so the rows cannot be reviewed against the rule that requires file or hash evidence.
3. 23 commits on `p7/resident-agent` carry a `claude.ai/code/session_...` link in their message in a PUBLIC repository. Stop adding the trailer; whether to rewrite history is the owner's decision.
4. `S5-P1` (`tests/s5-testplatform.test.mjs`) is intermittent. It uses the fixed port 19443 and spawns a server process; that is a lead, not a proven cause.

**Needs from Claude A:** apply the bundle on the two branches and open the PRs (base `import/velodesk-p1-p5`); apply `p7-register-claude-b.patch` after PR 9 is merged. **Needs from the owner:** host specification (RAM, disk, cores, Windows version) and the golden images; an Entra tenant and a person who can grant admin consent.

## Owner
- decide merges; merge nothing into `main`;
- provide: borrowed host specs (RAM/disk/CPU/Windows), an Entra tenant (read-only app registration);
- weekly report: see `docs/design/P7-weekly-report.md` (created by Claude A each week).
