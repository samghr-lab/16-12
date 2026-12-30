/* N-4 journey, batch 1 (success path). Evidence: [simulated] one process, loopback HTTP, real login. No Windows, no network fault, nothing runs on any computer. */
import test from "node:test"; import assert from "node:assert/strict";
import { boot, client } from "./helpers/app-harness.mjs";
import { createMemoryStore } from "../lib/store/cas-store.mjs";
import { scopedStore } from "../lib/store/tenant-store.mjs";
import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createAlertTickets } from "../lib/platform/mon-alert-tickets.mjs";
import { createTelemetryService } from "../lib/platform/mon-telemetry.mjs";
import { createSimJourney } from "../lib/platform/sim-journey.mjs";
import { NO_KILL_SWITCH } from "../lib/platform/kill-switch.mjs";
import { decide } from "../scenario-gym/lib/engine.mjs";
import { TREES } from "../scenario-gym/trees/index.mjs";

async function setup() {
  const w = await boot({ VD_OPS: "1" }), lead = client(w);
  await lead.activate(w.owner.activationCode, "owner1"); await lead.signIn(); await lead.stepUp();
  const person = async (displayName, role, login) => {
    const made = await lead.call("POST", "/api/onboarding", { step: "employee", displayName, role, login }); assert.equal(made.status, 201, made.text);
    const c = client(w); await c.activate(made.data.activationCode, login); await c.signIn(); return c;
  };
  const tech = await person("Tech One", "technician", "tech1"), emp = await person("Emp One", "employee", "emp1"), other = await person("Emp Two", "employee", "emp2");
  assert.equal((await lead.call("POST", "/api/ops/sim/seed", {})).status, 200);
  const view = async () => (await tech.call("GET", "/api/ops/journey")).data;
  const act = (who, what, body) => who.call("POST", "/api/ops/journey/" + what, body);
  const v = await view();
  return { w, lead, tech, emp, other, view, act, deviceId: v.devices.find((d) => d.hostname === "sim-pc-01").deviceId, employeeId: v.employees.find((p) => p.name === "Emp One").personId };
}

test("P28-1 ticket, diagnosis, step-up approval by another person, local run, the employee's own confirmation, closure", async () => {
  const { w, lead, tech, emp, other, view, act, deviceId, employeeId } = await setup();
  try {
    const made = await act(tech, "fault", { deviceId, repair: "dhcp", employeeId }); assert.equal(made.status, 200, made.text);
    const ticketId = made.data.ticketId, item = async () => (await view()).items.find((x) => x.ticketId === ticketId);
    let x = await item(); assert.deepEqual([x.stage, x.leaf, x.local, x.ticketState], ["open", "N-4", true, "NEW"]);
    assert.equal((await act(tech, "request", { ticketId })).status, 200);
    assert.equal((await act(tech, "approve", { ticketId })).data.error, "forbidden");
    w.skip(6 * 60_000);
    assert.equal((await act(lead, "approve", { ticketId })).data.error, "mfa_required", "a stale step-up approves nothing");
    await lead.stepUp(); assert.equal((await act(lead, "approve", { ticketId })).status, 200);
    assert.equal((await act(tech, "run", { ticketId })).data.error, "local_execution_required", "the device is offline: no remote run");
    assert.equal((await act(tech, "run", { ticketId, local: true })).data.stage, "awaiting_user");
    assert.equal((await act(tech, "close", { ticketId })).status, 409);
    assert.equal((await act(tech, "confirm", { ticketId, works: true })).data.error, "forbidden", "staff cannot answer for the employee");
    assert.equal((await act(other, "confirm", { ticketId, works: true })).data.error, "forbidden", "nor can a colleague");
    assert.deepEqual((await other.call("GET", "/api/ops/journey/mine")).data.items, []);
    const mine = (await emp.call("GET", "/api/ops/journey/mine")).data.items;
    assert.deepEqual(mine, [{ ticketId, repair: "dhcp", stage: "awaiting_user" }]);
    assert.equal((await emp.call("GET", "/api/ops/journey")).status, 403);
    assert.equal((await act(emp, "confirm", { ticketId, works: true })).data.stage, "verified");
    assert.equal((await act(tech, "close", { ticketId })).status, 200);
    x = await item(); assert.deepEqual([x.stage, x.ticketState], ["closed", "CLOSED"]);
    assert.deepEqual(x.events.map((e) => e.what), ["opened", "requested", "approved", "started", "awaiting_user", "verified", "closed"]);
    assert.deepEqual([x.before, x.after], ["self_assigned", "network_address"]);
  } finally { await w.app.close(); }
});

