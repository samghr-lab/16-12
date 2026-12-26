/* Kill switch. Evidence: [simulated] in-process + one real HTTP server on loopback, fake clock and device. No Windows, no device agent. */
import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import crypto from "node:crypto";
import { buildApp, bootstrapOwner, openStores } from "../lib/platform/app.mjs";
import { totpAt, stepOf } from "../lib/platform/totp.mjs";
import { createKillSwitch } from "../lib/platform/kill-switch.mjs";
import { createOrderService } from "../lib/platform/orders.mjs";
import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createLabRepair } from "../lib/platform/lab-repair.mjs";
import { composeRepairs } from "../lib/platform/compose-repairs.mjs";
import { createRunStart } from "../lib/authority/run-start.mjs";
import { createLimiter } from "../lib/platform/ratelimit.mjs";
import { generateSigningKey } from "../lib/integrity/manifest.mjs";
import { IDS } from "../lib/fix/catalog.mjs";
import { scopedStore } from "../lib/store/tenant-store.mjs";
import { newRunId } from "../lib/business/ids.mjs";
import { injected } from "../tools/start.mjs";
import { world, T } from "./helpers/attack-world.mjs";

const ENV = () => ({ VD_STORE_KEYS: "k1:" + crypto.randomBytes(32).toString("base64"), VD_STORE_KEY_CURRENT: "k1" });

