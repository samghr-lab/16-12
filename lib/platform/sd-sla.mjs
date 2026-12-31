/* P7 Service Desk (Block 2): SLA clock. Pure functions, no store. [simulated T0]. Targets are DEFAULTS pending the owner's decision; a company may override them.
   The clock runs from creation; a ticket in a terminal state stops it. Result per ticket: ok | at_risk (>= 75% of the target used) | breached. Nothing here changes a ticket. */
export const SLA_DEFAULTS = Object.freeze({
  P1: { responseMin: 15, resolveMin: 240 }, P2: { responseMin: 30, resolveMin: 480 }, P3: { responseMin: 240, resolveMin: 4320 }, P4: { responseMin: 1440, resolveMin: 7200 },
});
export const TERMINAL_STATES = Object.freeze(["RESOLVED_AUTO", "RESOLVED_GUIDED", "RESOLVED_L2", "CLOSED", "CLOSED_TIMEOUT"]);
const RESPONDED = new Set(["DIAGNOSING", "AUTO_REMEDIATING", "VERIFYING", "ESCALATED_L2", "PENDING_APPROVAL", "IN_PROGRESS_L2", ...TERMINAL_STATES]);
const grade = (used, target) => (used >= target ? "breached" : used >= target * 0.75 ? "at_risk" : "ok");
export function slaStatus({ priority, createdAt, state, now, policy = SLA_DEFAULTS }) {
  const p = policy[priority]; if (!p || !Number.isFinite(createdAt) || !Number.isFinite(now) || typeof state !== "string") return { ok: false, reason: "bad_input" };
  const ageMin = Math.max(0, (now - createdAt) / 60_000), terminal = TERMINAL_STATES.includes(state);
  const response = RESPONDED.has(state) ? "met" : grade(ageMin, p.responseMin), resolution = terminal ? "met" : grade(ageMin, p.resolveMin);
  return { ok: true, priority, ageMinutes: Math.round(ageMin), response, resolution, terminal, dueResponseAt: createdAt + p.responseMin * 60_000, dueResolveAt: createdAt + p.resolveMin * 60_000 };
}
/* How a ticket did against its targets, read from its OWN event times (the current state cannot tell WHEN anything happened).
   finishedSla: "met" | "missed" | null. null = cannot tell, or not a finished piece of work (closed on timeout, no recorded times); a caller must never count null as met. */
const firstAt = (events, states) => { const e = (Array.isArray(events) ? events : []).find((x) => x && states.has(x.to)); return e ? Date.parse(e.at) : NaN; };
const DONE = new Set(TERMINAL_STATES);
export function responseMissed({ priority, createdAt, events, policy = SLA_DEFAULTS }) {
  const p = policy[priority], at = firstAt(events, RESPONDED);
  return !!p && Number.isFinite(createdAt) && Number.isFinite(at) && at - createdAt >= p.responseMin * 60_000;
}
export function finishedSla({ priority, createdAt, events, state, policy = SLA_DEFAULTS }) {
  const p = policy[priority], done = firstAt(events, DONE);
  if (!p || !Number.isFinite(createdAt) || !Number.isFinite(done) || state === "CLOSED_TIMEOUT") return null;
  return done - createdAt < p.resolveMin * 60_000 && !responseMissed({ priority, createdAt, events, policy }) ? "met" : "missed";
}
/* what should happen next, as a RECOMMENDATION list: the caller decides and audits. P1/P2 breach -> notify lead; any breach -> escalate to L2 if still L1 */
export function nextActions(st, { level = "L1" } = {}) {
  if (!st || !st.ok || st.terminal) return [];
  const a = [], breached = st.response === "breached" || st.resolution === "breached", risk = st.response === "at_risk" || st.resolution === "at_risk";
   if (breached && level === "L1") a.push("escalate_l2"); if (breached && ["P1", "P2"].includes(st.priority)) a.push("notify_lead"); if (!breached && risk) a.push("warn_assignee");
  return a;
}
