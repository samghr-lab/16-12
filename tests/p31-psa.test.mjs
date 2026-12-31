/* [SIMULATED] minimal PSA on the ticket system: contract hours, time entries, monthly statement (NOT an invoice), and the /api/ops surface for monitoring + PSA. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs";
import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createPsa } from "../lib/platform/psa.mjs";
import { createOpsApi } from "../lib/platform/ops-http.mjs";
import { boot, client } from "./helpers/app-harness.mjs";

const T = "acme-corp", LEAD = { personId: "lead1", role: "lead" }, TECH = { personId: "tech1", role: "technician" }, TECH2 = { personId: "tech2", role: "technician" }, EMP = { personId: "e1", role: "employee" };
const AUTH = { personId: "own1", role: "contract_authority", via: "owner" };
const NOW = Date.parse("2026-12-15T10:00:00Z");
async function world({ auditFails = false } = {}) {
  let clock = NOW; const now = () => clock, store = createMemoryStore();
  const desk = createNativeDesk({ store, tenantId: T, now, classify: () => ({ allowed: false }) });
  const mon = (await desk.openRaw({ description: "Monitoring alert (crit): disk", channel: "Monitoring alert", openedBy: "monitoring" })).ticketId;
  const man = (await desk.openRaw({ description: "printer is broken" })).ticketId;
  const psa = createPsa({ store, tenantId: T, desk, now, auditStrict: async () => { if (auditFails) throw new Error("down"); } });
  return { store, desk, psa, mon, man, set: (iso) => { clock = Date.parse(iso); } };
}
const entry = (ticketId, x = {}) => ({ actor: TECH, ticketId, minutes: 30, kind: "ticket_work", billable: true, ...x });

test("P31-1 statement: billable minutes against the contract, overage, monitoring tickets marked", async () => {
  const w = await world(); await w.psa.setContract({ actor: AUTH, includedMinutes: 60 });
  await w.psa.logTime(entry(w.mon, { minutes: 50 })); await w.psa.logTime(entry(w.man, { minutes: 25 })); await w.psa.logTime(entry(w.man, { minutes: 15, billable: false }));
  const s = await w.psa.statement({ month: "2026-12" });
  assert.deepEqual([s.includedMinutes, s.billableMinutes, s.nonBillableMinutes, s.remainingMinutes, s.overageMinutes, s.simulated], [60, 75, 15, 0, 15, true]);
  assert.deepEqual(s.tickets.map((t) => [t.ticketId, t.billableMinutes, t.fromMonitoring]), [[w.mon, 50, true], [w.man, 25, false]]);
  assert.match(s.note, /not an invoice/i);
});
test("P31-2 no contract = unknown, never zero or unlimited; a later contract does not rewrite an earlier month", async () => {
  const w = await world(); await w.psa.logTime(entry(w.man));
  let s = await w.psa.statement({ month: "2026-12" }); assert.deepEqual([s.includedMinutes, s.remainingMinutes, s.overageMinutes], [null, null, null]);
  await w.psa.setContract({ actor: AUTH, includedMinutes: 600 }); w.set("2027-01-05T10:00:00Z"); await w.psa.setContract({ actor: AUTH, includedMinutes: 100 });
  assert.equal((await w.psa.statement({ month: "2026-12" })).includedMinutes, 600); assert.equal((await w.psa.statement({ month: "2027-01" })).includedMinutes, 100);
  assert.equal((await w.psa.statement({ month: "2026-11" })).includedMinutes, null);
  for (const month of ["2026-13", "26-12", "", null]) assert.equal((await w.psa.statement({ month })).error, "bad_request");
});
test("P31-3 refusals: role, unknown ticket, bad minutes/kind/billable/date, audit down", async () => {
  const w = await world();
  for (const [x, error] of [[{ actor: EMP }, "forbidden"], [{ actor: null }, "forbidden"], [{ ticketId: 999 }, "not_found"], [{ minutes: 0 }, "bad_request"], [{ minutes: 481 }, "bad_request"], [{ minutes: 1.5 }, "bad_request"], [{ kind: "coffee" }, "bad_request"],
    [{ billable: "yes" }, "bad_request"], [{ date: "2026-12-16" }, "bad_request"], [{ date: "2026-09-01" }, "bad_request"], [{ date: "2026-02-30" }, "bad_request"], [{ requestId: "../x" }, "bad_request"]])
    assert.equal((await w.psa.logTime(entry(w.man, x))).error, error, JSON.stringify(x));
  assert.equal((await w.psa.setContract({ actor: TECH, includedMinutes: 60 })).error, "forbidden");
  assert.equal((await w.psa.setContract({ actor: LEAD, includedMinutes: 60 })).error, "forbidden", "a lead is not the contract authority");
  for (const includedMinutes of [-1, 1.5, 100001, "60"]) assert.equal((await w.psa.setContract({ actor: AUTH, includedMinutes })).error, "bad_request");
  const d = await world({ auditFails: true }); assert.equal((await d.psa.logTime(entry(d.man))).error, "unavailable"); assert.equal((await d.psa.entries(d.man)).entries.length, 0);
});
test("P31-4 the same request id is counted once; a void keeps the trace and only the author or a lead can do it", async () => {
  const w = await world(); const a = await w.psa.logTime(entry(w.man, { requestId: "req-0001" })), b = await w.psa.logTime(entry(w.man, { requestId: "req-0001" }));
  assert.deepEqual([a.ok, b.ok, b.duplicate], [true, true, true]); assert.equal((await w.psa.entries(w.man)).entries.length, 1);
  assert.equal((await w.psa.logTime(entry(w.man, { requestId: "req-0001", minutes: 90 }))).error, "conflict");
  assert.equal((await w.psa.voidEntry({ actor: TECH2, entryId: a.entryId })).error, "forbidden");
  assert.equal((await w.psa.voidEntry({ actor: TECH, entryId: a.entryId })).ok, true); assert.equal((await w.psa.voidEntry({ actor: LEAD, entryId: a.entryId })).error, "bad_state");
  assert.equal((await w.psa.logTime(entry(w.man, { requestId: "req-0001" }))).error, "conflict", "a voided entry is not reported as logged");
  assert.equal((await w.psa.entries(w.man)).entries[0].voided, true); assert.equal((await w.psa.statement({ month: "2026-12" })).billableMinutes, 0);
});
test("P31-5 another company sees nothing", async () => {
  const w = await world(); await w.psa.logTime(entry(w.man));
  const other = createPsa({ store: w.store, tenantId: "other-co", desk: createNativeDesk({ store: w.store, tenantId: "other-co", classify: () => ({ allowed: false }) }), now: () => NOW, auditStrict: async () => {} });
  assert.equal((await other.statement({ month: "2026-12" })).billableMinutes, 0); assert.equal((await other.logTime(entry(w.man))).error, "not_found");
});
test("P31-6 route roles: monitoring and PSA writes are not open to employees or (where lead-only) to technicians", async () => {
  const nope = () => { throw new Error("must not be reached"); };
  const call = async (actor, path, method = "POST") => (await createOpsApi({ authorize: async () => ({ ok: true, tenantId: T, actor, personId: "p" }), opsFor: () => ({ watch: { view: nope }, psa: {}, signals: {} }) })({ method, path, body: "{}" })).status;
  for (const p of ["monitor/profile", "monitor/maintenance", "monitor/maintenance-end", "monitor/checks", "monitor/events", "monitor/discovery-tickets", "psa/contract", "psa/statement"]) { assert.equal(await call("employee", "/api/ops/" + p), 403, p); assert.equal(await call("l2_engineer", "/api/ops/" + p), 403, p); }
  for (const p of ["psa/time", "psa/entries", "psa/void"]) assert.equal(await call("employee", "/api/ops/" + p), 403, p);
  assert.equal(await call("employee", "/api/ops/monitor", "GET"), 403);
});
test("P31-7 end to end on the real server (VD_OPS=1): simulated fleet -> monitoring ticket -> server offline -> time on the ticket -> statement; without VD_OPS the routes do not exist", async () => {
  const off = await boot(); try { const c = client(off); await c.activate(off.owner.activationCode, "owner1"); await c.signIn(); assert.equal((await c.call("GET", "/api/ops/monitor")).status, 404); } finally { await off.app.close(); }
  const w = await boot({ VD_OPS: "1" });
  try {
    const c = client(w); await c.activate(w.owner.activationCode, "owner1"); await c.signIn();
    const post = async (p, b = {}) => { const r = await c.call("POST", "/api/ops/" + p, b); assert.equal(r.status, 200, p + " " + r.text); return r.data; };
    await post("sim/seed");
    const dev = (await c.call("GET", "/api/ops/fleet")).data.devices[0].deviceId;
    await post("monitor/profile", { deviceId: dev, role: "server" });
    w.skip(40 * 60_000); await c.signIn();
    const tick = await post("tick"); assert.deepEqual(tick.monitoring.offline, [dev]);
    const net = await post("monitor/checks", { checks: [{ target: "gw", kind: "gateway", up: false }] }); assert.equal(net.simulated, true);
    assert.equal((await post("monitor/events", { deviceId: dev, events: [{ type: "disk_error", at: w.now() }] })).tickets.length, 1);
    assert.ok((await post("monitor/discovery-tickets")).opened >= 1);
    const view = (await c.call("GET", "/api/ops/monitor")).data; assert.equal(view.profiles[0].role, "server");
    /* a technician of the owner company cannot set hours until the owner delegates it, and needs step-up */
    const made = await (async () => { await c.stepUp(); const r = await c.call("POST", "/api/onboarding", { step: "employee", displayName: "Tech One", role: "technician", login: "tech1" }); assert.equal(r.status, 201, r.text); return r.data; })();
    const t = client(w); await t.activate(made.activationCode, "tech1"); await t.signIn(); await t.stepUp();
    const contract = { tenantId: "velodesk-owner", includedMinutes: 120 }, asTech = () => t.call("POST", "/api/ops/psa/contract", contract);
    assert.equal((await asTech()).status, 403);
    const tid = (await w.app.services.store.list("person/")).map((e) => e.value).find((p) => p.displayName === "Tech One").personId;
    await c.stepUp(); await post("psa/delegate", { personId: tid, grant: true }); assert.equal((await asTech()).status, 200);
    await post("psa/delegate", { personId: tid, grant: false }); assert.equal((await asTech()).status, 403);
    assert.equal((await c.call("POST", "/api/ops/psa/contract", { tenantId: "no-such-co", includedMinutes: 1 })).status, 404);
    const ticketId = tick.monitoring.tickets[0].ticketId; await post("psa/time", { ticketId, minutes: 20, kind: "ticket_work", billable: true });
    assert.equal((await post("psa/entries", { ticketId })).entries.length, 1);
    const st = await post("psa/statement", { month: new Date(w.now()).toISOString().slice(0, 7) }); assert.deepEqual([st.billableMinutes, st.remainingMinutes, st.tickets[0].fromMonitoring], [20, 100, true]);
    assert.equal((await c.call("POST", "/api/ops/psa/time", { ticketId, minutes: 20, kind: "ticket_work", billable: true }, { noCsrf: true })).status >= 400, true);
  } finally { await w.app.close(); }
});
