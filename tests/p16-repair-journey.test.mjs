/* The simulated repair journey and its guards. Evidence: [simulated] one process, real loopback HTTP, real login. No Windows, no device, nothing runs on any computer. */
import test from "node:test"; import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { boot, client } from "./helpers/app-harness.mjs";
import { injected } from "../tools/start.mjs";
import { buildApp } from "../lib/platform/app.mjs";
import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createAlertTickets } from "../lib/platform/mon-alert-tickets.mjs";
import { createMemoryStore as memoryStore } from "../lib/store/cas-store.mjs";
import { createSimJourney } from "../lib/platform/sim-journey.mjs";
import { createTelemetryService } from "../lib/platform/mon-telemetry.mjs";
import { createDeviceRegistry } from "../lib/identity/device.mjs";
import { newDeviceKey } from "../lib/integrity/signed-result.mjs";
import { createSimSeeder } from "../lib/platform/ops-sim-seed.mjs";
import { NO_KILL_SWITCH } from "../lib/platform/kill-switch.mjs";

async function setup() {
  const w = await boot({ VD_OPS: "1" }), lead = client(w);
  await lead.activate(w.owner.activationCode, "owner1"); await lead.signIn(); await lead.stepUp();
  const made = await lead.call("POST", "/api/onboarding", { step: "employee", displayName: "Tech One", role: "technician", login: "tech1" }); assert.equal(made.status, 201, made.text);
  const tech = client(w); await tech.activate(made.data.activationCode, "tech1"); await tech.signIn();
  assert.equal((await lead.call("POST", "/api/ops/sim/seed", {})).status, 200);
  const view = async (who = lead) => (await who.call("GET", "/api/ops/journey")).data;
  const act = (who, what, body) => who.call("POST", "/api/ops/journey/" + what, body);
  const device = async (host) => (await view()).devices.find((d) => d.hostname === host).deviceId;
  const item = async (ticketId) => (await view()).items.find((x) => x.ticketId === ticketId);
  const desk = async (id) => (await lead.call("GET", "/api/desk/tickets/" + id)).data;
  const tick = (ms = 1000) => w.skip(ms);
  const mfa = async () => { tick(31_000); await lead.stepUp(); };   // approval needs a step-up younger than 5 minutes
  const stop = (action) => lead.call("POST", "/api/killswitch", { action, scope: "repair", fixId: "spooler" });
  const broken = async (repair = "spooler", extra = {}) => { const r = await act(lead, "fault", { deviceId: await device("sim-pc-01"), repair, ...extra }); assert.equal(r.status, 200, r.text); return r.data.ticketId; };
  const approved = async (id) => { await mfa(); assert.equal((await act(tech, "request", { ticketId: id })).status, 200); assert.equal((await act(lead, "approve", { ticketId: id })).status, 200); };
  return { w, lead, tech, view, act, device, item, desk, tick, mfa, stop, broken, approved };
}

test("P16-1 whole journey: fault, critical alert ticket, request, approval by another person, run, employee check, closure", async () => {
  const { w, lead, tech, act, item, desk, broken } = await setup();
  try {
    const id = await broken(); let d = await desk(id);
    assert.deepEqual([d.record.state, d.record.impact, d.record.urgency, d.view.priority], ["NEW", "high", "high", "P1"]);
    assert.equal((await act(tech, "run", { ticketId: id })).status, 409, "nothing runs before a request and an approval");
    assert.equal((await act(tech, "request", { ticketId: id })).status, 200);
    assert.equal((await act(tech, "approve", { ticketId: id })).data.error, "forbidden", "a technician cannot approve");
    assert.equal((await act(tech, "run", { ticketId: id })).status, 409);
    assert.equal((await act(lead, "approve", { ticketId: id })).status, 200);
    const ran = await act(tech, "run", { ticketId: id }); assert.equal(ran.data.stage, "awaiting_user", ran.text);
    assert.equal((await act(tech, "run", { ticketId: id })).status, 409, "an approval is used once");
    assert.equal((await act(tech, "close", { ticketId: id })).status, 409, "a good reading alone does not close a repair that needs the employee");
    assert.equal((await act(tech, "confirm", { ticketId: id, works: true })).data.stage, "verified");
    assert.equal((await act(tech, "close", { ticketId: id })).status, 200);
    d = await desk(id); assert.equal(d.record.state, "CLOSED");
    assert.ok(d.record.comments.every((c) => c.visibility === "internal" && c.text.startsWith("[SIMULATED]")) && d.record.comments.length === 4);
    const x = await item(id); assert.deepEqual([x.stage, x.before, x.after], ["closed", "stopped", "running"]);
    assert.deepEqual(x.events.map((e) => e.what), ["requested", "approved", "started", "awaiting_user", "verified", "closed"]);
    assert.deepEqual([x.events[0].by, x.events[1].by !== "Tech One"], ["Tech One", true]);
    const again = await broken(); assert.notEqual(again, id, "a new fault after closure opens a new ticket");
  } finally { await w.app.close(); }
});

