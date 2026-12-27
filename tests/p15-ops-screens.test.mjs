/* Operations screens + simulated demo fleet. Evidence: [simulated] one process, real loopback HTTP, real login. No Windows, no device, nothing is installed anywhere. */
import test from "node:test"; import assert from "node:assert/strict";
import { boot, client } from "./helpers/app-harness.mjs";

async function setup() {
  const w = await boot({ VD_OPS: "1" }), lead = client(w);
  await lead.activate(w.owner.activationCode, "owner1"); await lead.signIn(); await lead.stepUp();
  const get = async (p) => { const r = await lead.call("GET", "/api/ops/" + p); assert.equal(r.status, 200, p + " " + r.text); return r.data; };
  const post = async (p, body = {}) => lead.call("POST", "/api/ops/" + p, body);
  return { w, lead, get, post };
}

test("P15-1 the demo fleet fills every screen, is marked simulated, and a second run adds nothing", async () => {
  const { w, get, post } = await setup();
  try {
    const first = await post("sim/seed"); assert.equal(first.status, 200, first.text); assert.equal(first.data.enrolled, 8); assert.ok(first.data.ticketsOpened >= 4);
    const fleet = await get("fleet"); assert.deepEqual([fleet.synthetic, fleet.real, fleet.devices.length], [8, 0, 8]);
    const assets = await get("assets"); assert.equal(assets.summary.total, 8); assert.ok(assets.devices.every((d) => /^sim-pc-\d\d$/.test(d.hostname) && d.telemetrySource === "synthetic"));
    assert.ok((await get("security")).open.some((f) => f.rule === "defender_disabled" && f.source === "synthetic"));
    const net = await get("discovery"); assert.deepEqual(net.unmanaged.map((x) => x.host), ["old-nas", "unknown-laptop"]); assert.equal(net.simulated, true);
    const patches = await get("patches"); assert.equal(patches.compliance.reported, 8); assert.equal(patches.compliance.simulated, true); assert.equal(patches.catalog.length, 3);
    const report = await get("report");
    for (const n of ["tickets", "fleet", "assets", "patches", "security", "risks"]) assert.equal(report.sections[n].available, true, n + " " + JSON.stringify(report.sections[n]));
    const tk = report.sections.tickets; assert.equal(tk.sla.ok + tk.sla.at_risk + tk.sla.breached + tk.sla.met, tk.total, "every ticket is on an SLA clock: " + JSON.stringify(tk));
    assert.deepEqual(net.stale.map((x) => x.host), ["sim-pc-08"]);
    assert.equal(report.sections.assets.total, 8); assert.equal(report.sections.fleet.devices, 8);
    const again = await post("sim/seed"); assert.deepEqual([again.data.enrolled, again.data.ticketsOpened], [0, 0]); assert.equal((await get("assets")).summary.total, 8);
  } finally { await w.app.close(); }
});
test("P15-2 patch journey over HTTP: plan, dry run, no self-approval, a technician plans and the lead approves, apply updates compliance", async () => {
  const { w, lead, get, post } = await setup();
  try {
    await post("sim/seed");
    const before = await get("patches"), target = before.compliance.devices.find((d) => d.missingCritical > 0 && d.missingImportant === 0).deviceId;
    const own = await post("patch/plan", { patchId: "KB9000001", deviceIds: [target] }); assert.equal(own.status, 200, own.text);
    assert.equal((await post("patch/dry-run", { jobId: own.data.jobId })).status, 200);
    assert.equal((await post("patch/approve", { jobId: own.data.jobId })).data.error, "self_approval");
    assert.equal((await post("patch/apply", { jobId: own.data.jobId })).status, 409, "nothing applies without approval");
    const made = await lead.call("POST", "/api/onboarding", { step: "employee", displayName: "Tech One", role: "technician", login: "tech1" }); assert.equal(made.status, 201, made.text);
    const tech = client(w); await tech.activate(made.data.activationCode, "tech1"); await tech.signIn();
    assert.equal((await tech.call("POST", "/api/ops/sim/seed", {})).status, 403, "only a lead builds the fleet");
    for (const p of ["fleet", "assets", "security", "patches"]) assert.equal((await tech.call("GET", "/api/ops/" + p)).status, 200, "technician screen: " + p);
    for (const p of ["report", "discovery"]) assert.equal((await tech.call("GET", "/api/ops/" + p)).status, 403, "lead only: " + p);
    const planned = await tech.call("POST", "/api/ops/patch/plan", { patchId: "KB9000001", deviceIds: [target] }); assert.equal(planned.status, 200, planned.text);
    const jobId = planned.data.jobId; assert.equal((await tech.call("POST", "/api/ops/patch/dry-run", { jobId })).status, 200);
    assert.equal((await tech.call("POST", "/api/ops/patch/approve", { jobId })).status, 403);
    assert.equal((await post("patch/approve", { jobId })).status, 200); const done = await post("patch/apply", { jobId }); assert.equal(done.data.state, "applied", done.text);
    const after = await get("patches"); assert.equal(after.compliance.devices.find((d) => d.deviceId === target).missingCritical, 0);
    assert.ok(after.compliance.compliantPct > before.compliance.compliantPct);
    await post("sim/seed"); assert.equal((await get("patches")).compliance.devices.find((d) => d.deviceId === target).missingCritical, 0, "a refresh does not undo an applied patch");
  } finally { await w.app.close(); }
});
test("P15-3 pages are served, seeding needs a session and CSRF, and nothing exists without VD_OPS", async () => {
  const { w, lead } = await setup();
  try {
    for (const p of ["/app/ops", "/app/patch", "/app/reports", "/app/ops.js", "/app/patch.js", "/app/reports.js", "/app/ops-common.js"]) assert.equal((await lead.call("GET", p)).status, 200, p);
    assert.equal((await client(w).call("POST", "/api/ops/sim/seed", {})).status, 401);
    assert.equal((await lead.call("POST", "/api/ops/sim/seed", {}, { noCsrf: true })).status, 401);
    assert.equal((await lead.call("GET", "/api/app/status")).data.ops, true);
  } finally { await w.app.close(); }
  const off = await boot(), c = client(off);
  try { await c.activate(off.owner.activationCode, "owner1"); await c.signIn(); assert.equal((await c.call("POST", "/api/ops/sim/seed", {})).status, 404); assert.equal((await c.call("GET", "/api/app/status")).data.ops, false); } finally { await off.app.close(); }
});
