# Operations screens and the simulated fleet

Evidence level: **simulated**. No Windows machine, no real patch, no real network scan.

Enabled only with `VD_OPS=1`. The app refuses to start with it when `VD_ENV=production`.

```
VD_OPS=1 npm start        # then sign in and open /app/ops
```

| Page | Who | Shows |
|---|---|---|
| `/app/ops` | technician, lead | devices, health, alerts, open tickets, security findings; network discovery (lead) |
| `/app/patch` | technician, lead | compliance, plan, dry run, approval (lead, never the planner), apply, cancel |
| `/app/reports` | lead | tickets and SLA, recurring problems, fleet, assets, patches, security, identity, forecasts |

## Demo fleet
The lead button on `/app/ops` calls `POST /api/ops/sim/seed`. It enrols eight devices `sim-pc-01` to `sim-pc-08` through the device registry and throws their private keys away, so nothing can authenticate as one of them. It then writes synthetic readings, missing patches, network sightings and security events. Alerts and findings open tickets. Running it again refreshes the readings; it adds no devices and does not undo an applied patch.

## Patch journey in a demo
The planner cannot approve. Add a technician on the onboarding page, let them plan and dry-run, then approve and apply as the lead.

## Limits
- The demo data stays in the data directory: the devices, their hostnames on the company allowlist, and the tickets. Use a separate `VD_DATA_DIR` for demos and never reuse it for a real installation.
- Patches KB9000001 to KB9000003 do not exist. The executor is a simulator, and its state is lost when the server restarts.
- A reading older than 30 minutes shows as stale; press the button again.
- The desk shows alert tickets at the default priority, not the alert's own priority.
- No screen yet for remote assistance, intake quarantine, forecasts detail or identity sync.
