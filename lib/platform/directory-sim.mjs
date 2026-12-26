/* Wave C: a SIMULATED company (Active Directory + Entra ID + mail + file shares + servers) and the actions that need it.
   Memory only, fictional data, no network, no Microsoft API. A real connector must replace createDirectorySim before any of this touches a tenant.
   Flow for every action: request -> approval by another person -> identity check (account recovery) -> probe -> apply -> verify -> rollback -> audit. No imports. */

const fakeUser = (upn, x = {}) => ({ upn, name: upn.split("@")[0], source: "ad", enabled: true, locked: false, passwordExpired: false, mustChangePassword: false, privileged: false, department: "Operations", manager: "nadia@acme.test", mfa: ["authenticator"], sessions: 2,
  mailbox: { usedGB: 20, quotaGB: 50, archive: false, rules: [], recoverable: [], delegates: [] }, oauthGrants: [], ...x });

export function sampleCompany() {
  const users = [
    fakeUser("nadia@acme.test", { department: "Management", manager: null }),
    fakeUser("karim@acme.test", { locked: true }),
    fakeUser("salma@acme.test", { passwordExpired: true, source: "cloud" }),
    fakeUser("yassine@acme.test", { mfa: ["old-phone"] }),
    fakeUser("ines@acme.test", { sessions: 5, oauthGrants: [{ app: "mail-sync-unknown", verified: false }], mailbox: { usedGB: 49.8, quotaGB: 50, archive: false, recoverable: ["Invoice March"], delegates: ["stranger@evil.test"], rules: [{ id: "r1", forwardTo: "drop@evil.test", deletes: true }, { id: "r2", forwardTo: null, deletes: false }] } }),
    fakeUser("admin@acme.test", { privileged: true, locked: true, department: "IT" }),
  ];
  return {
    users: Object.fromEntries(users.map((u) => [u.upn, u])),
    quarantine: [{ id: "q1", to: "karim@acme.test", sender: "billing@partner.test", verdict: "clean" }, { id: "q2", to: "karim@acme.test", sender: "x@phish.test", verdict: "phish" }],
    inbox: { "ines@acme.test": [{ id: "m1", sender: "boss@acme-payroll.test", verdict: "phish" }] }, blockedSenders: [],
    shares: { finance: { quotaGB: 10, usedGB: 9.9, externalSharing: true, files: { "budget.xlsx": { current: "corrupt", versions: ["good"], deleted: false }, "old.docx": { current: "good", versions: [], deleted: true }, "plan.pptx": { current: "corrupt", versions: [], previous: "good", deleted: false }, "db.bak": { current: "corrupt", versions: [], backup: "good", deleted: false } } } },
    servers: { sessions: [{ id: "s1", server: "rds1", user: "karim@acme.test", state: "disconnected", admin: false }, { id: "s2", server: "rds1", user: "admin@acme.test", state: "disconnected", admin: true }], services: { db: "Stopped" } },
    rooms: { "room-a@acme.test": { signedIn: false, policy: "open" } },
    keys: { "door-system": { age: 400, version: 1 } },
  };
}

export function createDirectorySim(company = sampleCompany(), { fail = [] } = {}) {
  let state = structuredClone(company); const broken = new Set(fail);
  return { get: () => state, snapshot: () => structuredClone(state), restore: (s) => { state = structuredClone(s); }, fails: (id) => broken.has(id) };
}

