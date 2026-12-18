/* P7: the Service Desk as ONE service per company: intake (8 sources) -> native desk -> SLA sweep -> assign. [simulated T0]. Composition only: no new decision lives here.
   `tick()` = SLA sweep, then assign every open L2 ticket that has no available assignee. `core` has the shape createReconcileScheduler expects, so a scheduler can drive `tick` (the trigger itself is not built).
   Priority of a ticket: monitoring alerts carry theirs (crit P1 / warn P3), everything else is P3 until a person sets it (no requester can). */
import { createNativeDesk } from "../platform/native-desk.mjs";
import { createIntake } from "./intake.mjs"; import { createSlaSweep } from "./sla-sweep.mjs"; import { createAssigner } from "./assign.mjs"; import { createAlertTickets } from "../monitoring/alert-tickets.mjs";
import { TERMINAL_STATES } from "./sla.mjs";
export function createServiceDesk({ store, tenantId, desk, roster, auditStrict, notify = null, personByEmail, now = () => Date.now(), policy } = {}) {
  const d = desk || createNativeDesk({ store, tenantId, now, policy: undefined, classify: () => ({ allowed: false }) });
  const alerts = createAlertTickets({ store, tenantId, desk: d, now });
  const priorityFor = async (_t, rec) => (await alerts.priorityOf(rec.id)) || "P3";
  const intake = createIntake({ store, tenantId, desk: d, auditStrict, personByEmail, now });
  const sweep = createSlaSweep({ store, deskFor: (t) => (t === tenantId ? d : null), priorityFor, auditStrict, notify, now, ...(policy ? { policy } : {}) });
  const assigner = createAssigner({ store, tenantId, desk: d, roster, auditStrict, priorityFor, now });
  async function tick() {
    const sw = await sweep.reconcile({ tenantId }); let assigned = 0, unassigned = 0, failed = 0;
    for (const rec of await d.list()) {
      if (TERMINAL_STATES.includes(rec.state) || rec.level !== "L2") continue;
      const r = await assigner.assign(rec.id); if (!r.ok) failed++; else if (r.unassigned) unassigned++; else if (r.changed) assigned++;
    }
    return { ok: sw.ok && failed === 0, sla: sw, assigned, unassigned, failed };
  }
  return {
    submit: (x) => intake.submit(x), ingestAlerts: (x) => alerts.open(x), tick, core: { reconcile: async () => { const r = await tick(); return { ok: r.ok, applied: r.sla.applied + r.assigned, requeued: 0, failed: r.sla.failed + r.failed }; } },
    async status(id) { const g = await d.get(id); if (!g.ok) return null; const a = await assigner.get(id); return { state: g.record.state, level: g.record.level, assignee: a ? a.assignee : null, priority: await priorityFor(tenantId, g.record), channel: g.record.channel }; },
    desk: d, intake, assigner, sweep,
  };
}
