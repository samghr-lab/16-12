/* M1.4: store key rotation across all companies, scheduled backup, restore drill into a SEPARATE database. REAL PostgreSQL (tests/helpers/pg-fixture.mjs). [simulated] T0/T1: no provider, no real backups off-host. */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createEncryptedStore } from "../lib/store/encrypted-store.mjs";
import { createPgStore } from "../lib/store/pg-store.mjs";
import { scopedStore } from "../lib/store/tenant-store.mjs";
import { migrate, provision } from "../lib/store/pg-migrate.mjs";
import { rotateKeys } from "../lib/store/rotate.mjs";
import { runBackup, latestBackup, restoreDrill } from "../lib/store/backup-runner.mjs";
import { verifyBackup } from "../lib/store/backup.mjs";
import { pgAvailable, pgRequired, startPg, provisioned, pg, PROOF_KEY, PROOF_ENV } from "./helpers/pg-fixture.mjs";

const HAVE_PG = pgAvailable(), skip = HAVE_PG ? false : "no PostgreSQL server binaries";
if (!HAVE_PG && pgRequired()) test("PG-REQUIRED: server binaries present", () => assert.fail("VELODESK_REQUIRE_PG=1 but no PostgreSQL server binaries found"));
let server, app, bk, base, all;
const K1 = crypto.randomBytes(32), K2 = crypto.randomBytes(32), K3 = crypto.randomBytes(32), SECRET = crypto.randomBytes(32), TENANTS = ["acme-corp", "globex-inc", "initech-ltd"];
const ring1 = { keys: { k1: K1 }, current: "k1" }, ring12 = { keys: { k1: K1, k2: K2 }, current: "k2" }, ring2 = { keys: { k2: K2 }, current: "k2" };
before(async () => {
  if (!HAVE_PG) return; server = await startPg(); await provisioned(server, { migrate, provision });
  app = new pg.Pool(server.conn(server.roles.app)); bk = new pg.Pool(server.conn(server.roles.backup)); base = createPgStore({ pool: app, proofKey: PROOF_KEY }); all = createPgStore({ pool: bk, scope: "all" });
  const enc = createEncryptedStore({ store: base, ...ring1 });
  for (let i = 0; i < 20; i++) await enc.putIfNew("platform/g" + i, { i, secret: "global-" + i });
  for (const t of TENANTS) { const v = scopedStore(enc, t); for (let i = 0; i < 30; i++) await v.putIfNew("tickets/" + i, { t, i, text: "ticket text " + t + i }); }
});
after(async () => { for (const p of [app, bk]) if (p) await p.end(); if (server) await server.stop(); });
const views = async () => [{ label: "global", raw: base }, ...(await all.tenants()).map((t) => ({ label: t, raw: base.forTenant(t) }))];
const kids = async () => { const c = {}; for (const e of await all.list("")) c[e.value.kid] = (c[e.value.kid] || 0) + 1; return c; };