const no = (reason) => ({ block: reason }), fine = (reason) => ({ fine: reason }), go = () => ({});
const user = (c, t) => c.users[t];
const A = (spec) => Object.freeze({ account: false, identity: false, undo: true, ...spec });
const own = (o, k) => (o && Object.hasOwn(o, k) ? o[k] : undefined);
const share = (c, t) => { const [s, f] = String(t).split("/"); const sh = own(c.shares, s); return { s: sh, f: own(sh?.files, f) }; };
const restoreFile = (kind, available, apply) => A({ probe: (c, t) => { const { f } = share(c, t); if (!f) return no("no_such_file"); if (!f.deleted && f.current === "good") return fine("file_is_good"); return available(f) ? go() : no("no_" + kind + "_available"); }, apply: (c, t) => apply(share(c, t).f), verify: (c, t) => { const { f } = share(c, t); return f.current === "good" && !f.deleted; } });
const resetPassword = A({ account: true, identity: true, undo: false, probe: () => go(), apply: (c, t) => { const u = user(c, t); u.passwordExpired = false; u.mustChangePassword = true; u.locked = false; }, verify: (c, t) => user(c, t).mustChangePassword && !user(c, t).passwordExpired, secret: true });

export const DIRECTORY_ACTIONS = Object.freeze({
  "sd_task:unlock": A({ account: true, identity: true, probe: (c, t) => (user(c, t).locked ? go() : fine("not_locked")), apply: (c, t) => { user(c, t).locked = false; }, verify: (c, t) => !user(c, t).locked }),
  "sd_task:pw_reset": resetPassword,
  pw_reset_task: resetPassword,
  "sd_task:mfa_reregister": A({ account: true, identity: true, probe: () => go(), apply: (c, t) => { user(c, t).mfa = []; user(c, t).sessions = 0; }, verify: (c, t) => user(c, t).mfa.length === 0 && user(c, t).sessions === 0 }),
  revoke_sessions: A({ account: true, undo: false, probe: (c, t) => (user(c, t).sessions > 0 ? go() : fine("no_sessions")), apply: (c, t) => { user(c, t).sessions = 0; }, verify: (c, t) => user(c, t).sessions === 0 }),
  review_backdoors: A({ account: true, probe: (c, t) => { const u = user(c, t); return u.oauthGrants.some((g) => !g.verified) || u.mailbox.delegates.some((d) => !c.users[d]) ? go() : fine("nothing_suspicious"); }, apply: (c, t) => { const u = user(c, t); u.oauthGrants = u.oauthGrants.filter((g) => g.verified); u.mailbox.delegates = u.mailbox.delegates.filter((d) => c.users[d]); }, verify: (c, t) => user(c, t).oauthGrants.every((g) => g.verified) && user(c, t).mailbox.delegates.every((d) => c.users[d]) }),
  mail_quarantine_block_sender: A({ account: true, probe: (c, t) => ((c.inbox[t] || []).some((m) => m.verdict === "phish") ? go() : fine("no_phishing_mail")), apply: (c, t) => { for (const m of c.inbox[t].filter((x) => x.verdict === "phish")) { c.quarantine.push({ ...m, to: t }); if (!c.blockedSenders.includes(m.sender)) c.blockedSenders.push(m.sender); } c.inbox[t] = c.inbox[t].filter((m) => m.verdict !== "phish"); }, verify: (c, t) => !c.inbox[t].some((m) => m.verdict === "phish") && c.blockedSenders.length > 0 }),
  quarantine_release: A({ probe: (c, t) => { const m = c.quarantine.find((x) => x.id === t); if (!m) return fine("not_in_quarantine"); return m.verdict === "clean" ? go() : no("message_is_not_clean"); }, apply: (c, t) => { const m = c.quarantine.find((x) => x.id === t); (c.inbox[m.to] ||= []).push(m); c.quarantine = c.quarantine.filter((x) => x.id !== t); }, verify: (c, t) => !c.quarantine.some((x) => x.id === t) }),
  rules_fix: A({ account: true, probe: (c, t) => (user(c, t).mailbox.rules.some((r) => r.forwardTo && !c.users[r.forwardTo]) ? go() : fine("no_external_forwarding")), apply: (c, t) => { const m = user(c, t).mailbox; m.rules = m.rules.filter((r) => !r.forwardTo || c.users[r.forwardTo]); }, verify: (c, t) => user(c, t).mailbox.rules.every((r) => !r.forwardTo || c.users[r.forwardTo]) }),
  mailbox_archive_quota: A({ account: true, undo: false, probe: (c, t) => { const m = user(c, t).mailbox; return m.usedGB / m.quotaGB < 0.9 ? fine("mailbox_has_space") : go(); }, apply: (c, t) => { const m = user(c, t).mailbox; m.archive = true; m.usedGB = Math.round(m.usedGB * 6) / 10; }, verify: (c, t) => { const m = user(c, t).mailbox; return m.archive && m.usedGB / m.quotaGB < 0.9; } }),
  mail_restore_task: A({ account: true, probe: (c, t) => (user(c, t).mailbox.recoverable.length ? go() : fine("nothing_to_restore")), apply: (c, t) => { const m = user(c, t).mailbox; (c.inbox[t] ||= []).push(...m.recoverable.map((s, i) => ({ id: "restored" + i, sender: s, verdict: "clean" }))); m.recoverable = []; }, verify: (c, t) => user(c, t).mailbox.recoverable.length === 0 }),
  quota_task: A({ probe: (c, t) => { const s = own(c.shares, t); if (!s) return no("no_such_share"); return s.usedGB / s.quotaGB < 0.9 ? fine("share_has_space") : go(); }, apply: (c, t) => { c.shares[t].quotaGB += 5; }, verify: (c, t) => c.shares[t].usedGB / c.shares[t].quotaGB < 0.9 }),
  share_policy_change: A({ probe: (c, t) => { const s = own(c.shares, t); if (!s) return no("no_such_share"); return s.externalSharing ? go() : fine("already_internal_only"); }, apply: (c, t) => { c.shares[t].externalSharing = false; }, verify: (c, t) => !c.shares[t].externalSharing }),
  server_session_close: A({ undo: false, probe: (c, t) => { const s = c.servers.sessions.find((x) => x.id === t); if (!s) return fine("no_such_session"); if (s.admin) return no("admin_session_needs_admin_close"); return s.state === "disconnected" ? go() : no("session_is_active"); }, apply: (c, t) => { c.servers.sessions = c.servers.sessions.filter((x) => x.id !== t); }, verify: (c, t) => !c.servers.sessions.some((x) => x.id === t) }),
  admin_session_close: A({ undo: false, probe: (c, t) => { const s = c.servers.sessions.find((x) => x.id === t); if (!s) return fine("no_such_session"); if (!s.admin) return no("not_an_admin_session"); return s.state === "disconnected" ? go() : no("session_is_active"); }, apply: (c, t) => { c.servers.sessions = c.servers.sessions.filter((x) => x.id !== t); }, verify: (c, t) => !c.servers.sessions.some((x) => x.id === t) }),
  "service_restart:db": A({ probe: (c, t) => { const s = own(c.servers.services, t); if (!s) return no("no_such_service"); return s === "Running" ? fine("service_running") : go(); }, apply: (c, t) => { c.servers.services[t] = "Running"; }, verify: (c, t) => c.servers.services[t] === "Running" }),
  recycle_restore: restoreFile("recycle_copy", (f) => f.deleted, (f) => { f.deleted = false; }),
  version_history_restore: restoreFile("version", (f) => f.versions.length > 0, (f) => { f.current = f.versions[f.versions.length - 1]; }),
  previous_versions_restore: restoreFile("previous_version", (f) => !!f.previous, (f) => { f.current = f.previous; }),
  /* restores a COPY next to the damaged file; a person compares before anything is overwritten */
  backup_restore_elsewhere_first: A({ probe: (c, t) => { const { f } = share(c, t); if (!f) return no("no_such_file"); if (f.restoredCopy === "good") return fine("copy_already_restored"); return f.backup ? go() : no("no_backup_available"); }, apply: (c, t) => { const { f } = share(c, t); f.restoredCopy = f.backup; }, verify: (c, t) => share(c, t).f.restoredCopy === "good" }),
  search_by_name: A({ undo: false, readOnly: true, probe: (c, t) => (Object.values(c.shares).some((s) => Object.keys(s.files).some((n) => n.includes(t))) ? go() : fine("nothing_found")), apply: () => {}, verify: (c, t) => Object.values(c.shares).some((s) => Object.keys(s.files).some((n) => n.includes(t))) }),
  room_account_relogin: A({ probe: (c, t) => { const r = own(c.rooms, t); if (!r) return no("no_such_room"); return r.signedIn ? fine("signed_in") : go(); }, apply: (c, t) => { c.rooms[t].signedIn = true; }, verify: (c, t) => c.rooms[t].signedIn }),
  resource_policy_change: A({ probe: (c, t) => { const r = own(c.rooms, t); if (!r) return no("no_such_room"); return r.policy === "approval" ? fine("already_set") : go(); }, apply: (c, t) => { c.rooms[t].policy = "approval"; }, verify: (c, t) => c.rooms[t].policy === "approval" }),
  access_rotation: A({ undo: false, probe: (c, t) => { const k = own(c.keys, t); if (!k) return no("no_such_key"); return k.age > 90 ? go() : fine("rotated_recently"); }, apply: (c, t) => { c.keys[t].version += 1; c.keys[t].age = 0; }, verify: (c, t) => c.keys[t].age === 0 }),
});

