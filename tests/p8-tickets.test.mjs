/* Phase 1 tickets: comments, priority, assignee, reopen, merge, attachments, what an employee may see, and the fr/en bot layer.
   Evidence: [simulated] in-process, memory store, fake session identities. No network, no Windows. */
import test from "node:test"; import assert from "node:assert/strict";
import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createDeskApi } from "../lib/platform/desk-http.mjs";
import { priorityOf } from "../lib/platform/desk-collab.mjs";
import { routeLatin, multilingual } from "../lib/platform/router-i18n.mjs";
import { GUIDE_I18N, QUESTION_I18N } from "../lib/platform/guide-texts-i18n.mjs";
import { GUIDE_TEXT, QUESTION_TEXT } from "../lib/platform/guide-texts.mjs";
import { route } from "../scenario-gym/lib/router.mjs";
import { TREES } from "../scenario-gym/trees/index.mjs";
import { world, T } from "./helpers/attack-world.mjs";

const PNG = (() => { const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, "latin1"); data.copy(b, 8); return b; }; return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", Buffer.alloc(13)), chunk("eXIf", Buffer.from("GPS-SECRET")), chunk("IDAT", Buffer.alloc(4)), chunk("IEND", Buffer.alloc(0))]); })();

async function stack() {
  const w = await world(), desk = createNativeDesk({ store: w.store, tenantId: T, now: w.now }), P = w.P;
  const people = [{ personId: P.emp, name: "Salma", role: "employee" }, { personId: P.tech1, name: "Tech", role: "technician" }, { personId: P.lead1, name: "Lead", role: "lead" }];
  const api = createDeskApi({ deskFor: () => desk, now: w.now, peopleOf: async () => people, authorize: async (r) => ({ ok: true, tenantId: T, ...r.as }) });
  const emp = { actor: "employee", personId: P.emp }, other = { actor: "employee", personId: P.tech1 }, tech = { actor: "l2_engineer", personId: P.tech1 }, lead = { actor: "it_approver", personId: P.lead1 };
  const call = async (as, p, body, method = body ? "POST" : "GET") => { const r = await api({ as, method, path: "/api/desk/" + p, headers: {}, body: body ? JSON.stringify(body) : "" }); return { status: r.status, ...JSON.parse(r.body) }; };
  const ticket = async () => { const t = await desk.openRaw({ description: "printer does nothing", requester: { personId: P.emp }, openedBy: P.emp }); await desk.escalate(t.ticketId, ["needs_triage"]); return t.ticketId; };
  const finish = async (id) => { for (const a of ["take", "resolve", "close"]) assert.equal((await call(tech, `tickets/${id}/${a}`, a === "close" ? { reason: "fixed by hand on the phone" } : {})).status, 200, a); };
  return { w, desk, call, ticket, finish, emp, other, tech, lead, P };
}

