/* KILL SWITCH: stops repair execution for the whole platform, for one company, or for one repair. Enforced on the server where an execution is asked for AND where it is handed to a device
   (orders.mjs, lab-repair.mjs). Rules: an unreadable state counts as STOPPED; releasing never revives work that was waiting when the switch was pulled (`cutoff`); stopping is easy,
   releasing needs MFA step-up and a written audit entry. It cannot recall a request a device has already received (that request expires on its own, exec-request.mjs). */
import { scopedStore } from "../store/tenant-store.mjs";
import { IDS } from "../fix/catalog.mjs";
import { REPAIR_CARDS } from "./repair-cards.mjs";
import { json, parseBody, routeOf, authorized } from "./http-util.mjs";

export const STOPPABLE = Object.freeze([...new Set([...IDS, ...Object.keys(REPAIR_CARDS)])].sort());
const PLATFORM = "platform/killswitch", COMPANY = "killswitch/state", SCOPES = ["platform", "company", "repair"];

/* work asked for at or before the last stop OR release of an applicable switch never runs: that covers what was waiting and what was created while stopped */
export const isHalted = (k, askedAt) => k.stopped || (!!k.cutoff && askedAt <= k.cutoff);
/* for tests that are not about the switch; the app composition never uses it */
export const NO_KILL_SWITCH = Object.freeze({ check: async () => ({ stopped: false, scope: null, cutoff: 0 }) });
const plain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isRecord = (r) => plain(r) && typeof r.active === "boolean" && Number.isFinite(r.stoppedAt);
/* a readable but malformed state is as unknown as an unreadable one: throw, so check() counts it as stopped */
const validPlatform = (v) => plain(v) && (v.all === null || isRecord(v.all)) && plain(v.repairs) && Object.values(v.repairs).every(isRecord);
const must = (ok) => { if (!ok) throw new Error("kill switch: malformed state"); };

export function createKillSwitch({ store, auditStrict, audit = () => {}, now = () => Date.now() } = {}) {
  if (!store || typeof auditStrict !== "function") throw new Error("kill switch: store and auditStrict are required");
  const no = (reason) => ({ ok: false, reason });
  const platform = async () => { const e = await store.get(PLATFORM); if (!e) return { all: null, repairs: {} }; must(validPlatform(e.value)); return e.value; };
  const company = async (tenantId) => { const e = await scopedStore(store, tenantId).get(COMPANY); if (!e) return null; must(isRecord(e.value)); return e.value; };
  async function write(s, key, change) {
    for (let i = 0; i < 12; i++) {
      const e = await s.get(key), next = change(e ? e.value : null); if (next.refused) return no(next.refused);
      if (e ? await s.putIfMatch(key, next.value, e.etag) : await s.putIfNew(key, next.value)) return { ok: true };
    }
    return no("conflict");
  }
  return {
    /* -> { stopped, scope, cutoff }. cutoff = the latest stop or release of any applicable switch (see isHalted). */
    async check({ tenantId, fixId }) {
      try {
        const p = await platform(), c = await company(tenantId), r = Object.prototype.hasOwnProperty.call(p.repairs || {}, fixId) ? p.repairs[fixId] : null;
        const found = [["platform", p.all], ["company", c], ["repair", r]].filter(([, x]) => x);
        const hit = found.find(([, x]) => x.active !== false);
        return { stopped: !!hit, scope: hit ? hit[0] : null, cutoff: Math.max(0, ...found.map(([, x]) => Math.max(x.stoppedAt, Number(x.releasedAt) || 0))) };
      } catch { return { stopped: true, scope: "unknown", cutoff: 0 }; }
    },
    async set({ action, scope, tenantId, fixId, by, byOwner, reason = "" }) {
      if (!["stop", "release"].includes(action) || !SCOPES.includes(scope) || typeof by !== "string" || typeof reason !== "string" || reason.length > 200) return no("bad_request");
      if (scope === "repair" && !STOPPABLE.includes(fixId)) return no("unknown_repair");
      if (scope === "company" && (typeof tenantId !== "string" || !tenantId)) return no("bad_request");
      if (scope !== "company" && !byOwner) return no("platform_owner_only");
      const stop = action === "stop", at = now();
      const fields = { ts: at, scope, actor: by, ...(scope === "company" ? { tenantId } : {}), ...(scope === "repair" ? { fixId } : {}), ...(reason ? { reason } : {}) };
      /* a release is refused without a written intent; what happened is audited only after the state really changed (or was refused) */
      if (!stop) { try { await auditStrict({ type: "kill_switch_release_intent", ...fields }); } catch { return no("audit_unavailable"); } }
      const outcome = async (result) => {
        const event = { type: "kill_switch_" + (stop ? "stop" : "release") + (result.ok ? "" : "_refused"), ...fields, ...(result.ok ? {} : { why: result.reason }) };
        try { await auditStrict(event); } catch { try { audit({ ...event, auditFailed: true }); } catch { /* the state already changed */ } }
        return result;
      };
      const record = (old) => (stop ? { active: true, stoppedAt: at, by, byOwner: byOwner || old?.byOwner === true && old.active === true, reason } : { ...old, active: false, releasedAt: at, releasedBy: by });
      try {
        if (scope === "company") return await outcome(await write(scopedStore(store, tenantId), COMPANY, (old) => (!stop && !old?.active ? { refused: "not_stopped" } : !stop && old.byOwner && !byOwner ? { refused: "stopped_by_platform_owner" } : { value: record(old) })));
        return await outcome(await write(store, PLATFORM, (old) => {
          if (old) must(validPlatform(old));
          const v = old ? { all: old.all, repairs: { ...old.repairs } } : { all: null, repairs: {} };
          const cur = scope === "platform" ? v.all : v.repairs[fixId];
          if (!stop && !cur?.active) return { refused: "not_stopped" };
          if (scope === "platform") v.all = record(cur); else v.repairs[fixId] = record(cur);
          return { value: v };
        }));
      } catch { return await outcome(no("unavailable")); }
    },
    async status(tenantId) { const p = await platform(); return { platform: p.all, company: await company(tenantId), repairs: p.repairs || {} }; },
  };
}