export function createDirectoryActions({ directory, audit = () => {}, randomPassword = () => "Tmp-" + globalThis.crypto.randomUUID().slice(0, 13) } = {}) {
  function run(id, { target, requestedBy, approvedBy = null, identityVerified = false, execute = false } = {}) {
    const spec = Object.hasOwn(DIRECTORY_ACTIONS, id) ? DIRECTORY_ACTIONS[id] : null;
    const done = (status, reason, extra = {}) => { audit({ kind: "directory_action", action: id, target, requestedBy, approvedBy, status, reason }); return { status, reason, ...extra }; };
    if (!spec) return done("blocked", "unknown_action");
    if (typeof target !== "string" || !target || ["__proto__", "constructor", "prototype"].some((k) => target.split("/").includes(k))) return done("blocked", "target_missing_or_invalid");
    const c = directory.get();
    if (spec.account) { const u = Object.hasOwn(c.users, target) ? c.users[target] : null; if (!u) return done("blocked", "no_such_user"); if (u.privileged) return done("blocked", "privileged_account_needs_a_human_admin"); }
    const p = spec.probe(c, target);
    if (p.block) return done("blocked", p.block);
    if (p.fine) return done("not_needed", p.fine);
    if (!execute) return done("planned", "condition_met");
    if (!spec.readOnly) {
      if (!approvedBy) return done("blocked", "approval_required");
      const same = (x, y) => String(x).trim().toLowerCase() === String(y).trim().toLowerCase();
      if (same(approvedBy, requestedBy) || same(approvedBy, target)) return done("blocked", "approver_must_be_another_person");
      if (spec.identity && identityVerified !== true) return done("blocked", "identity_not_verified");
    }
    const before = directory.snapshot(), where = !spec.identity ? null : id === "sd_task:mfa_reregister" ? "cloud" : c.users[target].source;
    let ok = false;
    try { spec.apply(c, target); ok = !directory.fails(id) && spec.verify(c, target) === true; } catch { ok = false; }
    if (!ok) { if (spec.undo) { directory.restore(before); return done("rolled_back", "not_verified"); } return done("failed", "not_verified"); }
    /* the temporary password is returned to the caller once and never written to the audit */
    return done("verified", "applied", { ...(where ? { changedIn: where === "ad" ? "active_directory_then_sync" : "entra_id" } : {}), ...(spec.secret ? { temporaryPassword: randomPassword() } : {}) });
  }
  return Object.freeze({ run });
}
