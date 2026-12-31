// Cross-system scenarios on the integrated estate in world.mjs. The real VeloDesk code (/audit analysis, /health collector + checks,
// scenario-gym decision trees) is pointed at views of ONE shared world, and its findings are compared with ground truth computed
// from the world itself. Result is [simulated]; assumptions are marked in world.mjs.
//   node --test tests/sim/world.sim.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorld } from "./world.mjs";
import { startSim, GRAPH } from "./lib/graph-sim.mjs";
import { decide } from "../../scenario-gym/lib/engine.mjs";
import { TREES } from "../../scenario-gym/trees/index.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ctx = {}; vm.createContext(ctx); vm.runInContext(fs.readFileSync(path.join(ROOT, "public/audit/analysis.js"), "utf8"), ctx);
const { analyze } = ctx.VDAudit;
await import("../../public/health/checks.js"); await import("../../public/health/graph.js");
const { VDChecks: C, VDGraph: G } = globalThis;

const audit = (w) => analyze(w.adExport(), w.entraExport(), 90, 0, w.now());
const who = (r, k) => new Set(r.F.filter((f) => f.k === k).map((f) => f.who));
const eq = (label, a, b) => assert.deepEqual([...a].sort(), [...b].sort(), label);
async function health(w) {
  const g = w.graphScenario(), sim = await startSim({ securityDefaults: g.securityDefaults, tenant: g.tenant });
  try { const facts = await G.collectFacts("test-token", (url, opt) => fetch(url.replace(GRAPH, sim.base), opt)); return { facts, by: Object.fromEntries(C.run(facts).map((r) => [r.id, r])) }; }
  finally { sim.close(); }
}
const names = (w, seg) => w.W.devices.filter((d) => d.segment === seg).map((d) => d.name);

test("WORLD-01 offboarding lag: AD disabled now, Entra only after the 30-min sync; /audit and /health see the right state at each moment", async () => {
  const w = createWorld({ users: 60 }); w.disableUser("u5");
  let r = audit(w); eq("audit leaver gap before sync", who(r, "leaver"), w.oracle().leaverGap); assert.ok(who(r, "leaver").has("u5@corp.local"));
  let h = await health(w); assert.equal(h.by["vd.unused_licenses"].status, "pass", "still enabled in Entra, so no wasted license yet");
  w.advance(35);
  r = audit(w); assert.equal(who(r, "leaver").size, 0); assert.equal(w.oracle().leaverGap.size, 0);
  h = await health(w); assert.equal(h.by["vd.unused_licenses"].status, "fail"); assert.equal(h.by["vd.unused_licenses"].n, 1); assert.ok(h.by["vd.unused_licenses"].sample.includes("u5@corp.com"));
});

test("WORLD-02 GPO change reaches every device with a path to a DC, and exactly the devices without one stay stale; recovery after the path returns", () => {
  const w = createWorld({ users: 100 }); w.editGpo("gpo-baseline", { screenLockMin: 5 }); w.advance(130);
  const remote = names(w, "Remote"); eq("stale GPO devices = remote workers", w.oracle().staleGpoDevices, remote);
  for (const n of [...names(w, "HQ"), ...names(w, "Branch")]) assert.equal(w.device(n).gpoSettings.screenLockMin, 5, n);
  for (const n of remote) { assert.equal(w.device(n).gpoSettings.screenLockMin, 10, n); assert.ok(w.device(n).lastGpoRefreshMin > 120, n); }
  w.setNet("Remote", { dc: true }); w.advance(130); assert.equal(w.oracle().staleGpoDevices.size, 0);
});

