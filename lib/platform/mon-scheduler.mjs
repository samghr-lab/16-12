/* R-1: runs each company's monitoring sweep on a timer, with no manual tick. [SIMULATED so far: single server, file/memory store].
   It decides nothing: the sweep is mon-watch.mjs and tickets are idempotent (mon-alert-tickets.mjs). The lease, back-off and strict audit are those of reconcile-scheduler.mjs.
   Each company's lease and state are inside its own store scope; a failing company never stops another. A run with nothing to do writes no audit entry, only its heartbeat. */
import { createReconcileScheduler } from "./reconcile-scheduler.mjs";
import { scopedStore } from "../store/tenant-store.mjs";
export const DEFAULT_INTERVAL_MS = 60_000;
export function createMonitorScheduler({ store, opsFor, listTenants, auditStrict, audit = () => {}, now = () => Date.now(), instanceId, intervalMs = DEFAULT_INTERVAL_MS, minIntervalMs, runTimeoutMs = 60_000 } = {}) {
  for (const [k, v] of Object.entries({ store, opsFor, listTenants, auditStrict })) if (!v) throw new Error(k + " required");
  const core = {
    due: ({ tenantId }) => opsFor(tenantId).watch.due(),
    async reconcile({ tenantId }) { const r = await opsFor(tenantId).watch.sweep(); return { ok: r.ok, applied: r.tickets.filter((x) => x.created).length, requeued: 0, failed: r.failed }; },
  };
  const inner = createReconcileScheduler({ store, core, listTenants, auditStrict, audit, now, ...(instanceId ? { instanceId } : {}), opts: { name: "monitor_sweep", storeFor: (t) => scopedStore(store, t), runTimeoutMs, leaseMs: 2 * runTimeoutMs, keepCounts: true, maxTenantsPerRun: Number.MAX_SAFE_INTEGER, ...(minIntervalMs ? { minIntervalMs } : {}) } });
  let enabled = false, startedAt = 0;
  return {
    runOnce: () => inner.runOnce(), stateOf: (t) => inner.stateOf(t),
    start() { enabled = true; startedAt = now(); inner.start(intervalMs); }, stop() { enabled = false; return inner.stop(); },
    /* what one company may see about its own runs; `stalled` = enabled but no run for 3 intervals and not waiting out a back-off */
    async status(tenantId) {
      const s = (await inner.stateOf(tenantId)) || {}, t = now(), lastRunAt = s.lastRunAt ?? null;
      return { enabled, intervalMs, lastRunAt, lastOk: s.lastOk ?? null, lastCounts: s.lastCounts ?? null, consecutiveFailures: s.consecutiveFailures ?? 0, nextAt: s.nextAt || null,
        stalled: enabled && !(s.nextAt > t) && t - (lastRunAt ?? startedAt) > 3 * intervalMs };
    },
  };
}
