/* PR #46 review: (1) a crash anywhere around ticket creation never duplicates a ticket or loses a one-time signal; (2) only the platform owner or a delegate of the owner's own staff sets contract hours, audited;
   (3) no time kind reads as remote access. [SIMULATED] */
import test from "node:test"; import assert from "node:assert/strict"; import crypto from "node:crypto"; import { boot, client } from "./helpers/app-harness.mjs";
import { createMemoryStore } from "../lib/store/cas-store.mjs";
import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createAlertTickets } from "../lib/platform/mon-alert-tickets.mjs";
import { createMonitorWatch } from "../lib/platform/mon-watch.mjs";
import { createSignals, hardwareAlerts } from "../lib/platform/mon-signals.mjs";
import { createHardwareInventory } from "../lib/platform/asset-hw.mjs";
import { createPsa, TIME_KINDS } from "../lib/platform/psa.mjs";
import { createContractAuthority } from "../lib/platform/psa-authority.mjs";
import { createOpsApi } from "../lib/platform/ops-http.mjs";

const T = "acme-corp", D = "dv_" + "1".repeat(32), OWN = "velodesk-owner", DISK = { metric: "disk_used_pct", severity: "crit", value: 99 };
/* a store that "crashes" (throws) at the n-th write whose key matches, once */
function crashing(match, when = "before") {
  const inner = createMemoryStore(); let armed = true;
  const wrap = (name) => async (key, ...a) => { const hit = armed && match(key, name, a); if (hit && when === "before") { armed = false; throw new Error("crash"); } const r = await inner[name](key, ...a); if (hit) { armed = false; throw new Error("crash"); } return r; };
  return { ...inner, get: inner.get.bind(inner), list: inner.list.bind(inner), putIfNew: wrap("putIfNew"), putIfMatch: wrap("putIfMatch"), deleteIfMatch: wrap("deleteIfMatch") };
}
const mk = (store) => { let clock = 1_800_000_000_000; const now = () => clock; const desk = createNativeDesk({ store, tenantId: T, now, classify: () => ({ allowed: false }) });
  const alerts = createAlertTickets({ store, tenantId: T, desk, now }); const deps = { store, tenantId: T, alertTickets: alerts, deviceOk: async () => true, auditStrict: async () => {}, now };
  return { store, desk, alerts, now, skip: (ms) => { clock += ms; }, signals: createSignals(deps), watch: createMonitorWatch(deps) }; };

