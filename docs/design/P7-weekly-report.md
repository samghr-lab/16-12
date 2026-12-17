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

**Remaining in round 1**
- S6 audit-before-action for device orders; S3 cross-device replay/revocation tests; telemetry via watch report; register updates per change.

**Not merged:** PR #9 (roadmap + register), PR #1 (import to main). `main` untouched.
