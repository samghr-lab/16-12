/* P7 identity import + anomaly detection. Evidence: [simulated] T0 against the simulated directory. Rules are ours; nothing is claimed about real Entra/AD data. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createSimDirectory } from "../lib/identity/directory-sim.mjs"; import { createIdentitySync, detectAnomalies, matchPersons, DEFAULT_RULES } from "../lib/platform/id-sync.mjs";
const DAY = 86_400_000, NOW = Date.parse("2026-12-18T12:00:00Z"), T = "acme-corp";
const per = (personId, email, o = {}) => ({ personId, email, active: true, role: "employee", ...o });
const mk = (users, persons) => { const dir = createSimDirectory({ now: () => NOW }); for (const u of users) dir.seed({ lastSignInAt: NOW - DAY, createdAt: NOW - 400 * DAY, ...u }); const audit = []; let down = false;
  const sync = createIdentitySync({ store: createMemoryStore(), tenantId: T, directory: dir, persons: async () => persons, auditStrict: async (e) => { if (down) throw new Error("d"); audit.push(e); }, now: () => NOW }); return { dir, sync, audit, persons, setDown: (v) => { down = v; } }; };
test("P7-Y1 matching: by directoryId first, then email; duplicate emails in the directory are NOT auto-matched and are reported", () => {
  const users = [{ id: "u1", email: "a@x.tn" }, { id: "u2", email: "B@x.tn" }, { id: "u3", email: "dup@x.tn" }, { id: "u4", email: "dup@x.tn" }, { id: "u5", email: "z@x.tn" }];
  const m = matchPersons(users, [per("p1", "a@x.tn"), per("p2", "b@x.tn"), per("p3", "dup@x.tn"), per("p4", "other@x.tn", { directoryId: "u5" }), per("p9", "gone@x.tn")]);
  assert.deepEqual(m.pairs.map((x) => x.person.personId).sort(), ["p1", "p2", "p4"]); assert.deepEqual(m.duplicateEmails, ["dup@x.tn"]); assert.deepEqual(m.unmatchedUsers.map((u) => u.id).sort(), ["u3", "u4"]); assert.deepEqual(m.unmatchedPersons.map((p) => p.personId).sort(), ["p3", "p9"]);
});
test("P7-Y2 each rule fires with its numbers: dormant warn/crit, never-signed-in, privileged without MFA, orphan, offboarded-still-enabled, admin burst", () => {
  const u = (id, o) => ({ id, enabled: true, lastSignInAt: NOW - DAY, createdAt: NOW - 400 * DAY, roleNames: [], mfa: true, ...o });
  const users = [u("d1", { lastSignInAt: NOW - 100 * DAY }), u("d2", { lastSignInAt: NOW - 200 * DAY }), u("n1", { lastSignInAt: null, createdAt: NOW - 40 * DAY }), u("a1", { roleNames: ["Global Administrator"], mfa: false }), u("off1"), u("dis", { enabled: false, lastSignInAt: NOW - 999 * DAY }),
    ...["b1", "b2", "b3"].map((id) => u(id, { roleNames: ["Domain Admins"], privilegedSince: NOW - 3_600_000 }))];
  const people = new Map(users.filter((x) => x.id !== "off1").map((x) => [x.id, { active: true }])); people.set("off1", { active: false });
  const f = detectAnomalies(users, { now: NOW, personByUserId: new Map([...people, ["orph", undefined]]) }); const has = (rule, id, sev) => f.some((x) => x.rule === rule && x.userId === id && (!sev || x.severity === sev));
  assert.ok(has("dormant", "d1", "warn")); assert.ok(has("dormant", "d2", "crit")); assert.ok(has("never_signed_in", "n1")); assert.ok(has("privileged_without_mfa", "a1", "crit")); assert.ok(has("offboarded_still_enabled", "off1", "crit"));
  assert.ok(!f.some((x) => x.userId === "dis")); assert.equal(f.find((x) => x.rule === "admin_burst").evidence.newPrivilegedAccounts, 3); assert.equal(f[0].severity, "crit");
  assert.deepEqual(f.find((x) => x.rule === "dormant" && x.userId === "d2").evidence, { daysSinceSignIn: 200 });
});
test("P7-Y3 no false alarms on a healthy directory; an enabled account with no person is an orphan", async () => {
  const w = mk([{ id: "u1", email: "a@x.tn" }, { id: "u2", email: "b@x.tn" }], [per("p1", "a@x.tn"), per("p2", "b@x.tn")]); const r = await w.sync.run(); assert.equal(r.ok, true); assert.equal(r.kind, "simulated"); assert.deepEqual([r.proposals.length, r.findings.length], [0, 0]);
  const v = mk([{ id: "u1", email: "a@x.tn" }, { id: "u9", email: "ghost@x.tn" }], [per("p1", "a@x.tn")]); const r2 = await v.sync.run(); assert.deepEqual(r2.proposals, [{ kind: "create_person", userId: "u9", email: "ghost@x.tn" }]); assert.ok(r2.findings.some((x) => x.rule === "orphaned_account" && x.userId === "u9"));
});
test("P7-Y4 proposals only: people missing from the directory or disabled there are flagged for review; nothing in the directory or the persons list is changed", async () => {
  const w = mk([{ id: "u1", email: "a@x.tn", enabled: false }], [per("p1", "a@x.tn"), per("p2", "left@x.tn")]); const before = JSON.stringify(await w.dir.listUsers()), pb = JSON.stringify(w.persons);
  const r = await w.sync.run(); assert.deepEqual(r.proposals.map((p) => p.kind).sort(), ["review_disabled_account", "review_missing_account"]); assert.equal(JSON.stringify(await w.dir.listUsers()), before); assert.equal(JSON.stringify(w.persons), pb);
});
test("P7-Y5 outage guard: an empty or collapsed directory gives suspicious_shrink and NO review proposals (it would otherwise propose to deprovision everyone)", async () => {
  const users = ["a", "b", "c", "d", "e", "f"].map((n) => ({ id: "u-" + n, email: n + "@x.tn" })), persons = users.map((u, i) => per("p" + i, u.email)); const w = mk(users, persons); assert.equal((await w.sync.run()).suspicious_shrink, false);
  for (const id of ["u-b", "u-c", "u-d", "u-e", "u-f"]) w.dir.raw(id).__gone = true; const orig = w.dir.listUsers; w.dir.listUsers = async () => (await orig.call(w.dir)).filter((u) => !w.dir.raw(u.id).__gone);
  const r = await w.sync.run(); assert.equal(r.suspicious_shrink, true); assert.equal(r.proposals.filter((p) => p.kind.startsWith("review_")).length, 0);
  const e = mk([], persons); const r2 = await e.sync.run(); assert.equal(r2.suspicious_shrink, true); assert.equal(r2.proposals.length, 0);
});
test("P7-Y6 source failures are reported, not swallowed; audit down -> nothing stored; output never carries free text from the directory", async () => {
  const w = mk([{ id: "u1", email: "a@x.tn" }], [per("p1", "a@x.tn")]); w.dir.faults.down.add("read"); assert.equal((await w.sync.run()).error, "source_unavailable"); w.dir.faults.down.clear();
  w.setDown(true); assert.equal((await w.sync.run()).error, "unavailable"); assert.equal(await w.sync.last(), null); w.setDown(false); assert.equal((await w.sync.run()).ok, true); assert.ok(await w.sync.last());
  const evil = mk([{ id: "u1", email: "a@x.tn", displayName: "<script>alert(1)</script>" }, { id: "u2", email: "not an email <b>" }], []); const r = await evil.sync.run(); assert.doesNotMatch(JSON.stringify(r), /script|<b>/);
});
