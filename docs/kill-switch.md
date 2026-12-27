# Kill switch

Page `/app/stop`, API `/api/killswitch`, code `lib/platform/kill-switch.mjs`. Evidence: [simulated] (tests/p14-kill-switch.test.mjs and a local Chromium run).

| Scope | Who stops | Who releases |
|---|---|---|
| Whole platform | platform owner | platform owner, with MFA step-up |
| One company | platform owner, or that company's lead | same, with MFA step-up; a lead cannot lift the owner's stop. An owner release clears the company stop, including an earlier one by its lead |
| One repair id | platform owner | platform owner, with MFA step-up |

Enforced on the server when an execution is asked for, when the order or job is created, and again as the last step before it is handed out (device orders and the lab queue). All switches live in one store record, and the last step commits the hand-out with a compare-and-swap on that record. The store therefore puts every stop and every hand-out in one order: a hand-out committed after a stop is refused. A hand-out committed just before a stop can still be on its way to the device when the stop returns (see below). If the last step cannot commit (unreadable store, or 50 lost races), nothing is handed out and the work waits. An unreadable or malformed state counts as stopped; a malformed state has to be repaired in the store. A stop works even if the audit log is down (the event goes to the best-effort sink); a release is refused without a written intent. The audit records a stop or release only after the state changed.

Anything asked for at or before the last stop **or release** of an applicable switch never runs, so work that was waiting, or was created while stopped, does not come back. It is not retried: the order ends as `failed_to_start` / `kill_switch` when the device next asks for work, and a ticket waiting on an automatic run is escalated to a technician at that moment. An order delivered once, with no result when its delivery window ends, is not issued again: it stays `claimed` (a late result can still arrive), its device and repair stay locked until it expires, and the ticket is escalated when the device next asks. A delivery stopped at the last step is audited as `order_delivery_withheld`. If the device never asks, the ticket is not moved: the app does not run the reconciliation scheduler.

Only the platform owner sees who stopped something and why; company staff see the state, and their own company's reason unless the owner wrote it.

## What it does not cover

- A signed request already committed for delivery: received by a device, or on its way to it. It cannot be recalled; it expires on its own. Its result is still recorded.
- `agent/repair/VeloDesk-Wave.ps1` run by hand by a technician: it does not talk to the server.
- The simulation-only ops executors (`VD_OPS=1`: patch, remote session, directory) and agent update downloads. They must be gated before any of them becomes real.
- Scripts and fix agents run by hand on a machine: `agent/repair/VeloDesk-Repair.ps1`, the agents and manual commands under `public/fix`.
- The enterprise agent's offline APIPA self-heal (`apipaSelfHeal: true`, off by default): it runs when the platform is unreachable, so the platform cannot stop it.
