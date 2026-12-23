# Database roles (managed Postgres, EU region)
Four roles, none superuser, none BYPASSRLS (the code that creates them for self-hosted/test: `provision()` in lib/store/pg-migrate.mjs):
| role | used by | rights |
|---|---|---|
| vd_owner | migrations only (`node tools/db-migrate.mjs`), run from CI/operator, never by the server | DDL; sees no row (FORCE RLS) |
| vd_app | the server | SELECT/INSERT/UPDATE/DELETE under row level security (one company per transaction) |
| vd_backup | the scheduled daily backup job | read all, nothing else |
| vd_restore | the operator, only for a restore or a drill, into an EMPTY database | read all, insert; no update/delete |
On a managed provider create the roles in its console (strong random passwords, stored in the provider's secret store), then run the migration with the owner URL. Enable the provider's own encryption at rest, point-in-time recovery, and choose an EU region (decision: Europe only).

Company proof (W1): give `tools/db-migrate.mjs` the server's `VD_RLS_KEY`. The server must not be able to create temporary objects: if `/readyz` stays red after migration on a managed provider, run as the database admin `REVOKE TEMPORARY ON DATABASE <db> FROM PUBLIC;`. Upgrading an existing database: stop the server, migrate (002), start the new server with the key; an old server sees no rows after 002 (fails closed).
