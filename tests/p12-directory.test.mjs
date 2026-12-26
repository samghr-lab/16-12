/* Wave C over the simulated company. Evidence: [simulated]. No Active Directory or Entra ID tenant is contacted. */
import test from "node:test"; import assert from "node:assert/strict";
import { DIRECTORY_ACTIONS, createDirectoryActions, createDirectorySim, sampleCompany } from "../lib/platform/directory-sim.mjs";

const TARGET = { "sd_task:unlock": "karim@acme.test", "sd_task:pw_reset": "salma@acme.test", pw_reset_task: "salma@acme.test", "sd_task:mfa_reregister": "yassine@acme.test", revoke_sessions: "ines@acme.test", review_backdoors: "ines@acme.test", mail_quarantine_block_sender: "ines@acme.test", quarantine_release: "q1", rules_fix: "ines@acme.test", mailbox_archive_quota: "ines@acme.test", mail_restore_task: "ines@acme.test", quota_task: "finance", share_policy_change: "finance", server_session_close: "s1", admin_session_close: "s2", "service_restart:db": "db", recycle_restore: "finance/old.docx", version_history_restore: "finance/budget.xlsx", previous_versions_restore: "finance/plan.pptx", backup_restore_elsewhere_first: "finance/db.bak", search_by_name: "budget", room_account_relogin: "room-a@acme.test", resource_policy_change: "room-a@acme.test", access_rotation: "door-system" };
const ok = { requestedBy: "karim@acme.test", approvedBy: "tech@velodesk.test", identityVerified: true, execute: true };
const make = (opts) => { const directory = createDirectorySim(sampleCompany(), opts), log = []; return { directory, log, ...createDirectoryActions({ directory, audit: (e) => log.push(e) }) }; };

test("P12-1 every directory action has a case; planning changes nothing; approved execution verifies", () => {
  assert.deepEqual(Object.keys(TARGET).sort(), Object.keys(DIRECTORY_ACTIONS).sort());
  for (const [id, target] of Object.entries(TARGET)) {
    const s = make(), before = s.directory.snapshot();
    assert.equal(s.run(id, { ...ok, target, execute: false }).status, "planned", id); assert.deepEqual(s.directory.get(), before, id);
    assert.equal(s.run(id, { ...ok, target }).status, "verified", id);
  }
});
test("P12-2 approval by another person and identity verification are enforced", () => {
  for (const [id, target] of Object.entries(TARGET)) {
    if (DIRECTORY_ACTIONS[id].readOnly) continue;
    const s = make(), before = s.directory.snapshot();
    assert.equal(s.run(id, { ...ok, target, approvedBy: null }).reason, "approval_required", id);
    assert.equal(s.run(id, { ...ok, target, approvedBy: ok.requestedBy }).reason, "approver_must_be_another_person", id);
    if (DIRECTORY_ACTIONS[id].identity) assert.equal(s.run(id, { ...ok, target, identityVerified: false }).reason, "identity_not_verified", id);
    assert.deepEqual(s.directory.get(), before, id);
  }
});
test("P12-3 a change that does not verify is never reported as success and is rolled back where possible", () => {
  for (const [id, target] of Object.entries(TARGET)) {
    if (DIRECTORY_ACTIONS[id].readOnly) continue;
    const s = make({ fail: [id] }), before = s.directory.snapshot();
    const r = s.run(id, { ...ok, target });
    /* a reset password or a revoked session cannot be taken back: those report failed, everything else is restored */
    if (DIRECTORY_ACTIONS[id].undo) { assert.equal(r.status, "rolled_back", id); assert.deepEqual(s.directory.get(), before, id); } else assert.equal(r.status, "failed", id);
  }
});
test("P12-3b a natural failure (the old version is bad too) is rolled back; casing and odd targets do not slip through", () => {
  const c = sampleCompany(); c.shares.finance.files["budget.xlsx"].versions = ["corrupt"];
  const directory = createDirectorySim(c), { run } = createDirectoryActions({ directory });
  assert.equal(run("version_history_restore", { ...ok, target: "finance/budget.xlsx" }).status, "rolled_back");
  assert.deepEqual(directory.get(), c);
  assert.equal(run("sd_task:unlock", { ...ok, target: "karim@acme.test", approvedBy: "Karim@ACME.test " }).reason, "approver_must_be_another_person");
  for (const target of ["toString/x", "finance/toString"]) assert.equal(run("version_history_restore", { ...ok, target }).status, "blocked", target);
});
test("P12-4 privileged accounts, unsafe targets and dirty mail are refused", () => {
  const s = make();
  assert.equal(s.run("sd_task:unlock", { ...ok, target: "admin@acme.test" }).reason, "privileged_account_needs_a_human_admin");
  assert.equal(s.run("sd_task:unlock", { ...ok, target: "__proto__" }).reason, "target_missing_or_invalid");
  assert.equal(s.run("sd_task:unlock", { ...ok, target: "nobody@acme.test" }).reason, "no_such_user");
  assert.equal(s.run("quarantine_release", { ...ok, target: "q2" }).reason, "message_is_not_clean");
  assert.equal(s.run("server_session_close", { ...ok, target: "s2" }).reason, "admin_session_needs_admin_close");
  assert.equal(s.run("toString", { ...ok, target: "x" }).reason, "unknown_action");
});
test("P12-5 the temporary password reaches the caller only, never the audit; AD accounts are changed in AD", () => {
  const s = make(), r = s.run("sd_task:pw_reset", { ...ok, target: "karim@acme.test" });
  assert.match(r.temporaryPassword, /^Tmp-/); assert.ok(!JSON.stringify(s.log).includes(r.temporaryPassword)); assert.equal(r.changedIn, "active_directory_then_sync");
  assert.equal(s.run("sd_task:pw_reset", { ...ok, target: "salma@acme.test" }).changedIn, "entra_id");
});
