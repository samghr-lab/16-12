/* Found in the end-to-end audit of 2027-01-01: automatic assignment did not show on the ticket; behind a reverse proxy every client had one address. Evidence: [simulated] loopback. */
import test from "node:test"; import assert from "node:assert/strict";
import { boot, client } from "./helpers/app-harness.mjs";
import { createHttpServer } from "../lib/platform/http-server.mjs";
import { createMonitorWatch } from "../lib/platform/mon-watch.mjs";
import { createMemoryStore } from "../lib/store/cas-store.mjs";
import { OPS_LIMITS } from "../lib/platform/ops-http.mjs";

async function desk() {
  const w = await boot({ VD_OPS: "1" }), lead = client(w);
  await lead.activate(w.owner.activationCode, "owner1"); await lead.signIn(); await lead.stepUp();
  const person = async (login, name, role) => { const r = await lead.call("POST", "/api/onboarding", { step: "employee", displayName: name, role, login }); assert.equal(r.status, 201, r.text); const c = client(w); await c.activate(r.data.activationCode, login); await c.signIn(); return { c, personId: r.data.personId }; };
  const t1 = await person("tech1", "Tech One", "technician"), t2 = await person("tech2", "Tech Two", "technician"), emp = await person("emp1", "Emp One", "employee");
  const open = async () => { const m = await emp.c.call("POST", "/api/desk/tickets", { description: "my printer does not print at all" }); assert.equal(m.status, 201); assert.equal((await lead.call("POST", "/api/desk/tickets/" + m.data.ticketId + "/escalate", { reasons: ["needs_triage"] })).status, 200); return m.data.ticketId; };
  const row = async (id) => (await lead.call("GET", "/api/desk/tickets")).data.tickets.find((x) => x.id === id);
  const tick = async () => { const r = await lead.call("POST", "/api/ops/tick", {}); assert.equal(r.status, 200, r.text); return r.data; };
  return { w, lead, t1, t2, emp, open, row, tick };
}

test("P37-1 an automatic assignment shows on the ticket the technician sees", async () => {
  const d = await desk();
  try {
    const id = await d.open(); await d.tick(); const row = await d.row(id);
    assert.ok([d.t1.personId, d.t2.personId].includes(row.assigneeId), JSON.stringify(row)); assert.match(row.assigneeName, /^Tech /);
    assert.equal((await d.lead.call("GET", "/api/ops/tickets/" + id + "/status")).data.assignee, row.assigneeId);
  } finally { await d.w.app.close(); }
});
test("P37-2 a manual assignment is never overwritten by a tick", async () => {
  const d = await desk();
  try {
    const id = await d.open();
    for (const who of [d.t2, d.t1]) {
      const u = await d.lead.call("POST", "/api/desk/tickets/" + id + "/update", { assigneeId: who.personId }); assert.equal(u.status, 200, u.text); await d.tick();
      assert.equal((await d.row(id)).assigneeId, who.personId); assert.equal((await d.lead.call("GET", "/api/ops/tickets/" + id + "/status")).data.assignee, who.personId);
    }
    assert.equal((await d.emp.c.call("POST", "/api/desk/tickets/" + id + "/update", { assigneeId: d.emp.personId })).status, 403);
  } finally { await d.w.app.close(); }
});

const ipSeen = async (trustedProxies, xff) => {
  const s = createHttpServer({ trustedProxies, routes: [{ prefix: "/ip", handler: async (r) => ({ status: 200, headers: {}, body: r.ip }) }] }); const a = await s.listen(0);
  try { return await (await fetch("http://127.0.0.1:" + a.port + "/ip", { headers: xff === undefined ? {} : { "x-forwarded-for": xff } })).text(); } finally { await s.close(); }
};
test("P37-3 X-Forwarded-For counts only from a trusted proxy, and only its right-most untrusted entry", async () => {
  assert.equal(await ipSeen([], "203.0.113.9"), "127.0.0.1", "not trusted: a client cannot choose its own address");
  assert.equal(await ipSeen(["127.0.0.1"], "203.0.113.9"), "203.0.113.9");
  assert.equal(await ipSeen(["127.0.0.1"], "1.2.3.4, 203.0.113.9"), "203.0.113.9", "what the client prepended is ignored");
  assert.equal(await ipSeen(["127.0.0.1", "10.0.0.2"], "203.0.113.9, 10.0.0.2"), "203.0.113.9");
  for (const bad of [undefined, "", "not-an-ip", "203.0.113.9, junk"]) assert.equal(await ipSeen(["127.0.0.1"], bad), "127.0.0.1", String(bad));
  assert.throws(() => createHttpServer({ trustedProxies: ["nginx.local"] }), /trustedProxies/);
});
test("P37-4 behind a trusted proxy one noisy client does not lock out another", async () => {
  const w = await boot({ VD_OPS: "1", VD_TRUSTED_PROXIES: "127.0.0.1" });
  try {
    const get = async (ip) => (await fetch(w.base + "/api/ops/autonomy", { headers: { "x-forwarded-for": ip } })).status;
    for (let i = 0; i < OPS_LIMITS.ip.max; i++) await get("203.0.113.1");
    assert.equal(await get("203.0.113.1"), 429); assert.equal(await get("203.0.113.2"), 401);
  } finally { await w.app.close(); }
});

test("P37-5 a proxy that writes ip:port still gives every client its own address", async () => {
  assert.equal(await ipSeen(["127.0.0.1"], "203.0.113.9:51234"), "203.0.113.9");
  assert.equal(await ipSeen(["127.0.0.1"], "[2001:db8::7]:443"), "2001:db8::7");
  assert.equal(await ipSeen(["127.0.0.1"], "2001:db8::7"), "2001:db8::7");
  assert.equal(await ipSeen(["127.0.0.1"], "nonsense:80"), "127.0.0.1");
});
test("P37-6 the audit entry of a monitoring change says what was set", async () => {
  const seen = [], watch = createMonitorWatch({ store: createMemoryStore(), tenantId: "acme-corp", alertTickets: {}, deviceOk: async () => true, auditStrict: async (e) => seen.push(e), now: () => 1_000_000 });
  const actor = { role: "lead", personId: "lead1" }, deviceId = "dv_" + "2".repeat(32);
  await watch.setProfile({ actor, deviceId, role: "server", watchOffline: false, criticalServices: ["Spooler"] }); await watch.setMaintenance({ actor, deviceId, minutes: 10080 });
  assert.deepEqual([seen[0].role, seen[0].watchOffline, seen[0].services], ["server", false, "Spooler"]);
  assert.equal(seen[1].until, 1_000_000 + 10080 * 60_000);
});
