/* Guards before anything real: no simulation on a shared or public server, a reason for every manual closure, MFA step-up on every approval. Evidence: [simulated]. */
import test from "node:test"; import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { boot, client } from "./helpers/app-harness.mjs";
import { injected } from "../tools/start.mjs";
import { buildApp } from "../lib/platform/app.mjs";

async function setup() {
  const w = await boot({ VD_OPS: "1" }), lead = client(w);
  await lead.activate(w.owner.activationCode, "owner1"); await lead.signIn(); await lead.stepUp();
  const person = async (login, name, role) => { const r = await lead.call("POST", "/api/onboarding", { step: "employee", displayName: name, role, login }); assert.equal(r.status, 201, r.text); const c = client(w); await c.activate(r.data.activationCode, login); await c.signIn(); return c; };
  const tech = await person("tech1", "Tech One", "technician"), emp = await person("emp1", "Emp One", "employee");
  assert.equal((await lead.call("POST", "/api/ops/sim/seed", {})).status, 200);
  const act = (who, what, body) => who.call("POST", "/api/ops/journey/" + what, body);
  const view = async () => (await lead.call("GET", "/api/ops/journey")).data;
  const broken = async () => { const d = (await view()).devices.find((x) => x.hostname === "sim-pc-01"); const r = await act(tech, "fault", { deviceId: d.deviceId, repair: "disk_cleanup" }); assert.equal(r.status, 200, r.text); return r.data.ticketId; };
  return { w, lead, tech, emp, act, view, broken, stale: () => w.skip(6 * 60_000), fresh: async () => { w.skip(31_000); await lead.stepUp(); } };
}

test("P17-1 VD_OPS is refused on a shared environment or behind a public origin, also with a loopback HOST", async () => {
  const env = (extra) => ({ VD_OPS: "1", HOST: "127.0.0.1", VD_STORE_KEYS: "k1:" + Buffer.alloc(32, 1).toString("base64"), VD_STORE_KEY_CURRENT: "k1", ...extra });
  const start = (extra) => buildApp({ ...injected, env: env(extra), dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "vdg-")) });
  for (const e of ["staging", "Staging", "preprod", "production"]) await assert.rejects(() => start({ VD_ENV: e }), /VD_OPS=1 is simulation-only/, e);
  for (const o of ["https://velohood.example", "http://10.0.0.5:8787", "http://127.0.0.1.example.com", "not a url"]) await assert.rejects(() => start({ VD_ORIGIN: o }), /VD_ORIGIN must be a loopback address/, o);
  for (const ok of [{}, { VD_ENV: "development" }, { VD_ORIGIN: "http://localhost:8787" }, { VD_ORIGIN: "http://[::1]:8787" }]) await assert.rejects(() => start(ok), /not bootstrapped/, JSON.stringify(ok));   // past the VD_OPS guards
});

test("P17-2 every approval needs a recent MFA step-up; rejecting does not, and a technician stays refused", async () => {
  const { w, lead, tech, act, broken, stale, fresh } = await setup();
  try {
    const id = await broken(); assert.equal((await act(tech, "request", { ticketId: id })).status, 200);
    const patches = (await lead.call("GET", "/api/ops/patches")).data, patch = patches.catalog[0];
    const devices = (await lead.call("GET", "/api/ops/journey")).data.devices.map((d) => d.deviceId);
    const planned = await tech.call("POST", "/api/ops/patch/plan", { patchId: patch.patchId || patch.id, deviceIds: devices.slice(0, 8) }); assert.equal(planned.status, 200, planned.text);
    assert.equal((await tech.call("POST", "/api/ops/patch/dry-run", { jobId: planned.data.jobId })).status, 200);
    stale();
    for (const [url, body] of [["/api/ops/journey/approve", { ticketId: id }], ["/api/ops/patch/approve", { jobId: planned.data.jobId }], ["/api/ops/remote/approve", { sessionId: "x" }],
      ["/api/desk/tickets/" + id + "/approve", { approve: true }], ["/api/desk/tickets/" + id + "/decide", { approve: true }], ["/api/desk/tickets/" + id + "/lab-run", { repair: "spooler", consent: true }]]) {
      const r = await lead.call("POST", url, body); assert.deepEqual([r.status, r.data.error], [403, "mfa_required"], url + " " + r.text);
    }
    assert.equal((await act(tech, "approve", { ticketId: id })).data.error, "forbidden");
    await fresh();
    assert.equal((await act(lead, "approve", { ticketId: id })).status, 200);
    assert.equal((await lead.call("POST", "/api/ops/patch/approve", { jobId: planned.data.jobId })).status, 200);
    stale(); assert.notEqual((await lead.call("POST", "/api/desk/tickets/" + id + "/approve", { approve: false })).data.error, "mfa_required");
  } finally { await w.app.close(); }
});

