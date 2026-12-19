/* P7 Hardware inventory (round B). [T0 server side; the collector is agent-side Get-VdInventory]. Self-reported by the device: it is an INVENTORY HINT, never proof (a compromised device can lie).
   Only whitelisted keys; strings are cleaned to a safe character set and 80 chars; integers are range-checked; `software` = at most 300 {name, version?} from the installed-programs registry keys (names only, no paths, no users, no licence keys); placeholder serials from firmware ("To be filled by O.E.M.", "0", ...) are dropped.
   Stored once per device and rewritten only when something changed (or every 24 h to refresh seenAt). Tenant and device come from the authenticated request, never from the body. */
import { scopedStore } from "../store/tenant-store.mjs";
const MAX_SOFTWARE = 300, DEV = /^dv_[0-9a-f]{32}$/, TXT = /^[A-Za-z0-9 ._()/+:,-]{1,80}$/;
const INTS = Object.freeze({ ram_mb: [256, 4194304], cpu_cores: [1, 1024], disk_total_gb: [1, 1048576] }), STRS = ["manufacturer", "model", "serial", "cpu_name", "os_caption", "os_build", "os_arch"];
const PLACEHOLDER = /^(0+|to be filled by o\.?e\.?m\.?|default string|system serial number|none|n\/a|not specified|123456789|unknown)$/i;
export function sanitizeHardware(raw) {
  const out = {}; if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const k of STRS) { const v = raw[k]; if (typeof v !== "string") continue; const t = v.replace(/\s+/g, " ").trim(); if (!TXT.test(t)) continue; if (k === "serial" && PLACEHOLDER.test(t)) continue; out[k] = t; }
  for (const [k, [lo, hi]] of Object.entries(INTS)) { const v = raw[k]; if (Number.isInteger(v) && v >= lo && v <= hi) out[k] = v; }
  if (Array.isArray(raw.software)) {
    const seen = new Set(), list = []; for (const x of raw.software.slice(0, 400)) { if (!x || typeof x !== "object" || typeof x.name !== "string") continue; const name = x.name.replace(/\s+/g, " ").trim(); if (!TXT.test(name)) continue;
      let version = null; if (typeof x.version === "string") { const v = x.version.replace(/\s+/g, " ").trim(); if (TXT.test(v) && v.length <= 32) version = v; } const k = name + "|" + (version || ""); if (seen.has(k)) continue; seen.add(k); list.push(version ? { name, version } : { name }); if (list.length >= MAX_SOFTWARE) break; }
    if (list.length) out.software = list.sort((a, b) => a.name.localeCompare(b.name) || (a.version || "").localeCompare(b.version || ""));
  }
  return out;
}
export function createHardwareInventory({ store, now = () => Date.now() } = {}) {
  if (!store) throw new Error("store required"); const scoped = (t) => { try { return scopedStore(store, t); } catch { return null; } }, no = (reason) => ({ ok: false, reason });
  return {
    async ingest({ tenantId, deviceId, facts }) {
      const s = scoped(tenantId); if (!s || !DEV.test(deviceId || "")) return no("bad_request"); const clean = sanitizeHardware(facts); if (!Object.keys(clean).length) return no("bad_request");
      const k = "hw/" + deviceId;
      for (let i = 0; i < 6; i++) { const e = await s.get(k), same = e && JSON.stringify(e.value.facts) === JSON.stringify(clean);
        if (same && now() - e.value.seenAt < 86_400_000) return { ok: true, changed: false };
        const v = { deviceId, facts: clean, seenAt: now(), firstSeenAt: e ? e.value.firstSeenAt : now(), changedAt: same ? e.value.changedAt : now(), selfReported: true };
        if (e ? await s.putIfMatch(k, v, e.etag) : await s.putIfNew(k, v)) return { ok: true, changed: !same }; }
      return no("unavailable");
    },
    async get(tenantId, deviceId) { const s = scoped(tenantId); if (!s || !DEV.test(deviceId || "")) return null; const e = await s.get("hw/" + deviceId); return e ? e.value : null; },
    async all(tenantId) { const s = scoped(tenantId); if (!s) return new Map(); return new Map((await s.list("hw/")).map((e) => [e.value.deviceId, e.value])); },
  };
}
