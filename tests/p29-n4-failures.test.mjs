/* N-4 journey, batch 2 (failure paths). Evidence: [simulated] one process, in-memory store, real kill switch and desk; P29-9 over loopback HTTP. No Windows, no network fault, nothing runs on any computer. */
import test from "node:test"; import assert from "node:assert/strict";
import { boot, client } from "./helpers/app-harness.mjs";
import { createMemoryStore } from "../lib/store/cas-store.mjs";
import { scopedStore } from "../lib/store/tenant-store.mjs";
import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createAlertTickets } from "../lib/platform/mon-alert-tickets.mjs";
import { createTelemetryService } from "../lib/platform/mon-telemetry.mjs";
import { createSimJourney, APPROVAL_TTL_MS } from "../lib/platform/sim-journey.mjs";
import { createKillSwitch } from "../lib/platform/kill-switch.mjs";
import { decide } from "../scenario-gym/lib/engine.mjs";
import { TREES } from "../scenario-gym/trees/index.mjs";

const lead = { personId: "p-lead-11", role: "lead" }, tech = { personId: "p-tech-22", role: "technician" }, emp = { personId: "p-employee-77", role: "employee" };
function unit() {
  let clock = Date.parse("2026-01-10T09:00:00Z"); const now = () => (clock += 10), events = [];
  const store = createMemoryStore(), tenantId = "company-a", desk = createNativeDesk({ store, tenantId, now }), telemetry = createTelemetryService({ store, now });
  const deviceId = "dv_" + "1".repeat(32), devices = { listByTenant: async () => [{ deviceId, hostname: "sim-pc-01", simulated: true, state: "active" }] };
  const killSwitch = createKillSwitch({ store, auditStrict: async () => {}, now });
  const journey = createSimJourney({ store, tenantId, devices, desk, telemetry, alertTickets: createAlertTickets({ store, tenantId, desk, now }), killSwitch, auditStrict: async () => {}, audit: (e) => events.push(e),
    engine: { trees: TREES, decide }, isEmployee: async (id) => id === emp.personId, now });
  const open = async (variant) => { const r = await journey.fault({ actor: tech, deviceId, repair: "dhcp", employeeId: emp.personId, variant }); assert.equal(r.ok, true, r.error); return r.ticketId; };
  const approved = async (variant) => { const id = await open(variant); assert.equal((await journey.request({ actor: tech, ticketId: id })).ok, true); assert.equal((await journey.decide({ actor: lead, ticketId: id, approve: true })).ok, true); return id; };
  const run = (ticketId) => journey.run({ actor: tech, ticketId, local: true });
  const item = async (ticketId) => (await journey.view({ actor: tech })).items.find((x) => x.ticketId === ticketId);
  const ticket = async (ticketId) => (await desk.get(ticketId)).record;
  const outcomes = async () => (await scopedStore(store, tenantId).list("simoutcome/")).map((e) => e.value);
  const stop = () => killSwitch.set({ action: "stop", scope: "repair", fixId: "dhcp", by: "p-owner", byOwner: true });
  const relapse = async () => { const sc = scopedStore(store, tenantId), k = "simfault/" + deviceId + "/dhcp", e = await sc.get(k); e.value.device.relapses = true; await sc.putIfMatch(k, e.value, e.etag); };
  return { relapse, journey, deviceId, open, approved, run, item, ticket, outcomes, stop, events, skip: (ms) => { clock += ms; } };
}
/* an escalation is complete when the page, the ticket, its internal note, the audit and the stored outcome all say the same thing */
async function escalated(u, id, { reason, team, result, evidence }) {
  const x = await u.item(id), t = await u.ticket(id);
  assert.deepEqual([x.escalation?.reason, x.escalation?.team], [reason, team]);
  for (const [k, v] of Object.entries(evidence)) assert.equal(x.escalation.evidence[k], v, k);
  assert.deepEqual(t.journeyEscalation, x.escalation, "the ticket carries the same evidence");
  assert.ok(["ESCALATED_L2", "IN_PROGRESS_L2"].includes(t.state), "stays with people: " + t.state);
  const note = t.comments.at(-1); assert.equal(note.visibility, "internal"); assert.ok(note.text.includes(reason) && note.text.includes(team), note.text);
  assert.ok(u.events.some((e) => e.type === "sim_escalation" && e.reason === reason && e.ticketId === id));
  const all = await u.outcomes(), last = all.filter((o) => o.escalation === reason);
  assert.equal(last.length, 1, "recorded once"); assert.equal(last[0].result, result);
  for (const secret of ["sim-pc-01", u.deviceId, emp.personId, tech.personId, lead.personId]) assert.ok(!JSON.stringify([all, x.escalation]).includes(secret), secret);
  assert.equal((await u.journey.close({ actor: tech, ticketId: id })).ok, false, "nothing closes");
}

