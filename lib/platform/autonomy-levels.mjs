/* P7 Autonomy levels 0-5 per fix card (contract S12). [simulated T0: pure rules, no I/O].
   Level is DERIVED from evidence, never set by hand, and is capped by the company's Policy Matrix.
     0 observe   : the platform only watches and records
     1 recommend : guidance text for the employee / technician
     2 prepare   : may run a Dry Run (no change) and show Before/After preview
     3 approved  : may run the fix after a technician/lead approval (APPROVAL_L2)
     4 automatic : may run without approval: needs the AUTO_L1 gate fully open (card + verified_windows + owner confirmation + company mode)
     5 proactive : level 4 plus starting WITHOUT an employee request: needs proofLevel field_proven and PROACTIVE_AUTO
   Level 5 is NOT unconstrained: every level keeps the same signed catalog, the same device scope, Dry Run + Before/After, rollback, strict audit, a rate cap and a kill switch.
   A `simulation` proof never raises a card above level 3: simulated evidence cannot authorise automatic action on real machines. */
import { evaluateAutoL1 } from "../business/auto-gate.mjs";
import { resolveMode } from "../business/policy-matrix.mjs";
import { platformFloor } from "../business/pool-index.mjs";
export const INVARIANTS = Object.freeze({ signedCatalogOnly: true, deviceScopeOnly: true, dryRunFirst: true, beforeAfter: true, rollbackDefined: true, strictAudit: true, rateCapPerDevicePerDay: 3, killSwitch: true, unconstrained: false });
const lv = (level, name, can, needs) => Object.freeze({ level, name, can: Object.freeze(can), needs: Object.freeze(needs), ...INVARIANTS });
export const LEVELS = Object.freeze([
  lv(0, "observe", ["watch", "record"], []),
  lv(1, "recommend", ["guide"], ["card_exists"]),
  lv(2, "prepare", ["guide", "dry_run"], ["card_exists", "valid_card"]),
  lv(3, "approved", ["guide", "dry_run", "run_after_approval"], ["valid_card", "approval_floor_allows"]),
  lv(4, "automatic", ["guide", "dry_run", "run_after_approval", "run_without_approval"], ["valid_card", "verified_windows", "owner_confirmed", "company_mode_auto", "device_scope"]),
  lv(5, "proactive", ["guide", "dry_run", "run_after_approval", "run_without_approval", "start_without_request"], ["valid_card", "field_proven", "owner_confirmed", "company_mode_proactive", "device_scope"]),
]);
/* -> { fixId, level, name, simulated, maxByEvidence, cappedBy, missing } */
export function levelFor(fixId, { card, confirmed, matrix, indexPath, ref, simulation = false } = {}) {
  const out = (level, extra = {}) => ({ fixId, level, name: LEVELS[level].name, simulated: simulation === true, ...extra });
  if (!card || card.fixId !== fixId) return out(card ? 1 : 0, { missing: ["card_incomplete"], cappedBy: "evidence" });
  const g4 = evaluateAutoL1(fixId, { card, confirmed, matrix, indexPath, ref, simulation: false });
  const g5 = evaluateAutoL1(fixId, { card, confirmed, matrix, indexPath, ref, simulation: false, proactive: true });
  const floor = platformFloor({ indexPath: indexPath === undefined ? "AUTO" : indexPath, card });
  const mode = resolveMode({ matrix, route: floor.route, fixId, ...(ref || {}) }).mode;
  const complete = !g4.missing.includes("card_incomplete");
  let evidenceLevel = complete ? (floor.route === "GUIDED" || floor.route === "ESCALATE" ? 2 : 3) : 1;
  if (g5.open) evidenceLevel = 5; else if (g4.open) evidenceLevel = 4;
  if (simulation === true && evidenceLevel > 3) evidenceLevel = 3;
  const order = ["DISABLED", "GUIDE_ONLY", "APPROVAL_L2", "AUTO_L1", "PROACTIVE_AUTO"];
  const modeCap = [0, 1, 3, 4, 5][order.indexOf(mode)];
  const level = Math.min(evidenceLevel, modeCap);
  return out(level, { maxByEvidence: evidenceLevel, cappedBy: modeCap < evidenceLevel ? "company_mode" : simulation === true && evidenceLevel === 3 && (g4.open || g5.open) ? "simulation" : "evidence", missing: level < 4 ? g4.missing : [] });
}
export const canDo = (levelResult, capability) => !!levelResult && LEVELS[levelResult.level].can.includes(capability);
/* maturity table over a set of cards (what the dashboard / a test reads) */
export function maturityTable(cards, ctx = {}) { return Object.values(cards || {}).map((c) => levelFor(c.fixId, { ...ctx, card: c })).sort((a, b) => b.level - a.level || a.fixId.localeCompare(b.fixId)); }