/* the service without HTTP, to read what it stores */
async function unit() {
  const store = createMemoryStore(), tenantId = "company-a", desk = createNativeDesk({ store, tenantId }), telemetry = createTelemetryService({ store });
  const deviceId = "dv_" + "1".repeat(32), devices = { listByTenant: async () => [{ deviceId, hostname: "sim-pc-01", simulated: true, state: "active" }] };
  const journey = createSimJourney({ store, tenantId, devices, desk, telemetry, alertTickets: createAlertTickets({ store, tenantId, desk }), killSwitch: NO_KILL_SWITCH, auditStrict: async () => {},
    engine: { trees: TREES, decide }, isEmployee: async (id) => id === "p-employee-77" });
  const lead = { personId: "p-lead-11", role: "lead" }, tech = { personId: "p-tech-22", role: "technician" }, emp = { personId: "p-employee-77", role: "employee" };
  const outcomes = async () => (await scopedStore(store, tenantId).list("simoutcome/")).map((e) => e.value);
  const upToRun = async (extra = {}) => {
    const { ticketId } = await journey.fault({ actor: tech, deviceId, repair: "dhcp", employeeId: emp.personId, ...extra });
    assert.equal((await journey.request({ actor: tech, ticketId })).ok, true); assert.equal((await journey.decide({ actor: lead, ticketId, approve: true })).ok, true);
    assert.equal((await journey.run({ actor: tech, ticketId, local: true })).stage, "awaiting_user"); return ticketId;
  };
  return { journey, deviceId, lead, tech, emp, outcomes, upToRun };
}

test("P28-2 a stopped DHCP client takes leaf N-DHCPSVC; the outcome is stored once and carries no personal data", async () => {
  const { journey, deviceId, tech, emp, outcomes, upToRun } = await unit();
  const ticketId = await upToRun({ variant: "n4_client_stopped" });
  assert.equal((await journey.confirm({ actor: emp, ticketId, works: true })).stage, "verified");
  assert.equal((await journey.close({ actor: tech, ticketId })).ok, true);
  const all = await outcomes(); assert.equal(all.length, 1);
  const { day, ...rest } = all[0]; assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(rest, { scenario: "n4_client_stopped", leaf: "N-DHCPSVC", repair: "dhcp", execution: "local", run: "verified:address_and_gateway", result: "verified", employeeConfirmed: true, simulated: true });
  for (const secret of [deviceId, "sim-pc-01", "p-employee-77", "p-tech-22", "p-lead-11"]) assert.ok(!JSON.stringify(all).includes(secret), secret);
});

test("P28-3 fail closed: the employee says no, only success variants exist, the requester must be an employee", async () => {
  const { journey, deviceId, tech, emp, outcomes, upToRun } = await unit();
  assert.equal((await journey.fault({ actor: tech, deviceId, repair: "dhcp", employeeId: "p-nobody" })).error, "not_employee");
  assert.equal((await journey.fault({ actor: tech, deviceId, repair: "dhcp", employeeId: emp.personId, variant: "n4_gateway_silent" })).error, "bad_request");
  const ticketId = await upToRun();
  assert.equal((await journey.fault({ actor: tech, deviceId, repair: "dhcp", employeeId: emp.personId })).error, "already_open");
  assert.equal((await journey.confirm({ actor: emp, ticketId, works: false })).stage, "not_verified");
  assert.equal((await journey.close({ actor: tech, ticketId })).ok, false);
  assert.deepEqual((await outcomes()).map((o) => [o.result, o.employeeConfirmed]), [["not_verified", false]]);
});
