/* Who may set a company's contract hours: the PLATFORM OWNER, or a person of the owner's own company (active staff) the owner has delegated. A client company's lead never can: it would be editing its own bill.
   Delegations live in the owner company's store. Every grant and revoke is audited first (fail closed). Delegation is checked again at the moment of use. */
import { scopedStore } from "../store/tenant-store.mjs";
import { casPut } from "./mon-watch.mjs";
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, STAFF = new Set(["technician", "lead"]);
export function createContractAuthority({ store, ownerTenantId, ownerPersonIds, people, auditStrict, now = () => Date.now() } = {}) {
  for (const [k, v] of Object.entries({ store, ownerTenantId, ownerPersonIds, people, auditStrict })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, ownerTenantId), no = (error) => ({ ok: false, error }), key = (p) => "psa/delegate/" + p;
  const isOwner = (personId) => [...ownerPersonIds].includes(personId);
  const staff = async (personId) => (await people()).some((p) => p.personId === personId && p.tenantId === ownerTenantId && p.status === "active" && STAFF.has(p.role));
  const audit = async (e) => { try { await auditStrict({ ts: now(), tenantId: ownerTenantId, ...e }); return true; } catch { return false; } };
  async function change(by, personId, active) {
    if (!by || !isOwner(by.personId)) return no("forbidden");
    if (typeof personId !== "string" || !ID.test(personId) || (active && (isOwner(personId) || !(await staff(personId))))) return no("bad_request");
    if (!(await audit({ type: active ? "psa_delegate_granted" : "psa_delegate_revoked", by: by.personId, personId }))) return no("unavailable");
    return (await casPut(s, key(personId), () => ({ personId, active, by: by.personId, at: now() }))) ? { ok: true } : no("unavailable");
  }
  return {
    async may(a) {
      if (!a || !a.personId) return null;
      if (isOwner(a.personId)) return "owner";
      if (a.tenantId !== ownerTenantId || !ID.test(a.personId)) return null;
      return (await s.get(key(a.personId)))?.value.active === true && (await staff(a.personId)) ? "delegate" : null;
    },
    grant: ({ by, personId } = {}) => change(by, personId, true),
    revoke: ({ by, personId } = {}) => change(by, personId, false),
    /* values come from a request: only strings are kept; one entry per person per minute, so refusals cannot flood the audit chain */
    async denied(a, targetTenantId) {
      const text = (x) => (typeof x === "string" ? x.slice(0, 64) : ""), who = ID.test(text(a?.personId)) ? a.personId : "unknown", k = "psa/denied/" + who;
      const e = await s.get(k); if (e && now() - e.value.at < 60_000) return;
      if (!(e ? await s.putIfMatch(k, { at: now() }, e.etag) : await s.putIfNew(k, { at: now() }))) return;
      await audit({ type: "psa_contract_denied", by: who, fromTenantId: text(a?.tenantId), targetTenantId: text(targetTenantId) });
    },
  };
}
