/* [SIMULATED] Monitoring profiles (server / workstation), offline detection and maintenance windows. It reads telemetry and opens tickets; it starts NOTHING on a device and probes NO network.
   Offline tickets are on by default for SERVERS only: a workstation that is switched off at night is not an incident. A lead can turn it on per device. */
import { scopedStore } from "../store/tenant-store.mjs";
const DEV = /^dv_[0-9a-f]{32}$/, SVC = /^[A-Za-z0-9_.-]{1,64}$/, ROLES = ["server", "workstation"], OFFLINE_MS = 30 * 60_000;
export async function casPut(s, key, next) { for (let i = 0; i < 8; i++) { const e = await s.get(key), v = next(e ? e.value : null); if (e ? await s.putIfMatch(key, v, e.etag) : await s.putIfNew(key, v)) return v; } return null; }
export function createMonitorWatch({ store, tenantId, alertTickets, deviceOk, auditStrict, now = () => Date.now() } = {}) {
  for (const [k, v] of Object.entries({ store, alertTickets, deviceOk, auditStrict })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), no = (error) => ({ ok: false, error });
  /* every change: lead, a live device of THIS company, audited first (fail closed) */
  async function guarded(actor, deviceId, type, key, value) {
    if (!actor || actor.role !== "lead") return no("forbidden");
    if (!DEV.test(deviceId || "") || !(await deviceOk(deviceId))) return no("unknown_device");
    const { role, watchOffline, until, criticalServices } = value, set = { role, watchOffline, until, services: criticalServices?.join(",") }; // what was set, not only that something was
    try { await auditStrict({ ts: now(), tenantId, type, deviceId, by: actor.personId, ...set }); } catch { return no("unavailable"); }
    return (await casPut(s, key, () => value)) ? { ok: true } : no("unavailable");
  }
  async function silent() {
    const out = [];
    for (const { value: p } of await s.list("mon/profile/")) {
      if (!p.watchOffline || !(await deviceOk(p.deviceId))) continue;
      const tele = await s.get("tele/" + p.deviceId), age = now() - (tele ? tele.value.last.at : p.setAt);
      if (age >= OFFLINE_MS) out.push({ deviceId: p.deviceId, role: p.role, age, source: tele?.value.source ?? "synthetic" });
    }
    return out;
  }
  return {
    async setProfile({ actor, deviceId, role, criticalServices, watchOffline } = {}) {
      if (!actor || actor.role !== "lead") return no("forbidden");
      if (!ROLES.includes(role) || (watchOffline !== undefined && typeof watchOffline !== "boolean")) return no("bad_request");
      if (criticalServices !== undefined && !(Array.isArray(criticalServices) && criticalServices.length <= 20 && criticalServices.every((x) => typeof x === "string" && SVC.test(x)))) return no("bad_request");
      return guarded(actor, deviceId, "monitor_profile_set", "mon/profile/" + deviceId, { deviceId, role, criticalServices: criticalServices ?? null, watchOffline: watchOffline ?? role === "server", setAt: now() });
    },
    async setMaintenance({ actor, deviceId, minutes } = {}) {
      if (!actor || actor.role !== "lead") return no("forbidden");
      if (!Number.isInteger(minutes) || minutes < 5 || minutes > 10080) return no("bad_request");
      return guarded(actor, deviceId, "maintenance_set", "mon/maint/" + deviceId, { deviceId, until: now() + minutes * 60_000 });
    },
    async clearMaintenance({ actor, deviceId } = {}) { return guarded(actor, deviceId, "maintenance_cleared", "mon/maint/" + deviceId, { deviceId, until: 0 }); },
    async view() {
      const maint = new Map((await s.list("mon/maint/")).map((e) => [e.value.deviceId, e.value.until])), profiles = [];
      for (const { value: p } of await s.list("mon/profile/")) {
        const tele = await s.get("tele/" + p.deviceId), seen = new Set((tele?.value.last.services || []).map((x) => x.name)), until = maint.get(p.deviceId) || 0;
        profiles.push({ deviceId: p.deviceId, role: p.role, criticalServices: p.criticalServices, watchOffline: p.watchOffline, maintenanceUntil: until > now() ? until : null, unreported: (p.criticalServices || []).filter((x) => !seen.has(x)) });
      }
      const maintenance = [...maint].filter(([, until]) => until > now()).map(([deviceId, until]) => ({ deviceId, until }));
      return { ok: true, profiles, maintenance };
    },
    /* cheap question for the scheduler: would a sweep do anything? */
    async due() {
      if (await alertTickets.owesSignals()) return true;
      for (const p of await silent()) if (await alertTickets.wouldOpen(p.deviceId, "offline")) return true;
      return false;
    },
    /* a watched device silent for 30 minutes (or one that never reported, 30 minutes after it was profiled) */
    async sweep() {
      const flushed = (await alertTickets.flushPending()).tickets, offline = [], tickets = flushed.filter((x) => x.created); let failed = flushed.filter((x) => x.error).length;
      for (const p of await silent()) {
        try {
          const r = await alertTickets.open({ deviceId: p.deviceId, source: p.source, alerts: [{ metric: "offline", severity: p.role === "server" ? "crit" : "warn", value: Math.round(p.age / 60_000) }] });
          if (!r.ok || r.tickets.some((x) => x.error)) { failed++; continue; }
          offline.push(p.deviceId); tickets.push(...r.tickets);
        } catch { failed++; } // one device never stops the others
      }
      return { ok: failed === 0, offline, tickets, failed };
    },
  };
}