test("ROT-1: the backup role can list the companies (and only an all-scope store may)", { skip }, async () => {
  assert.deepEqual(await all.tenants(), [...TENANTS].sort()); await assert.rejects(() => base.tenants(), /scope_all_required/);
});
test("ROT-2: rotation k1 -> k2 re-seals every record of every company and the global registry; k1 can then be retired and everything still opens", { skip }, async () => {
  assert.deepEqual(await kids(), { k1: 110 });
  const r = await rotateKeys({ views: await views(), ...ring12 }); assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.changed, 110); assert.equal(r.remaining, 0); assert.equal(r.canRetireOldKeys, true);
  assert.deepEqual(await kids(), { k2: 110 });
  const only2 = createEncryptedStore({ store: base, ...ring2 }); assert.deepEqual((await only2.get("platform/g7")).value, { i: 7, secret: "global-7" });
  for (const t of TENANTS) { const rows = await scopedStore(only2, t).list("tickets/"); assert.equal(rows.length, 30); assert.ok(rows.every((e) => e.value.t === t)); }
  const again = await rotateKeys({ views: await views(), ...ring12 }); assert.equal(again.changed, 0); assert.equal(again.ok, true, "idempotent");
});
test("ROT-3: rotating while the server keeps writing loses nothing (CAS retry, no overwritten update)", { skip }, async () => {
  const enc1 = createEncryptedStore({ store: base, ...ring12 }), v = scopedStore(enc1, "acme-corp");
  const kRing = { keys: { k1: K1, k2: K2, k3: K3 }, current: "k3" };
  await Promise.all(Array.from({ length: 20 }, (_, i) => v.putIfNew("live/" + i, { n: 0 })));
  const writer = scopedStore(createEncryptedStore({ store: base, ...kRing }), "acme-corp"); let stop = false, writes = 0;
  const w = (async () => { while (!stop) for (let i = 0; i < 20 && !stop; i++) { const e = await writer.get("live/" + i); if (await writer.putIfMatch("live/" + i, { n: e.value.n + 1 }, e.etag)) writes++; } })();
  const r = await rotateKeys({ views: await views(), ...kRing, maxPasses: 8 }); stop = true; await w;
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.remaining, 0);
  const total = (await writer.list("live/")).reduce((a, e) => a + e.value.n, 0); assert.equal(total, writes, "every successful write is still there exactly once");
  assert.ok(Object.keys(await kids()).every((k) => k === "k3"));
});
test("ROT-4: retiring the old key TOO EARLY is detected: records sealed under a key that is no longer in the ring are reported as failed and canRetireOldKeys is false", { skip }, async () => {
  const gv = base.forTenant("globex-inc"); await gv.putIfNew("t/globex-inc/orphan/1", { v: 1, kid: "kx", s: "a", n: "b", c: "c", t: "d" });
  try {
    const r = await rotateKeys({ views: await views(), keys: { k3: Buffer.alloc(32, 7) }, current: "k3" }); assert.equal(r.ok, false); assert.equal(r.canRetireOldKeys, false); assert.ok(r.failed > 0 && r.remaining > 0);
  } finally { for (const e of await gv.list("t/globex-inc/orphan/")) await gv.deleteIfMatch(e.key, e.etag); }
});
test("ROT-5: argument checks", { skip }, async () => { await assert.rejects(() => rotateKeys({ views: [], ...ring1 }), /views required/); await assert.rejects(() => rotateKeys({ views: [{ label: "x", raw: base }], keys: { k1: K1 }, current: "nope" }), /current key/); });

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "vd-bak-"));
test("BAK-1: backup writes one verified bundle (all companies, still encrypted, no plaintext), private file mode, atomically named", { skip }, async () => {
  const dir = tmp(); try {
    const total = (await all.list("")).length, r = await runBackup({ store: all, secret: SECRET, dir }); assert.equal(r.ok, true); assert.equal(r.count, total);
    const files = fs.readdirSync(dir); assert.equal(files.length, 1); assert.ok(/^vdbackup-\d{8}T\d{6}Z-[0-9a-f]{8}\.json$/.test(files[0])); assert.ok(!files.some((f) => f.endsWith(".tmp")));
    if (process.platform !== "win32") assert.equal(fs.statSync(r.file).mode & 0o777, 0o600);
    const text = fs.readFileSync(r.file, "utf8"); assert.equal(text.includes("ticket text"), false, "no plaintext in the bundle"); assert.equal(text.includes("global-7"), false);
    assert.equal(verifyBackup(JSON.parse(text), SECRET).ok, true); assert.equal(latestBackup(dir).ok, true);
    const t = JSON.parse(text); t.entries[0].value.c = "AAAA"; assert.equal(verifyBackup(t, SECRET).ok, false, "tampered bundle refused"); assert.equal(verifyBackup(JSON.parse(text), crypto.randomBytes(32)).ok, false, "wrong secret refused");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test("BAK-2: the backup job can read everything but is unable to change or delete data (database-enforced)", { skip }, async () => {
  await assert.rejects(() => bk.query("UPDATE vd_kv SET value = '{}'"), (e) => e.code === "42501"); await assert.rejects(() => bk.query("DELETE FROM vd_kv"), (e) => e.code === "42501");
});
test("BAK-3: expired bundles are pruned, fresh ones kept; latestBackup reports the age; an empty/missing directory is reported", { skip }, async () => {
  const dir = tmp(); try {
    assert.equal(latestBackup(dir).reason, "no_backup"); assert.equal(latestBackup(path.join(dir, "nope")).ok, false);
    const t0 = Date.UTC(2026, 11, 1); await runBackup({ store: all, secret: SECRET, dir, now: () => t0, retentionDays: 7 }); await runBackup({ store: all, secret: SECRET, dir, now: () => t0 + 3 * 86400_000, retentionDays: 7 });
    assert.equal(fs.readdirSync(dir).length, 2, "nothing expired yet");
    const r = await runBackup({ store: all, secret: SECRET, dir, now: () => t0 + 8 * 86400_000, retentionDays: 7 }); assert.equal(r.pruned, 1, "the first (expired day 7) is gone, the day-3 one is still valid"); assert.equal(fs.readdirSync(dir).length, 2);
    const l = latestBackup(dir, { now: () => t0 + 8 * 86400_000 + 3600_000 }); assert.equal(Math.round(l.ageMs / 3600_000), 1);
    fs.writeFileSync(path.join(dir, "vdbackup-20260101T000000Z-deadbeef.json"), "{not json"); await runBackup({ store: all, secret: SECRET, dir, now: () => t0 + 8 * 86400_000 }); assert.ok(fs.existsSync(path.join(dir, "vdbackup-20260101T000000Z-deadbeef.json")), "an unreadable file is kept for a human");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test("BAK-4: RESTORE DRILL into a separate empty database: every record identical, company tagging and row level security intact there, refusal on a tampered bundle", { skip }, async () => {
  const dir = tmp(); try {
    const r = await runBackup({ store: all, secret: SECRET, dir });
    await provision((db) => new pg.Pool(server.adminConn(db)), { database: "drilldb", roles: server.roles, passwords: server.passwords });
    const own = new pg.Pool(server.conn(server.roles.owner, "drilldb")); await migrate(own, { roles: server.roles, proofKey: PROOF_KEY }); await own.end();
    const dpool = new pg.Pool(server.conn(server.roles.restore, "drilldb")), target = createPgStore({ pool: dpool, scope: "all" });
    try {
      const d = await restoreDrill({ file: r.file, secret: SECRET, target, source: all }); assert.equal(d.ok, true, JSON.stringify(d)); assert.equal(d.missing, 0); assert.equal(d.different, 0); assert.equal(d.restored, r.count); assert.equal(d.sourceOnly, 0); assert.equal(d.changedSinceBackup, 0);
      const dapp = new pg.Pool(server.conn(server.roles.app, "drilldb")); try {
        const opened = await scopedStore(createEncryptedStore({ store: createPgStore({ pool: dapp, proofKey: PROOF_KEY }), keys: { k1: K1, k2: K2, k3: K3 }, current: "k3" }), "globex-inc").list("tickets/"); assert.equal(opened.length, 30, "restored company data opens with the original keys and is visible to its company only");
        assert.equal((await dapp.query("SELECT count(*)::int n FROM vd_kv")).rows[0].n, 0, "no company proof: nothing"); assert.equal((await createPgStore({ pool: dapp, proofKey: PROOF_KEY }).list("")).length, 20, "proven global view: only the global rows of the restored database");
      } finally { await dapp.end(); }
      const bad = JSON.parse(fs.readFileSync(r.file, "utf8")); bad.entries[3].value.c = "AAAA"; const badFile = path.join(dir, "bad.json"); fs.writeFileSync(badFile, JSON.stringify(bad));
      const dr = await restoreDrill({ file: badFile, secret: SECRET, target, source: all }); assert.equal(dr.ok, false); assert.match(dr.reason, /digest_mismatch|bad_mac/);
    } finally { await dpool.end(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
