/* P7 auto-assign. Evidence: [simulated] T0, memory store, injected roster. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createNativeDesk } from "../lib/platform/native-desk.mjs"; import { pick, createAssigner } from "../lib/platform/sd-assign.mjs";
const T = "acme-corp", P = (id, o = {}) => ({ personId: id, role: "technician", active: true, onLeave: false, skills: [], ...o });
const mk = (roster, o = {}) => { const store = createMemoryStore(), audit = []; let down = false, t = 1e9; const desk = createNativeDesk({ store, tenantId: T, now: () => t, policy: undefined, classify: () => ({ allowed: false }) });
  const a = createAssigner({ store, tenantId: T, desk, roster: async () => roster, auditStrict: async (e) => { if (down) throw new Error("d"); audit.push(e); }, now: () => t, ...o }); return { a, desk, audit, roster, setDown: (v) => { down = v; } }; };
const open = (w, category = "Hardware/Endpoint") => w.desk.openRaw({ description: "printer broken here", category }).then((r) => r.ticketId);
test("P7-A1 pick: skill beats load; then lowest load; then stable id; inactive/on-leave/employee excluded", () => {
  const roster = [P("tech-b", { skills: ["Network/Connectivity"] }), P("tech-a"), P("tech-c", { skills: ["Network/Connectivity"], onLeave: true }), P("tech-d", { active: false }), { ...P("emp-e"), role: "employee" }];
  assert.equal(pick({ category: "Network/Connectivity", roster, load: { "tech-b": 9 } }), "tech-b"); assert.equal(pick({ category: "General", roster }), "tech-a");
  assert.equal(pick({ category: "General", roster: [P("tech-a"), P("tech-b")], load: { "tech-a": 2, "tech-b": 1 } }), "tech-b"); assert.equal(pick({ category: "General", roster: [P("tech-z"), P("tech-a")] }), "tech-a");
  assert.equal(pick({ category: "General", roster: [roster[2], roster[3], roster[4]] }), null); assert.equal(pick({ category: "x", roster: null }), null);
});
test("P7-A2 P1 without a skilled person goes to a lead, never to a random technician", () => {
  const roster = [P("tech-a"), P("lead-z", { role: "lead" })]; assert.equal(pick({ category: "General", priority: "P1", roster }), "lead-z"); assert.equal(pick({ category: "General", priority: "P1", roster: [P("tech-a")] }), null);
});
test("P7-A3 assign records once, is idempotent, and balances load across tickets", async () => {
  const w = mk([P("tech-a"), P("tech-b")]); const ids = []; for (let i = 0; i < 4; i++) ids.push(await open(w)); const got = []; for (const id of ids) got.push((await w.a.assign(id)).assignee);
  assert.deepEqual(got, ["tech-a", "tech-b", "tech-a", "tech-b"]); const again = await w.a.assign(ids[0]); assert.equal(again.changed, false); assert.equal(w.audit.length, 4);
});
test("P7-A4 an assignee who goes on leave is replaced on the next assign; closed tickets are not assigned and free the load", async () => {
  const w = mk([P("tech-a"), P("tech-b")]); const id = await open(w); assert.equal((await w.a.assign(id)).assignee, "tech-a"); w.roster[0].onLeave = true;
  const r = await w.a.assign(id); assert.equal(r.assignee, "tech-b"); assert.equal(r.changed, true); assert.equal((await w.a.get(id)).previous, "tech-a");
  await w.desk.rejectResolution(id); await w.desk.takeL2(id); await w.desk.resolveL2(id); await w.desk.close(id); assert.equal((await w.a.assign(id)).error, "terminal");
});
test("P7-A5 fail closed: audit down -> no assignment stored; nobody eligible is recorded as unassigned, not guessed", async () => {
  const w = mk([P("tech-a")]); const id = await open(w); w.setDown(true); assert.equal((await w.a.assign(id)).error, "unavailable"); assert.equal(await w.a.get(id), null);
  w.setDown(false); const w2 = mk([P("tech-a", { active: false })]); const id2 = await open(w2); const r = await w2.a.assign(id2); assert.equal(r.assignee, null); assert.equal(r.unassigned, true);
});
test("P7-A6 unknown ticket refused; assign changes nothing on the ticket except who it is assigned to", async () => {
  const w = mk([P("tech-a")]); assert.equal((await w.a.assign(999)).error, "not_found"); const id = await open(w); const rest = (r) => { const { assigneeId, updatedAt, ...x } = r; return JSON.stringify(x); }; const before = rest((await w.desk.get(id)).record); await w.a.assign(id); const after = (await w.desk.get(id)).record; assert.equal(rest(after), before); assert.equal(after.assigneeId, "tech-a");
});
