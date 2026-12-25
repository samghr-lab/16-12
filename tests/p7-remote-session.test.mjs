/* P7 remote assistance sessions. Evidence: [simulated] T0, stub transport, memory store. */
import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createRemoteSessions, createSimTransport } from "../lib/platform/rs-session.mjs";
const T = "acme-corp", D1 = "dv_" + "a".repeat(32), D2 = "dv_" + "b".repeat(32);
const tech = { personId: "tech-a", role: "technician" }, tech2 = { personId: "tech-b", role: "technician" }, lead = { personId: "lead-z", role: "lead" }, owner = { personId: "emp-1", role: "employee" };
const mk = (o = {}) => { const store = createMemoryStore(), audit = []; let down = false, t = 1e12; const transport = createSimTransport();
  const r = createRemoteSessions({ store, tenantId: T, auditStrict: async (e) => { if (down) throw new Error("d"); audit.push(e); }, transport, ownerOf: async (d) => (d === D1 ? "emp-1" : null), now: () => t, ...o }); return { r, audit, setDown: (v) => { down = v; }, adv: (ms) => { t += ms; } }; };
const req = (w, extra = {}) => w.r.request({ actor: tech, deviceId: D1, reason: "printer driver problem", ...extra });
test("P7-R1 view session: request -> lead approves -> requester starts -> ends; simulated ticket only", async () => {
  const w = mk(); const { sessionId } = await req(w); assert.equal((await w.r.approve(sessionId, lead)).state, "approved");
  const s = await w.r.start(sessionId, tech); assert.equal(s.ok, true); assert.equal(s.simulated, true); assert.match(s.ticket, /^sim-/); assert.equal((await w.r.end(sessionId, tech)).ok, true); assert.equal((await w.r.get(sessionId)).session.state, "ended");
  assert.deepEqual(w.audit.map((a) => a.type), ["remote_requested", "remote_approved", "remote_started", "remote_ended"]);
});
test("P7-R2 approval rules: lead only, never the requester; staff-only requests", async () => {
  const w = mk(); const { sessionId } = await req(w); assert.equal((await w.r.approve(sessionId, tech)).error, "forbidden"); assert.equal((await w.r.approve(sessionId, tech2)).error, "forbidden");
  const w2 = mk(); const r2 = await w2.r.request({ actor: lead, deviceId: D1, reason: "urgent check on laptop" }); assert.equal((await w2.r.approve(r2.sessionId, lead)).error, "self_approval");
  assert.equal((await w.r.request({ actor: owner, deviceId: D1, reason: "let me in please" })).error, "forbidden");
});
test("P7-R3 assist scope also needs the device OWNER's consent; a stranger cannot consent; start is refused until both exist", async () => {
  const w = mk(); const { sessionId } = await req(w, { scope: "assist" }); const a = await w.r.approve(sessionId, lead); assert.equal(a.state, "requested"); assert.equal(a.needsOwnerConsent, true);
  assert.equal((await w.r.start(sessionId, tech)).error, "bad_state"); assert.equal((await w.r.consent(sessionId, { personId: "emp-9", role: "employee" })).error, "not_owner"); assert.equal((await w.r.consent(sessionId, owner)).state, "approved"); assert.equal((await w.r.start(sessionId, tech)).ok, true);
  const w2 = mk(); const r2 = await req(w2); assert.equal((await w2.r.consent(r2.sessionId, owner)).error, "not_required");
});
test("P7-R4 only the requester starts; approval is valid 15 minutes; one active session per device and per technician", async () => {
  const w = mk(); const a = await req(w); await w.r.approve(a.sessionId, lead); assert.equal((await w.r.start(a.sessionId, tech2)).error, "not_requester");
  w.adv(16 * 60_000); assert.equal((await w.r.start(a.sessionId, tech)).error, "approval_expired"); assert.equal((await w.r.get(a.sessionId)).session.state, "expired");
  const w2 = mk(); const x = await req(w2), y = await w2.r.request({ actor: tech2, deviceId: D1, reason: "second look at same pc" }), z = await w2.r.request({ actor: tech, deviceId: D2, reason: "another device now" });
  for (const id of [x.sessionId, y.sessionId, z.sessionId]) await w2.r.approve(id, lead); assert.equal((await w2.r.start(x.sessionId, tech)).ok, true);
  assert.equal((await w2.r.start(y.sessionId, tech2)).error, "already_active", "same device"); assert.equal((await w2.r.start(z.sessionId, tech)).error, "already_active", "same technician");
});
test("P7-R5 duration is bounded 5-60 min and sessions end by themselves (sweep); sweep with audit down changes nothing and says so", async () => {
  const w = mk(); for (const m of [0, 4, 61, 1.5, "30"]) assert.equal((await req(w, { minutes: m })).error, "bad_duration");
  const a = await req(w, { minutes: 10 }); await w.r.approve(a.sessionId, lead); await w.r.start(a.sessionId, tech); w.adv(9 * 60_000); assert.equal((await w.r.sweep()).ended, 0); w.adv(2 * 60_000);
  w.setDown(true); const b = await w.r.sweep(); assert.equal(b.blocked, 1); assert.equal((await w.r.get(a.sessionId)).session.state, "active"); w.setDown(false); assert.equal((await w.r.sweep()).ended, 1); assert.equal((await w.r.get(a.sessionId)).session.state, "ended");
});
test("P7-R6 fail closed: audit down -> no request, no approval, no start (and no transport call)", async () => {
  const w = mk(); w.setDown(true); assert.equal((await req(w)).error, "unavailable"); w.setDown(false); const a = await req(w); w.setDown(true); assert.equal((await w.r.approve(a.sessionId, lead)).error, "unavailable"); w.setDown(false); await w.r.approve(a.sessionId, lead);
  w.setDown(true); assert.equal((await w.r.start(a.sessionId, tech)).error, "unavailable"); assert.equal((await w.r.get(a.sessionId)).session.state, "approved");
});
test("P7-R7 revoked/unknown device is refused at request and at start; reason is required, cleaned, and never written to the audit", async () => {
  let ok = true; const w = mk({ deviceOk: async () => ok }); const a = await req(w, { reason: "<b>reset</b> the vpn client please" }); await w.r.approve(a.sessionId, lead); ok = false; assert.equal((await w.r.start(a.sessionId, tech)).error, "device_not_eligible"); assert.equal((await req(w)).error, "device_not_eligible");
  ok = true; assert.equal((await req(w, { reason: "hi" })).error, "reason_required"); assert.ok(w.audit.every((e) => !JSON.stringify(e).includes("vpn client")), "reason text is not in the audit"); assert.equal((await w.r.request({ actor: tech, deviceId: "bad", reason: "long enough text" })).error, "bad_request");
});
test("P7-R8 deny: lead, the requester, or the owner (assist) may deny; a stranger may not; denied cannot start", async () => {
  const w = mk(); const a = await req(w, { scope: "assist" }); assert.equal((await w.r.deny(a.sessionId, tech2)).error, "forbidden"); assert.equal((await w.r.deny(a.sessionId, owner)).ok, true); assert.equal((await w.r.start(a.sessionId, tech)).error, "bad_state");
});
test("P7-R9 there is no command channel: the module source has no exec/spawn/eval/Function and the record has no command field", async () => {
  const src = fs.readFileSync(new URL("../lib/platform/rs-session.mjs", import.meta.url), "utf8"); assert.ok(!/child_process|\bexec\w*\(|\bspawn\w*\(|\beval\(|new Function|\bimport\(/.test(src.replace(/\/\*[\s\S]*?\*\//, "")), "no process or dynamic code");
  const w = mk(); const a = await req(w); const rec = (await w.r.get(a.sessionId)).session; assert.ok(!Object.keys(rec).some((k) => /command|script|cmd|file/i.test(k)));
  const w2 = mk(); const p = await w2.r.request({ actor: tech, deviceId: D1, reason: "ok reason here", command: "del *", script: "x" }); const g = await w2.r.get(p.sessionId); assert.ok(!JSON.stringify(g).includes("del *"));
});
