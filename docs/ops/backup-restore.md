# Backup and restore drill (VeloHood)
Evidence: lib/store/backup-runner.mjs, tools/backup-run.mjs, tests BAK-1..4 (real PostgreSQL, simulated environment). A real restore drill on the provider's database is an OWNER ACTION and must be done before any customer data is stored.
- Daily: `deploy/systemd/velohood-backup.timer` → `tools/backup-run.mjs` with the **backup role** (read-only, all companies). Bundle = all records still sealed (AES-256-GCM), HMAC-authenticated with `VD_BACKUP_SECRET` (not a store key), expires after `VD_BACKUP_RETENTION_DAYS` (7–90, default 35), file mode 0600, verified after writing, expired bundles pruned.
- **Copy bundles off the host** (owner decision: where; EU only). Not done by the tool.
- Drill (at least monthly, and after every schema change): create an EMPTY database **owned by the owner role** (`CREATE DATABASE velohood_drill OWNER vd_owner;`), run `tools/db-migrate.mjs` on it with `VD_PG_ROLES=vd_owner,vd_app,vd_backup,vd_restore` (the 4th value grants the restore role read + insert on THIS empty database only; never add it when migrating production; `VD_RLS_KEY` is required by `db-migrate`, a throw-away value is enough for a drill, a REAL restore uses the server's), then `node tools/backup-run.mjs --drill` with `VD_PG_DRILL_URL` using the **restore role** (read + insert, held by the operator only; never given to the daily job). The drill refuses a non-empty target. Exit 0 = every record restored identical. Record date and result in the ISMS evidence (A.8.13).
- If the drill database cannot be owned by `vd_owner` (created by a provider console or another admin), `db-migrate` fails with `permission denied for schema public`. As the database admin, connected to the drill database, run this BEFORE `db-migrate`:
  ```sql
  GRANT CONNECT ON DATABASE velohood_drill TO vd_owner;
  GRANT USAGE, CREATE ON SCHEMA public TO vd_owner;
  ```
  The same applies to the new database of a real restore.
- Real restore after a disaster: same steps into the new database, then point the server at it. Records deleted on purpose after the backup are suppressed through the deletion ledger (`restoreBackup(..., {ledger})`) — pass the ledger.
- Env templates: `deploy/backup.env.example`, `deploy/health.env.example`. The export reads the whole table in one statement under the 15 s statement timeout: not measured on large data.
- Not covered: point-in-time recovery (use the provider's), encrypting the bundle file as a whole (key NAMES are plaintext metadata), backup of the Windows endpoint agents.
