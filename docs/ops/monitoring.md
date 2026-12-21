# Platform monitoring and alerts (VeloHood)
Evidence: lib/platform/health-monitor.mjs, tools/health-check.mjs, tests H-1..7, N-1..3, R-1 (simulated; no real alert recipient was reached).
- `GET /healthz` = process up. `GET /readyz` = database reachable AND row level security enforced (200 / 503, no detail, cached 5 s). Point an external uptime probe at `/readyz` (owner action: choose the probe service; it also monitors the monitor).
- `deploy/systemd/velohood-health.timer` runs `tools/health-check.mjs` every 5 min: database, disk, TLS expiry (warn <21 d, crit <7 d), backup age (warn >26 h, crit >50 h), key ring.
- Alerts: set `VD_ALERT_WEBHOOK` to an **https** URL (Teams, Slack, ntfy or an email gateway). Sent on every level change, repeated every 6 h while bad, one recovery message. The alert body carries no secret. If the webhook cannot be reached the tool exits 1 and logs it.
- Owner decision pending: which channel receives the alerts (until set, nobody is told).