test("P29-1 silent gateway: the script answers unknown, the ticket goes to the network owner", async () => {
  const u = unit(), id = await u.approved("n4_gateway_silent");
  assert.equal((await u.run(id)).stage, "not_verified");
  await escalated(u, id, { reason: "gateway_no_reply", team: "network", result: "not_verified", evidence: { run: "unknown:gateway_no_reply", address: "network_address", gateway: "no_reply", leaf: "N-4" } });
});

test("P29-2 the address falls back to 169.254 after the renewal", async () => {
  const u = unit(), id = await u.approved("n4_relapse");
  assert.equal((await u.run(id)).stage, "not_verified");
  await escalated(u, id, { reason: "relapsed_169254", team: "network", result: "not_verified", evidence: { run: "verified:address_and_gateway", address: "self_assigned" } });
  assert.equal((await u.journey.request({ actor: tech, ticketId: id })).ok, true, "a new attempt is a new request with its own approval");
  assert.equal((await u.run(id)).error, "bad_state");
});

test("P29-3 disabled DHCP Client: no approval is asked for a repair whose condition is not met", async () => {
  const u = unit(), id = await u.open("n4_service_disabled");
  const r = await u.journey.request({ actor: tech, ticketId: id }); assert.deepEqual([r.ok, r.stage], [true, "blocked"]);
  assert.equal((await u.journey.decide({ actor: lead, ticketId: id, approve: true })).error, "bad_state");
  await escalated(u, id, { reason: "service_disabled", team: "l2", result: "blocked", evidence: { run: "blocked:dhcp_service_disabled", dhcpClient: "disabled", address: "self_assigned" } });
  assert.equal((await u.journey.request({ actor: tech, ticketId: id })).stage, "blocked");
  assert.equal((await u.outcomes()).length, 1, "asking again records nothing twice");
});

test("P29-4 the employee says it does not work although the measurement was good", async () => {
  const u = unit(), id = await u.approved("n4_lease_lost");
  assert.equal((await u.run(id)).stage, "awaiting_user");
  assert.equal((await u.journey.confirm({ actor: emp, ticketId: id, works: false })).stage, "not_verified");
  await escalated(u, id, { reason: "employee_says_no", team: "l2", result: "not_verified", evidence: { address: "network_address", gateway: "replies", employeeConfirmed: false } });
  assert.deepEqual((await u.journey.mine({ actor: emp })).items, [{ ticketId: id, repair: "dhcp", stage: "not_verified", escalated: true }]);
});

test("P29-5 rejected approval: nothing runs, the ticket stays with people; a new request is allowed", async () => {
  const u = unit(), id = await u.open("n4_lease_lost");
  await u.journey.request({ actor: tech, ticketId: id });
  assert.equal((await u.journey.decide({ actor: lead, ticketId: id, approve: false })).ok, true);
  assert.equal((await u.run(id)).error, "bad_state");
  await escalated(u, id, { reason: "approval_rejected", team: "l2", result: "rejected", evidence: { address: "self_assigned", run: null } });
  assert.equal((await u.journey.request({ actor: tech, ticketId: id })).ok, true);
  assert.equal((await u.item(id)).escalation, null, "a new attempt starts clean; the old outcome stays recorded");
});

