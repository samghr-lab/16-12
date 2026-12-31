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
const CLEARED = async () => ({ no_job_in_progress: true, no_continuous_sender: true, no_repeated_crash: true, allowed_by_policy: true }); // P24: these tests are about the queue, not the spooler checks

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
  const w = await world(), flag = { auditDown: false, onAudit: {}, seen: [] }, strict = async (e) => { if (flag.auditDown) throw new Error("down"); const r = await w.chain.append(e); flag.seen?.push(e.type); const h = flag.onAudit[e.type]; if (h) { delete flag.onAudit[e.type]; await h(); } return r; };
  const escalated = [], audited = [];
  const watched = { ...w.store, get: async (key) => { const r = await w.store.get(key), h = flag.onSwitchRead; if (h && key === "platform/killswitch") { delete flag.onSwitchRead; await h(); } return r; } };
  const real = createKillSwitch({ store: watched, auditStrict: strict, audit: w.chain.sink, now: w.now }), wrapped = switchOf ? switchOf(real) : real;
  /* flag.after: runs once, right after the next check has answered "go" - the exact window a real stop can land in */
  const ks = { ...wrapped, check: async (x) => { const r = await wrapped.check(x), h = flag.after; if (h) { delete flag.after; await h(); } return r; } };
  const orders = createOrderService({ store: w.store, devices: w.devices, runStart: createRunStart({ store: w.store, authority: w.authority, devices: w.devices, auditStrict: strict, audit: w.chain.sink, now: w.now }), authority: w.authority, signer: { kid: "x1", privateKeyPem: EXEC.privateKeyPem }, auditStrict: strict, audit: w.chain.sink, limiter: createLimiter({ store: w.store, now: w.now }), persons: w.persons, now: w.now, confirmed: ALL, autoGate: () => ({ open: true }), killSwitch: ks, onHalted: async ({ ticketNo }) => { escalated.push(ticketNo); } });
  assert.equal((await orders.setAutoFixes({ tenantId: T, actorPersonId: w.P.lead1, fixes: ["dns"] })).ok, true);
  const dev = async () => (await w.devices.getActive(w.deviceId)).device;
  const enqueue = () => orders.enqueue({ tenantId: T, ticketNo: 1, deviceId: w.deviceId, fixId: "dns", requesterRef: w.P.emp });
  const set = (action, scope, o = {}) => ks.set({ action, scope, by: w.P.lead1, byOwner: true, ...(scope === "company" ? { tenantId: T } : {}), ...(scope === "repair" ? { fixId: "dns" } : {}), ...o });
  return { w, flag, ks, orders, dev, enqueue, set, escalated, claim: async () => orders.claim({ device: await dev() }) };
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
  const late = await stack({ switchOf: (k) => ({ ...k, admit: async () => ({ ok: false, stopped: true, scope: "platform", cutoff: 0 }) }) });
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
const state = async (s, q) => { const r = await s.orders.get(T, q.runId); return [r.state, r.why]; };
const pull = (s) => async () => { s.w.clock.t += 5; await s.set("stop", "platform"); s.w.clock.t += 5; };
const pullAndLift = (s) => async () => { await pull(s)(); await s.set("release", "platform"); s.w.clock.t += 5; };

test("P14-8 a stop that lands while an order is being built: nothing is created", async () => {
  const s = await stack(); s.flag.after = pull(s); assert.equal((await s.enqueue()).reason, "kill_switch");
  await s.set("release", "platform"); assert.equal((await s.claim()).order, null);
  s.w.clock.t += 5; s.flag.after = pullAndLift(s); assert.equal((await s.enqueue()).reason, "kill_switch", "stopped and lifted during the build");
});
test("P14-9 an order created during a stop never runs after release, even if no device asked meanwhile", async () => {
  const s = await stack(); s.flag.onAudit.order_enqueued = () => { s.flag.after = pull(s); }; const q = await s.enqueue(); assert.equal(q.ok, true, "the stop landed after the last check before creation");
  s.w.clock.t += 5; await s.set("release", "platform"); s.w.clock.t += 5;
  assert.equal((await s.claim()).order, null); assert.deepEqual(await state(s, q), ["failed_to_start", "kill_switch"]);
});
for (const [name, arm] of [["stop during preparation", (s) => { s.flag.after = pull(s); }], ["stop and release during preparation", (s) => { s.flag.after = pullAndLift(s); }], ["stop during the delivered audit", (s) => { s.flag.onAudit.order_delivered = pull(s); }], ["stop and release during the delivered audit", (s) => { s.flag.onAudit.order_delivered = pullAndLift(s); }]])
  test("P14-10 " + name + ": the request is not handed out", async () => {
    const s = await stack(), q = await s.enqueue(); assert.equal(q.ok, true); s.w.clock.t += 5; arm(s);
    assert.equal((await s.claim()).order, null); assert.deepEqual(await state(s, q), ["failed_to_start", "kill_switch"]);
    await s.set("release", "platform"); s.w.clock.t += 5; assert.equal((await s.claim()).order, null);
  });
