/* The four checks the printer tree requires before a local Spooler restart (decision-tree-printer-v1.md, PR-L3). Cleared only by four explicit `true` values:
   a missing, unreadable or false answer refuses. Today only the simulated journey can answer them; nothing reads them from a real computer yet. No imports. */
export const SPOOLER_CHECKS = Object.freeze(["no_job_in_progress", "no_continuous_sender", "no_repeated_crash", "allowed_by_policy"]);
export const spoolerCleared = (c) => !!c && typeof c === "object" && SPOOLER_CHECKS.every((k) => Object.prototype.hasOwnProperty.call(c, k) && c[k] === true);