test("P29-6 expired approval: refused, recorded and escalated, whether someone tries to run or asks again", async () => {
  const u = unit(), id = await u.approved("n4_lease_lost");
  u.skip(APPROVAL_TTL_MS);
  assert.equal((await u.run(id)).error, "approval_expired");
  assert.equal((await u.run(id)).error, "bad_state", "an expired approval is gone");
  assert.equal((await u.item(id)).stage, "expired");
  await escalated(u, id, { reason: "approval_expired", team: "l2", result: "expired", evidence: { run: null, address: "self_assigned" } });
  const v = unit(), other = await v.approved("n4_lease_lost"); v.skip(APPROVAL_TTL_MS);
  assert.equal((await v.journey.request({ actor: tech, ticketId: other })).ok, true);
  assert.deepEqual((await v.outcomes()).map((o) => o.escalation), ["approval_expired"]);
});

test("P29-7 kill switch at request, at approval and at run: nothing changes on the device, each is escalated", async () => {
  for (const at of ["request", "approve", "run"]) {
    const u = unit(), id = at === "run" ? await u.approved("n4_lease_lost") : await u.open("n4_lease_lost");
    if (at === "approve") await u.journey.request({ actor: tech, ticketId: id });
    assert.equal((await u.stop()).ok, true);
    const r = at === "request" ? await u.journey.request({ actor: tech, ticketId: id }) : at === "approve" ? await u.journey.decide({ actor: lead, ticketId: id, approve: true }) : await u.run(id);
    assert.equal(r.error, "kill_switch", at);
    await escalated(u, id, { reason: "kill_switch", team: "l2", result: "stopped", evidence: { run: null, address: "self_assigned" } });
    assert.equal((await u.item(id)).needsRepair, true, "the device is untouched");
    assert.equal((await u.item(id)).events.at(-1).what, "stopped", at);
  }
});

test("P29-8 the fault comes back between the employee's yes and the closure", async () => {
  const u = unit(), id = await u.approved("n4_lease_lost"); await u.run(id);
  assert.equal((await u.journey.confirm({ actor: emp, ticketId: id, works: true })).stage, "verified");
  await u.relapse();
  assert.equal((await u.journey.close({ actor: tech, ticketId: id })).error, "not_verified");
  await escalated(u, id, { reason: "relapsed_169254", team: "network", result: "not_verified", evidence: { address: "self_assigned" } });
});

test("P29-9 over HTTP: a silent gateway reaches the page; spooler keeps its old behaviour (no escalation record)", async () => {
  const w = await boot({ VD_OPS: "1" }), owner = client(w);
  try {
    await owner.activate(w.owner.activationCode, "owner1"); await owner.signIn(); await owner.stepUp();
    const person = async (displayName, role, login) => { const made = await owner.call("POST", "/api/onboarding", { step: "employee", displayName, role, login }); const c = client(w); await c.activate(made.data.activationCode, login); await c.signIn(); return c; };
    const t = await person("Tech One", "technician", "tech1"); await person("Emp One", "employee", "emp1");
    await owner.call("POST", "/api/ops/sim/seed", {});
    const v = (await t.call("GET", "/api/ops/journey")).data, deviceId = v.devices[0].deviceId, employeeId = v.employees[0].personId;
    const act = (who, what, body) => who.call("POST", "/api/ops/journey/" + what, body);
    const { ticketId } = (await act(t, "fault", { deviceId, repair: "dhcp", employeeId, variant: "n4_gateway_silent" })).data;
    await act(t, "request", { ticketId }); await owner.stepUp(); await act(owner, "approve", { ticketId });
    assert.equal((await act(t, "run", { ticketId, local: true })).data.stage, "not_verified");
    const s = await act(t, "fault", { deviceId, repair: "spooler", stubborn: true }); await act(t, "request", { ticketId: s.data.ticketId }); await act(owner, "reject", { ticketId: s.data.ticketId });
    const items = (await t.call("GET", "/api/ops/journey")).data.items;
    assert.equal(items.find((x) => x.ticketId === ticketId).escalation.reason, "gateway_no_reply");
    assert.equal(items.find((x) => x.ticketId === s.data.ticketId).escalation, null);
  } finally { await w.app.close(); }
});