test("P8-1 the employee never receives internal comments, diagnostics, handoff or staff identities; another employee sees nothing", async () => {
  const s = await stack(), id = await s.ticket();
  await s.call(s.tech, `tickets/${id}/comment`, { text: "INTERNAL-NOTE", visibility: "internal" });
  await s.call(s.tech, `tickets/${id}/comment`, { text: "we are looking", visibility: "public" });
  await s.call(s.tech, `tickets/${id}/update`, { assigneeId: s.P.tech1, impact: "high" });
  const mine = await s.call(s.emp, `tickets/${id}`), list = await s.call(s.emp, "tickets"), text = JSON.stringify([mine, list]);
  assert.equal(mine.status, 200); assert.deepEqual(mine.record.comments.map((c) => c.text), ["we are looking"]);
  for (const hidden of ["INTERNAL-NOTE", "handoff", "diagnostics", "triage", "assignee", s.P.tech1, "teamviewer"]) assert.ok(!text.includes(hidden), hidden);
  assert.equal(list.tickets.length, 1);
  assert.equal((await s.call(s.other, `tickets/${id}`)).status, 404);
  assert.equal((await s.call(s.other, `tickets/${id}/comment`, { text: "hello" })).status, 404);
  assert.equal((await s.call(s.other, "tickets")).tickets.length, 0);
});
test("P8-2 an employee's comment is always public; staff-only actions are refused to the employee", async () => {
  const s = await stack(), id = await s.ticket();
  assert.equal((await s.call(s.emp, `tickets/${id}/comment`, { text: "please hide", visibility: "internal" })).visibility, "public");
  for (const [a, b] of [["update", { impact: "high" }], ["merge", { into: 2 }], ["take", {}], ["close", {}]]) assert.equal((await s.call(s.emp, `tickets/${id}/${a}`, b)).status, 403, a);
  assert.equal((await s.call(s.emp, "agents")).status, 403);
  assert.deepEqual((await s.call(s.tech, "agents")).agents.map((a) => a.name), ["Tech", "Lead"]);
});
test("P8-3 priority is impact x urgency, assignee must be staff, the list carries names and SLA, state is not writable", async () => {
  assert.equal(priorityOf("high", "high"), "P1"); assert.equal(priorityOf("low", "low"), "P4"); assert.equal(priorityOf("medium", "medium"), "P3");
  const s = await stack(), id = await s.ticket();
  assert.equal((await s.call(s.tech, `tickets/${id}/update`, { assigneeId: s.P.emp })).status, 422);
  assert.equal((await s.call(s.tech, `tickets/${id}/update`, { impact: "huge" })).status, 400);
  assert.equal((await s.call(s.tech, `tickets/${id}/update`, { state: "CLOSED" })).status, 400);
  assert.equal((await s.call(s.lead, `tickets/${id}/update`, { impact: "high", urgency: "high", assigneeId: s.P.tech1, category: "printer" })).status, 200);
  let row = (await s.call(s.tech, "tickets")).tickets[0];
  assert.deepEqual([row.priority, row.assigneeName, row.requesterName, row.category, row.state, row.sla.resolution], ["P1", "Tech", "Salma", "printer", "ESCALATED_L2", "ok"]);
  s.w.clock.t += 5 * 3600_000; row = (await s.call(s.tech, "tickets")).tickets[0]; assert.equal(row.sla.resolution, "breached");
  await s.finish(id); assert.equal((await s.call(s.tech, "tickets")).tickets[0].sla, null, "a closed ticket claims no SLA result");
  await s.desk.patch(id, (t) => { t.state = "NEW"; t.requester = { personId: "x" }; });
  const rec = (await s.desk.get(id)).record; assert.equal(rec.state, "CLOSED"); assert.equal(rec.requester.personId, s.P.emp);
});
test("P8-4 reopen opens ONE linked ticket in the support queue and leaves the closed one closed; the employee's window is 14 days", async () => {
  const s = await stack(), id = await s.ticket();
  assert.equal((await s.call(s.emp, `tickets/${id}/reopen`, { reason: "still broken" })).error, "not_closed");
  await s.finish(id);
  const [a, b] = await Promise.all([s.call(s.emp, `tickets/${id}/reopen`, { reason: "still broken" }), s.call(s.emp, `tickets/${id}/reopen`, { reason: "still broken" })]);
  const ok = [a, b].filter((r) => r.ok); assert.equal(ok.length, 1);
  const n = ok[0].ticketId, neu = (await s.desk.get(n)).record, old = (await s.desk.get(id)).record;
  assert.deepEqual([neu.state, neu.reopenOf, old.state, old.reopenedAs], ["ESCALATED_L2", id, "CLOSED", n]);
  assert.equal(neu.requester.personId, s.P.emp); assert.deepEqual(neu.handoff.escalationReasons, ["reopened"]);
  assert.equal((await s.desk.list()).length, 2);
  await s.finish(n); s.w.clock.t += 15 * 24 * 3600_000;
  assert.equal((await s.call(s.emp, `tickets/${n}/reopen`, { reason: "still broken" })).error, "reopen_window_over");
  assert.equal((await s.call(s.tech, `tickets/${n}/reopen`, { reason: "staff reopens" })).status, 201);
});
test("P8-5 merge closes the duplicate through the guarded path and refuses self, chains and closed targets", async () => {
  const s = await stack(), a = await s.ticket(), b = await s.ticket(), c = await s.ticket();
  assert.equal((await s.call(s.tech, `tickets/${b}/merge`, { into: b })).status, 400);
  assert.equal((await s.call(s.tech, `tickets/${b}/merge`, { into: 99 })).status, 404);
  assert.equal((await s.call(s.tech, `tickets/${b}/merge`, { into: a })).status, 200);
  const rb = (await s.desk.get(b)).record; assert.deepEqual([rb.state, rb.mergedInto], ["CLOSED", a]); assert.deepEqual((await s.desk.get(a)).record.duplicates, [b]);
  assert.equal((await s.call(s.tech, `tickets/${c}/merge`, { into: b })).error, "target_closed");
  assert.equal((await s.call(s.tech, `tickets/${a}/merge`, { into: c })).error, "source_already_linked");
  assert.equal((await s.call(s.emp, `tickets/${b}/reopen`, { reason: "still broken" })).error, "merged_ticket");
});
test("P8-6 attachments: images only, metadata stripped, capped, readable only through the ticket they belong to; secrets in comments are redacted", async () => {
  const s = await stack(), id = await s.ticket(), id2 = await s.ticket();
  assert.equal((await s.call(s.emp, `tickets/${id}/attach`, { data: Buffer.from("<svg onload=alert(1)>").toString("base64") })).status, 422);
  const up = await s.call(s.emp, `tickets/${id}/attach`, { data: PNG.toString("base64") }); assert.equal(up.status, 201, JSON.stringify(up));
  const got = await s.call(s.tech, `tickets/${id}/attachments/${up.attachmentId}`); assert.equal(got.mime, "image/png"); assert.ok(!Buffer.from(got.data, "base64").toString("latin1").includes("GPS-SECRET"));
  assert.equal((await s.call(s.other, `tickets/${id}/attachments/${up.attachmentId}`)).status, 404);
  assert.equal((await s.call(s.tech, `tickets/${id2}/attachments/${up.attachmentId}`)).status, 404);
  for (let i = 0; i < 4; i++) assert.equal((await s.call(s.emp, `tickets/${id}/attach`, { data: PNG.toString("base64") })).status, 201);
  assert.equal((await s.call(s.emp, `tickets/${id}/attach`, { data: PNG.toString("base64") })).error, "too_many_attachments");
  await s.call(s.emp, `tickets/${id}/comment`, { text: "my password is Tunis2024! help" });
  assert.ok(!JSON.stringify(await s.w.store.list("")).includes("Tunis2024"));
});
test("P8-7 French and English: routed to a tree that exists; every Arabic guide text and question has a translation without commands", () => {
  for (const [text, tree] of [["Mon imprimante n'imprime plus", "printer"], ["My printer is not printing", "printer"], ["Outlook does not open", "email"], ["Outlook ne s'ouvre pas", "email"], ["Je n'ai pas internet sur mon PC", "network"], ["I can't sign in, password rejected", "signin"], ["pas de son dans mon casque", "av"]]) {
    const r = routeLatin(text); assert.equal(r.tree, tree, text); assert.ok(r.entry === "none" || r.entry === "*" || TREES[tree].entries.includes(r.entry), text + " " + r.entry);
  }
  assert.equal(routeLatin("bonjour").tree, null);
  assert.equal(multilingual(route)("الطابعة لا تطبع").tree, "printer");
  for (const [ar, other] of [[GUIDE_TEXT, GUIDE_I18N], [QUESTION_TEXT, QUESTION_I18N]]) for (const k of Object.keys(ar)) for (const l of ["fr", "en"]) {
    assert.ok(other[k]?.[l], l + " " + k); assert.ok(!/https?:|ipconfig|netsh|send (?:your )?(?:password|code)\b/i.test(other[k][l].replace(/do not send[^.]*\./i, "")), k);
  }
});
