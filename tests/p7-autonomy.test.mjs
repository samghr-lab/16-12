/* P7 S12 autonomy levels. Evidence: [simulated] T0, pure rules, wave-1 cards. */
import test from "node:test"; import assert from "node:assert/strict";
import { LEVELS, INVARIANTS, levelFor, canDo, maturityTable } from "../lib/platform/autonomy-levels.mjs";
import { WAVE1_CARDS } from "../lib/business/wave1-cards.mjs";
const dns = WAVE1_CARDS.dns, M = (mode) => ({ version: 1, default: "APPROVAL_L2", entries: { "fix:dns": mode } });
const field = { ...dns, proofLevel: "field_proven" };
test("P7-L1 six levels, each carries the same hard invariants; level 5 is not unconstrained", () => {
  assert.equal(LEVELS.length, 6); LEVELS.forEach((l, i) => assert.equal(l.level, i));
  for (const l of LEVELS) { assert.equal(l.unconstrained, false); assert.equal(l.signedCatalogOnly, true); assert.equal(l.dryRunFirst, true); assert.equal(l.strictAudit, true); assert.equal(l.killSwitch, true); assert.ok(l.rateCapPerDevicePerDay >= 1); }
  assert.equal(INVARIANTS.unconstrained, false);
  assert.ok(!LEVELS[5].can.some((c) => /admin|any|shell|command|exec/i.test(c)), "no capability names an open-ended permission");
  for (let i = 3; i < 6; i++) assert.ok(LEVELS[i].can.length >= LEVELS[i - 1].can.length, "levels only add capabilities");
});
test("P7-L2 level is derived from evidence: no card = 0; draft card = 1; complete card with default matrix = 3", () => {
  assert.equal(levelFor("nope", {}).level, 0);
  assert.equal(levelFor("apipa_dhcp", { card: WAVE1_CARDS.apipa_dhcp }).level, 1);
  assert.equal(levelFor("dns", { card: dns }).level, 3);
});
test("P7-L3 level 4 needs card + verified proof + owner confirmation + company AUTO_L1 mode; drop any one and it falls", () => {
  const ok = { card: dns, confirmed: { dns: true }, matrix: M("AUTO_L1") }; const r = levelFor("dns", ok);
  if (dns.proofLevel === "verified_windows" || dns.proofLevel === "field_proven") assert.equal(r.level, 4); else assert.equal(r.level, 3);
  assert.equal(levelFor("dns", { ...ok, confirmed: {} }).level, 3);
  assert.equal(levelFor("dns", { ...ok, matrix: M("APPROVAL_L2") }).level, 3);
  assert.equal(levelFor("dns", { ...ok, matrix: M("DISABLED") }).level, 0); assert.equal(levelFor("dns", { ...ok, matrix: M("GUIDE_ONLY") }).level, 1);
});
test("P7-L4 level 5 needs field_proven AND PROACTIVE_AUTO; verified_windows alone stops at 4", () => {
  const c = { confirmed: { dns: true } };
  assert.ok(levelFor("dns", { card: field, ...c, matrix: M("PROACTIVE_AUTO") }).level >= 4);
  const r5 = levelFor("dns", { card: field, ...c, matrix: M("PROACTIVE_AUTO") });
  if (r5.level === 5) assert.ok(canDo(r5, "start_without_request")); assert.ok(!canDo(levelFor("dns", { card: field, ...c, matrix: M("AUTO_L1") }), "start_without_request"));
  const v = levelFor("dns", { card: { ...dns, proofLevel: "verified_windows" }, ...c, matrix: M("PROACTIVE_AUTO") }); assert.ok(v.level <= 4);
});
test("P7-L5 simulation evidence never lifts a card above level 3 and is labelled", () => {
  const r = levelFor("dns", { card: field, confirmed: { dns: true }, matrix: M("PROACTIVE_AUTO"), simulation: true });
  assert.ok(r.level <= 3); assert.equal(r.simulated, true); assert.ok(!canDo(r, "run_without_approval"));
});
test("P7-L6 company can only tighten: a stricter matrix lowers the level, never raises it", () => {
  const base = levelFor("dns", { card: field, confirmed: { dns: true }, matrix: M("PROACTIVE_AUTO") }).level;
  for (const m of ["AUTO_L1", "APPROVAL_L2", "GUIDE_ONLY", "DISABLED"]) assert.ok(levelFor("dns", { card: field, confirmed: { dns: true }, matrix: M(m) }).level <= base);
  assert.equal(levelFor("dns", { card: field, confirmed: { dns: true }, matrix: { version: 9 } }).level <= 3, true, "an invalid matrix falls back to the default and cannot open automatic levels");
});
test("P7-L7 maturity table over all 16 wave-1 cards: only cards with a signature can exceed 1, and no unconfirmed card exceeds 3", () => {
  const t = maturityTable(WAVE1_CARDS, {}); assert.equal(t.length, Object.keys(WAVE1_CARDS).length);
  for (const r of t) { if (!WAVE1_CARDS[r.fixId].ownerSignature) assert.ok(r.level <= 1, r.fixId + " draft must stay <=1"); assert.ok(r.level <= 3, r.fixId + " unconfirmed must stay <=3"); }
});
