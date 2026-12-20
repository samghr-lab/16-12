/* P7 Asset inventory (block "Asset Management"): what the ENROLLED devices of one company report. Read-only merge of four existing sources: device registry, ownership, telemetry, desk tickets.
   It is NOT network discovery: a machine that never ran the agent does not appear here (Infrastructure Discovery is a separate, unbuilt module). Fields that come from the device (hostname, osBuild)
   are SELF-REPORTED: the registry does not attest them, and this view says so. Key-storage claims are deliberately NOT shown here: guard S5-K2 allows only the identity registry and the device route to read them. A device that never sent telemetry is health "unknown", never "ok".
   [simulated T0 on in-memory registries]. */
const TERMINAL = new Set(["RESOLVED_AUTO", "RESOLVED_GUIDED", "RESOLVED_L2", "CLOSED", "CLOSED_TIMEOUT"]);
const bump = (m, k) => { m[k] = (m[k] || 0) + 1; };
export function createAssetInventory({ devices, ownership, telemetry, desk, hardware = null, now = () => Date.now() } = {}) {
  for (const [k, v] of Object.entries({ devices, ownership, telemetry, desk })) if (!v) throw new Error(k + " required");
  return {
    async list(tenantId) {
      const devs = await devices.listByTenant(tenantId), fleet = await telemetry.fleet(tenantId); if (!fleet.ok) return { ok: false, error: fleet.reason === "bad_request" ? "bad_tenant" : "unavailable" };
      const hw = hardware ? await hardware.all(tenantId) : new Map(), tele = new Map(fleet.devices.map((d) => [d.deviceId, d])), open = {}; for (const t of await desk.list()) if (t.deviceId && !TERMINAL.has(t.state)) bump(open, t.deviceId);
      const rows = []; for (const d of devs) {
        const t = tele.get(d.deviceId), owner = d.state === "revoked" ? null : await ownership.ownerOf(tenantId, d.deviceId);
        rows.push({ deviceId: d.deviceId, hostname: d.hostname, osBuild: d.osBuild || null, class: d.class, state: d.state, enrolledAt: d.createdAt, ownerPersonId: owner,
          health: t ? t.severity : "unknown", stale: t ? t.stale : null, lastReportAgeMinutes: t ? t.ageMinutes : null, telemetrySource: t ? t.source : null, openTickets: open[d.deviceId] || 0, hardware: hw.has(d.deviceId) ? { ...hw.get(d.deviceId).facts, selfReported: true, seenAt: hw.get(d.deviceId).seenAt } : null });
      }
      const summary = { total: rows.length, byState: {}, byClass: {}, byOsBuild: {}, unowned: 0, neverReported: 0, stale: 0, critical: 0, withOpenTickets: 0 };
      for (const r of rows) { bump(summary.byState, r.state); bump(summary.byClass, r.class); bump(summary.byOsBuild, r.osBuild || "unknown");
        if (!r.ownerPersonId && r.state !== "revoked") summary.unowned++; if (r.health === "unknown") summary.neverReported++; if (r.stale) summary.stale++; if (r.health === "crit") summary.critical++; if (r.openTickets) summary.withOpenTickets++; }
      const order = { crit: 0, warn: 1, unknown: 2, ok: 3 }; rows.sort((a, b) => order[a.health] - order[b.health] || a.hostname.localeCompare(b.hostname) || a.deviceId.localeCompare(b.deviceId));
      return { ok: true, at: now(), note: "enrolled devices only; hostname, osBuild and hardware are self-reported by the device", summary, devices: rows };
    },
  };
}