test("P16-2 a repair that does not work closes nothing and needs a new approval; a measured repair needs no employee check", async () => {
  const { w, lead, tech, act, desk, item, broken } = await setup();
  try {
    const id = await broken("disk_cleanup", { stubborn: true });
    assert.equal((await act(tech, "request", { ticketId: id })).status, 200); assert.equal((await act(lead, "approve", { ticketId: id })).status, 200);
    assert.equal((await act(tech, "run", { ticketId: id })).data.stage, "not_verified");
    assert.equal((await act(tech, "close", { ticketId: id })).status, 409);
    assert.equal((await desk(id)).record.state, "IN_PROGRESS_L2"); assert.equal((await item(id)).after, 97);
    assert.equal((await act(tech, "run", { ticketId: id })).status, 409, "the old approval is spent");
    await act(lead, "fault", { deviceId: (await item(id)).deviceId, repair: "disk_cleanup" });   // same ticket, this time the repair works
    assert.equal((await act(tech, "request", { ticketId: id })).status, 200); assert.equal((await act(lead, "approve", { ticketId: id })).status, 200);
    assert.equal((await act(tech, "run", { ticketId: id })).data.stage, "verified");
    assert.equal((await act(tech, "close", { ticketId: id })).status, 200); assert.equal((await desk(id)).record.state, "CLOSED");
  } finally { await w.app.close(); }
});

test("P16-3 guards: own request, expired approval, employee says no, real device, unknown repair, session and CSRF", async () => {
  const { w, lead, tech, act, item, tick, broken, approved, device } = await setup();
  try {
    const id = await broken();
    assert.equal((await act(lead, "request", { ticketId: id })).status, 200);
    assert.equal((await act(lead, "approve", { ticketId: id })).data.error, "self_approval");
    assert.equal((await act(tech, "request", { ticketId: id })).data.error, "already_requested");
    assert.equal((await act(lead, "reject", { ticketId: id })).status, 200); assert.equal((await act(tech, "run", { ticketId: id })).status, 409);
    await approved(id); tick(30 * 60_000);
    assert.equal((await act(tech, "run", { ticketId: id })).data.error, "approval_expired");
    await approved(id); assert.equal((await act(tech, "run", { ticketId: id })).data.stage, "awaiting_user");
    assert.equal((await act(tech, "confirm", { ticketId: id, works: "yes" })).status, 400);
    assert.equal((await act(tech, "confirm", { ticketId: id, works: false })).data.stage, "not_verified");
    assert.equal((await act(tech, "close", { ticketId: id })).status, 409); assert.notEqual((await item(id)).ticketState, "CLOSED");
    assert.equal((await act(tech, "fault", { deviceId: "dv_" + "0".repeat(32), repair: "spooler" })).data.error, "not_simulated_device");
    assert.equal((await act(tech, "fault", { deviceId: await device("sim-pc-01"), repair: "toString" })).data.error, "unknown_repair");
    assert.equal((await act(tech, "request", { ticketId: 9999 })).status, 404);
    const anon = client(w); assert.equal((await anon.call("GET", "/api/ops/journey")).status, 401);
    const forged = await lead.call("POST", "/api/ops/journey/request", { ticketId: id }, { origin: "http://evil.example" }); assert.equal(forged.status, 401, forged.text);
  } finally { await w.app.close(); }
});

