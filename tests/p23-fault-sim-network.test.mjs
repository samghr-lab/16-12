/* Fault simulator, batch 1 (network N-4). Evidence: [simulated]. No device, no network, no Windows.
   The cross-check runs the real repair script under PowerShell with every system cmdlet faked: it proves the model and the script agree, not that either works on Windows. */
import test from "node:test"; import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { spawnSync } from "node:child_process"; import { fileURLToPath } from "node:url";
import { SCENARIOS, simulate as run, read, renewDhcp } from "../lib/platform/fault-sim.mjs";
import { decide } from "../scenario-gym/lib/engine.mjs";
import { TREES } from "../scenario-gym/trees/index.mjs";
import { repairFor } from "../lib/platform/repair-cards.mjs";
import { PWSH } from "./helpers/ps-host.mjs";

if (!PWSH && process.env.VELODESK_REQUIRE_PWSH) throw new Error("VELODESK_REQUIRE_PWSH is set but pwsh was not found");
const simulate = (id) => run(id, { trees: TREES, decide });
const DRV = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "agent/repair/tests/Drive-Repair.ps1");

test("P23-1 every scenario reaches its expected leaf, run result and ending", () => {
  for (const [id, sc] of Object.entries(SCENARIOS)) {
    const r = simulate(id);
    assert.deepEqual({ leaf: r.leaf, run: r.run, end: r.end }, { ...sc.expect }, id);
    assert.equal(r.simulated, true);
  }
});
test("P23-2 there are successes and failures, and only a renewed lease with a replying gateway is a success", () => {
  const ends = Object.keys(SCENARIOS).map((id) => simulate(id).end);
  assert.equal(ends.filter((e) => e === "verified").length, 3);
  assert.ok(ends.filter((e) => e === "escalate").length >= 8 && ends.includes("guided"));
  assert.deepEqual([simulate("n4_gateway_silent").run, simulate("n4_gateway_silent").end], ["unknown:gateway_no_reply", "escalate"]);
  assert.deepEqual([simulate("n4_relapse").run, simulate("n4_relapse").end], ["verified:address_and_gateway", "escalate"], "the script's own check is not enough");
  assert.equal(repairFor("network", "N-4").id, "dhcp");
  // a stopped DHCP client has its own leaf; the same script runs, but no repair card links that leaf yet
  assert.equal(simulate("n4_client_stopped").leaf, "N-DHCPSVC");
  assert.equal(repairFor("network", "N-DHCPSVC"), null);
});
test("P23-3 a fact that cannot be read is left out; a refusal changes nothing; only the self-assigned adapter changes", () => {
  assert.ok(!("ip_apipa" in read(SCENARIOS.n4_address_unreadable.build())));
  for (const id of ["n4_service_disabled", "n4_dhcp_off_on_adapter"]) { const d = SCENARIOS[id].build(), before = JSON.stringify(d); assert.equal(renewDhcp(d).status, "blocked"); assert.equal(JSON.stringify(d), before, id); }
  const d = SCENARIOS.n4_second_adapter_healthy.build(), wifi = JSON.stringify(d.adapters[0]); renewDhcp(d); assert.equal(JSON.stringify(d.adapters[0]), wifi);
  assert.throws(() => simulate("toString"), /unknown scenario/);
});
test("P23-4 the model agrees with the repair script on the same broken device", { skip: PWSH ? false : "pwsh not available: cross-check NOT run", timeout: 120_000 }, () => {
  let compared = 0;
  for (const [id, sc] of Object.entries(SCENARIOS)) {
    const d = sc.build();
    if (!sc.expect.run || d.server === "no_gateway") continue;   // the driver cannot express a lease without a gateway
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vd-fs-")), f = path.join(dir, "s.json");
    fs.writeFileSync(f, JSON.stringify({ repair: "dhcp", mode: "execute", consent: false, world: { elevated: true, services: { Dhcp: d.dhcpService }, adapters: d.adapters, renewWorks: d.server === "answers", gatewayReplies: d.gatewayReplies } }));
    const p = spawnSync(PWSH, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", DRV, "-Scenario", f], { encoding: "utf8", env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: "1" } });
    fs.rmSync(dir, { recursive: true, force: true });
    assert.equal(p.status, 0, id + " " + p.stderr + p.stdout);
    const out = JSON.parse(p.stdout.trim().split("\n").pop()).result;
    assert.equal(out.status + ":" + out.reason, sc.expect.run, id); compared++;
  }
  assert.equal(compared, 8);
});
