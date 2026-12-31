import test from "node:test";import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { CATALOG, IDS, byId } from "../lib/fix/catalog.mjs";
test("generated files are up to date with lib/fix/catalog.mjs (run: node tools/build-fix.mjs)", () => {
  const r = spawnSync(process.execPath, ["tools/build-fix.mjs", "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
});
test("the repair list is exactly the 8 reviewed fixes (no silent expansion)", () => {
  assert.deepEqual([...IDS], ["dns", "network", "slow", "audio", "explorer", "sfc", "printer", "update"]);
  assert.equal(new Set(IDS).size, IDS.length);
});
test("server catalog matches", async () => {
  const s = await import("../netlify/functions/_catalog.js");
  assert.deepEqual([...s.IDS], [...IDS]);
  for (const f of CATALOG) assert.ok(s.HINTS.includes(f.id + "=" + f.when));
});