async function boot(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vdp4-")), env = { ...ENV(), ...extraEnv };
  let clock = Date.now(); const now = () => clock, tick = () => (clock += 31_000);
  const s = openStores({ dataDir: dir, env });
  const owner = await bootstrapOwner({ store: s.store, login: "owner1", now }); await s.file.close();
  assert.equal(owner.ok, true);
  const app = await buildApp({ ...injected, env, dataDir: dir, now }); const a = await app.listen(0), base = "http://127.0.0.1:" + a.port;
  const web = { base, origin: base, tick, owner, app, dir, now: () => clock };
  return web;
}
/* a tiny browser: one cookie jar per person */
function client(w) {
  let cookie = "", csrf = "";
  const c = { async call(method, p, body, { origin = w.origin, noCsrf = false } = {}) {
    const h = { origin }; if (cookie) h.cookie = cookie; if (body !== undefined) h["content-type"] = "application/json"; if (csrf && !noCsrf) h["x-csrf"] = csrf;
    const r = await fetch(w.base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
    const sc = r.headers.getSetCookie?.() || []; if (sc.length) cookie = sc[0].split(";")[0];
    const text = await r.text(); let data = null; try { data = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, data, text, headers: r.headers };
  }, async activate(code, login) {
    const st = await c.call("POST", "/api/auth/activate/start", { code }); assert.equal(st.status, 200, JSON.stringify(st.data));
    w.tick(); const cf = await c.call("POST", "/api/auth/activate/confirm", { code, totp: totpAt(st.data.totpSecret, stepOf(w.now())) }); assert.equal(cf.status, 200, JSON.stringify(cf.data));
    c.secret = st.data.totpSecret; c.key = st.data.accessKey; c.login = login; return c;
  }, code() { w.tick(); return totpAt(c.secret, stepOf(w.now())); },
  async signIn() { const r = await c.call("POST", "/api/auth/login", { login: c.login, accessKey: c.key, totp: c.code() }); assert.equal(r.status, 200, JSON.stringify(r.data)); csrf = r.data.csrf; return r; },
  async stepUp() { const r = await c.call("POST", "/api/auth/step-up", { totp: c.code() }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r; }, get csrf() { return csrf; } };
  return c;
}

const EXEC = generateSigningKey(), ALL = Object.fromEntries(IDS.map((f) => [f, true]));
async function stack({ switchOf } = {}) {
  const w = await world(), flag = { auditDown: false }, strict = async (e) => { if (flag.auditDown) throw new Error("down"); return w.chain.append(e); };
  const real = createKillSwitch({ store: w.store, auditStrict: strict, audit: w.chain.sink, now: w.now }), ks = switchOf ? switchOf(real) : real;
  const orders = createOrderService({ store: w.store, devices: w.devices, runStart: createRunStart({ store: w.store, authority: w.authority, devices: w.devices, auditStrict: strict, audit: w.chain.sink, now: w.now }), authority: w.authority, signer: { kid: "x1", privateKeyPem: EXEC.privateKeyPem }, auditStrict: strict, audit: w.chain.sink, limiter: createLimiter({ store: w.store, now: w.now }), persons: w.persons, now: w.now, confirmed: ALL, autoGate: () => ({ open: true }), killSwitch: ks });
  assert.equal((await orders.setAutoFixes({ tenantId: T, actorPersonId: w.P.lead1, fixes: ["dns"] })).ok, true);
  const dev = async () => (await w.devices.getActive(w.deviceId)).device;
  const enqueue = () => orders.enqueue({ tenantId: T, ticketNo: 1, deviceId: w.deviceId, fixId: "dns", requesterRef: w.P.emp });
  const set = (action, scope, o = {}) => ks.set({ action, scope, by: w.P.lead1, byOwner: true, ...(scope === "company" ? { tenantId: T } : {}), ...(scope === "repair" ? { fixId: "dns" } : {}), ...o });
  return { w, flag, ks, orders, dev, enqueue, set, claim: async () => orders.claim({ device: await dev() }) };
}

for (const scope of ["platform", "company", "repair"]) test(`P14-1 ${scope} stop: no new order, a waiting order is ended and never comes back after release`, async () => {
  const s = await stack(), q = await s.enqueue(); assert.equal(q.ok, true, JSON.stringify(q));
  assert.equal((await s.set("stop", scope)).ok, true);
  assert.deepEqual([(await s.enqueue()).reason], ["kill_switch"]);
  assert.equal((await s.claim()).order, null);
  assert.deepEqual([(await s.orders.get(T, q.runId)).state, (await s.orders.get(T, q.runId)).why], ["failed_to_start", "kill_switch"]);
  s.w.clock.t += 1000; assert.equal((await s.set("release", scope)).ok, true);
  assert.equal((await s.claim()).order, null, "release never revives the old order");
  s.w.clock.t += 1000; assert.equal((await s.enqueue()).ok, true); assert.ok((await s.claim()).order, "new work runs again");
});
test("P14-2 an order queued before a stop stays dead even if nobody claimed during the stop; other companies and repairs are untouched", async () => {
  const s = await stack(), q = await s.enqueue(); s.w.clock.t += 1000;
  await s.set("stop", "platform"); s.w.clock.t += 1000; await s.set("release", "platform");
  assert.equal((await s.claim()).order, null); assert.equal((await s.orders.get(T, q.runId)).why, "kill_switch");
  await s.set("stop", "company", { tenantId: "other-co" }); await s.set("stop", "repair", { fixId: "audio" });
  assert.equal((await s.ks.check({ tenantId: T, fixId: "dns" })).stopped, false);
});
test("P14-3 an order already delivered is not re-issued and its result is still recorded", async () => {
  const s = await stack(), q = await s.enqueue(); assert.ok((await s.claim()).order);
  await s.set("stop", "platform"); s.w.clock.t += 11 * 60_000;
  assert.equal((await s.claim()).order, null); assert.equal((await s.orders.get(T, q.runId)).state, "claimed");
});
test("P14-4 fails closed: unreadable state blocks without destroying orders; a pull during preparation delivers nothing", async () => {
  let broken = false; const s = await stack({ switchOf: (k) => ({ ...k, check: async (x) => (broken ? { stopped: true, scope: "unknown", cutoff: 0 } : k.check(x)) }) }), q = await s.enqueue();
  broken = true; assert.equal((await s.claim()).ok, false); assert.equal((await s.enqueue()).reason, "kill_switch"); assert.equal((await s.orders.get(T, q.runId)).state, "queued");
  const bad = createKillSwitch({ store: { get: async () => { throw new Error("x"); } }, auditStrict: async () => {} });
  assert.deepEqual(await bad.check({ tenantId: T, fixId: "dns" }), { stopped: true, scope: "unknown", cutoff: 0 });
  let calls = 0; const late = await stack({ switchOf: (k) => ({ ...k, check: async (x) => (++calls >= 3 ? { stopped: true, scope: "platform", cutoff: 0 } : k.check(x)) }) });
  await late.enqueue(); assert.equal((await late.claim()).order, null);
});
test("P14-5 a stop works while the audit log is down; a release does not. A lead cannot lift the platform owner's stop", async () => {
  const s = await stack(); s.flag.auditDown = true;
  assert.equal((await s.set("stop", "company")).ok, true);
  assert.equal((await s.set("release", "company")).reason, "audit_unavailable"); s.flag.auditDown = false;
  assert.equal((await s.set("release", "company", { byOwner: false })).reason, "stopped_by_platform_owner");
  assert.equal((await s.set("stop", "company", { byOwner: false })).ok, true, "a lead pressing stop again does not take ownership");
  assert.equal((await s.set("release", "company", { byOwner: false })).reason, "stopped_by_platform_owner");
  assert.equal((await s.set("release", "company")).ok, true); assert.equal((await s.set("release", "company")).reason, "not_stopped");
  assert.equal((await s.set("stop", "platform", { byOwner: false })).reason, "platform_owner_only");
  assert.equal((await s.set("stop", "repair", { fixId: "typo" })).reason, "unknown_repair");
});
test("P14-6 the lab queue obeys the switch, and the real composition wires it", async () => {
  const w = await world(), desk = createNativeDesk({ store: w.store, tenantId: T, now: w.now }), ks = createKillSwitch({ store: w.store, auditStrict: async (e) => w.chain.append(e), now: w.now });
  const lab = createLabRepair({ store: w.store, deskFor: () => desk, token: "t".repeat(40), now: w.now, killSwitch: ks });
  const t = await desk.openRaw({ description: "printer", requester: { personId: w.P.emp }, openedBy: w.P.emp }); await desk.escalate(t.ticketId, ["needs_triage"]);
  const ask = () => lab.request({ tenantId: T, ticketId: t.ticketId, repair: "spooler", consent: true, personId: w.P.lead1 }), by = { by: w.P.lead1, byOwner: true, scope: "repair", fixId: "spooler" };
  assert.equal((await ask()).ok, true); w.clock.t += 1000; await ks.set({ ...by, action: "stop" });
  assert.equal(await lab.claim(), null); await ks.set({ ...by, action: "release" }); assert.equal(await lab.claim(), null);
  await ks.set({ ...by, action: "stop" }); assert.equal((await ask()).error, "kill_switch");
  const composed = composeRepairs({ store: w.store, trees: {}, orderDeps: { store: w.store, devices: w.devices, runStart: {}, authority: w.authority, signer: { kid: "x1", privateKeyPem: EXEC.privateKeyPem }, auditStrict: async () => {}, limiter: {}, persons: w.persons } });
  assert.equal(typeof composed.killSwitch.check, "function");
});

test("P14-6b a ticket waiting for an automatic run that is stopped is escalated to a technician", async () => {
  const w = await world(), strict = async (e) => w.chain.append(e), runStart = createRunStart({ store: w.store, authority: w.authority, devices: w.devices, auditStrict: strict, audit: w.chain.sink, now: w.now });
  const c = composeRepairs({ store: w.store, trees: {}, now: w.now, orderDeps: { store: w.store, devices: w.devices, runStart, authority: w.authority, signer: { kid: "x1", privateKeyPem: EXEC.privateKeyPem }, auditStrict: strict, limiter: createLimiter({ store: w.store, now: w.now }), persons: w.persons } });
  const desk = c.deskFor(T), t = await desk.openRaw({ description: "names do not resolve", requester: { personId: w.P.emp }, openedBy: w.P.emp });
  /* the real automatic gate is closed for this repair, so the waiting order and the ticket state are written by hand */
  await c.killSwitch.set({ action: "stop", scope: "platform", by: w.P.lead1, byOwner: true });
  const s = scopedStore(w.store, T), runId = newRunId(), dev = (await w.devices.getActive(w.deviceId)).device;
  await s.putIfNew("ord/" + runId, { runId, tenantId: T, deviceId: w.deviceId, fixId: "dns", ticketNo: t.ticketId, category: "automatic", state: "queued", createdAt: w.now(), expiresAt: w.now() + 60_000, deliveries: 0 });
  await s.putIfNew("ordq/" + w.deviceId + "/" + runId, { runId });
  assert.equal(t.ok, true, JSON.stringify(t)); const key = "desk/t/" + String(t.ticketId).padStart(9, "0"), e = await s.get(key); assert.ok(e, JSON.stringify([key, (await s.list("desk/")).map((x) => x.key)])); await s.putIfMatch(key, { ...e.value, state: "AUTO_REMEDIATING" }, e.etag);
  assert.equal((await c.orders.claim({ device: dev })).order, null);
  assert.equal((await desk.get(t.ticketId)).record.state, "ESCALATED_L2");
});
test("P14-7 over HTTP: roles, MFA to release, CSRF, company isolation, page", async () => {
  const w = await boot(), url = "/api/killswitch";
  try {
    const anon = client(w); assert.equal((await anon.call("GET", url)).status, 401);
    const owner = client(w); await owner.activate(w.owner.activationCode, "owner1"); await owner.signIn(); await owner.stepUp();
    const made = await owner.call("POST", "/api/onboarding", { step: "company", tenantId: "acme-co", name: "Acme", leadName: "Lead One", leadLogin: "lead1" }); assert.equal(made.status, 201, JSON.stringify(made.data));
    const lead = client(w); await lead.activate(made.data.activationCode, "lead1"); await lead.signIn();
    assert.equal((await lead.call("POST", url, { action: "stop", scope: "platform" })).status, 403);
    assert.equal((await lead.call("POST", url, { action: "stop", scope: "company", tenantId: "velodesk-owner" })).status, 403);
    assert.equal((await lead.call("POST", url, { action: "stop", scope: "company" }, { noCsrf: true })).status, 401);
    assert.equal((await lead.call("POST", url, { action: "stop", scope: "company", reason: "incident" })).status, 200, "stopping needs no step-up");
    const seen = (await lead.call("GET", url)).data; assert.equal(seen.company.active, true); assert.equal(seen.companies, undefined, "no list of other companies"); assert.equal(seen.stoppable, undefined);
    assert.equal((await lead.call("POST", url, { action: "release", scope: "company" })).data.error, "mfa_required");
    await lead.stepUp(); assert.equal((await lead.call("POST", url, { action: "release", scope: "company" })).status, 200);
    const all = (await owner.call("GET", url)).data; assert.equal(all.owner, true); assert.ok(all.stoppable.includes("dns")); assert.ok(all.companies.some((c) => c.tenantId === "acme-co"));
    assert.equal((await owner.call("POST", url, { action: "stop", scope: "platform" })).status, 200);
    const page = await owner.call("GET", "/app/stop"); assert.equal(page.status, 200); assert.ok(page.text.includes("/app/stop.js"));
  } finally { await w.app.close(); }
});
