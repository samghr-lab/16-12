# Store key rotation (VeloHood) — no data loss
Evidence: lib/store/rotate.mjs, tests/m1-rotation-backup.test.mjs ROT-1..5 on a real PostgreSQL (simulated environment; not run on a provider's database).
1. **Before**: take a backup (`node tools/backup-run.mjs`) and keep the previous `VD_STORE_KEYS` value offline.
2. Generate a new key: `node tools/bootstrap.mjs --new-keys` (use only the `k…:` part). Add it to `VD_STORE_KEYS` **next to the old keys** (`k1:…,k2:…`) and set `VD_STORE_KEY_CURRENT=k2`.
3. Restart the server. New writes use k2; old records still open (each record names its key id).
4. Run `node tools/rotate-keys.mjs` (needs `VD_PG_URL` = runtime role, `VD_PG_BACKUP_URL` = backup role only to list companies). Safe while the server runs: every record is re-sealed with compare-and-set; a record changed meanwhile is retried (up to 5 passes).
5. Exit code 0 and `"remaining":0,"failed":0` → `canRetireOldKeys` is true. Only then remove k1 from `VD_STORE_KEYS` and restart. If `failed` > 0, **do not** remove the old key (a record is sealed with a key not in the ring, or is corrupt — investigate; the tool lists nothing secret).
6. Keep the retired key offline until the oldest backup that uses it has expired (backups hold records as sealed at backup time).
Limits: rotation re-seals records; it does not re-encrypt backups already written. Rotation of the owner signing key, session secret and backup secret are separate procedures (not covered here).

## Company-proof key (`VD_RLS_KEY`, row level security)
Not a data key: nothing is encrypted with it. 1. New value with a NEW id (`r2:<base64>`). 2. `VD_RLS_KEY=r2:… node tools/db-migrate.mjs` (owner role): installs r2 next to r1. 3. Restart the server (and the health job) with r2. 4. `node tools/db-migrate.mjs --retire-rls-kid=r1` with `VD_RLS_KEY=r2:…`. If it may have leaked, do all steps at once. Restores need no old value: the key table is not part of backups.
