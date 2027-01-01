/* [SIMULATED] Minimal PSA on top of the ticket system: a company's contract hours, time entries on its tickets and a monthly statement.
   It is NOT billing: no prices, no invoice, no payment. A missing contract is "unknown" (null), never zero or unlimited. Entries are voided, never deleted. Months and dates are UTC.
   No free text is stored (nothing personal to redact): who, which ticket, how many minutes, what kind, billable or not. */
import crypto from "node:crypto";
import { scopedStore } from "../store/tenant-store.mjs";
import { casPut } from "./mon-watch.mjs";
/* what KIND OF WORK was logged. "ticket_work" is work on the ticket at the service desk; no kind here opens or implies any connection to a device */
export const TIME_KINDS = Object.freeze(["onsite", "phone", "ticket_work", "admin"]);
const STAFF = new Set(["lead", "technician"]), REQUEST = /^[A-Za-z0-9_-]{8,64}$/, MONTH = /^\d{4}-(0[1-9]|1[0-2])$/, DATE = /^\d{4}-\d{2}-\d{2}$/, BACKDATE_MS = 60 * 86_400_000;
export function createPsa({ store, tenantId, desk, auditStrict, now = () => Date.now() } = {}) {
  for (const [k, v] of Object.entries({ store, desk, auditStrict })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), no = (error) => ({ ok: false, error });
  const strict = async (e) => { try { await auditStrict({ ts: now(), tenantId, ...e }); return true; } catch { return false; } };
  const today = () => new Date(now()).toISOString().slice(0, 10);
  const dateOk = (d) => DATE.test(d) && !Number.isNaN(Date.parse(d)) && new Date(Date.parse(d)).toISOString().slice(0, 10) === d && d <= today() && Date.parse(today()) - Date.parse(d) <= BACKDATE_MS;
  const all = async () => (await s.list("psa/time/")).map((e) => e.value).sort((a, b) => a.at - b.at);
  return {
    async setContract({ actor, includedMinutes } = {}) {
      if (!actor || actor.role !== "contract_authority") return no("forbidden"); // given only by psa-authority.mjs: owner or delegate
      if (!Number.isInteger(includedMinutes) || includedMinutes < 0 || includedMinutes > 100000) return no("bad_request");
      const from = today().slice(0, 7), previousMinutes = ((await s.get("psa/contract"))?.value.history || []).filter((h) => h.from <= from).sort((a, b) => a.from.localeCompare(b.from)).at(-1)?.includedMinutes ?? null;
      if (!(await strict({ type: "psa_contract_set", by: actor.personId, via: actor.via, previousMinutes, includedMinutes }))) return no("unavailable");
      return (await casPut(s, "psa/contract", (p) => ({ history: [...(p?.history || []).filter((h) => h.from !== from), { from, includedMinutes }] }))) ? { ok: true, from, includedMinutes } : no("unavailable");
    },
    async logTime({ actor, ticketId, minutes, kind, billable, date, requestId } = {}) {
      if (!actor || !STAFF.has(actor.role)) return no("forbidden");
      const workDate = date ?? today();
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 480 || !TIME_KINDS.includes(kind) || typeof billable !== "boolean" || !dateOk(workDate) || (requestId !== undefined && !REQUEST.test(requestId))) return no("bad_request");
      if (!(await desk.get(ticketId)).ok) return no("not_found");
      const entryId = requestId ?? crypto.randomBytes(12).toString("hex"), key = "psa/time/" + entryId;
      const entry = { entryId, ticketId, personId: actor.personId, minutes, kind, billable, workDate, at: now(), voided: false };
      const same = (x) => ["ticketId", "personId", "minutes", "kind", "billable"].every((f) => x[f] === entry[f]) && (date === undefined || x.workDate === workDate);
      let e = await s.get(key);
      if (!e) { if (!(await strict({ type: "psa_time_logged", by: actor.personId, ticketId, entryId, minutes, billable }))) return no("unavailable"); if (await s.putIfNew(key, entry)) return { ok: true, entryId }; e = await s.get(key); }
      return e && !e.value.voided && same(e.value) ? { ok: true, entryId, duplicate: true } : no("conflict");
    },
    async voidEntry({ actor, entryId } = {}) {
      if (!actor || !STAFF.has(actor.role)) return no("forbidden");
      const key = "psa/time/" + entryId, e = REQUEST.test(entryId || "") ? await s.get(key) : null; if (!e) return no("not_found");
      if (actor.role !== "lead" && e.value.personId !== actor.personId) return no("forbidden");
      if (e.value.voided) return no("bad_state");
      if (!(await strict({ type: "psa_time_voided", by: actor.personId, entryId, ticketId: e.value.ticketId }))) return no("unavailable");
      return (await s.putIfMatch(key, { ...e.value, voided: true, voidedBy: actor.personId, voidedAt: now() }, e.etag)) ? { ok: true } : no("conflict");
    },
    async entries(ticketId) { return { ok: true, entries: (await all()).filter((x) => x.ticketId === ticketId) }; },
    async statement({ month } = {}) {
      if (typeof month !== "string" || !MONTH.test(month)) return no("bad_request");
      const history = (await s.get("psa/contract"))?.value.history || [], contract = history.filter((h) => h.from <= month).sort((a, b) => a.from.localeCompare(b.from)).at(-1);
      const byTicket = new Map(); let billable = 0, other = 0;
      for (const x of await all()) {
        if (x.voided || !x.workDate.startsWith(month)) continue;
        const row = byTicket.get(x.ticketId) || { ticketId: x.ticketId, billableMinutes: 0, nonBillableMinutes: 0 };
        if (x.billable) { row.billableMinutes += x.minutes; billable += x.minutes; } else { row.nonBillableMinutes += x.minutes; other += x.minutes; }
        byTicket.set(x.ticketId, row);
      }
      const tickets = [];
      for (const row of [...byTicket.values()].sort((a, b) => a.ticketId - b.ticketId)) { const g = await desk.get(row.ticketId); tickets.push({ ...row, category: g.ok ? g.record.category : null, fromMonitoring: g.ok && g.record.channel === "Monitoring alert" && g.record.openedBy === "monitoring" }); }
      const included = contract ? contract.includedMinutes : null;
      return { ok: true, month, includedMinutes: included, billableMinutes: billable, nonBillableMinutes: other, remainingMinutes: included === null ? null : Math.max(0, included - billable), overageMinutes: included === null ? null : Math.max(0, billable - included), tickets, simulated: true, note: "SIMULATED statement of hours; not an invoice." };
    },
  };
}
