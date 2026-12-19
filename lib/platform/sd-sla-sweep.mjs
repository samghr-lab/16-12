/* P7: the SLA sweep. Shaped as `core` for createReconcileScheduler ({ reconcile({tenantId}) -> {ok, applied, requeued, failed} ), so the existing scheduler gives it leases, back-off,
   per-company isolation and strict run audit. [simulated T0]. Per ticket: compute SLA -> recommended actions -> for each action STRICT audit FIRST, then act; audit down = no action (fail closed).
   escalate_l2 goes through desk.escalateForSla (the state machine decides if it is allowed). notify_* are recorded ONCE per ticket+action in an outbox (a real channel is not built; `notify` is injectable). */
import { scopedStore } from "../store/tenant-store.mjs";
import { slaStatus, nextActions, SLA_DEFAULTS } from "./sd-sla.mjs";
export function createSlaSweep({ store, deskFor, priorityFor = async () => "P3", auditStrict, notify = null, now = () => Date.now(), policy = SLA_DEFAULTS } = {}) {
  for (const [k, v] of Object.entries({ store, deskFor, auditStrict })) if (!v) throw new Error(k + " required");
  const strict = async (e) => { try { await auditStrict({ ts: now(), ...e }); return true; } catch { return false; } };
  return {
    async reconcile({ tenantId }) {
      let s, desk; try { s = scopedStore(store, tenantId); desk = deskFor(tenantId); } catch { return { ok: false, error: "bad_tenant" }; }
      if (!desk) return { ok: false, error: "no_desk" };
      let applied = 0, failed = 0;
      for (const rec of await desk.list()) {
        let st; try { st = slaStatus({ priority: await priorityFor(tenantId, rec), createdAt: Date.parse(rec.createdAt), state: rec.state, now: now(), policy }); } catch { failed++; continue; }
        for (const action of nextActions(st, { level: rec.level })) {
          const base = { tenantId, ticketId: rec.id, action, priority: st.priority };
          if (action === "escalate_l2") {
            if (!(await strict({ type: "sla_action", ...base }))) { failed++; continue; }
            const r = await desk.escalateForSla(rec.id); if (r.ok) applied++; else failed++;
            continue;
          }
          const nk = "sla/notice/" + String(rec.id).padStart(9, "0") + "/" + action; if (await s.get(nk)) continue; // once per ticket+action; undelivered ones are retried below
          if (!(await strict({ type: "sla_action", ...base }))) { failed++; continue; }
          if (!(await s.putIfNew(nk, { at: now(), action, priority: st.priority, ticketId: rec.id, delivered: false }))) continue;
          applied++;
        }
      }
      if (notify) for (const e of await s.list("sla/notice/")) { // delivery pass: independent of whether the ticket still recommends the action
        if (e.value.delivered) continue;
        try { await notify({ tenantId, ticketId: e.value.ticketId, action: e.value.action, priority: e.value.priority }); const c = await s.get(e.key); if (c) await s.putIfMatch(e.key, { ...c.value, delivered: true }, c.etag); } catch { failed++; }
      }
      return { ok: failed === 0, applied, requeued: 0, failed };
    },
    async outbox(tenantId) { return (await scopedStore(store, tenantId).list("sla/notice/")).map((e) => ({ key: e.key, ...e.value })); },
  };
}
