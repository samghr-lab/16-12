/* The spooler is never restarted by the platform without the four checks of the tree (decision-tree-printer-v1.md, PR-L3). Evidence: [simulated]. */
import test from "node:test"; import assert from "node:assert/strict";
import { SPOOLER_CHECKS, spoolerCleared } from "../lib/platform/spooler-checks.mjs";
import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createLabRepair } from "../lib/platform/lab-repair.mjs";
import { createAlertTickets } from "../lib/platform/mon-alert-tickets.mjs";
import { createSimJourney } from "../lib/platform/sim-journey.mjs";
import { createTelemetryService } from "../lib/platform/mon-telemetry.mjs";
import { createMemoryStore } from "../lib/store/cas-store.mjs";
import { NO_KILL_SWITCH } from "../lib/platform/kill-switch.mjs";
import { world, T } from "./helpers/attack-world.mjs";

const ALL = Object.fromEntries(SPOOLER_CHECKS.map((k) => [k, true]));

test("P24-1 only four explicit yes answers clear the spooler", () => {
  assert.equal(SPOOLER_CHECKS.length, 4); assert.equal(spoolerCleared(ALL), true);
  for (const k of SPOOLER_CHECKS) for (const v of [false, undefined, "true", 1]) assert.equal(spoolerCleared({ ...ALL, [k]: v }), false, k + "=" + v);
  for (const none of [null, undefined, {}, true, Object.create(ALL)]) assert.equal(spoolerCleared(none), false);
});

async function lab(spoolerChecks) {
  const w = await world(), desk = createNativeDesk({ store: w.store, tenantId: T, now: w.now });
  const l = createLabRepair({ killSwitch: NO_KILL_SWITCH, store: w.store, deskFor: () => desk, token: "t".repeat(40), now: w.now, ...(spoolerChecks ? { spoolerChecks } : {}) });
  const t = await desk.openRaw({ description: "printer", requester: { personId: w.P.emp }, openedBy: w.P.emp }); await desk.escalate(t.ticketId, ["needs_triage"]);
  const ask = (repair = "spooler") => l.request({ tenantId: T, ticketId: t.ticketId, repair, consent: true, personId: w.P.lead1 });
  return { l, ask, state: async () => (await desk.get(t.ticketId)).record.state };
}

test("P24-2 lab path: with no source for the checks (the real composition) a spooler run is refused and nothing moves", async () => {
  for (const provider of [undefined, async () => null, async () => ({ ...ALL, no_repeated_crash: false }), async () => { throw new Error("down"); }]) {
    const s = await lab(provider), r = await s.ask();
    assert.deepEqual([r.ok, r.error, r.status], [false, "spooler_checks_missing", 409]);
    assert.equal(await s.l.claim(), null); assert.equal(await s.state(), "ESCALATED_L2");
    assert.equal((await s.ask("audio")).ok, true, "other repairs are not touched");
  }
});
test("P24-3 lab path: the checks are asked again at hand-out, and a job that lost them is cancelled for good", async () => {
  let now = ALL; const s = await lab(async () => now);
  assert.equal((await s.ask()).ok, true); now = { ...ALL, no_job_in_progress: false };
  assert.equal(await s.l.claim(), null); now = ALL; assert.equal(await s.l.claim(), null);
});

async function journey(matrix) {
  const store = createMemoryStore(), tenantId = "company-a", desk = createNativeDesk({ store, tenantId }), telemetry = createTelemetryService({ store }), alertTickets = createAlertTickets({ store, tenantId, desk });
  const deviceId = "dv_" + "1".repeat(32), devices = { listByTenant: async () => [{ deviceId, hostname: "sim-pc-01", simulated: true, state: "active" }] };
  const j = createSimJourney({ store, tenantId, devices, desk, telemetry, alertTickets, killSwitch: NO_KILL_SWITCH, auditStrict: async () => {}, ...(matrix ? { matrixFor: async () => matrix() } : {}) });
  await telemetry.ingest({ tenantId, deviceId, source: "synthetic", facts: { disk_used_pct: 40, services: [{ name: "Spooler", state: "running" }] } });
  const lead = { personId: "p-lead", role: "lead" }, tech = { personId: "p-tech", role: "technician" };
  const fault = async (extra = {}) => (await j.fault({ actor: tech, deviceId, repair: "spooler", ...extra })).ticketId;
  return { j, lead, tech, fault };
}

test("P24-4 journey path: a failed or unreadable check stops the request; the same ticket goes on once all four hold", async () => {
  const s = await journey();
  for (const failedCheck of ["no_job_in_progress", "no_continuous_sender", "no_repeated_crash", "unreadable"]) {
    const ticketId = await s.fault({ failedCheck });
    assert.equal((await s.j.request({ actor: s.tech, ticketId })).error, "spooler_checks_missing", failedCheck);
    assert.equal((await s.j.run({ actor: s.tech, ticketId })).ok, false);
  }
  const ticketId = await s.fault(); assert.equal((await s.j.request({ actor: s.tech, ticketId })).ok, true);
});
test("P24-5 journey path: a check that fails after the approval stops the run, and company policy is the fourth check", async () => {
  let mode = "APPROVAL_L2"; const s = await journey(() => ({ version: 1, default: "APPROVAL_L2", entries: { "leaf:printer:PR-L3": mode } }));
  const ticketId = await s.fault();
  assert.equal((await s.j.request({ actor: s.tech, ticketId })).ok, true); assert.equal((await s.j.decide({ actor: s.lead, ticketId, approve: true })).ok, true);
  await s.fault({ failedCheck: "no_job_in_progress" });
  assert.equal((await s.j.run({ actor: s.tech, ticketId })).error, "spooler_checks_missing");
  await s.fault(); mode = "DISABLED";
  assert.equal((await s.j.run({ actor: s.tech, ticketId })).error, "spooler_checks_missing");
  mode = "APPROVAL_L2"; assert.equal((await s.j.run({ actor: s.tech, ticketId })).stage, "awaiting_user", "the approval was not spent by the refusals");
});