/* /api/killswitch. GET: staff see what is stopped for their company. POST {action, scope, fixId?, tenantId?, reason?}: the platform owner controls everything, a company lead only their own company. */
export function createKillSwitchApi({ killSwitch, authorize, ownerPersonIds = [], stepUp = async () => false, companiesList = async () => [] } = {}) {
  if (!killSwitch || typeof authorize !== "function") throw new Error("killSwitch and authorize are required");
  const owners = new Set(ownerPersonIds);
  return async function handle(req = {}) {
    try {
      if (routeOf(req.path) !== "/api/killswitch") return json(404, { error: "not_found" });
      const a = await authorized(authorize, req); if (!a) return json(401, { error: "unauthorized" });
      const owner = owners.has(a.personId), lead = a.actor === "it_approver";
      if (!owner && !lead && a.actor !== "l2_engineer") return json(403, { error: "forbidden" });
      if (req.method === "GET") {
        const s = await killSwitch.status(a.tenantId), companies = owner ? await Promise.all((await companiesList()).map(async (c) => ({ tenantId: c.tenantId, name: c.name, stop: (await killSwitch.status(c.tenantId)).company }))) : [];
        /* only the platform owner sees who stopped what and why; a company's own reason is shown to its staff unless the owner wrote it */
        const state = (r) => (r ? { active: r.active } : null), mine = (r) => (r ? { active: r.active, byOwner: r.byOwner === true, ...(r.byOwner ? {} : { reason: r.reason }) } : null);
        const view = owner ? s : { platform: state(s.platform), company: mine(s.company), repairs: Object.fromEntries(Object.entries(s.repairs).map(([id, r]) => [id, state(r)])) };
        return json(200, { owner, lead, ...view, ...(owner ? { companies, stoppable: STOPPABLE } : {}) });
      }
      if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
      if (!owner && !lead) return json(403, { error: "forbidden" });
      const b = parseBody(req.body); if (!b) return json(400, { error: "bad_request" });
      const tenantId = b.scope === "company" ? (owner && b.tenantId !== undefined ? b.tenantId : a.tenantId) : undefined;
      if (!owner && b.tenantId !== undefined && b.tenantId !== a.tenantId) return json(403, { error: "forbidden" });
      if (b.action === "release" && (await stepUp(a)) !== true) return json(403, { error: "mfa_required" });
      const r = await killSwitch.set({ action: b.action, scope: b.scope, tenantId, fixId: b.fixId, reason: b.reason, by: a.personId, byOwner: owner });
      if (r.ok) return json(200, { ok: true });
      const status = ["platform_owner_only", "stopped_by_platform_owner"].includes(r.reason) ? 403 : ["bad_request", "unknown_repair"].includes(r.reason) ? 400 : ["not_stopped", "conflict"].includes(r.reason) ? 409 : 503;
      return json(status, { ok: false, error: r.reason });
    } catch { return json(500, { error: "internal_error" }); }
  };
}
