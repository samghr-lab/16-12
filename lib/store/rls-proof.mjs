/* W1: the server PROVES which company it declares, so SQL injected into a runtime session cannot declare another one.
   The key never enters a runtime SQL session: the database holds only the HMAC pads (table vd_rls_key, readable by the owner alone) and recomputes the MAC
   inside a SECURITY DEFINER function (migration 002). A proof is bound to (company, backend pid, transaction start), so a leaked one is useless later.
   VD_RLS_KEY=<kid>:<base64 of at least 32 random bytes>. It is NOT a store encryption key and NOT the backup secret. */
import crypto from "node:crypto";

const KID = /^[A-Za-z0-9_-]{1,32}$/;
export function checkProofKey(k) {
  if (!k || !KID.test(String(k.kid)) || !Buffer.isBuffer(k.key) || k.key.length < 32) throw new Error("proof_key_required");
  return k;
}
export function proofKeyFromEnv(env) {
  const m = /^([A-Za-z0-9_-]{1,32}):([A-Za-z0-9+/_-]+={0,2})$/.exec(String(env.VD_RLS_KEY || ""));
  const key = m ? Buffer.from(m[2], "base64") : null;
  if (!key || key.length < 32) throw new Error("refused: VD_RLS_KEY must be <kid>:<base64 of at least 32 random bytes>");
  return { kid: m[1], key };
}
export const makeProof = ({ kid, key }, tenant, pid, xact) => kid + "." + crypto.createHmac("sha256", key).update(tenant + "\n" + pid + "\n" + xact).digest("hex");
/* RFC 2104 pads, so SQL can compute HMAC-SHA256 with the built-in sha256() and no extension */
export function hmacPads({ key }) {
  const k = Buffer.alloc(64); (key.length > 64 ? crypto.createHash("sha256").update(key).digest() : key).copy(k);
  return { ipad: Buffer.from(k.map((b) => b ^ 0x36)), opad: Buffer.from(k.map((b) => b ^ 0x5c)) };
}
