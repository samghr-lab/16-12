/* P7 Infrastructure discovery. [simulated T0]. This module NEVER touches the network: it imports no socket, dns, http or process module, and it does not scan.
   Observations come from an INJECTED source (later: an agent-side collector or an uploaded scan result); here they are synthetic and labelled. It compares what was seen with the
   managed asset list and reports: unmanaged hosts (seen but not enrolled), stale hosts (managed but not seen), and risky exposed services (from a fixed list of ports).
   Findings are proposals for a person; nothing is enrolled, blocked or changed. */
import { scopedStore } from "../store/tenant-store.mjs";
export const RISKY_PORTS = Object.freeze({ 23: "telnet", 135: "rpc", 139: "netbios", 445: "smb", 3389: "rdp", 5900: "vnc" });
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/, IP4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/, STALE_MS = 14 * 86_400_000;
export function createDiscovery({ store, tenantId, managedHosts, now = () => Date.now(), auditStrict } = {}) {
  for (const [k, v] of Object.entries({ store, managedHosts, auditStrict })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), no = (error) => ({ ok: false, error });
  const strict = async (e) => { try { await auditStrict({ ts: now(), tenantId, ...e }); return true; } catch { return false; } };
  const norm = (h) => String(h).toLowerCase();
  return {
    async record({ source = "synthetic", observations }) {
      if (!["synthetic", "agent"].includes(source) || !Array.isArray(observations) || !observations.length || observations.length > 500) return no("bad_request");
      const clean = []; for (const o of observations) {
        if (!o || !HOST.test(o.host || "") || (o.ip !== undefined && !IP4.test(o.ip))) return no("bad_request");
        const ports = [...new Set((Array.isArray(o.ports) ? o.ports : []).filter((p) => Number.isInteger(p) && p > 0 && p < 65536))].slice(0, 50);
        clean.push({ host: norm(o.host), ip: o.ip || null, ports, seenAt: Number.isFinite(o.seenAt) ? o.seenAt : now() });
      }
      if (!(await strict({ type: "discovery_recorded", source, count: clean.length }))) return no("unavailable");
      for (const c of clean) { const k = "disc/" + c.host.replace(/[^a-z0-9-]/g, "_"); for (let i = 0; i < 5; i++) { const e = await s.get(k); if (e ? await s.putIfMatch(k, { ...c, source }, e.etag) : await s.putIfNew(k, { ...c, source })) break; } }
      return { ok: true, recorded: clean.length, simulated: source === "synthetic" };
    },
    async report() {
      const managed = new Set((await managedHosts()).map(norm)), seen = (await s.list("disc/")).map((e) => e.value), t = now(), seenSet = new Set(seen.map((x) => x.host));
      const unmanaged = seen.filter((x) => !managed.has(x.host)).map((x) => ({ host: x.host, ip: x.ip, source: x.source })).sort((a, b) => a.host.localeCompare(b.host));
      const risky = seen.flatMap((x) => x.ports.filter((p) => RISKY_PORTS[p]).map((p) => ({ host: x.host, port: p, service: RISKY_PORTS[p], managed: managed.has(x.host) }))).sort((a, b) => a.host.localeCompare(b.host) || a.port - b.port);
      const stale = [...managed].filter((h) => { const x = seen.find((y) => y.host === h); return !x || t - x.seenAt > STALE_MS; }).sort().map((h) => ({ host: h, neverSeen: !seenSet.has(h) }));
      return { ok: true, unmanaged, risky, stale, observed: seen.length, simulated: seen.some((x) => x.source === "synthetic"), note: "Proposals only; nothing is enrolled, blocked or changed." };
    },
  };
}
