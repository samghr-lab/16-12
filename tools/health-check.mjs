/* Platform health check + alert (run by a timer every few minutes; see docs/ops/monitoring.md). Exit 0 = all ok, 1 = warn/crit or the alert could not be delivered.
   Env: VD_PG_URL (runtime role), VD_STORE_KEYS/VD_STORE_KEY_CURRENT, VD_BACKUP_DIR, VD_TLS_CERT, VD_HEALTH_DISK_PATHS (comma list), VD_ALERT_NTFY (https://<ntfy server>/<secret topic>, preferred) or VD_ALERT_WEBHOOK (https), VD_HEALTH_STATE (json file, default ./.health-state.json) */
import fs from "node:fs";
import { createPgPool } from "../lib/store/pg-config.mjs";
import { createPgStore } from "../lib/store/pg-store.mjs";
import { proofKeyFromEnv } from "../lib/store/rls-proof.mjs";
import { keyringFromEnv } from "../lib/store/encrypted-store.mjs";
import { createHealthMonitor, notify, webhookSink, ntfySink } from "../lib/platform/health-monitor.mjs";
const pool = createPgPool(process.env); let code = 0;
try {
  let ring = null; if (process.env.VD_STORE_KEYS) { try { ring = keyringFromEnv(process.env); } catch { ring = { keys: {}, current: "" }; } }   // the monitor does not need the master keys; only checked if the operator chose to give them
  const mon = createHealthMonitor({ store: createPgStore({ pool, proofKey: proofKeyFromEnv(process.env) }), diskPaths: (process.env.VD_HEALTH_DISK_PATHS || "").split(",").filter(Boolean), tlsCertFile: process.env.VD_TLS_CERT || null, backupDir: process.env.VD_BACKUP_DIR || null, keyring: ring });
  const report = await mon.run(); console.log(JSON.stringify(report));
  const statePath = process.env.VD_HEALTH_STATE || "./.health-state.json"; let state = {}; try { state = JSON.parse(fs.readFileSync(statePath, "utf8")); } catch { /* first run */ }
  if (process.env.VD_ALERT_NTFY || process.env.VD_ALERT_WEBHOOK) { const n = await notify({ report, state, sink: process.env.VD_ALERT_NTFY ? ntfySink(process.env.VD_ALERT_NTFY) : webhookSink(process.env.VD_ALERT_WEBHOOK), host: process.env.HOSTNAME || "velohood" }); fs.writeFileSync(statePath, JSON.stringify(n.state), { mode: 0o600 }); if (n.failed.length) { console.error("alert delivery failed: " + JSON.stringify(n.failed)); code = 1; } }
  else if (report.level !== "ok") { console.error("no VD_ALERT_NTFY / VD_ALERT_WEBHOOK set: nobody is told"); }
  if (report.level !== "ok") code = 1;
} catch (e) { console.error("failed: " + e.message); code = 1; } finally { await pool.end(); }
process.exit(code);
