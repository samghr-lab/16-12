/* P7 Service Desk: auto-assign. [simulated T0]. `pick` is pure and deterministic; `createAssigner` stores one assignment record per ticket (the native desk record is untouched).
   Rules: only ACTIVE technicians/leads who are not on leave; the skill that matches the ticket category wins over load; then the lowest open load; then the lowest personId (stable).
   A P1 goes to someone with the skill or, failing that, to a lead; nobody eligible -> "unassigned" is a recorded outcome, never a guess. The roster is INJECTED (the real source is the person registry; not wired).
   Assignment never grants any permission: it only says whose queue the ticket is in. Audit is STRICT and written before the assignment. */
import { scopedStore } from "../store/tenant-store.mjs";
import { TERMINAL_STATES } from "./sd-sla.mjs";
const PID = /^[A-Za-z0-9_-]{3,64}$/;
export function pick({ category, priority, roster, load = {} }) {
  const ok = (Array.isArray(roster) ? roster : []).filter((p) => p && PID.test(p.personId || "") && ["technician", "lead"].includes(p.role) && p.active === true && p.onLeave !== true);
  const skilled = ok.filter((p) => Array.isArray(p.skills) && p.skills.includes(category));
  const pool = skilled.length ? skilled : priority === "P1" ? ok.filter((p) => p.role === "lead") : ok.filter((p) => p.role === "technician");
  if (!pool.length) return null;
  return [...pool].sort((a, b) => (load[a.personId] || 0) - (load[b.personId] || 0) || a.personId.localeCompare(b.personId))[0].personId;
}
export function createAssigner({ store, tenantId, desk, roster, auditStrict, priorityFor = async () => "P3", now = () => Date.now() } = {}) {
  for (const [k, v] of Object.entries({ store, desk, roster, auditStrict })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), key = (id) => "assign/" + String(id).padStart(9, "0");
  const strict = async (e) => { try { await auditStrict({ ts: now(), tenantId, ...e }); return true; } catch { return false; } };
  async function loads() { const out = {}; for (const e of await s.list("assign/")) { if (!e.value.assignee) continue; const g = await desk.get(e.value.ticketId); if (g.ok && !TERMINAL_STATES.includes(g.record.state)) out[e.value.assignee] = (out[e.value.assignee] || 0) + 1; } return out; }
  return {
    async assign(ticketId, { reassign = false } = {}) {
      const g = await desk.get(ticketId); if (!g.ok) return { ok: false, error: "not_found" };
      if (TERMINAL_STATES.includes(g.record.state)) return { ok: false, error: "terminal" };
      const e = await s.get(key(ticketId)), list = await roster(tenantId);
      const onTicket = g.record.assigneeId || null, eligible = (who) => list.some((p) => p.personId === who && p.active === true && p.onLeave !== true);
      /* what a person chose on the ticket wins over what was computed earlier: it is recorded, never overwritten */
      if (onTicket && !reassign && eligible(onTicket) && (!e || e.value.assignee !== onTicket)) {
        if (!(await strict({ type: "ticket_assignment_adopted", ticketId, assignee: onTicket, previous: e ? e.value.assignee : null }))) return { ok: false, error: "unavailable" };
        const rec = { ticketId, assignee: onTicket, previous: e ? e.value.assignee : null, at: now(), history: [...(e ? e.value.history || [] : []), { at: now(), assignee: onTicket }].slice(-20) };
        if (!(e ? await s.putIfMatch(key(ticketId), rec, e.etag) : await s.putIfNew(key(ticketId), rec))) return { ok: false, error: "conflict" };
        return { ok: true, assignee: onTicket, changed: false };
      }
      if (e && e.value.assignee && !reassign) { const still = list.some((p) => p.personId === e.value.assignee && p.active === true && p.onLeave !== true); if (still && onTicket === e.value.assignee) return { ok: true, assignee: e.value.assignee, changed: false }; }
      const priority = await priorityFor(tenantId, g.record), load = await loads(); if (e && e.value.assignee) delete load[e.value.assignee];
      const who = pick({ category: g.record.category, priority, roster: list, load });
      if (e && e.value.assignee === who && onTicket === who) return { ok: true, assignee: who, changed: false };
      if (!(await strict({ type: "ticket_assigned", ticketId, assignee: who, previous: e ? e.value.assignee : null, priority }))) return { ok: false, error: "unavailable" };
      const rec = { ticketId, assignee: who, previous: e ? e.value.assignee : null, at: now(), history: [...(e ? e.value.history || [] : []), { at: now(), assignee: who }].slice(-20) };
      if (!(e ? await s.putIfMatch(key(ticketId), rec, e.etag) : await s.putIfNew(key(ticketId), rec))) return { ok: false, error: "conflict" };
      /* the screen reads the ticket: write it there too, unless a person changed it meanwhile */
      const shown = await desk.patch(ticketId, (t) => { if ((t.assigneeId || null) !== onTicket) return "changed_meanwhile"; t.assigneeId = who; });
      if (!shown.ok) return { ok: false, error: "conflict" };
      return { ok: true, assignee: who, changed: true, unassigned: who === null };
    },
    async get(ticketId) { const e = await s.get(key(ticketId)); return e ? e.value : null; },
  };
}
