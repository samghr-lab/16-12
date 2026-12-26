# Kill switch

Page `/app/stop`, API `/api/killswitch`, code `lib/platform/kill-switch.mjs`. Evidence: [simulated] (tests/p14-kill-switch.test.mjs and a local Chromium run).

| Scope | Who stops | Who releases |
|---|---|---|
| Whole platform | platform owner | platform owner, with MFA step-up |
| One company | platform owner, or that company's lead | same; a lead cannot lift the owner's stop |
| One repair id | platform owner | platform owner, with MFA step-up |

Enforced on the server where a device order is created and where it is delivered, and on the lab queue. Unreadable state counts as stopped. A stop works even if the audit log is down (the event goes to the best-effort sink); a release does not.

After release, work that was waiting when the switch was pulled never runs. It is not retried: the order ends as `failed_to_start` / `kill_switch` when the device next asks for work, and a ticket waiting on an automatic run is escalated to a technician at that moment. If the device never asks, the ticket is not moved: the app does not run the reconciliation scheduler.

## What it does not cover

- A signed request a device already received. It cannot be recalled; it expires on its own. Its result is still recorded.
- `agent/repair/VeloDesk-Wave.ps1` run by hand by a technician: it does not talk to the server.
- The simulation-only ops executors (`VD_OPS=1`: patch, remote session, directory) and agent update downloads. They must be gated before any of them becomes real.
