/* P7 On-prem AD connector contract (round F). [simulated T0: the connector is a simulation that reads lib/identity/directory-sim.mjs; no real AD was touched].
   Design: the connector runs INSIDE the customer network and only talks OUTBOUND: it POSTs signed read-only snapshots to the platform. The platform has no channel to send it anything.
   Trust: each connector has a registered ECDSA P-256 public key (registration is an owner action outside this module). A batch is accepted only if: known connector, valid signature over the canonical JSON,
   a strictly increasing sequence number (replay refused), issue time within 10 minutes, bounded size, and every user reduced to the whitelisted read-only fields.
   `listUsers()` serves the latest snapshot to the identity sync but refuses a STALE one (older than maxAgeMs) so an offline connector is an error, never "fresh data". Audit is STRICT and first.
   Unverified: real AD behaviour (paging, referrals, replication delay), Kerberos/LDAPS details, a real connector service on a domain-joined host (needs T2). */
import crypto from "node:crypto";
import { scopedStore } from "../store/tenant-store.mjs";
export const MAX_USERS = 20000, SKEW_MS = 600_000, DEFAULT_MAX_AGE_MS = 26 * 3600_000;
const CID = /^[A-Za-z0-9_-]{3,64}$/, UID = /^[A-Za-z0-9_.{}-]{1,80}$/, MAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;
export const canonical = (v) => (Array.isArray(v) ? "[" + v.map(canonical).join(",") + "]" : v && typeof v === "object" ? "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}" : JSON.stringify(v === undefined ? null : v));
const fail = (code) => Object.assign(new Error(code), { code });
export function cleanUser(u) {
  if (!u || !UID.test(u.id || "")) return null; const n = (x) => (Number.isFinite(x) ? Math.trunc(x) : null);
  return { kind: "ad-connector", id: u.id, email: typeof u.email === "string" && MAIL.test(u.email) ? u.email.toLowerCase() : null, synced: u.synced === true, enabled: u.enabled !== false, refreshTokensRevoked: false,
    groups: Array.isArray(u.groups) ? u.groups.slice(0, 200).filter((g) => typeof g === "string" && g.length <= 80) : [], roles: [], roleNames: Array.isArray(u.roleNames) ? u.roleNames.filter((r) => typeof r === "string" && r.length <= 80).slice(0, 20) : [],
    ownedItems: 0, lastSignInAt: n(u.lastSignInAt), signInKnown: u.signInKnown !== false, mfa: u.mfa === true ? true : u.mfa === false ? false : null, manager: null, createdAt: n(u.createdAt), privilegedSince: n(u.privilegedSince) };
}
export function createConnectorGateway({ store, tenantId, trustedKeys, auditStrict, now = () => Date.now(), maxAgeMs = DEFAULT_MAX_AGE_MS } = {}) {
  for (const [k, v] of Object.entries({ store, trustedKeys, auditStrict })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), no = (error) => ({ ok: false, error }), key = (c) => "adsnap/" + c;
  const strict = async (e) => { try { await auditStrict({ ts: now(), tenantId, ...e }); return true; } catch { return false; } };
  return {
    async ingest(batch) {
      if (!batch || !CID.test(batch.connectorId || "") || !Number.isInteger(batch.seq) || batch.seq < 1 || !Number.isFinite(batch.issuedAt) || !Array.isArray(batch.users) || typeof batch.sig !== "string") return no("bad_request");
      if (batch.users.length > MAX_USERS) return no("too_large"); const pem = trustedKeys[batch.connectorId]; if (!pem) return no("unknown_connector");
      const { sig, ...body } = batch; let ok = false; try { ok = crypto.verify("sha256", Buffer.from(canonical(body)), { key: pem, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64")); } catch { ok = false; }
      if (!ok) return no("bad_signature"); if (Math.abs(now() - batch.issuedAt) > SKEW_MS) return no("clock_skew");
      const users = batch.users.map(cleanUser); if (users.some((x) => !x)) return no("bad_user");
      const e = await s.get(key(batch.connectorId)); if (e && batch.seq <= e.value.seq) return no("replay");
      if (!(await strict({ type: "ad_snapshot_received", connectorId: batch.connectorId, seq: batch.seq, users: users.length }))) return no("unavailable");
      const rec = { connectorId: batch.connectorId, seq: batch.seq, at: now(), users };
      return (e ? await s.putIfMatch(key(batch.connectorId), rec, e.etag) : await s.putIfNew(key(batch.connectorId), rec)) ? { ok: true, users: users.length } : no("conflict");
    },
    /* directory interface for id-sync */
    async listUsers(connectorId) {
      const id = connectorId || Object.keys(trustedKeys)[0]; if (!CID.test(id || "")) throw fail("no_connector"); const e = await s.get(key(id)); if (!e) throw fail("no_snapshot");
      if (now() - e.value.at > maxAgeMs) throw fail("stale"); return e.value.users;
    },
    async status(connectorId) { const e = await s.get(key(connectorId)); return e ? { ok: true, seq: e.value.seq, ageMinutes: Math.round((now() - e.value.at) / 60000), users: e.value.users.length, stale: now() - e.value.at > maxAgeMs, simulated: true } : no("no_snapshot"); },
  };
}
/* simulation of the customer-side connector: reads the simulated directory, signs, and returns a batch to POST. It has no listener and receives no commands. */
export function createSimConnector({ directory, privateKeyPem, connectorId, now = () => Date.now() }) {
  let seq = 0;
  return { kind: "simulated", async snapshot() { const users = (await directory.listUsers()).map((u) => ({ id: u.id, email: u.email, synced: u.synced, enabled: u.enabled, groups: [], roleNames: u.roleNames, lastSignInAt: u.lastSignInAt, mfa: u.mfa, createdAt: u.createdAt, privilegedSince: u.privilegedSince }));
    const body = { connectorId, seq: ++seq, issuedAt: now(), users }; return { ...body, sig: crypto.sign("sha256", Buffer.from(canonical(body)), { key: privateKeyPem, dsaEncoding: "ieee-p1363" }).toString("base64") }; } };
}