const POINTS = {
  "after the ticket record is written": [(k, op) => /desk\/t\//.test(k) && op === "putIfNew", "after"],
  "before the ticket record is written": [(k, op) => /desk\/t\//.test(k) && op === "putIfNew", "before"],
  "before the alert record is written": [(k) => /alertticket\//.test(k), "before"],
  "after the alert record is written": [(k) => /alertticket\//.test(k), "after"],
  "after the ticket number is reserved": [(k) => /desk\/x\//.test(k), "after"],
};
for (const [name, [match, when]] of Object.entries(POINTS)) test("P32-1 crash " + name + ": the retry ends with exactly ONE ticket, correctly linked (even much later)", async () => {
  const w = mk(crashing(match, when)); await w.alerts.open({ deviceId: D, source: "agent", alerts: [DISK] }).catch(() => {});
  w.skip(3_600_000); const r = await w.alerts.open({ deviceId: D, source: "agent", alerts: [DISK] }); assert.equal(r.ok, true);
  const all = await w.desk.list(); assert.equal(all.length, 1); assert.equal(await w.alerts.ticketFor(D, "disk_used_pct"), all[0].id); assert.equal(await w.alerts.priorityOf(all[0].id), "P1");
});
test("P32-2 the reservation does not block a NEW ticket after the old one was closed", async () => {
  const w = mk(createMemoryStore()), open = () => w.alerts.open({ deviceId: D, source: "agent", alerts: [DISK] }); const id = (await open()).tickets[0].ticketId;
  await w.desk.escalate(id, ["sla_breach"]); await w.desk.takeL2(id); await w.desk.resolveL2(id); assert.equal((await w.desk.close(id)).ok, true);
  await Promise.all([open(), open()]); assert.equal((await w.desk.list()).length, 2);
});
for (const [name, match] of [["before the ticket", (k, op) => /desk\/t\//.test(k) && op === "putIfNew"], ["before the pending marker", (k) => /mon\/pending\//.test(k)]]) test("P32-3 a system event survives a crash " + name + " and is ticketed once", async () => {
  const w = mk(crashing(match)); await w.signals.reportEvents({ source: "synthetic", deviceId: D, events: [{ type: "disk_error", at: w.now() }] }).catch(() => {});
  await w.watch.sweep(); await w.watch.sweep(); assert.equal((await w.desk.list()).length, 1);
});
test("P32-4 a hardware change is kept in the inventory record until ticketed, even if the process dies before the ticket hook runs", async () => {
  const w = mk(createMemoryStore()), hw = createHardwareInventory({ store: w.store, now: w.now });
  await hw.ingest({ tenantId: T, deviceId: D, facts: { serial: "A" } }); await hw.ingest({ tenantId: T, deviceId: D, facts: { serial: "B" } }); /* the hook never runs */
  await w.watch.sweep(); await w.watch.sweep(); const all = await w.desk.list(); assert.equal(all.length, 1); assert.match(all[0].summary, /hw:serial/);
});

test("P32-4b a signal whose ticket was made but never cleared does not come back after a person closed that ticket", async () => {
  const w = mk(crashing((k, op, a) => /mon\/ev\//.test(k) && op === "putIfMatch" && a[0].outbox.length === 0));
  await w.signals.reportEvents({ source: "synthetic", deviceId: D, events: [{ type: "disk_error", at: w.now() }] }).catch(() => {});
  const [t] = await w.desk.list(); await w.desk.escalate(t.id, ["sla_breach"]); await w.desk.takeL2(t.id); await w.desk.resolveL2(t.id); assert.equal((await w.desk.close(t.id)).ok, true);
  await w.watch.sweep(); await w.watch.sweep(); assert.equal((await w.desk.list()).length, 1);
});

/* ---- contract authority ---- */
function authority({ auditDown = false } = {}) {
  const store = createMemoryStore(), audit = [];
  const people = [{ personId: "own1", tenantId: OWN, role: "lead", status: "active" }, { personId: "staff1", tenantId: OWN, role: "technician", status: "active" }, { personId: "emp1", tenantId: OWN, role: "employee", status: "active" }, { personId: "gone1", tenantId: OWN, role: "technician", status: "disabled" }, { personId: "lead1", tenantId: T, role: "lead", status: "active" }];
  const a = createContractAuthority({ store, ownerTenantId: OWN, ownerPersonIds: ["own1"], people: async () => people, auditStrict: async (e) => { if (auditDown) throw new Error("down"); audit.push(e); } });
  return { a, audit, people, store };
}
const OWNER = { tenantId: OWN, personId: "own1" }, STAFF = { tenantId: OWN, personId: "staff1" }, LEAD = { tenantId: T, personId: "lead1" };
test("P32-5 authority: owner yes; client lead no; owner staff only once delegated, and no longer after revoke or deactivation; every change audited", async () => {
  const w = authority(); assert.equal(await w.a.may(OWNER), "owner"); assert.equal(await w.a.may(LEAD), null); assert.equal(await w.a.may(STAFF), null);
  assert.equal((await w.a.grant({ by: OWNER, personId: "staff1" })).ok, true); assert.equal(await w.a.may(STAFF), "delegate"); assert.equal(await w.a.may({ tenantId: T, personId: "staff1" }), null);
  w.people[1].status = "disabled"; assert.equal(await w.a.may(STAFF), null); w.people[1].status = "active";
  assert.equal((await w.a.revoke({ by: OWNER, personId: "staff1" })).ok, true); assert.equal(await w.a.may(STAFF), null);
  assert.deepEqual(w.audit.map((e) => [e.type, e.by, e.personId]), [["psa_delegate_granted", "own1", "staff1"], ["psa_delegate_revoked", "own1", "staff1"]]);
});
test("P32-6 authority refusals: only the owner delegates; only active STAFF of the owner company can be a delegate; audit down writes nothing", async () => {
  const w = authority(); assert.equal((await w.a.grant({ by: LEAD, personId: "staff1" })).error, "forbidden"); assert.equal((await w.a.grant({ by: STAFF, personId: "staff1" })).error, "forbidden");
  for (const personId of ["lead1", "emp1", "gone1", "nobody", "../x", undefined]) assert.equal((await w.a.grant({ by: OWNER, personId })).error, "bad_request", String(personId));
  const d = authority({ auditDown: true }); assert.equal((await d.a.grant({ by: OWNER, personId: "staff1" })).error, "unavailable"); assert.equal(await d.a.may(STAFF), null);
});
test("P32-7 the contract write itself refuses every role except the authority, and audits who, for whom, old and new value", async () => {
  const store = createMemoryStore(), audit = [], desk = createNativeDesk({ store, tenantId: T, classify: () => ({ allowed: false }) });
  const psa = createPsa({ store, tenantId: T, desk, auditStrict: async (e) => audit.push(e) });
  for (const role of ["lead", "technician", "employee", undefined]) assert.equal((await psa.setContract({ actor: { personId: "x", role }, includedMinutes: 60 })).error, "forbidden");
  const actor = { personId: "own1", role: "contract_authority", via: "owner" }; await psa.setContract({ actor, includedMinutes: 60 }); await psa.setContract({ actor, includedMinutes: 90 });
  assert.deepEqual(audit.map((e) => [e.type, e.tenantId, e.by, e.via, e.previousMinutes, e.includedMinutes]), [["psa_contract_set", T, "own1", "owner", null, 60], ["psa_contract_set", T, "own1", "owner", 60, 90]]);
});
test("P32-8 route: a client lead is refused (and it is audited); the authority needs step-up and an existing company; with no authority configured nobody can", async () => {
  const set = [], denied = [];
  const api = ({ via = "owner", steppedUp = true, configured = true, personId = "own1" } = {}) => createOpsApi({ authorize: async () => ({ ok: true, tenantId: OWN, actor: "it_approver", personId }), opsFor: (t) => ({ psa: { setContract: async (x) => { set.push([t, x.actor.role, x.includedMinutes]); return { ok: true }; } } }), stepUp: async () => steppedUp,
    ...(configured ? { contracts: { may: async () => via, denied: async (a) => denied.push(a.personId) }, companyExists: async (t) => t === T } : {}) });
  const call = async (h, body = { tenantId: T, includedMinutes: 60 }) => { const r = await h({ method: "POST", path: "/api/ops/psa/contract", body: JSON.stringify(body) }); return [r.status, JSON.parse(r.body).error]; };
  assert.deepEqual(await call(api({ via: null, personId: "lead1" })), [403, "forbidden"]); assert.deepEqual(denied, ["lead1"]);
  assert.deepEqual(await call(api({ configured: false })), [403, "forbidden"]);
  assert.deepEqual(await call(api({ steppedUp: false })), [403, "mfa_required"]);
  assert.deepEqual(await call(api(), { tenantId: "no-such-co", includedMinutes: 60 }), [404, "not_found"]); assert.deepEqual(await call(api(), { includedMinutes: 60 }), [404, "not_found"]);
  assert.equal(set.length, 0); assert.equal((await call(api()))[0], 200); assert.deepEqual(set, [[T, "contract_authority", 60]]);
});
test("P32-9 no time kind reads as remote access or control", async () => {
  assert.deepEqual([...TIME_KINDS], ["onsite", "phone", "ticket_work", "admin"]);
  const store = createMemoryStore(), desk = createNativeDesk({ store, tenantId: T, classify: () => ({ allowed: false }) }), id = (await desk.openRaw({ description: "printer is broken" })).ticketId;
  const psa = createPsa({ store, tenantId: T, desk, auditStrict: async () => {} });
  assert.equal((await psa.logTime({ actor: { personId: "t", role: "technician" }, ticketId: id, minutes: 5, kind: "remote", billable: true })).error, "bad_request");
});
test("P32-10 (security, HTTP) a client cannot pre-claim a monitoring ticket's key or pose as the monitoring channel", async () => {
  const w = await boot({ VD_OPS: "1" });
  try {
    const lead = client(w); await lead.activate(w.owner.activationCode, "owner1"); await lead.signIn(); await lead.stepUp();
    const made = await lead.call("POST", "/api/onboarding", { step: "employee", displayName: "Emp One", role: "employee", login: "emp1" }); assert.equal(made.status, 201, made.text);
    const emp = client(w); await emp.activate(made.data.activationCode, "emp1"); await emp.signIn();
    const idempotencyKey = crypto.createHash("sha256").update(JSON.stringify([D, "disk_used_pct", "after:0"])).digest("hex");
    const r = await emp.call("POST", "/api/desk/tickets", { description: "printer is slow", idempotencyKey, channel: "Monitoring alert" }); assert.equal(r.status, 201, r.text);
    const desk = w.app.services.repairs.deskFor("velodesk-owner"); assert.notEqual((await desk.get(r.data.ticketId)).record.channel, "Monitoring alert");
    const alerts = createAlertTickets({ store: w.app.services.store, tenantId: "velodesk-owner", desk });
    const t = (await alerts.open({ deviceId: D, source: "agent", alerts: [DISK] })).tickets[0]; assert.equal(t.created, true); assert.notEqual(t.ticketId, r.data.ticketId);
    assert.notEqual((await desk.get(r.data.ticketId)).record.impact, "high");
  } finally { await w.app.close(); }
});
test("P32-11 refusals are audited without crashing on hostile values and without flooding the chain", async () => {
  const w = authority(); const hostile = { toString: 1, valueOf: 1 };
  await w.a.denied(LEAD, hostile); assert.equal(w.audit.length, 1); assert.equal(w.audit[0].targetTenantId, "");
  for (let i = 0; i < 20; i++) await w.a.denied(LEAD, T); assert.equal(w.audit.length, 1, "one entry per person per minute");
});
test("P32-12 odd input: a non-string target rejects the batch; a late event with an older time still opens a ticket; one broken pending item does not stop the sweep; the change log stays small", async () => {
  const w = mk(createMemoryStore()), gw = { target: "gw", kind: "gateway", up: false };
  assert.equal((await w.signals.reportChecks({ source: "synthetic", checks: [gw, { ...gw, target: 123 }] })).error, "bad_request"); assert.equal((await w.signals.networkState()).length, 0);
  const send = (at) => w.signals.reportEvents({ source: "synthetic", deviceId: D, events: [{ type: "disk_error", at }] });
  await send(w.now()); const [t] = await w.desk.list(); await w.desk.escalate(t.id, ["sla_breach"]); await w.desk.takeL2(t.id); await w.desk.resolveL2(t.id); assert.equal((await w.desk.close(t.id)).ok, true);
  await send(w.now() - 60_000); assert.equal((await w.desk.list()).length, 2);
  await w.store.putIfNew("t/" + T + "/mon/pending/broken/hw_x", { deviceId: D, source: "agent", alert: null });
  await w.watch.setProfile({ actor: { personId: "l", role: "lead" }, deviceId: D, role: "server" }); w.skip(31 * 60_000); const s = await w.watch.sweep(); assert.deepEqual([s.offline, s.ok], [[D], true]);
  const hw = createHardwareInventory({ store: w.store, now: w.now }), soft = (p) => ({ serial: "A", software: Array.from({ length: 300 }, (_, i) => ({ name: p + i })) });
  await hw.ingest({ tenantId: T, deviceId: D, facts: soft("a") }); await hw.ingest({ tenantId: T, deviceId: D, facts: soft("b") }); const [e] = await hw.changes(T, D);
  assert.ok(e.software.added.length <= 50 && e.software.removed.length <= 50); assert.deepEqual(e.software.total, { added: 300, removed: 300, updated: 0 });
});