test("P14-11 same millisecond as a release counts as before it; a malformed state counts as stopped", async () => {
  const s = await stack(); await s.set("stop", "platform"); await s.set("release", "platform");
  const q = await s.enqueue(); assert.equal(q.reason, "kill_switch");
  for (const bad of [{ unexpected: true }, "garbage", { all: null, repairs: "x" }, { all: { active: "no", stoppedAt: 1 }, repairs: {}, companies: {} }, { all: null, repairs: { dns: null }, companies: {} }, { all: null, repairs: {} }, { all: null, repairs: {}, companies: { [T]: { active: "true", stoppedAt: 1 } } }, null]) {
    const k = createKillSwitch({ store: { get: async (key) => (key === "platform/killswitch" ? { value: bad, etag: "1" } : null) }, auditStrict: async () => {} });
    assert.equal((await k.check({ tenantId: T, fixId: "dns" })).scope, "unknown", JSON.stringify(bad));
    assert.equal((await k.admit({ tenantId: T, fixId: "dns", askedAt: Date.now() })).ok, false, JSON.stringify(bad));
  }
});
test("P14-12 the audit states only what happened; both services refuse to be built without a switch", async () => {
  const seen = [], w = await world(), k = createKillSwitch({ store: w.store, auditStrict: async (e) => seen.push(e.type), now: w.now }), by = { by: w.P.lead1, byOwner: true, scope: "platform" };
  await k.set({ ...by, action: "release" }); await k.set({ ...by, action: "stop" }); await k.set({ ...by, action: "release" });
  assert.deepEqual(seen, ["kill_switch_release_intent", "kill_switch_release_refused", "kill_switch_stop", "kill_switch_release_intent", "kill_switch_release"]);
  const lost = [], c = createKillSwitch({ store: { get: async () => null, putIfNew: async () => false, putIfMatch: async () => false }, auditStrict: async (e) => lost.push(e.type) });
  assert.equal((await c.set({ ...by, action: "stop" })).reason, "conflict"); assert.deepEqual(lost, ["kill_switch_stop_refused"]);
  assert.throws(() => createOrderService({}), /./); assert.throws(() => createLabRepair({ store: w.store, deskFor: () => null, token: "t".repeat(40) }), /killSwitch/);
});
test("P14-13 lab queue: a stop between the check and the hand-out, and a job asked for while the stop landed", async () => {
  const w = await world(), desk = createNativeDesk({ store: w.store, tenantId: T, now: w.now }), real = createKillSwitch({ store: w.store, auditStrict: async (e) => w.chain.append(e), now: w.now }), hook = {};
  const ks = { admit: real.admit, check: async (x) => { const r = await real.check(x), h = hook.after; if (h) { delete hook.after; await h(); } return r; } };
  const lab = createLabRepair({ spoolerChecks: CLEARED, store: w.store, deskFor: () => desk, token: "t".repeat(40), now: w.now, killSwitch: ks });
  const set = (action) => real.set({ action, scope: "platform", by: w.P.lead1, byOwner: true }), stop = async () => { w.clock.t += 5; await set("stop"); w.clock.t += 5; };
  const ask = async () => { const t = await desk.openRaw({ description: "the printer queue is stuck", requester: { personId: w.P.emp }, openedBy: w.P.emp }); await desk.escalate(t.ticketId, ["needs_triage"]); return lab.request({ tenantId: T, ticketId: t.ticketId, repair: "spooler", consent: true, personId: w.P.lead1 }); };
  assert.equal((await ask()).ok, true); w.clock.t += 5; hook.after = stop; assert.equal(await lab.claim(), null, "stopped right after the first check");
  await set("release"); w.clock.t += 5; assert.equal(await lab.claim(), null);
  hook.after = async () => { await stop(); await set("release"); w.clock.t += 5; };
  assert.equal((await ask()).error, "kill_switch"); assert.equal(await lab.claim(), null);
});
test("P14-6 the lab queue obeys the switch, and the real composition wires it", async () => {
  const w = await world(), desk = createNativeDesk({ store: w.store, tenantId: T, now: w.now }), ks = createKillSwitch({ store: w.store, auditStrict: async (e) => w.chain.append(e), now: w.now });
  const lab = createLabRepair({ spoolerChecks: CLEARED, store: w.store, deskFor: () => desk, token: "t".repeat(40), now: w.now, killSwitch: ks });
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
/* runs `during` while the switch record is being read for the n-th time: the value read is the old one, the change is complete before the reader gets it */
const onSwitchRead = (w, hook) => ({ ...w.store, get: async (key) => { const r = await w.store.get(key); if (key === "platform/killswitch" && hook.left !== undefined && hook.left-- === 0) { delete hook.left; await hook.during(); } return r; } });
for (const scope of ["platform", "company", "repair"]) test(`P14-14 ${scope} stop completing while the last step reads the switch: nothing is handed out (order and lab job)`, async () => {
  for (const lifted of [false, true]) {
    const w = await world(), hook = {}, strict = async (e) => w.chain.append(e), store = onSwitchRead(w, hook);
    const ks = createKillSwitch({ store, auditStrict: strict, now: w.now }), writer = createKillSwitch({ store: w.store, auditStrict: strict, now: w.now });
    const set = async (action) => assert.equal((await writer.set({ action, scope, by: w.P.lead1, byOwner: true, ...(scope === "company" ? { tenantId: T } : {}), ...(scope === "repair" ? { fixId: "spooler" } : {}) })).ok, true);
    const desk = createNativeDesk({ store: w.store, tenantId: T, now: w.now }), lab = createLabRepair({ spoolerChecks: CLEARED, store: w.store, deskFor: () => desk, token: "t".repeat(40), now: w.now, killSwitch: ks });
    const t = await desk.openRaw({ description: "the printer queue is stuck", requester: { personId: w.P.emp }, openedBy: w.P.emp }); await desk.escalate(t.ticketId, ["needs_triage"]);
    assert.equal((await lab.request({ tenantId: T, ticketId: t.ticketId, repair: "spooler", consent: true, personId: w.P.lead1 })).ok, true); w.clock.t += 5;
    hook.left = 1; hook.during = async () => { w.clock.t += 5; await set("stop"); w.clock.t += 5; if (lifted) await set("release"); }; // read 0 = first check, read 1 = the last step
    assert.equal(await lab.claim(), null); assert.equal(hook.left, undefined, "the stop really landed during the last step");
  }
  const s = await stack({ switchOf: (real) => real }), q = await s.enqueue(); assert.equal(q.ok, true); s.w.clock.t += 5;
  s.flag.onAudit.order_delivered = async () => { s.flag.onSwitchRead = async () => { s.w.clock.t += 5; await s.set("stop", scope); s.w.clock.t += 5; }; };
  assert.equal((await s.claim()).order, null); assert.deepEqual(await state(s, q), ["failed_to_start", "kill_switch"]);
});
test("P14-15 a re-issue stopped at the last step keeps the record of the first delivery, says so in the audit and sends the ticket to a technician", async () => {
  for (const at of ["last step", "next claim"]) {
    const s = await stack(), q = await s.enqueue(); assert.ok((await s.claim()).order); const first = await s.orders.get(T, q.runId);
    s.w.clock.t = first.deliveredUntil + 1000;
    if (at === "last step") s.flag.onAudit.order_delivered = pull(s); else await pull(s)();
    assert.equal((await s.claim()).order, null); const after = await s.orders.get(T, q.runId);
    assert.deepEqual([after.state, after.deliveries, after.deliveredUntil], ["claimed", 1, first.deliveredUntil], at);
    assert.deepEqual(s.escalated, [1], at); assert.equal(s.flag.seen.includes("order_delivery_withheld"), at === "last step", at);
  }
});
test("P14-16 a company record that cannot be read as one is not overwritten, and other companies keep working", async () => {
  const w = await world(), k = createKillSwitch({ store: w.store, auditStrict: async () => {}, now: w.now }), by = { by: w.P.lead1, byOwner: false, scope: "company", tenantId: T };
  await w.store.putIfNew("platform/killswitch", { all: null, repairs: {}, companies: { [T]: { active: "true", byOwner: true, stoppedAt: 1 } } });
  for (const action of ["stop", "release"]) assert.equal((await k.set({ ...by, action })).reason, "unavailable");
  assert.equal((await w.store.get("platform/killswitch")).value.companies[T].active, "true");
  assert.equal((await k.check({ tenantId: T, fixId: "dns" })).scope, "unknown"); assert.equal((await k.check({ tenantId: "other-co", fixId: "dns" })).stopped, false);
});
test("P14-17 a release keeps older work dead; an unknown answer at the last step leaves the order waiting", async () => {
  const s = await stack(), q = await s.enqueue(); s.w.clock.t += 5; await s.set("stop", "platform"); s.w.clock.t += 5;
  const before = s.w.clock.t; await s.set("release", "platform"); s.w.clock.t += 5;
  assert.equal((await s.ks.check({ tenantId: T, fixId: "dns" })).cutoff, before, "the release time counts, not only the stop time");
  assert.equal((await s.claim()).order, null);
  let fail = true; const u = await stack({ switchOf: (real) => ({ ...real, admit: async (x) => (fail ? { ok: false, stopped: true, scope: "unknown", cutoff: 0 } : real.admit(x)) }) }), r = await u.enqueue();
  assert.equal((await u.claim()).order, null); assert.deepEqual([(await u.orders.get(T, r.runId)).state, (await u.orders.get(T, r.runId)).deliveries], ["queued", 0]);
  fail = false; assert.ok((await u.claim()).order, "delivered once the switch can be read again");
});
test("P14-18 the last step gives up, and hands out nothing, when it cannot commit", async () => {
  const k = createKillSwitch({ store: { get: async () => null, putIfNew: async () => false, putIfMatch: async () => false }, auditStrict: async () => {} });
  assert.equal((await k.admit({ tenantId: T, fixId: "dns", askedAt: Date.now() })).scope, "unknown");
});
test("P14-19 work whose stop and release both landed while it was being created is ended before any delivery is prepared", async () => {
  const s = await stack(); s.flag.onAudit.order_enqueued = () => { s.flag.after = pullAndLift(s); }; const q = await s.enqueue(); assert.equal(q.ok, true); s.w.clock.t += 5;
  assert.equal((await s.claim()).order, null); assert.deepEqual(await state(s, q), ["failed_to_start", "kill_switch"]); assert.equal(s.flag.seen.includes("order_delivered"), false);
});
test("P14-20 an unknown answer at the last step leaves the lab job queued", async () => {
  const w = await world(), desk = createNativeDesk({ store: w.store, tenantId: T, now: w.now }), real = createKillSwitch({ store: w.store, auditStrict: async (e) => w.chain.append(e), now: w.now }); let fail = true;
  const lab = createLabRepair({ spoolerChecks: CLEARED, store: w.store, deskFor: () => desk, token: "t".repeat(40), now: w.now, killSwitch: { check: real.check, admit: async (x) => (fail ? { ok: false, stopped: true, scope: "unknown", cutoff: 0 } : real.admit(x)) } });
  const t = await desk.openRaw({ description: "the printer queue is stuck", requester: { personId: w.P.emp }, openedBy: w.P.emp }); await desk.escalate(t.ticketId, ["needs_triage"]);
  assert.equal((await lab.request({ tenantId: T, ticketId: t.ticketId, repair: "spooler", consent: true, personId: w.P.lead1 })).ok, true);
  assert.equal(await lab.claim(), null); fail = false; assert.equal((await lab.claim()).repair, "spooler");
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
    const seen = (await lead.call("GET", url)).data; assert.equal(seen.company.active, true); assert.equal(seen.company.reason, "incident"); assert.equal(seen.company.by, undefined); assert.equal(seen.companies, undefined, "no list of other companies"); assert.equal(seen.stoppable, undefined);
    assert.equal((await lead.call("POST", url, { action: "release", scope: "company" })).data.error, "mfa_required");
    await lead.stepUp(); assert.equal((await lead.call("POST", url, { action: "release", scope: "company" })).status, 200);
    const all = (await owner.call("GET", url)).data; assert.equal(all.owner, true); assert.ok(all.stoppable.includes("dns")); assert.ok(all.companies.some((c) => c.tenantId === "acme-co"));
    assert.equal((await owner.call("POST", url, { action: "stop", scope: "platform" })).status, 200);
    const trimmed = (await lead.call("GET", url)).data; assert.deepEqual(trimmed.platform, { active: true }, "no name or reason for company staff");
    const page = await owner.call("GET", "/app/stop"); assert.equal(page.status, 200); assert.ok(page.text.includes("/app/stop.js"));
  } finally { await w.app.close(); }
});
