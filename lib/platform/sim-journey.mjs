/* [SIMULATED] The whole repair journey on a demo device: fault -> alert ticket -> repair request -> approval by another person -> run -> verification -> closure.
   Used only through /api/ops (VD_OPS=1: simulation and loopback only). Only devices enrolled by the simulator (the server sets `simulated`; what a device reports about itself is not trusted) are accepted; nothing runs on any computer:
   "running" a repair changes the fake device's readings and measures them again. The kill switch and the audit apply as they do to any repair.
   A repair that was not verified closes nothing. Each attempt needs its own approval, and an approval is used once. */
import { scopedStore } from "../store/tenant-store.mjs";
import { isHalted } from "./kill-switch.mjs";
import { spoolerCleared } from "./spooler-checks.mjs";
import { companyMode } from "../business/policy-matrix.mjs";

export const APPROVAL_TTL_MS = 30 * 60_000;
const RUNNING_STUCK_MS = 10 * 60_000;
const spooler = (facts, state) => ({ ...facts, services: (facts.services || []).filter((x) => x.name !== "Spooler").concat({ name: "Spooler", state }) });
/* ids are repair cards (repair-cards.mjs), so a stop by repair applies to them; `userCheck` follows the card's verifyKind */
export const SIM_SCENARIOS = Object.freeze({
  spooler: Object.freeze({ metric: "service:Spooler", userCheck: true, fault: (f) => spooler(f, "stopped"), fix: (f) => spooler(f, "running") }),
  disk_cleanup: Object.freeze({ metric: "disk_used_pct", userCheck: false, fault: (f) => ({ ...f, disk_used_pct: 97 }), fix: (f) => ({ ...f, disk_used_pct: 61 }) }),
});
const OPEN_STATES = ["NEW", "ESCALATED_L2", "IN_PROGRESS_L2"];
const BUSY = ["requested", "approved", "running", "awaiting_user", "verified"];

