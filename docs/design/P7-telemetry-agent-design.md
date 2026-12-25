# P7: Device Agent telemetry (read-only), design

Status: design + implementation on `p7/resident-agent`. Evidence level of the code today: T0 (Linux, pwsh 7) for the transport; the collector itself reads Windows CIM and is NOT verified until the T1 step below has run on a real `windows-2025` runner.

## What it is
Once per agent cycle the Device Agent reads a few local numbers and sends them to `POST /api/device/telemetry` (same signed, authenticated channel as `claim`). The platform stores them (`lib/platform/mon-telemetry.mjs`), raises threshold alerts and opens at most one ticket per device+metric.

## What it is NOT
- No command, script or text comes from the server for this. The agent runs fixed read-only reads; nothing is executed from the network.
- No new capability on the device: reads only (CIM `Win32_Processor`, `Win32_OperatingSystem`, `Win32_LogicalDisk` for the system drive, `Get-Service` for four fixed names). No listening socket, no new network client (it reuses `Invoke-VdApi`).
- No prediction. Plain numbers and thresholds.

## Facts (all optional; an unreadable value is OMITTED, never guessed)
`cpu_pct`, `mem_pct`, `disk_used_pct` (integers 0-100), `uptime_days` (integer), `services` = list of `{name,state}` for `Spooler`, `Dnscache`, `W32Time`, `WinDefend` with state `running|stopped|disabled`.
Integers only: the shared-core canonical JSON (pinned, untouched) does not serialise fractional numbers. The platform accepts integers (it already accepts decimals).

## Safety rules
1. Failure of telemetry never affects the cycle: any error is swallowed, the cycle goes on to `claim`. A platform that answers 404 (old server) is harmless.
2. Body is a few hundred bytes; sent at most once per cycle; the server rate-limit (60/min per device) still applies.
3. Identity comes from the device authentication (tenant and device id), never from the body.
4. The platform sanitises again (types, ranges, service names) and keeps bounded history (288 samples).
5. `source` is set by the SERVER to `agent` for this route; the device cannot claim `synthetic` and a synthetic generator cannot claim `agent` through this route.

## Files
- `agent/device/VeloDesk-DeviceAgent.ps1`: `Get-VdTelemetry`, `Send-VdTelemetry`, one call in `Invoke-VdCycle`. Outside the SHARED-CORE markers; the pinned endpoint agent is not touched (S5-DM4 hash unchanged).
- `lib/platform/device-http.mjs`: route `/api/device/telemetry` (only when a `telemetry` service is injected; otherwise 404 as today).
- Tests: `tests/p7-device-telemetry.test.mjs` (route + real agent transport) and a T1 step on Windows.

## Realism
| Claim | Evidence needed | Status |
|---|---|---|
| Route accepts only authenticated devices, sanitises, labels source | T0 test | in this change |
| Agent sends a correctly signed body the platform verifies | T0 test (pwsh 7 on Linux, synthetic facts) | in this change |
| Collector returns sane numbers on Windows PS 5.1 | T1: run on `windows-2025`, assert ranges | CI step added, result recorded after it runs |
| Numbers match reality on a Windows 11 PC, under load, with a stopped service | T2 | not available |
| Value on a domain-joined, GPO-restricted machine | T2 | not available |
