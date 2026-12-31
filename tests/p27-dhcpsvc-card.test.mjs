/* The stopped DHCP client leaf uses the dhcp card; a disabled service is refused and never re-enabled. [simulated] */
import test from "node:test"; import assert from "node:assert/strict";
import { repairFor } from "../lib/platform/repair-cards.mjs";
import { SCENARIOS, renewDhcp, simulate } from "../lib/platform/fault-sim.mjs";
import { decide } from "../scenario-gym/lib/engine.mjs";
import { TREES } from "../scenario-gym/trees/index.mjs";

test("P27-1 N-DHCPSVC is linked to the dhcp card", () => assert.equal(repairFor("network", "N-DHCPSVC")?.id, "dhcp"));
test("P27-2 a disabled DHCP client: not this leaf, and the repair refuses without touching anything", () => {
  const r = simulate("n4_service_disabled", { trees: TREES, decide });
  assert.notEqual(r.leaf, "N-DHCPSVC");
  assert.deepEqual([r.run, r.end], ["blocked:dhcp_service_disabled", "escalate"]);
  const d = SCENARIOS.n4_service_disabled.build(), before = JSON.stringify(d);
  assert.equal(renewDhcp(d).reason, "dhcp_service_disabled"); assert.equal(JSON.stringify(d), before);
  assert.match(repairFor("network", "N-DHCPSVC").condition.en, /not disabled/);
});