test("WORLD-03 Branch WAN outage for 8 days: signatures go stale there only, a threat is missed there but caught at HQ; recovery restores protection", () => {
  const w = createWorld({ users: 40 }); const branch = names(w, "Branch"), hq = names(w, "HQ");
  w.setNet("Branch", { dc: false, internet: false }); w.advance(8 * 24 * 60);
  for (const n of branch) assert.ok(w.device(n).defender.sigAgeH >= 168, n + " sigAge " + w.device(n).defender.sigAgeH);
  for (const n of hq) assert.ok(w.device(n).defender.sigAgeH <= 8, n);
  eq("stale signature devices = branch", w.oracle().staleSigDevices, branch);
  assert.equal(w.infect(branch[0], "Trojan:Win32/Test"), false, "stale signatures: threat stays active");
  assert.equal(w.infect(hq[0], "Trojan:Win32/Test"), true, "fresh signatures: quarantined");
  w.editGpo("gpo-baseline", { defenderRealtime: false }); w.advance(130);
  assert.equal(w.infect(hq[1], "Trojan:Win32/Test"), false, "real-time protection switched off by GPO: not caught even with fresh signatures");
  w.setNet("Branch", { dc: true, internet: true }); w.advance(8 * 60 + 10);
  for (const n of branch) assert.ok(w.device(n).defender.sigAgeH <= 8, n + " recovered");
});

test("WORLD-04 world state -> scenario-gym tree decision (sign-in tree): unreachable DC, locked, expired, disabled, clock skew", () => {
  const w = createWorld({ users: 30 }), go = (name) => decide({ entry: "signin", symptom: "none", facts: w.gymFacts(name) }, TREES);
  const nodc = go("PC-U1"); assert.equal(nodc.trail[0], "S-NODC", "remote worker without a DC path"); console.log("\nWORLD-04 S-NODC continues into:", JSON.stringify({ tree: nodc.tree, leaf: nodc.leaf, cls: nodc.cls, reason: nodc.reason, actions: nodc.actions }));
  w.lockUser("u2"); let d = go("PC-U2"); assert.equal(d.leaf, "S-LOCKED"); assert.ok(d.actions.includes("sd_task:unlock"));
  w.expirePassword("u3"); d = go("PC-U3"); assert.equal(d.leaf, "S-EXPIRED"); assert.ok(d.actions.includes("sd_task:pw_reset"));
  w.disableUser("u4"); d = go("PC-U4"); assert.equal(d.leaf, "S-DISABLED"); assert.equal(d.cls, "E");
  w.setClockSkew("PC-U5", 900); d = go("PC-U5"); assert.equal(d.leaf, "S-CLOCK"); assert.ok(d.actions.includes("time_sync"));
});

test("WORLD-05 full estate: /audit, /health and the world agree on the same planted problems, before and after the sync", async () => {
  const w = createWorld({ users: 200, cloudAdmins: 4, guests: 3, dormant: 10, noMfa: 12 });
  for (let i = 100; i < 106; i++) w.disableUser("u" + i);                       // 6 leavers, pre-sync
  const O = w.oracle(); assert.equal(O.leaverGap.size, 6); assert.equal(O.dormant.size, 10); assert.equal(O.noMfa.size, 16);
  let r = audit(w);
  eq("audit leaver", who(r, "leaver"), O.leaverGap); eq("audit dormant", who(r, "dormant"), O.dormant); eq("audit nomfa", who(r, "nomfa"), O.noMfa);
  assert.equal(r.stats.users, 204); assert.equal(r.stats.guests, 3);
  let { facts, by } = await health(w);
  assert.equal(facts.users.length, 207); assert.equal(by["vd.mfa_coverage"].n, 16); assert.equal(by["vd.dormant_accounts"].n, 10); assert.equal(by["vd.unused_licenses"].n, O.unusedLicenses.size);
  assert.match(by["vd.priv_holders"].obs, /^4 Global/); assert.match(by["vd.guests"].obs, /3 guest/);
  w.advance(40); const O2 = w.oracle(); r = audit(w); ({ by } = await health(w));
  assert.equal(O2.leaverGap.size, 0); assert.equal(who(r, "leaver").size, 0);
  assert.equal(O2.unusedLicenses.size, 16); assert.equal(by["vd.unused_licenses"].n, 16, "6 synced-disabled leavers + 10 dormant");
  const seg = (s) => names(w, s).length; assert.deepEqual([seg("HQ"), seg("Branch"), seg("Remote")], [160, 20, 20]);
  console.log("\nWORLD-05 agreement (audit / health / oracle): leavers 6/-/6, dormant 10/10/10, no-MFA 16/16/16, unused licenses -/16/16 after sync; devices HQ160 Branch20 Remote20");
});
