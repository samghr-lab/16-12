# Database roles (managed Postgres, EU region)
Three roles, none superuser, none BYPASSRLS (the code that creates them for self-hosted/test: `provision()` in lib/store/pg-migrate.mjs):
| role | used by | rights |
|---|---|---|
| vd_owner | migrations only (`node tools/db-migrate.mjs`), run from CI/operator, never by the server | DDL; sees no row (FORCE RLS) |
| vd_app | the server | SELECT/INSERT/UPDATE/DELETE under row level security (one company per transaction) |
| vd_backup | the backup/restore job only | read all, insert; no update/delete |
On a managed provider create the roles in its console (strong random passwords, stored in the provider's secret store), then run the migration with the owner URL. Enable the provider's own encryption at rest, point-in-time recovery, and choose an EU region (decision: Europe only).