test("P17-3 closing by hand needs a reason and is recorded as not verified; the journey records its own verified closure", async () => {
  const { w, lead, tech, emp, act, view, broken } = await setup();
  try {
    const desk = (who, id, what, body = {}) => who.call("POST", "/api/desk/tickets/" + id + "/" + what, body), record = async (id) => (await lead.call("GET", "/api/desk/tickets/" + id)).data;
    const id = await broken(); assert.equal((await act(tech, "request", { ticketId: id })).status, 200); assert.equal((await act(lead, "approve", { ticketId: id })).status, 200);
    assert.equal((await desk(tech, id, "take")).status, 200); assert.equal((await desk(tech, id, "resolve")).status, 200);
    assert.equal((await view()).items.find((x) => x.ticketId === id).stage, "closed_manually");
    for (const body of [{}, { reason: "    " }, { reason: "ok" }, { reason: 12345678 }]) assert.equal((await desk(tech, id, "close", body)).data.error, "reason_required", JSON.stringify(body));
    assert.equal((await desk(tech, id, "close", { reason: "user cleaned the disk himself", closure: { kind: "verified_simulated" } })).status, 200);
    let d = await record(id); assert.deepEqual([d.record.state, d.view.closure.kind, d.view.closure.reason, d.view.closure.byName], ["CLOSED", "manual", "user cleaned the disk himself", "Tech One"]);
    assert.equal((await view()).items.find((x) => x.ticketId === id).stage, "closed_manually");
    const mine = await emp.call("POST", "/api/desk/tickets", { description: "my screen flickers" }); assert.equal(mine.status, 201, mine.text); const own = mine.data.ticketId;
    assert.equal((await desk(tech, own, "escalate", { reasons: ["needs_triage"] })).status, 200); for (const a of ["take", "resolve"]) assert.equal((await desk(tech, own, a)).status, 200, a);
    assert.equal((await desk(tech, own, "close", { reason: "cable replaced, secret note" })).status, 200);
    assert.ok(!(await emp.call("GET", "/api/desk/tickets/" + own)).text.includes("secret note"), "the reason is staff text");
    const open = async (text) => { const t = (await emp.call("POST", "/api/desk/tickets", { description: text })).data.ticketId; assert.equal((await desk(tech, t, "escalate", { reasons: ["needs_triage"] })).status, 200); return t; };
    const kept = await open("printer offline"), copy = await open("printer is offline again"); assert.equal((await desk(tech, copy, "merge", { into: kept })).status, 200);
    d = await record(copy); assert.deepEqual([d.record.state, d.view.closure.kind, d.view.closure.byName], ["CLOSED", "duplicate", "Tech One"]);
    const second = await broken(); assert.equal((await act(tech, "request", { ticketId: second })).status, 200); assert.equal((await act(lead, "approve", { ticketId: second })).status, 200);
    assert.equal((await act(tech, "run", { ticketId: second })).data.stage, "verified"); assert.equal((await act(tech, "close", { ticketId: second })).status, 200);
    d = await record(second); assert.equal(d.view.closure.kind, "verified_simulated");
  } finally { await w.app.close(); }
});

test("P17-4 VD_LAB_REPAIR has the same guards as VD_OPS", async () => {
  const start = (extra) => buildApp({ ...injected, env: { VD_LAB_REPAIR: "1", HOST: "127.0.0.1", VD_STORE_KEYS: "k1:" + Buffer.alloc(32, 1).toString("base64"), VD_STORE_KEY_CURRENT: "k1", ...extra }, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "vdl-")) });
  for (const e of ["staging", "preprod", "production"]) await assert.rejects(() => start({ VD_ENV: e }), /VD_LAB_REPAIR=1 is a lab mode/, e);
  await assert.rejects(() => start({ VD_ORIGIN: "https://velohood.example" }), /VD_ORIGIN must be a loopback address/);
  await assert.rejects(() => start({ HOST: "0.0.0.0" }), /loopback HOST/);
  for (const ok of [{}, { VD_ENV: "test", VD_ORIGIN: "http://127.0.0.1:8787" }]) await assert.rejects(() => start(ok), /not bootstrapped/, JSON.stringify(ok));
});

test("P17-5 changing the policy needs a recent MFA step-up; reading it does not", async () => {
  const { w, lead, tech, stale, fresh } = await setup();
  try {
    const revision = (await lead.call("GET", "/api/policy")).data.revision, body = { revision, matrix: { version: 1, default: "APPROVAL_L2", entries: { "fix:dns": "AUTO_L1" } } };
    stale();
    assert.equal((await lead.call("GET", "/api/policy")).status, 200);
    const r = await lead.call("PUT", "/api/policy", body); assert.deepEqual([r.status, r.data.error], [403, "mfa_required"], r.text);
    assert.equal((await lead.call("GET", "/api/policy")).data.revision, revision, "nothing was written");
    assert.equal((await tech.call("PUT", "/api/policy", body)).data.error, "lead_only");
    await fresh(); const ok = await lead.call("PUT", "/api/policy", body); assert.equal(ok.status, 200, ok.text);
  } finally { await w.app.close(); }
});
