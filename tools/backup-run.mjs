/* Scheduled backup (systemd timer / cron, see deploy/systemd). Uses the BACKUP role, never the server's.
   Env: VD_PG_BACKUP_URL, VD_BACKUP_SECRET (base64, >=32 bytes, NOT a store key), VD_BACKUP_DIR, VD_BACKUP_RETENTION_DAYS (7..90, default 35), VD_PG_CA
   --drill: restore the newest bundle into the EMPTY database VD_PG_DRILL_URL (a different database, the RESTORE role: read + insert) and compare. The daily backup job itself holds the READ-ONLY backup role. Exit 0 only on success. */
import pg from "pg";
import { pgConfigFromEnv } from "../lib/store/pg-config.mjs";
import { createPgStore } from "../lib/store/pg-store.mjs";
import { runBackup, latestBackup, restoreDrill } from "../lib/store/backup-runner.mjs";
const secret = Buffer.from(process.env.VD_BACKUP_SECRET || "", "base64"), dir = process.env.VD_BACKUP_DIR;
if (secret.length < 32 || !dir) { console.error("refused: VD_BACKUP_SECRET (>=32 bytes, base64) and VD_BACKUP_DIR are required"); process.exit(2); }
const mk = (url) => new pg.Pool(pgConfigFromEnv({ ...process.env, VD_PG_URL: url }, { allowAdminNames: true }));
const pools = [];
try {
  const src = mk(process.env.VD_PG_BACKUP_URL || ""); pools.push(src); const source = createPgStore({ pool: src, scope: "all" });
  if (process.argv.includes("--drill")) {
    const l = latestBackup(dir); if (!l.ok) throw new Error("no_backup_to_drill");
    const dst = mk(process.env.VD_PG_DRILL_URL || ""); pools.push(dst); const target = createPgStore({ pool: dst, scope: "all" });
    if ((await target.list("")).length) throw new Error("drill_target_not_empty");
    const r = await restoreDrill({ file: l.file, secret, target, source }); console.log(JSON.stringify(r)); process.exitCode = r.ok ? 0 : 1;
  } else {
    const days = process.env.VD_BACKUP_RETENTION_DAYS ? Number(process.env.VD_BACKUP_RETENTION_DAYS) : undefined;
    const r = await runBackup({ store: source, secret, dir, retentionDays: days }); console.log(JSON.stringify({ ok: r.ok, count: r.count, file: r.file, pruned: r.pruned })); 
  }
} catch (e) { console.error("failed: " + e.message); process.exitCode = 1; } finally { for (const p of pools) await p.end().catch(() => {}); }
