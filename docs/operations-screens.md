# Operations screens and the simulated fleet

Evidence level: **simulated**. No Windows machine, no real patch, no real network scan.

Enabled only with `VD_OPS=1`. The app refuses to start with it when `VD_ENV=production`, or when `HOST` is not loopback (`127.0.0.1`, `localhost`, `::1`), even if `VD_ENV` is unset. It is also refused when `VD_ENV` is anything other than empty, `development` or `test` (so never on staging), or when `VD_ORIGIN` is not a loopback address. This cannot detect a proxy or tunnel that nobody declared: never put one in front of a server with `VD_OPS=1`.

```
VD_OPS=1 npm start        # then sign in and open /app/ops
```

| Page | Who | Shows |
|---|---|---|
| `/app/ops` | technician, lead | devices, health, alerts, open tickets, security findings; network discovery (lead) |
| `/app/journey` | technician, lead | the repair journey on a demo device (below) |
| `/app/patch` | technician, lead | compliance, plan, dry run, approval (lead, never the planner), apply, cancel |
| `/app/reports` | lead | tickets and SLA, recurring problems, fleet, assets, patches, security, identity, forecasts |

## Demo fleet
The lead button on `/app/ops` calls `POST /api/ops/sim/seed`. It enrols eight devices `sim-pc-01` to `sim-pc-08` through the device registry and throws their private keys away, so nothing can authenticate as one of them. It then writes synthetic readings, missing patches, network sightings and security events. Alerts and findings open tickets. Running it again refreshes the readings; it adds no devices and does not undo an applied patch. It does put the fixed faults back (disk on `sim-pc-02`, spooler on `sim-pc-03`).

Only devices the server itself marked as simulated count; a device cannot claim it. A data directory seeded before this change has no mark: start the demo with a fresh `VD_DATA_DIR`.

## Repair journey in a demo
1. Break something on `/app/journey` (stopped Print Spooler, or an almost full disk). A critical alert opens a P1 ticket.
2. A technician or the lead asks for the repair.
3. A lead who did not ask approves it. The approval is used once and expires after 30 minutes.
4. A technician or the lead runs it. Only the fake device's readings change; then they are measured again.
5. The spooler repair also needs the employee's observation (recorded by staff here, simulated). The disk repair is decided by the measurement.
6. Close the ticket. Nothing closes a repair that was not verified through this page.

A tick box makes the repair fail, to show that the ticket stays open and a new attempt needs a new approval. The kill switch (by repair `spooler` or `disk_cleanup`, by company, or the whole platform) refuses request, approval and run; an approval given before a stop or a release stays dead. Each step writes an internal note on the ticket. The run is refused if its audit entry cannot be written.

The ordinary desk buttons still let a person resolve or close any ticket by hand, including these. Closing by hand needs a reason and is recorded as manual, not verified; the journey then shows the ticket as finished by hand.

Every approval (journey, patch, remote session, desk `approve`/`decide`) a lab run and a policy change need an MFA step-up younger than 5 minutes. Rejecting does not.

`VD_LAB_REPAIR=1` is refused under the same `HOST`, `VD_ENV` and `VD_ORIGIN` rules as `VD_OPS=1`.

## Patch journey in a demo
The planner cannot approve. Add a technician on the onboarding page, let them plan and dry-run, then approve and apply as the lead.

## Limits
- The demo data stays in the data directory: the devices, their hostnames on the company allowlist, and the tickets. Use a separate `VD_DATA_DIR` for demos and never reuse it for a real installation.
- Patches KB9000001 to KB9000003 do not exist. The executor is a simulator, and its state is lost when the server restarts.
- A reading older than 30 minutes shows as stale; press the button again.
- Alert tickets take their priority from the alert: critical is P1, warning is P3, and a warning that turns critical is raised. Security findings: critical P1, high P2, medium P3.
- No screen yet for remote assistance, intake quarantine, forecasts detail or identity sync.
