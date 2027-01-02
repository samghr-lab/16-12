/* Ticket distribution on the REAL composed server: persons are stored as technician/lead, sessions act as l2_engineer/it_approver. Evidence: [simulated] loopback server. */
import test from "node:test"; import assert from "node:assert/strict";
import { boot, client } from "./helpers/app-harness.mjs";
import { ACTOR_OF, ROLE_OF, ASSIGNABLE_ROLES } from "../lib/platform/roles.mjs";
import { ROLES } from "../lib/authority/persons.mjs";

test("P35-1 a tick assigns an escalated ticket to an active technician, not to an employee; RBAC is unchanged", async () => {
  const w = await boot({ VD_OPS: "1" }), lead = client(w);
  try {
    await lead.activate(w.owner.activationCode, "owner1"); await lead.signIn(); await lead.stepUp();
    const person = async (login, name, role) => { const r = await lead.call("POST", "/api/onboarding", { step: "employee", displayName: name, role, login }); assert.equal(r.status, 201, r.text); const c = client(w); await c.activate(r.data.activationCode, login); await c.signIn(); return { c, personId: r.data.personId }; };
    const tech = await person("tech1", "Tech One", "technician"), emp = await person("emp1", "Emp One", "employee");
    const made = await emp.c.call("POST", "/api/desk/tickets", { description: "my printer does not print at all" }); assert.equal(made.status, 201, made.text); const id = made.data.ticketId;
    assert.equal((await lead.call("POST", "/api/desk/tickets/" + id + "/escalate", { reasons: ["needs_triage"] })).status, 200);
    const t = await lead.call("POST", "/api/ops/tick", {}); assert.equal(t.status, 200, t.text); assert.equal(t.data.assigned, 1, t.text); assert.equal(t.data.unassigned, 0);
    const s = await lead.call("GET", "/api/ops/tickets/" + id + "/status"); assert.equal(s.data.assignee, tech.personId, s.text);
    assert.equal((await emp.c.call("POST", "/api/ops/tick", {})).status, 403); assert.equal((await tech.c.call("POST", "/api/ops/tick", {})).status, 403, "only a lead may tick");
    assert.equal((await emp.c.call("POST", "/api/desk/tickets/" + id + "/take", {})).status, 403);
  } finally { await w.app.close(); }
});

test("P35-2 one role map: the two directions agree and it covers exactly the stored person roles", () => {
  assert.deepEqual(Object.keys(ACTOR_OF).sort(), [...ROLES].sort()); for (const r of ROLES) assert.equal(ROLE_OF[ACTOR_OF[r]], r);
  assert.deepEqual([...ASSIGNABLE_ROLES], ["technician", "lead"]);
});