test("P16-4 the kill switch stops a request, an approval and a run; releasing it does not revive an approval", async () => {
  const { w, lead, tech, act, item, desk, tick, mfa, stop, broken, approved } = await setup();
  try {
    const id = await broken();
    await mfa(); assert.equal((await act(tech, "request", { ticketId: id })).status, 200); tick(); assert.equal((await stop("stop")).status, 200);
    assert.equal((await act(lead, "approve", { ticketId: id })).data.error, "kill_switch", "no approval while the switch is on");
    assert.equal((await stop("release")).status, 200); tick();
    await approved(id); tick(); assert.equal((await stop("stop")).status, 200); tick();
    assert.equal((await item(id)).halted, true);
    assert.equal((await act(tech, "request", { ticketId: id })).data.error, "kill_switch");
    assert.equal((await stop("release")).status, 200); tick();
    assert.equal((await act(tech, "run", { ticketId: id })).data.error, "kill_switch", "the approval given before the stop stays dead");
    assert.equal((await desk(id)).record.state, "ESCALATED_L2"); assert.equal((await item(id)).stage, "cancelled");
    await approved(id); tick(); assert.equal((await stop("stop")).status, 200);
    assert.equal((await act(tech, "run", { ticketId: id })).data.error, "kill_switch", "and nothing runs while the switch is on");
    assert.equal((await stop("release")).status, 200); tick();
    assert.equal((await item(id)).after, null);
    await approved(id); assert.equal((await act(tech, "run", { ticketId: id })).data.stage, "awaiting_user");
  } finally { await w.app.close(); }
});

