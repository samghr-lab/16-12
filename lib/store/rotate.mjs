/* M1: store key rotation WITHOUT data loss, across every company.
   Procedure (docs/ops/key-rotation.md): 1) add the new key to VD_STORE_KEYS keeping the old ones, 2) set it as current, 3) restart the server, 4) run this rotation,
   5) only when `remaining` is 0 and `failed` is 0, remove the old key from VD_STORE_KEYS. Until step 5 nothing is unreadable: every record names the key id that sealed it.
   Each record is re-sealed with compare-and-set (a concurrent write wins, the record is retried on the next pass), so the server can keep running during the rotation. */
import { createEncryptedStore } from "./encrypted-store.mjs";

/* views: [{label, raw}] raw = underlying (not encrypted) store of ONE namespace (the global one, and one view per company) */
export async function rotateKeys({ views, keys, current, maxPasses = 5, onProgress = () => {} } = {}) {
  if (!Array.isArray(views) || !views.length) throw new Error("views required");
  if (!keys || !keys[current]) throw new Error("the current key must be in the keyring");
  const total = { changed: 0, failed: 0, contention: 0 }; let remaining = 0, passes = 0, corrupt = 0;
  for (let pass = 1; pass <= maxPasses; pass++) {
    passes = pass; remaining = 0; let again = false;
    for (const v of views) {
      const enc = createEncryptedStore({ store: v.raw, keys, current, onCorrupt: () => { corrupt++; } });
      const r = await enc.rewrapAll(""); total.changed += r.changed; total.failed = pass === 1 ? total.failed + r.failed : Math.max(total.failed, r.failed); total.contention += r.contention; if (r.contention) again = true;
      for (const e of await v.raw.list("")) if (e.value && e.value.kid !== current) remaining++;
      onProgress({ pass, view: v.label, ...r });
    }
    if (!again) break;
  }
  return { ok: remaining === 0 && total.failed === 0, changed: total.changed, failed: total.failed, remaining, passes, contention: total.contention, canRetireOldKeys: remaining === 0 && total.failed === 0 };
}
