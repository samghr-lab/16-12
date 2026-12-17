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

## Claude B section
(empty)

## Owner
- decide merges; merge nothing into `main`;
- provide: borrowed host specs (RAM/disk/CPU/Windows), an Entra tenant (read-only app registration);
- weekly report: see `docs/design/P7-weekly-report.md` (created by Claude A each week).
