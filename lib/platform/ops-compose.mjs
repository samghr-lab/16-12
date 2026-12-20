/* P7: composes the per-company ops services for /api/ops. Used by app.mjs ONLY when VD_OPS=1 and never in production.
   Everything that is not real data is a SIMULATION and says so: the patch executor, the remote-assistance transport and the identity directory are the simulators from this repo; they change nothing on any machine.
   The tenant is the one the caller's session carries (ops-http passes it); each company gets its own service instances, cached. No network, no child process, no secrets. */
import { createServiceDesk } from "./sd-service.mjs";
import { createAssetInventory } from "./asset-inventory.mjs";
import { createForecast } from "./mon-forecast.mjs";
import { createPatchManager, createSimExecutor } from "./pm-patch.mjs";
import { createRemoteSessions, createSimTransport } from "./rs-session.mjs";
import { createSecurityMonitor } from "./sec-monitor.mjs";
import { createDiscovery } from "./infra-discovery.mjs";
import { createReports } from "./reports.mjs";
import { maturityTable } from "./autonomy-levels.mjs";
import { createIdentitySync } from "./id-sync.mjs";
import { createSimDirectory } from "../identity/directory-sim.mjs";
import { WAVE1_CARDS } from "../business/wave1-cards.mjs";

const ROSTER_ROLE = Object.freeze({ l2_engineer: "technician" });
export function createOpsServices({ store, persons, devices, ownership, repairs, policy, telemetry, hardware, auditStrict, now = () => Date.now() } = {}) {
  for (const [k, v] of Object.entries({ store, persons, devices, ownership, repairs, policy, telemetry, hardware, auditStrict })) if (!v) throw new Error(k + " required");
  const cache = new Map();
  return function opsFor(tenantId) {
    if (typeof tenantId !== "string" || !tenantId) return null;
    if (cache.has(tenantId)) return cache.get(tenantId);
    const t = tenantId, desk = repairs.deskFor(t);
    const people = async () => (await store.list("person/")).map((e) => e.value).filter((p) => p && p.tenantId === t && p.status === "active");
    const roster = async () => (await people()).filter((p) => ROSTER_ROLE[p.role]).map((p) => ({ personId: p.personId, role: ROSTER_ROLE[p.role], active: true, skills: [] }));
    const liveDevices = async () => (await devices.listByTenant(t)).filter((d) => d.state !== "revoked" && d.state !== "pending");
    const deviceOk = async (id) => (await liveDevices()).some((d) => d.deviceId === id);
    const sd = createServiceDesk({ store, tenantId: t, desk, roster, auditStrict, now });
    const security = createSecurityMonitor({ store, tenantId: t, desk, auditStrict, now });
    const patch = createPatchManager({ store, tenantId: t, auditStrict, executor: createSimExecutor(), catalog: async () => [], deviceOk, now });
    const directory = createSimDirectory({ now });
    const ops = {
      simulated: true, sd, telemetry, inventory: createAssetInventory({ devices, ownership, telemetry, desk, hardware, now }),
      sync: createIdentitySync({ store, tenantId: t, directory, persons: async () => (await people()).map((p) => ({ personId: p.personId, email: p.email || null, active: true })), auditStrict, now }),
      forecast: createForecast({ store, now }), patch, security,
      remote: createRemoteSessions({ store, tenantId: t, auditStrict, transport: createSimTransport(), deviceOk, ownerOf: (d) => ownership.ownerOf(t, d), now }),
      discovery: createDiscovery({ store, tenantId: t, managedHosts: async () => (await liveDevices()).map((d) => d.hostname).filter(Boolean), auditStrict, now }),
      autonomy: async () => maturityTable(WAVE1_CARDS, { simulation: true, matrix: await policy.matrixFor(t) }),
      reports: createReports({ tenantId: t, now, sources: { tickets: async () => desk.list(), security: async () => security.open(), patches: async () => patch.compliance() } }),
    };
    cache.set(tenantId, ops); return ops;
  };
}