export function createSimJourney({ store, tenantId, devices, desk, telemetry, alertTickets, killSwitch, auditStrict, audit = () => {}, matrixFor = async () => null, now = () => Date.now() } = {}) {
  for (const [k, v] of Object.entries({ store, tenantId, devices, desk, telemetry, alertTickets, killSwitch, auditStrict })) if (!v) throw new Error(k + " required");
  const s = scopedStore(store, tenantId), no = (error) => ({ ok: false, error });
  const staff = (a) => a && ["lead", "technician"].includes(a.role) && typeof a.personId === "string";
  const key = (ticketId) => "simjourney/" + ticketId, stubKey = (deviceId, repair) => "simfault/" + deviceId + "/" + repair;
  const ev = (type, d) => { try { audit({ type, ts: now(), tenantId, ...d }); } catch { /* never changes a decision */ } };
  const simulated = async () => (await devices.listByTenant(tenantId)).filter((d) => d.simulated === true && d.state === "active");
  const reading = async (deviceId) => (await s.get("tele/" + deviceId))?.value || null;
  const faulty = (tele, repair) => !!tele && tele.alerts.some((a) => a.metric === SIM_SCENARIOS[repair].metric);
  const valueOf = (tele, repair) => (repair === "spooler" ? (tele?.last.services || []).find((x) => x.name === "Spooler")?.state ?? null : tele?.last.disk_used_pct ?? null);
  const ingest = async (deviceId, tele, change) => { const { at, source, ...facts } = tele.last; return telemetry.ingest({ tenantId, deviceId, source: "synthetic", facts: change(facts) }); };
  /* internal note on the ticket, so the desk shows the same story as this page */
  const note = (ticketId, actor, text) => desk.patch(ticketId, (t) => { t.comments = [...(t.comments || []), { id: "cm_sim_" + now().toString(36) + "_" + (t.comments || []).length, at: new Date(now()).toISOString(), by: actor.personId, byRole: "support", visibility: "internal", text: "[SIMULATED] " + text }].slice(-200); });
  const step = (rec, actor, what) => ({ ...rec, events: [...(rec.events || []), { at: now(), by: actor.personId, what }].slice(-40) });
  const save = async (e, ticketId, value) => (e ? s.putIfMatch(key(ticketId), value, e.etag) : s.putIfNew(key(ticketId), value));
  /* the ticket must be the open alert ticket of a simulated device for a metric we can repair */
  async function target(ticketId) {
    if (!Number.isInteger(ticketId)) return null;
    for (const d of await simulated()) for (const [repair, sc] of Object.entries(SIM_SCENARIOS)) {
      if ((await alertTickets.ticketFor(d.deviceId, sc.metric)) !== ticketId) continue;
      const g = await desk.get(ticketId); return g.ok ? { device: d, repair, ticket: g.record } : null;
    }
    return null;
  }
  /* -> null, or why this journey cannot move now */
  async function stopped(repair, askedAt) { const k = await killSwitch.check({ tenantId, fixId: repair }); return (askedAt === undefined ? k.stopped : isHalted(k, askedAt)) ? "kill_switch" : null; }

  /* three answers come from the simulated device, the fourth from the company's policy */
  async function uncleared(deviceId, repair) {
    if (repair !== "spooler") return false;
    try {
      const seen = (await s.get(stubKey(deviceId, repair)))?.value.checks, matrix = await matrixFor(tenantId);
      return !spoolerCleared({ ...seen, allowed_by_policy: companyMode(matrix, { tree: "printer", leafId: "PR-L3" }) !== "DISABLED" });
    } catch { return true; }
  }

  async function prepare(actor, ticketId, stage) {
    if (!staff(actor)) return { err: no("forbidden") };
    const t = await target(ticketId); if (!t) return { err: no("not_found") };
    const e = await s.get(key(ticketId));
    if (stage && (!e || e.value.stage !== stage)) return { err: no("bad_state") };
    return { t, e, rec: e?.value };
  }

  return {
    async fault({ actor, deviceId, repair, stubborn = false, failedCheck = null }) {
      if (!staff(actor)) return no("forbidden");
      if (!Object.prototype.hasOwnProperty.call(SIM_SCENARIOS, repair)) return no("unknown_repair");
      if (!(await simulated()).some((d) => d.deviceId === deviceId)) return no("not_simulated_device");
      const tele = await reading(deviceId); if (!tele) return no("not_seeded");
      const flag = await s.get(stubKey(deviceId, repair));
      const checks = failedCheck === "unreadable" ? {} : { no_job_in_progress: failedCheck !== "no_job_in_progress", no_continuous_sender: failedCheck !== "no_continuous_sender", no_repeated_crash: failedCheck !== "no_repeated_crash" };
      const value = { stubborn: stubborn === true, ...(repair === "spooler" ? { checks } : {}) };
      if (!(flag ? await s.putIfMatch(stubKey(deviceId, repair), value, flag.etag) : await s.putIfNew(stubKey(deviceId, repair), value))) return no("conflict");
      const r = await ingest(deviceId, tele, SIM_SCENARIOS[repair].fault); if (!r.ok) return no("telemetry_failed");
      const a = await alertTickets.open({ deviceId, source: "synthetic", alerts: r.alerts });
      const mine = (a.tickets || []).find((x) => x.metric === SIM_SCENARIOS[repair].metric); if (!mine?.ticketId) return no("ticket_failed");
      ev("sim_fault", { deviceId, repair, ticketId: mine.ticketId });
      return { ok: true, ticketId: mine.ticketId, created: mine.created, simulated: true };
    },
    async request({ actor, ticketId }) {
      const p = await prepare(actor, ticketId); if (p.err) return p.err;
      const { repair, ticket, device } = p.t, rec = p.rec;
      if (!OPEN_STATES.includes(ticket.state)) return no("ticket_closed");
      const fresh = rec?.stage === "approved" ? now() - rec.approvedAt < APPROVAL_TTL_MS : rec?.stage === "running" ? now() - rec.startedAt < RUNNING_STUCK_MS : true;
      if (rec && BUSY.includes(rec.stage) && fresh && !(await stopped(repair, rec.requestedAt))) return no("already_requested");
      if (!faulty(await reading(device.deviceId), repair)) return no("not_needed");
      const blocked = await stopped(repair); if (blocked) return no(blocked);
      if (await uncleared(device.deviceId, repair)) return no("spooler_checks_missing");
      if (ticket.state === "NEW") { const x = await desk.escalate(ticketId, ["approval_required"], "system", { suggestedFix: repair }); if (!x.ok) return no(x.error); }
      const next = step({ ticketId, deviceId: device.deviceId, repair, stage: "requested", requestedBy: actor.personId, requestedAt: now(), events: rec?.events }, actor, "requested");
      if (!(await save(p.e, ticketId, next))) return no("conflict");
      await note(ticketId, actor, "repair " + repair + " requested; waiting for approval");
      ev("sim_repair_requested", { ticketId, repair, actor: actor.personId });
      return { ok: true };
    },
    async decide({ actor, ticketId, approve }) {
      const p = await prepare(actor, ticketId, "requested"); if (p.err) return p.err;
      if (actor.role !== "lead") return no("forbidden");
      if (approve === true) {
        if (actor.personId === p.rec.requestedBy) return no("self_approval");
        const blocked = await stopped(p.rec.repair, p.rec.requestedAt); if (blocked) return no(blocked);
        try { await auditStrict({ type: "sim_repair_approve_intent", ts: now(), tenantId, ticketId, repair: p.rec.repair, actor: actor.personId }); } catch { return no("audit_unavailable"); }
      } else ev("sim_repair_rejected", { ticketId, repair: p.rec.repair, actor: actor.personId });
      const what = approve === true ? "approved" : "rejected";
      if (!(await save(p.e, ticketId, step({ ...p.rec, stage: what, ...(approve === true ? { approvedBy: actor.personId, approvedAt: now() } : {}) }, actor, what)))) return no("conflict");
      if (approve === true) ev("sim_repair_approved", { ticketId, repair: p.rec.repair, actor: actor.personId });
      await note(ticketId, actor, "repair " + p.rec.repair + " " + what);
      return { ok: true };
    },
    async run({ actor, ticketId }) {
      const p = await prepare(actor, ticketId, "approved"); if (p.err) return p.err;
      const { rec } = p, { repair, device, ticket } = p.t;
      if (!OPEN_STATES.includes(ticket.state)) return no("ticket_closed");
      if (now() - rec.approvedAt >= APPROVAL_TTL_MS) return no("approval_expired");
      const tele = await reading(device.deviceId); if (!faulty(tele, repair)) return no("not_needed");
      if (await uncleared(device.deviceId, repair)) return no("spooler_checks_missing");
      try { await auditStrict({ type: "sim_repair_run_intent", ts: now(), tenantId, ticketId, repair, actor: actor.personId, approvedBy: rec.approvedBy }); } catch { return no("audit_unavailable"); }
      const running = step({ ...rec, stage: "running", startedAt: now() }, actor, "started");
      if (!(await save(p.e, ticketId, running))) return no("conflict");   // the approval is consumed here, once
      ev("sim_repair_run_started", { ticketId, repair, actor: actor.personId });
      const finish = async (stage, what, extra = {}) => { const e = await s.get(key(ticketId)); if (!e || e.value.stage !== "running") return false; return save(e, ticketId, step({ ...e.value, stage, ...extra }, actor, what)); };
      const gate = await killSwitch.admit({ tenantId, fixId: repair, askedAt: rec.requestedAt });   // the last word before anything changes
      if (!gate.ok) { await finish(gate.scope === "unknown" ? "approved" : "cancelled", "stopped"); return no("kill_switch"); }
      if (ticket.state === "ESCALATED_L2") { const k = await desk.takeL2(ticketId, { actor: "l2_engineer" }); if (!k.ok) { await finish("cancelled", "ticket_moved"); return no(k.error); } }
      const stubborn = (await s.get(stubKey(device.deviceId, repair)))?.value.stubborn === true;
      const before = valueOf(tele, repair), r = await ingest(device.deviceId, tele, stubborn ? (f) => f : SIM_SCENARIOS[repair].fix);
      const after = await reading(device.deviceId), good = r.ok && !faulty(after, repair);
      const stage = !good ? "not_verified" : SIM_SCENARIOS[repair].userCheck ? "awaiting_user" : "verified";
      if (!(await finish(stage, stage, { before, after: valueOf(after, repair) }))) return no("conflict");
      await note(ticketId, actor, "repair " + repair + " run: " + stage + " (" + before + " -> " + valueOf(after, repair) + ")");
      ev("sim_repair_result", { ticketId, repair, result: stage });
      return { ok: true, stage, simulated: true };
    },
    /* a repair whose card needs the employee's own observation: a measurement alone never closes it */
    async confirm({ actor, ticketId, works }) {
      const p = await prepare(actor, ticketId, "awaiting_user"); if (p.err) return p.err;
      if (typeof works !== "boolean") return no("bad_request");
      const stage = works && !faulty(await reading(p.t.device.deviceId), p.t.repair) ? "verified" : "not_verified";
      if (!(await save(p.e, ticketId, step({ ...p.rec, stage }, actor, stage)))) return no("conflict");
      await note(ticketId, actor, "employee check (simulated): " + stage);
      ev("sim_repair_result", { ticketId, repair: p.t.repair, result: stage });
      return { ok: true, stage };
    },
    async close({ actor, ticketId }) {
      const p = await prepare(actor, ticketId, "verified"); if (p.err) return p.err;
      if (faulty(await reading(p.t.device.deviceId), p.t.repair)) { await save(p.e, ticketId, step({ ...p.rec, stage: "not_verified" }, actor, "not_verified")); return no("not_verified"); }
      const who = { actor: actor.role === "lead" ? "it_approver" : "l2_engineer" };
      if (p.t.ticket.state === "IN_PROGRESS_L2") { const r = await desk.resolveL2(ticketId, who); if (!r.ok) return no(r.error); }
      const now2 = await desk.get(ticketId);
      if (now2.record.state === "RESOLVED_L2") { const c = await desk.close(ticketId, { ...who, closure: { kind: "verified_simulated", by: actor.personId } }); if (!c.ok) return no(c.error); }
      else if (now2.record.state !== "CLOSED") return no("bad_state");
      if (!(await save(p.e, ticketId, step({ ...p.rec, stage: "closed" }, actor, "closed")))) return no("conflict");
      ev("sim_repair_closed", { ticketId, repair: p.t.repair, actor: actor.personId });
      return { ok: true };
    },
    async view({ actor, names = {} }) {
      if (!staff(actor)) return no("forbidden");
      const who = (id) => (id ? names[id] || null : null), devs = await simulated(), hosts = new Map(devs.map((d) => [d.deviceId, d.hostname]));
      const records = new Map((await s.list("simjourney/")).map((e) => [e.value.ticketId, e.value])), seen = new Set(), items = [];
      const item = async (ticketId, deviceId, repair, rec, needsRepair) => {
        const g = await desk.get(ticketId); if (!g.ok) return;
        seen.add(ticketId);
        const state = g.record.state, halted = await stopped(repair, rec && ["requested", "approved"].includes(rec.stage) ? rec.requestedAt : undefined);
        // closed_manually: a person finished it at the desk, so it is not a verified repair
        items.push({ ticketId, deviceId, hostname: hosts.get(deviceId) || deviceId, repair, ticketState: state, needsRepair, stage: ["RESOLVED_L2", "CLOSED", "CLOSED_TIMEOUT"].includes(state) && !["verified", "closed"].includes(rec?.stage) ? "closed_manually" : rec?.stage || "open", halted: !!halted,
          requestedBy: who(rec?.requestedBy), approvedBy: who(rec?.approvedBy), mine: rec?.requestedBy === actor.personId, expired: rec?.stage === "approved" && now() - rec.approvedAt >= APPROVAL_TTL_MS,
          before: rec?.before ?? null, after: rec?.after ?? null, events: (rec?.events || []).map((x) => ({ at: x.at, by: who(x.by), what: x.what })) });
      };
      for (const d of devs) for (const [repair, sc] of Object.entries(SIM_SCENARIOS)) {
        const ticketId = await alertTickets.ticketFor(d.deviceId, sc.metric); if (!ticketId) continue;
        await item(ticketId, d.deviceId, repair, records.get(ticketId), faulty(await reading(d.deviceId), repair));
      }
      for (const [ticketId, rec] of records) if (!seen.has(ticketId)) await item(ticketId, rec.deviceId, rec.repair, rec, false);   // earlier journeys on the same device
      items.sort((a, b) => b.ticketId - a.ticketId);
      return { ok: true, simulated: true, devices: devs.map((d) => ({ deviceId: d.deviceId, hostname: d.hostname })).sort((a, b) => a.hostname.localeCompare(b.hostname)), repairs: Object.keys(SIM_SCENARIOS), items };
    },
  };
}
