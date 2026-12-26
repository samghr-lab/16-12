/* Every execution action of the trees has exactly one route, and every route points at something that exists. Evidence: [source-proven]. */
import test from "node:test"; import assert from "node:assert/strict";
import fs from "node:fs";
import { ACTION_ROUTES, routesForLeaf } from "../lib/platform/action-routes.mjs";
import { DIRECTORY_ACTIONS } from "../lib/platform/directory-sim.mjs";
import { TREES } from "../scenario-gym/trees/index.mjs";

const actions = new Set(Object.values(TREES).flatMap((t) => t.leaves).filter((l) => l.cls === "X").flatMap((l) => l.actions || []));
const read = (f) => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");

test("P13-1 all tree actions are routed, no route is left over", () => {
  assert.deepEqual([...ACTION_ROUTES.keys()].sort(), [...actions].sort());
  for (const leaf of Object.values(TREES).flatMap((t) => t.leaves)) if (leaf.cls === "X") assert.equal(routesForLeaf(leaf).length, (leaf.actions || []).length, leaf.id);
});
test("P13-2 script routes name a repair that exists, wave letters match the script, nothing is automatic", () => {
  const wave = new Map([...read("agent/repair/VeloDesk-Wave.ps1").matchAll(/Add-VdRepair '([^']+)' @\{wave='([AB])'/g)].map((m) => [m[1], m[2]]));
  const base = /\$RepairIds=@\(([^)]*)\)/.exec(read("agent/repair/VeloDesk-Repair.ps1"))[1].match(/[a-z_]+/g);
  for (const r of ACTION_ROUTES.values()) {
    assert.ok(["employee_consent", "technician_approval", "guided_technician"].includes(r.route), r.action);
    if (r.kind === "script" && r.wave !== "done") assert.equal(wave.get(r.impl), r.wave, r.action);
    if (r.wave === "done" && r.impl !== "catalog:dns") assert.ok(base.includes(r.impl), r.action);
    if (r.kind === "directory") assert.ok(DIRECTORY_ACTIONS[r.impl], r.action);
    if (r.kind === "guided") assert.ok(r.impl.length > 8, r.action);
  }
  assert.deepEqual([...wave.keys()].sort(), [...ACTION_ROUTES.values()].filter((r) => r.kind === "script" && r.wave !== "done").map((r) => r.impl).sort());
});
test("P13-3 destructive actions are never more than written steps", () => {
  for (const a of ["reimage", "remote_wipe", "bcd_rebuild", "system_restore", "av_exception"]) assert.equal(ACTION_ROUTES.get(a).kind, "guided", a);
});
