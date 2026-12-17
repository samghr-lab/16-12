# P6: controlled unfreeze of the frozen items — before, during, after

Status: **plan only; nothing is unfrozen.** Every step needs the owner's written approval first. Written for the reviewing Claude to check.

## 0. What "frozen" means in this repo (read from the code)
| Item | How it is guarded today |
|---|---|
| Decision trees v10 (`scenario-gym/trees`) | `tests/p4.test.mjs` P4-P1: `git diff --quiet HEAD -- public/demo public/fix lib/fix scenario-gym/trees public/MANIFEST.json`; plus `tests/scenario-gym.test.mjs`, `holdout.test.mjs`, p2/p3 tests read the trees |
| `/demo` (`public/demo`) | same P4-P1 git guard |
| The 8 fixes (`lib/fix/*`: catalog, agent-result, result-v3, result-v4, evidence ...) | P4-P1 git guard + `tests/fix-registry.test.mjs` |
| Old agent `public/fix/VeloDesk-Agent.ps1` | P4-P1 git guard + `S5-DM4` (sha256 pin) + `agent-separation` |
| `public/MANIFEST.json` | sealed with the **owner key** (`tools/seal.mjs`, tests `attack-b1`, `attack-fuzz`): changing a tracked file without re-sealing breaks them |
| EndpointAgent core (`agent/endpoint/VeloDesk-EndpointAgent.ps1`) | `S5-DM4` sha256 pin; precedent: the pin was moved once, with the owner's approval dated 2026-12-10 (DNS application-path measurement), old pin kept in a comment |

Honest note: P4-P1 compares to `HEAD`, so a *committed* change passes it. The real protection is review and the sha pins, not that test. The plan therefore does not rely on it.

## 1. Why in-place edits are the wrong tool
A frozen file is evidence: results, signatures and tests were produced against exactly those bytes. Editing it in place makes older evidence refer to bytes that no longer exist. Adding a **new versioned layer** keeps the old evidence valid and lets both be compared.

## 2. Decision per item (recommended path, owner decides)
| Item | Recommended | Why | Needs |
|---|---|---|---|
| Trees v10 | **add `v11` beside v10**; leaves get new ids only for added/changed leaves; v10 untouched | gap found: 115 executable leaves, 32 mapped to a card | owner approval; gym + holdout re-run on v11; mapping table old leaf -> new leaf |
| `lib/fix` (the 8) | **new catalog module that imports the old one and adds cards**; never edit `catalog.mjs` | cards for the other 83 executable leaves and 26 identity (B) leaves | owner approval per added fix; each card needs a proven Windows run before it leaves `classified` |
| result-v3 | **keep**; v4 already exists beside it | verifiers must keep reading old signed results | nothing to unfreeze |
| Old agent v3 | **keep, no edit**; announce a retirement date; the v4 agent is the supported one | clients may still hold v3 results | owner decides the retirement date |
| `/demo` | **keep** | not part of the product path | nothing |
| `MANIFEST.json` | re-seal only when a tracked file is *added or changed*, by the owner with the owner key | the seal is the tamper check | owner key (never on this server) |

## 3. BEFORE any unfreeze (all must be true)
1. Written approval from the owner naming the item, the reason and the new version (append to `docs/design/UNFREEZE-LOG.md`: date, item, old sha256, new sha256, approver).
2. A green baseline recorded: full suite + `windows-package` on windows-2025 + `endpoint-agent`, with the commit sha.
3. A branch per item (`p6/unfreeze-<item>`), never on the integration branch directly.
4. A written list of tests expected to change and why; no test may be weakened (assertions stay, only pins/paths move, each with the old value kept in a comment, as done on 2026-12-10).
5. Rollback = revert the branch; old version still present, so nothing to rebuild.
6. Lab ready if the item touches device behaviour (a fix card cannot be promoted without a real Windows run).

## 4. DURING (per item)
1. Add the new version; leave the old file byte-identical (`git diff` of the old path must be empty).
2. Add tests for the new version first (what it must do, what it must refuse).
3. Mapping/compatibility test: every old leaf/fix still resolves; every new leaf has an owner-visible classification (A device, B identity, S server, C guided, D escalate) **and a risk level** (R1 read/easy undo, R2 changes settings, R3 destructive: reimage, system_restore, bcd_rebuild, driver_rollback, kb_uninstall, outlook_profile_new). Unclassified is the default, never A.
4. Maturity gate per card: suggested -> with approval -> automatic. Promotion only with recorded real-Windows evidence; today only `dns` is verified, so only `dns` may be automatic.
5. Measure AI accuracy on the known-answer holdout set before the router is allowed to choose among the new leaves (today 3/17 on unseen text; fixedAnyway 0).

## 5. AFTER
1. Re-run: full suite (Linux), `windows-package` and `endpoint-agent` (windows-2025). Record numbers and sha; one green run is not proof for the known S5 flakiness, repeat before merging to `main`.
2. Move the sha pins in the guard tests **only** for the changed item, old value kept in a comment, approval date cited.
3. Owner re-seals `MANIFEST.json` if a tracked file changed.
4. Update `UNFREEZE-LOG.md`, `docs/design/P6-handoff.md`, and the leaf inventory (re-run `node tools/inventory-leaves.mjs`; numbers must be re-read, not assumed).
5. Merge into the integration branch by PR after the other Claude's review; `main` only on the owner's explicit order.
6. Keep v10 / v3 readable until the retirement date; no deletion in this phase.

## 6. What this plan does not decide
The retirement date of v3, which leaves get new cards first, and who holds the owner key for sealing. These are the owner's.
