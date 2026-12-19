/* P7 ticket intake, 8 sources. Evidence: [simulated] T0 (no real mail, API gateway or monitor). */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createNativeDesk } from "../lib/platform/native-desk.mjs"; import { createIntake, SOURCES, CHANNEL } from "../lib/platform/sd-intake.mjs";
const T = "acme-corp", D = "dv_" + "d".repeat(32), person = (role, id = "p-" + role) => ({ kind: "person", role, personId: id });
const mk = () => { const store = createMemoryStore(), audit = []; let down = false; const desk = createNativeDesk({ store, tenantId: T, now: () => 1e9, policy: undefined, classify: () => ({ allowed: false }) });
  const i = createIntake({ store, tenantId: T, desk, auditStrict: async (e) => { if (down) throw new Error("d"); audit.push(e); }, personByEmail: async (m) => (m === "ali@acme.tn" ? { personId: "p-ali" } : null) }); return { i, desk, audit, setDown: (v) => { down = v; } }; };
const ok = { dkim: "pass", spf: "pass" }, mail = (o = {}) => ({ messageId: "<m1@x>", from: "Ali@Acme.tn", subject: "Imprimante", text: "<b>L'imprimante</b> ne marche plus", auth: ok, ...o });
test("P7-I1 all 8 sources exist, each with a channel label", () => { assert.equal(SOURCES.length, 8); assert.ok(SOURCES.every((s) => CHANNEL[s])); });
test("P7-I2 people sources: actor role is checked; employee cannot use technician/manager; manager needs onBehalfOf; no priority accepted", async () => {
  const w = mk(); const p = { description: "mon écran reste noir", priority: "P1" };
  assert.equal((await w.i.submit({ source: "employee", actor: person("employee"), payload: p })).created, true); assert.equal((await w.i.submit({ source: "technician", actor: person("employee"), payload: p })).error, "forbidden_actor");
  assert.equal((await w.i.submit({ source: "manager", actor: person("technician"), payload: { ...p, onBehalfOf: "x" } })).error, "forbidden_actor"); assert.equal((await w.i.submit({ source: "manager", actor: person("lead"), payload: p })).error, "on_behalf_required");
  const m = await w.i.submit({ source: "manager", actor: person("lead"), payload: { ...p, onBehalfOf: "emp-42" } }); const g = await w.desk.get(m.ticketId); assert.equal(g.record.channel, "Internal escalation"); assert.equal(g.record.priority, undefined);
  assert.equal((await w.i.submit({ source: "employee", actor: { kind: "api", role: "employee", personId: "p" }, payload: p })).error, "forbidden_actor");
});
test("P7-I3 AI source: only kind ai with a conversation ref; same conversation twice -> one ticket", async () => {
  const w = mk(); const pl = { description: "Le VPN ne se connecte pas", conversationRef: "conv_12345" };
  assert.equal((await w.i.submit({ source: "ai", actor: person("technician"), payload: pl })).error, "forbidden_actor"); const a = await w.i.submit({ source: "ai", actor: { kind: "ai" }, payload: pl }), b = await w.i.submit({ source: "ai", actor: { kind: "ai" }, payload: pl });
  assert.equal(a.created, true); assert.equal(b.duplicate, true); assert.equal(b.ticketId, a.ticketId);
});
test("P7-I4 monitoring sources: system only; network check is typed (no free text); same fault -> one ticket", async () => {
  const w = mk(); const sys = { kind: "system" }; assert.equal((await w.i.submit({ source: "network_monitoring", actor: person("lead"), payload: { check: "dns", state: "down", target: "dc01" } })).error, "forbidden_actor");
  assert.equal((await w.i.submit({ source: "network_monitoring", actor: sys, payload: { check: "rm -rf", state: "down", target: "dc01" } })).error, "bad_request"); assert.equal((await w.i.submit({ source: "network_monitoring", actor: sys, payload: { check: "dns", state: "down", target: "a;b" } })).error, "bad_request");
  const a = await w.i.submit({ source: "network_monitoring", actor: sys, payload: { check: "dns", state: "down", target: "dc01" } }), b = await w.i.submit({ source: "network_monitoring", actor: sys, payload: { check: "dns", state: "down", target: "dc01" } }); assert.equal(b.ticketId, a.ticketId);
  const d = await w.i.submit({ source: "device_monitoring", actor: sys, payload: { deviceId: D, metric: "cpu_pct", description: "Monitoring alert (crit): cpu_pct = 99" } }); assert.equal(d.created, true); assert.equal((await w.i.submit({ source: "device_monitoring", actor: sys, payload: { deviceId: "x", metric: "m", description: "long enough" } })).error, "bad_request");
});
test("P7-I5 API: key must belong to this company; idempotency key required; replay returns the same ticket", async () => {
  const w = mk(); const pl = { description: "export demandé par ERP", idempotencyKey: "erp-2026-0001" };
  assert.equal((await w.i.submit({ source: "api", actor: { kind: "api", tenantId: "other-co" }, payload: pl })).error, "forbidden_actor"); assert.equal((await w.i.submit({ source: "api", actor: { kind: "api", tenantId: T }, payload: { description: "export demandé" } })).error, "idempotency_key_required");
  const a = await w.i.submit({ source: "api", actor: { kind: "api", tenantId: T }, payload: pl }), b = await w.i.submit({ source: "api", actor: { kind: "api", tenantId: T }, payload: pl }); assert.equal(a.created, true); assert.equal(b.ticketId, a.ticketId);
});
test("P7-I6 email: authenticated known sender -> ticket (html stripped); replay of the same Message-ID -> same ticket; machines are never answered", async () => {
  const w = mk(); const sys = { kind: "system" }; const a = await w.i.submit({ source: "email", actor: sys, payload: mail() }); assert.equal(a.created, true);
  const g = await w.desk.get(a.ticketId); assert.doesNotMatch(g.record.summary, /<b>/); assert.equal(g.record.channel, "Email"); assert.equal(g.record.requester.email, "ali@acme.tn");
  assert.equal((await w.i.submit({ source: "email", actor: sys, payload: mail() })).ticketId, a.ticketId); assert.equal((await w.i.submit({ source: "email", actor: sys, payload: mail({ messageId: "<m2@x>", autoSubmitted: "auto-replied" }) })).dropped, true);
  assert.equal((await w.desk.list()).length, 1);
});
test("P7-I7 email quarantine: failed DKIM, spf-only, or unknown sender create NO ticket but are listed for staff", async () => {
  const w = mk(); const sys = { kind: "system" };
  for (const [i, o] of [[1, { auth: { dkim: "fail", spf: "pass" } }], [2, { auth: { spf: "pass" } }], [3, { from: "stranger@evil.com" }]]) assert.equal((await w.i.submit({ source: "email", actor: sys, payload: mail({ messageId: "<q" + i + "@x>", ...o }) })).quarantined, true);
  assert.equal((await w.desk.list()).length, 0); assert.deepEqual((await w.i.quarantined()).map((q) => q.reason).sort(), ["sender_not_authenticated", "sender_not_authenticated", "unknown_sender"]);
  assert.equal((await w.i.submit({ source: "email", actor: person("employee"), payload: mail() })).error, "forbidden_actor");
});
test("P7-I8 fail closed: audit down -> no ticket and no quarantine record; bad source / payload refused", async () => {
  const w = mk(); w.setDown(true); assert.equal((await w.i.submit({ source: "employee", actor: person("employee"), payload: { description: "problème réseau" } })).error, "unavailable");
  assert.equal((await w.i.submit({ source: "email", actor: { kind: "system" }, payload: mail({ auth: {} }) })).error, "unavailable"); assert.equal((await w.desk.list()).length, 0); assert.equal((await w.i.quarantined()).length, 0);
  assert.equal((await w.i.submit({ source: "fax", actor: {}, payload: {} })).error, "bad_request"); assert.equal((await w.i.submit({ source: "employee", actor: person("employee"), payload: null })).error, "bad_request");
});
