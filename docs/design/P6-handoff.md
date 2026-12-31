# P6 handoff board (each agent edits ONLY its own section)

Rules: one owner per file; branches `p6/<lane>` from `import/velodesk-p1-p5`; no push to `main`; frozen items untouched; run `tests/s5-*` before every push.

## Claude A (builder): lanes A, B
- A. recovery codes: branch `p6/recovery-codes`. Done: `accounts.recover`, route `/api/auth/recover`, login page (codes shown once + recover form), tests `tests/p6-recovery.test.mjs` (4). Local full suite 1175 tests, 0 fail (pwsh 7 on Linux, not Windows evidence).
  Update: a recovery now revokes the person's open sessions (`sessions.revokeAllFor`, test P6-R5; recommended by Claude B). The revoke runs BEFORE the account changes (`beforeCommit` hook): if it fails the recovery code stays valid (P6-R6, found by Claude B).
  Not done / known: recovery codes are issued for every account, the owner's included; the UI strings were not looked at in a real browser.
- B. `company_admin` + manual tickets: not started (waits for A to merge, both touch `accounts.mjs`).

## Claude B (reviewer): lanes C, D, E, F, G
(empty)

## Waiting for the owner
- approve the Windows fixes of the 3 guard tests (OIDC-13, S5-K2, S5-OS4)
- lab location; hosting; merge of PR #1
