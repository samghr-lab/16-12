/* [SIMULATED] directory: an in-memory stand-in for Entra ID (cloud) and on-prem AD (synced accounts). It is NOT either of them. It exists so the executor logic can be tested with the failures a real
   directory has: read-after-write lag (eventual consistency), throttling, outages, and the hybrid rule "an account synced from AD is disabled in AD; a cloud-side change is overwritten at the next sync".
   Every result carries kind:"simulated". Nothing here may ever be reported as evidence about a real tenant or domain. Time is injected (no timers). */
export function createSimDirectory({ now = () => Date.now(), readLagMs = 0 } = {}) {
  const users = new Map(), faults = { down: new Set(), throttleNext: 0, readLagMs }; const pending = [];
  const err = (code) => Object.assign(new Error(code), { code });
  const gate = (where) => { if (faults.down.has(where)) throw err("unavailable"); if (faults.throttleNext > 0) { faults.throttleNext--; throw err("throttled"); } };
  const settle = () => { const t = now(); for (let i = pending.length - 1; i >= 0; i--) if (pending[i].at <= t) { pending[i].apply(); pending.splice(i, 1); } };
  const view = (u) => ({ kind: "simulated", id: u.id, email: u.email, synced: u.synced, enabled: u.view.enabled, refreshTokensRevoked: u.view.refreshTokensRevoked, groups: u.view.groups, roles: u.view.roles, roleNames: u.roles.slice(), privilegedSince: u.privilegedSince ?? null, ownedItems: u.view.ownedItems, lastSignInAt: u.lastSignInAt, mfa: u.mfa, manager: u.manager, createdAt: u.createdAt });
  const snap = (u) => ({ enabled: u.enabled, refreshTokensRevoked: u.refreshTokensRevoked, groups: u.groups.length, roles: u.roles.length, ownedItems: u.ownedItems });
  const write = (u, fn) => { fn(u); if (faults.readLagMs > 0) { const s = snap(u); pending.push({ at: now() + faults.readLagMs, apply: () => { u.view = s; } }); } else u.view = snap(u); };
  const need = (id) => { const u = users.get(id); if (!u) throw err("not_found"); return u; };
  return {
    kind: "simulated", faults,
    seed(u) { const full = { enabled: true, refreshTokensRevoked: false, groups: [], roles: [], ownedItems: 0, synced: false, mfa: true, manager: null, lastSignInAt: now(), createdAt: now(), ...u }; full.view = snap(full); users.set(full.id, full); return full.id; },
    async getUser(id) { gate("read"); settle(); return view(need(id)); },
    async listUsers() { gate("read"); settle(); return [...users.values()].map(view); },
    /* where: "entra" | "on_prem_ad". A synced account changed in Entra is reverted by syncCycle(). */
    async disableAccount({ id, where }) { gate(where); const u = need(id); if (!["entra", "on_prem_ad"].includes(where)) throw err("bad_source"); write(u, (x) => { x.enabled = false; x.disabledAt = now(); x.disabledWhere = where; }); return { ok: true, kind: "simulated" }; },
    async revokeSessions({ id }) { gate("entra"); const u = need(id); write(u, (x) => { x.refreshTokensRevoked = true; }); return { ok: true, kind: "simulated" }; },
    async removeMemberships({ id }) { gate("entra"); const u = need(id); write(u, (x) => { x.groups = []; x.roles = []; }); return { ok: true, kind: "simulated" }; },
    async reassignOwned({ id, to }) { gate("entra"); const u = need(id); need(to); write(u, (x) => { x.ownedItems = 0; }); return { ok: true, kind: "simulated" }; },
    syncCycle() { for (const u of users.values()) if (u.synced && u.disabledWhere === "entra") { u.enabled = true; u.disabledWhere = null; u.view = snap(u); } }, // AD is the source of truth for synced accounts
    raw(id) { return users.get(id); },
  };
}
