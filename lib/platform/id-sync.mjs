/* P7 Identity: directory import + anomaly detection. [simulated T0 against lib/identity/directory-sim.mjs]. READ-ONLY and PROPOSAL-ONLY: it never creates, disables or deletes anything anywhere.
   Output = proposals (a person decides) and findings (explainable rules with the numbers that triggered them; no free text taken from the directory).
   Safety guard: a directory that suddenly returns nothing, or far fewer accounts than last time (an outage or a bad filter looks exactly like that), produces NO "missing/disabled" proposals: it reports `suspicious_shrink`. */
import { scopedStore } from "../store/tenant-store.mjs";
const DAY = 86_400_000, MAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;
export const DEFAULT_RULES = Object.freeze({ dormantWarnDays: 90, dormantCritDays: 180, neverSignedInDays: 30, privilegedRoles: ["Global Administrator", "Privileged Role Administrator", "Domain Admins", "Enterprise Admins"], adminBurstCount: 3, adminBurstHours: 24, shrinkRatio: 0.5 });
const em = (x) => (typeof x === "string" && MAIL.test(x) ? x.toLowerCase() : null);
export function matchPersons(users, persons) {
  const byId = new Map(), byMail = new Map(), dupMail = new Set();
  for (const p of persons) { if (p.directoryId) byId.set(p.directoryId, p); const m = em(p.email); if (m) byMail.set(m, p); }
  const seen = new Map(); for (const u of users) { const m = em(u.email); if (m) seen.set(m, (seen.get(m) || 0) + 1); } for (const [m, n] of seen) if (n > 1) dupMail.add(m);
  const pairs = [], unmatchedUsers = [], used = new Set();
  for (const u of users) { const m = em(u.email), p = byId.get(u.id) || (m && !dupMail.has(m) ? byMail.get(m) : null); if (p) { pairs.push({ user: u, person: p }); used.add(p.personId); } else unmatchedUsers.push(u); }
  return { pairs, unmatchedUsers, unmatchedPersons: persons.filter((p) => !used.has(p.personId)), duplicateEmails: [...dupMail].sort() };
}
export function detectAnomalies(users, { now, rules = DEFAULT_RULES, personByUserId = new Map() } = {}) {
  const f = [], priv = new Set(rules.privilegedRoles), recent = [];
  for (const u of users) {
    const enabled = u.enabled === true, id = u.id, evBase = { userId: id };
    if (enabled && u.signInKnown !== false && Number.isFinite(u.lastSignInAt)) { const d = Math.floor((now - u.lastSignInAt) / DAY); if (d >= rules.dormantCritDays) f.push({ rule: "dormant", severity: "crit", ...evBase, evidence: { daysSinceSignIn: d } }); else if (d >= rules.dormantWarnDays) f.push({ rule: "dormant", severity: "warn", ...evBase, evidence: { daysSinceSignIn: d } }); }
    if (enabled && u.signInKnown !== false && !Number.isFinite(u.lastSignInAt) && Number.isFinite(u.createdAt) && (now - u.createdAt) / DAY >= rules.neverSignedInDays) f.push({ rule: "never_signed_in", severity: "warn", ...evBase, evidence: { daysSinceCreated: Math.floor((now - u.createdAt) / DAY) } });
    const privRoles = (Array.isArray(u.roleNames) ? u.roleNames : []).filter((r) => priv.has(r));
    if (enabled && privRoles.length && u.mfa === false) f.push({ rule: "privileged_without_mfa", severity: "crit", ...evBase, evidence: { privilegedRoles: privRoles.length } });
    if (enabled && privRoles.length && Number.isFinite(u.privilegedSince) && now - u.privilegedSince <= rules.adminBurstHours * 3_600_000) recent.push(id);
    const p = personByUserId.get(id); if (enabled && !p) f.push({ rule: "orphaned_account", severity: "warn", ...evBase, evidence: { noMatchingPerson: true } });
    if (enabled && p && p.active === false) f.push({ rule: "offboarded_still_enabled", severity: "crit", ...evBase, evidence: { personInactive: true } });
  }
  if (recent.length >= rules.adminBurstCount) f.push({ rule: "admin_burst", severity: "crit", userId: null, evidence: { newPrivilegedAccounts: recent.length, windowHours: rules.adminBurstHours } });
  const order = { crit: 0, warn: 1 }; return f.sort((a, b) => order[a.severity] - order[b.severity] || a.rule.localeCompare(b.rule) || String(a.userId).localeCompare(String(b.userId)));
}
export function createIdentitySync({ store, tenantId, directory, persons, auditStrict, rules = DEFAULT_RULES, now = () => Date.now() } = {}) {
  for (const [k, v] of Object.entries({ store, directory, persons, auditStrict })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), no = (error) => ({ ok: false, error });
  return {
    async run() {
      let users, list; try { users = await directory.listUsers(); list = await persons(tenantId); } catch (e) { return no("source_" + ((e && e.code) || "error")); }
      if (!Array.isArray(users) || !Array.isArray(list)) return no("bad_source_data");
      const last = await s.get("idsync/last"), prevCount = last ? last.value.userCount : null, shrink = prevCount !== null && prevCount >= 4 && users.length < prevCount * rules.shrinkRatio || (users.length === 0 && list.length > 0);
      const m = matchPersons(users, list), byUser = new Map(m.pairs.map((x) => [x.user.id, x.person])), t = now();
      const proposals = [];
      for (const u of m.unmatchedUsers) proposals.push({ kind: "create_person", userId: u.id, email: em(u.email) });
      if (!shrink) {
        for (const p of m.unmatchedPersons) if (p.active === true) proposals.push({ kind: "review_missing_account", personId: p.personId });
        for (const x of m.pairs) if (x.user.enabled === false && x.person.active === true) proposals.push({ kind: "review_disabled_account", personId: x.person.personId, userId: x.user.id });
      }
      const findings = detectAnomalies(users, { now: t, rules, personByUserId: byUser });
      const out = { ok: true, kind: "simulated", at: t, userCount: users.length, personCount: list.length, suspicious_shrink: shrink, duplicateEmails: m.duplicateEmails, proposals: proposals.slice(0, 500), findings: findings.slice(0, 500), truncated: proposals.length > 500 || findings.length > 500 };
      try { await auditStrict({ ts: t, tenantId, type: "identity_sync", users: users.length, proposals: proposals.length, findings: findings.length, shrink }); } catch { return no("unavailable"); }
      if (!(last ? await s.putIfMatch("idsync/last", out, last.etag) : await s.putIfNew("idsync/last", out))) return no("conflict");
      return out;
    },
    async last() { const e = await s.get("idsync/last"); return e ? e.value : null; },
  };
}
