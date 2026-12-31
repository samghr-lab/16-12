/* M1: scheduled backup + restore drill on top of lib/store/backup.mjs (which already authenticates, expires and de-duplicates bundles).
   runBackup:  read EVERYTHING with the backup role (all companies, still encrypted), write one bundle file atomically (temp + rename, mode 0600), re-read and VERIFY it, delete bundles past their expiry.
   restoreDrill: restore a bundle into a SEPARATE empty database and prove every record arrived identical. This is the only proof that a backup is usable. A restore into the production database is never done here.
   NOT done here: copying bundles off the host (owner decision: where), encrypting the bundle file itself (records inside are already AES-GCM sealed; key NAMES are plaintext). */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { exportBackup, verifyBackup, restoreBackup } from "./backup.mjs";

const NAME_RE = /^vdbackup-(\d{8}T\d{6}Z)-[0-9a-f]{8}\.json$/;
const stamp = (t) => new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

export async function runBackup({ store, secret, dir, now = () => Date.now(), retentionDays, ledger = [] } = {}) {
  if (!dir) throw new Error("dir required"); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const bundle = await exportBackup({ store, secret, now, ...(retentionDays ? { retentionDays } : {}), ledger });
  const name = `vdbackup-${stamp(now())}-${crypto.randomBytes(4).toString("hex")}.json`, file = path.join(dir, name), tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(bundle), { mode: 0o600 }); fs.renameSync(tmp, file);
  const back = JSON.parse(fs.readFileSync(file, "utf8")), v = verifyBackup(back, secret, { now });
  if (!v.ok) { try { fs.unlinkSync(file); } catch { /* ignore */ } throw new Error("backup_verify_failed:" + v.reason); }
  let pruned = 0;
  for (const f of fs.readdirSync(dir)) { if (!NAME_RE.test(f) || f === name) continue; try { const b = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); if (Number.isFinite(b.expiresAt) && b.expiresAt <= now()) { fs.unlinkSync(path.join(dir, f)); pruned++; } } catch { /* unreadable file: keep it, an operator looks at it */ } }
  return { ok: true, file, count: bundle.count, createdAt: bundle.createdAt, expiresAt: bundle.expiresAt, pruned };
}

/* newest STRUCTURALLY valid bundle in dir (has entries, mac and digest, not dated in the future). Authenticity (the MAC) is only checked by whoever holds VD_BACKUP_SECRET: runBackup after writing, and the restore drill. This is a freshness signal, not proof */
/* newest valid bundle in dir -> {ok, ageMs, file} (used by the health monitor: a backup that stopped is an alert) */
export function latestBackup(dir, { now = () => Date.now() } = {}) {
  let best = null; try { for (const f of fs.readdirSync(dir)) { if (!NAME_RE.test(f)) continue; try { const b = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); if (Number.isFinite(b.createdAt) && b.createdAt <= now() + 300_000 && Array.isArray(b.entries) && typeof b.mac === "string" && typeof b.digest === "string" && (!best || b.createdAt > best.createdAt)) best = { createdAt: b.createdAt, file: path.join(dir, f) }; } catch { /* skip */ } } } catch { return { ok: false, reason: "dir_unreadable" }; }
  return best ? { ok: true, ageMs: now() - best.createdAt, file: best.file } : { ok: false, reason: "no_backup" };
}

/* source: store (scope all) to compare with; target: EMPTY store in a different database */
export async function restoreDrill({ file, secret, target, source, now = () => Date.now() } = {}) {
  const bundle = JSON.parse(fs.readFileSync(file, "utf8")), r = await restoreBackup(bundle, { store: target, secret, now });
  if (!r.ok) return { ok: false, reason: r.reason, restore: r };
  const got = new Map((await target.list("")).map((e) => [e.key, JSON.stringify(e.value)])); let missing = 0, different = 0;
  for (const e of bundle.entries) { const g = got.get(e.key); if (g === undefined) missing++; else if (g !== JSON.stringify(e.value) && canon(JSON.parse(g)) !== canon(e.value)) different++; }
  let sourceOnly = 0, changedSinceBackup = 0;
  if (source) for (const e of await source.list("")) { const g = got.get(e.key); if (g === undefined) sourceOnly++; else if (canon(JSON.parse(g)) !== canon(e.value)) changedSinceBackup++; }
  return { ok: missing === 0 && different === 0, restored: r.written, missing, different, entriesInBundle: bundle.entries.length, sourceOnly, changedSinceBackup };
}
const canon = (v) => JSON.stringify(sortKeys(v));
const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
