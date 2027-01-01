/* [SIMULATED] Demo fleet for the operations pages. Used only through /api/ops, which app.mjs mounts only with VD_OPS=1 and never in production.
   The devices are enrolled through the REAL device registry (hostname sim-pc-NN) but their private keys are thrown away at once: no machine can ever authenticate as one of them,
   claim an order or send a result. Every reading, patch state, sighting and security event made here is marked "synthetic". */
import { scopedStore } from "../store/tenant-store.mjs";

export const SIM_CATALOG = Object.freeze([
  { patchId: "KB9000001", severity: "critical", rebootRequired: true, title: "SIMULATED security update" },
  { patchId: "KB9000002", severity: "important", rebootRequired: false, title: "SIMULATED browser update" },
  { patchId: "KB9000003", severity: "moderate", rebootRequired: false, title: "SIMULATED driver update" },
].map(Object.freeze));
const services = (spooler = "running") => [{ name: "Spooler", state: spooler }, { name: "Dnscache", state: "running" }];
const facts = (cpu, mem, disk, up, spooler) => ({ cpu_pct: cpu, mem_pct: mem, disk_used_pct: disk, uptime_days: up, services: services(spooler) });
/* fixed profiles, so a demo and a test always show the same fleet: [telemetry, missing patches] */
const FLEET = [
  [facts(12, 41, 55, 3), []], [facts(20, 52, 97, 6), ["KB9000002"]], [facts(15, 48, 40, 2, "stopped"), []], [facts(33, 89, 61, 11), ["KB9000003"]],
  [facts(8, 35, 72, 41), ["KB9000001"]], [facts(27, 44, 38, 1), []], [facts(97, 66, 50, 4), ["KB9000001", "KB9000002"]], [facts(18, 39, 45, 9), []],
];
const hostOf = (i) => "sim-pc-" + String(i + 1).padStart(2, "0");

export function createSimSeeder({ store, tenantId, devices, telemetry, alertTickets, patch, executor, discovery, security, now = () => Date.now() } = {}) {
  for (const [k, v] of Object.entries({ store, tenantId, devices, telemetry, alertTickets, patch, executor, discovery, security })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), no = (error) => ({ ok: false, error });
  async function enrolled() { const have = new Map(); for (const d of await devices.listByTenant(tenantId)) if (d.state !== "revoked" && d.simulated === true) have.set(d.hostname, d.deviceId); return have; }
  const takenByOthers = async () => (await devices.listByTenant(tenantId)).some((d) => d.state !== "revoked" && d.simulated !== true && FLEET.some((_, i) => hostOf(i) === d.hostname));
  async function enrol(hosts, actor) {
    const a = await devices.addAllowList({ tenantId, hostnames: hosts, actor }); if (!a.ok) return a;
    const t = await devices.issueEnrollmentToken({ tenantId, deviceClass: "managed", maxUses: hosts.length, actor }); if (!t.ok) return t;
    for (const hostname of hosts) { const r = await devices.enrollSimulated({ token: t.token, hostname }); if (!r.ok) return r; }
    return { ok: true };
  }
  return {
    /* idempotent: enrols what is missing, refreshes telemetry. Patch state is written for new devices only, so a refresh never undoes an applied patch. */
    async seed({ actor }) {
      if (!actor || actor.role !== "lead") return no("forbidden");
      if (await takenByOthers()) return no("hostname_in_use");   // a device that is not ours holds a demo name: write nothing
      let have = await enrolled(); const missing = FLEET.map((_, i) => hostOf(i)).filter((h) => !have.has(h));
      if (missing.length) { const r = await enrol(missing, actor.personId); if (!r.ok) return no(r.reason || r.error || "enrol_failed"); have = await enrolled(); }
      let tickets = 0;
      for (const [i, [reading, pending]] of FLEET.entries()) {
        const host = hostOf(i), deviceId = have.get(host); if (!deviceId) return no("enrol_failed");
        const t = await telemetry.ingest({ tenantId, deviceId, source: "synthetic", facts: reading }); if (!t.ok) return no("telemetry_failed");
        const a = await alertTickets.open({ deviceId, source: "synthetic", alerts: t.alerts, observed: t.observed }); tickets += (a.tickets || []).filter((x) => x.created).length;
        if (!(await s.get("patch/dev/" + deviceId))) { const r = await patch.report({ deviceId, pending, source: "synthetic" }); if (!r.ok) return no("patch_report_failed"); executor.state.set(deviceId, new Set(pending)); }
      }
      const seen = FLEET.slice(0, 7).map((_, i) => hostOf(i)).map((host, i) => ({ host, ip: "10.0.0." + (10 + i), ports: i === 2 ? [3389] : [] }));
      const d = await discovery.record({ source: "synthetic", observations: [...seen, { host: "unknown-laptop", ip: "10.0.0.77", ports: [23, 445] }, { host: "old-nas", ip: "10.0.0.90", ports: [445] }] }); if (!d.ok) return no("discovery_failed");
      const events = [...Array.from({ length: 10 }, (_, i) => ({ type: "failed_signin", subject: "sim.user@example.test", at: now() - (10 - i) * 1000 })), { type: "defender_disabled", subject: hostOf(6), deviceId: have.get(hostOf(6)), at: now() }];
      const sec = await security.ingest({ source: "synthetic", events }); if (!sec.ok) return no("security_failed");
      return { ok: true, devices: FLEET.length, enrolled: missing.length, ticketsOpened: tickets, simulated: true };
    },
  };
}
/* after a simulated apply, the verified devices no longer miss that patch */
export async function recordApplied({ store, tenantId, patch, patchId, results }) {
  const s = scopedStore(store, tenantId);
  for (const r of results.filter((x) => x.result === "verified")) { const e = await s.get("patch/dev/" + r.deviceId); if (e) await patch.report({ deviceId: r.deviceId, installed: [...e.value.installed, patchId], pending: e.value.pending.filter((p) => p !== patchId), source: e.value.source }); }
}