test("P16-5 alert priority follows severity, also when a warning turns critical; VD_OPS is refused outside loopback", async () => {
  const { w, lead, desk } = await setup();
  try {
    const list = (await lead.call("GET", "/api/desk/tickets")).data.tickets, byText = (re) => list.find((t) => re.test(t.title));
    const warn = byText(/mem_pct = 89/), crit = byText(/disk_used_pct = 97/); assert.ok(warn && crit, JSON.stringify(list.map((t) => t.title)));
    assert.deepEqual([(await desk(warn.id)).view.priority, (await desk(crit.id)).view.priority], ["P3", "P1"]);
  } finally { await w.app.close(); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vdj-"));
  await assert.rejects(() => buildApp({ ...injected, env: { VD_OPS: "1", HOST: "0.0.0.0", VD_STORE_KEYS: "k1:" + Buffer.alloc(32, 1).toString("base64"), VD_STORE_KEY_CURRENT: "k1" }, dataDir: dir }), /only on a loopback HOST/);
});

test("P16-6 a warning that turns critical raises the desk ticket priority, and never lowers it again", async () => {
  const store = memoryStore(), desk = createNativeDesk({ store, tenantId: "company-a" }), alerts = createAlertTickets({ store, tenantId: "company-a", desk }), deviceId = "dv_" + "1".repeat(32);
  const open = async (severity) => (await alerts.open({ deviceId, source: "synthetic", alerts: [{ metric: "disk_used_pct", severity, value: 90 }] })).tickets[0];
  const first = await open("warn"), level = async () => { const r = (await desk.get(first.ticketId)).record; return r.impact + "/" + r.urgency; };
  assert.equal(await level(), "medium/medium");
  assert.equal((await open("crit")).ticketId, first.ticketId); assert.equal(await level(), "high/high");
  await open("warn"); assert.equal(await level(), "high/high");
  assert.equal((await desk.openRaw({ description: "something broke", impact: "urgent" })).error, "invalid_priority");
});

test("P16-7 only simulator devices are touched; no run without the audit entry; a healthy device needs no repair", async () => {
  const store = memoryStore(), tenantId = "company-a", desk = createNativeDesk({ store, tenantId }), telemetry = createTelemetryService({ store }), alertTickets = createAlertTickets({ store, tenantId, desk });
  const sim = "dv_" + "1".repeat(32), real = "dv_" + "2".repeat(32);
  const devices = { listByTenant: async () => [{ deviceId: sim, hostname: "sim-pc-01", simulated: true, state: "active" }, { deviceId: real, hostname: "sim-pc-02", osBuild: "SIMULATED", state: "active" }] };
  let auditUp = true; const logged = [];
  const journey = createSimJourney({ store, tenantId, devices, desk, telemetry, alertTickets, killSwitch: NO_KILL_SWITCH, auditStrict: async (e) => { if (!auditUp) throw new Error("audit down"); logged.push(e.type); }, audit: (e) => logged.push(e.type) });
  const lead = { personId: "p-lead", role: "lead" }, tech = { personId: "p-tech", role: "technician" };
  for (const deviceId of [sim, real]) await telemetry.ingest({ tenantId, deviceId, source: "synthetic", facts: { disk_used_pct: 40 } });
  assert.equal((await journey.fault({ actor: tech, deviceId: real, repair: "disk_cleanup" })).error, "not_simulated_device");
  assert.deepEqual((await journey.view({ actor: tech })).devices.map((d) => d.deviceId), [sim]);
  assert.equal((await journey.view({ actor: { personId: "p-emp", role: "employee" } })).error, "forbidden");
  const { ticketId } = await journey.fault({ actor: tech, deviceId: sim, repair: "disk_cleanup" });
  assert.equal((await journey.request({ actor: tech, ticketId })).ok, true); assert.equal((await journey.decide({ actor: lead, ticketId, approve: true })).ok, true);
  auditUp = false;
  assert.equal((await journey.run({ actor: tech, ticketId })).error, "audit_unavailable");
  assert.equal((await journey.view({ actor: tech })).items[0].stage, "approved", "nothing changed and the approval is still unused");
  auditUp = true;
  await telemetry.ingest({ tenantId, deviceId: sim, source: "synthetic", facts: { disk_used_pct: 40 } });
  assert.equal((await journey.run({ actor: tech, ticketId })).error, "not_needed");
  assert.equal((await journey.decide({ actor: lead, ticketId, approve: false })).error, "bad_state");
  assert.ok(logged.includes("sim_repair_approve_intent") && logged.includes("sim_repair_approved") && !logged.includes("sim_repair_run_started"), logged.join(","));
  assert.equal(logged.filter((x) => x === "sim_repair_run_intent").length, 0, "no run was attempted on a healthy device");
  const other = "dv_" + "3".repeat(32); devices.listByTenant = async () => [{ deviceId: other, hostname: "sim-pc-03", simulated: true, state: "active" }];
  await telemetry.ingest({ tenantId, deviceId: other, source: "synthetic", facts: { disk_used_pct: 97 } });
  const opened = await journey.fault({ actor: tech, deviceId: other, repair: "disk_cleanup" });
  await telemetry.ingest({ tenantId, deviceId: other, source: "synthetic", facts: { disk_used_pct: 40 } });
  assert.equal((await journey.request({ actor: tech, ticketId: opened.ticketId })).error, "not_needed");
});

test("P16-8 a device cannot declare itself simulated, a demo name held by another device stops the seed, and nobody sets priority at creation", async () => {
  const { w, lead, tech, view, desk } = await setup();
  try {
    const made = await lead.call("POST", "/api/desk/tickets", { description: "my mouse is slow", impact: "high", urgency: "high" }); assert.equal(made.status, 201, made.text);
    assert.equal((await desk(made.data.ticketId)).view.priority, "P3");
    assert.ok((await view(tech)).devices.length === 8);
  } finally { await w.app.close(); }
  const store = memoryStore(), tenantId = "company-a", devices = createDeviceRegistry({ store });
  const boss = "p-lead"; assert.equal((await devices.addAllowList({ tenantId, hostnames: ["sim-pc-01"], actor: boss })).ok, true);
  const t = await devices.issueEnrollmentToken({ tenantId, deviceClass: "managed", maxUses: 1, actor: boss });
  const r = await devices.enroll({ token: t.token, publicKeyPem: newDeviceKey().publicKeyPem, keyStorage: "software", hostname: "sim-pc-01", osBuild: "SIMULATED", simulated: true }); assert.equal(r.ok, true, r.reason);
  assert.notEqual((await devices.listByTenant(tenantId))[0].simulated, true);
  const stub = {}, seeder = createSimSeeder({ store, tenantId, devices, telemetry: stub, alertTickets: stub, patch: stub, executor: stub, discovery: stub, security: stub });
  assert.equal((await seeder.seed({ actor: { personId: boss, role: "lead" } })).error, "hostname_in_use");
});
