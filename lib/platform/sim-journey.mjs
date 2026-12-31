/* [SIMULATED] The whole repair journey on a demo device: fault -> alert ticket -> repair request -> approval by another person -> run -> verification -> closure.
   Used only through /api/ops (VD_OPS=1: simulation and loopback only). Only devices enrolled by the simulator (the server sets `simulated`; what a device reports about itself is not trusted) are accepted; nothing runs on any computer:
   "running" a repair changes the fake device's readings and measures them again. The kill switch and the audit apply as they do to any repair.
   A repair that was not verified closes nothing. Each attempt needs its own approval, and an approval is used once. */
import { scopedStore } from "../store/tenant-store.mjs";
import { isHalted } from "./kill-switch.mjs";
import { spoolerCleared } from "./spooler-checks.mjs";
import { companyMode } from "../business/policy-matrix.mjs";
import { SCENARIOS, read, diagnose, renewDhcp, verify } from "./fault-sim.mjs";
import { repairFor } from "./repair-cards.mjs";

export const APPROVAL_TTL_MS = 30 * 60_000;
const RUNNING_STUCK_MS = 10 * 60_000;
const spooler = (facts, state) => ({ ...facts, services: (facts.services || []).filter((x) => x.name !== "Spooler").concat({ name: "Spooler", state }) });
/* ids are repair cards (repair-cards.mjs), so a stop by repair applies to them; `userCheck` follows the card's verifyKind */
export const SIM_SCENARIOS = Object.freeze({
  spooler: Object.freeze({ metric: "service:Spooler", userCheck: true, fault: (f) => spooler(f, "stopped"), fix: (f) => spooler(f, "running") }),
  disk_cleanup: Object.freeze({ metric: "disk_used_pct", userCheck: false, fault: (f) => ({ ...f, disk_used_pct: 97 }), fix: (f) => ({ ...f, disk_used_pct: 61 }) }),
});
/* Network fault with the device OFFLINE: no telemetry alert and no remote order are possible, so a person opens the ticket and a technician runs the script AT the device.
   Two scenarios succeed and three fail (silent gateway, relapse, disabled service). A failed, refused or stopped attempt is escalated with evidence and recorded; it closes nothing. The trees and the engine are injected (lib never imports scenario-gym). */
export const LOCAL_SCENARIOS = Object.freeze(["n4_lease_lost", "n4_client_stopped", "n4_gateway_silent", "n4_relapse", "n4_service_disabled"]);
/* who takes over: the card says a network fault that the renewal does not cure goes to the network owner */
const NETWORK_REASONS = ["gateway_no_reply", "no_address", "relapsed_169254"];
const LOCAL = "dhcp";
const OPEN_STATES = ["NEW", "ESCALATED_L2", "IN_PROGRESS_L2"];
const BUSY = ["requested", "approved", "running", "awaiting_user", "verified"];

export function createSimJourney({ store, tenantId, devices, desk, telemetry, alertTickets, killSwitch, auditStrict, audit = () => {}, matrixFor = async () => null, engine = null, isEmployee = async () => false, now = () => Date.now() } = {}) {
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
    const own = (await s.get(key(ticketId)))?.value;
    if (own?.repair === LOCAL) {
      const d = (await simulated()).find((x) => x.deviceId === own.deviceId), g = d && await desk.get(ticketId);
      return d && g.ok ? { device: d, repair: LOCAL, ticket: g.record } : null;
    }
    for (const d of await simulated()) for (const [repair, sc] of Object.entries(SIM_SCENARIOS)) {
      if ((await alertTickets.ticketFor(d.deviceId, sc.metric)) !== ticketId) continue;
      const g = await desk.get(ticketId); return g.ok ? { device: d, repair, ticket: g.record } : null;
    }
    return null;
  }
  /* the simulated offline device and what the trees say about it now */
  const machine = async (deviceId) => (await s.get(stubKey(deviceId, LOCAL)))?.value || null;
  const found = (dev) => { const d = diagnose(dev, engine); return { ...d, card: !d.reason && d.leaf && repairFor("network", d.leaf)?.id === LOCAL ? LOCAL : null }; };
  const stillFaulty = async (deviceId) => { const m = await machine(deviceId); return !!m && !!found(m.device).card; };
  /* a second look at the device; what it finds (a relapse) is what the device is from now on */
  const healthy = async (deviceId, adapter) => {
    const e = await s.get(stubKey(deviceId, LOCAL)); if (!e || !adapter) return false;
    const device = structuredClone(e.value.device), good = verify(device, adapter) === true;
    if (!good) await s.putIfMatch(stubKey(deviceId, LOCAL), { ...e.value, device }, e.etag);
    return good;
  };
  /* the result of one journey, for learning what works: codes and a date only, no person, device, host or ticket */
  async function outcome(rec, result, employeeConfirmed, escalated = null) {
    await s.putIfNew("simoutcome/" + globalThis.crypto.randomUUID(), { scenario: rec.scenario, leaf: rec.leaf, repair: LOCAL, execution: "local", run: rec.run ?? null, result, employeeConfirmed, ...(escalated ? { escalation: escalated } : {}), day: new Date(now()).toISOString().slice(0, 10), simulated: true });
  }

  /* what the second look found, as codes only */
  async function whyFailed(deviceId, run) {
    const m = await machine(deviceId), d = m?.device; if (!d) return "verification_failed";
    if (run === "blocked:dhcp_service_disabled") return "service_disabled";
    if (run === "unknown:gateway_no_reply") return "gateway_no_reply";
    if (run?.startsWith("failed:")) return "no_address";
    if (found(d).card) return "relapsed_169254";
    return d.gatewayReplies ? "verification_failed" : "gateway_no_reply";
  }
  /* -> the record with its escalation, and `announce` to call once that record is saved. Same reason on the same request is recorded once. */
  async function escalation(rec, reason, { run = rec.run ?? null, result, employeeConfirmed = null }) {
    const attempt = rec.requestedAt ?? 0;
    if (rec.escalation?.reason === reason && rec.escalation.attempt === attempt) return { rec, announce: async () => {} };
    const d = (await machine(rec.deviceId))?.device, apipa = d ? read(d).ip_apipa : undefined;
    const evidence = { leaf: rec.leaf, run, address: apipa === undefined ? "unknown" : apipa ? "self_assigned" : "network_address",
      gateway: !d || apipa !== false ? "unknown" : d.gatewayReplies ? "replies" : "no_reply", dhcpClient: d ? read(d).dhcp_client : "unknown", employeeConfirmed };
    const esc = { reason, team: NETWORK_REASONS.includes(reason) ? "network" : "l2", at: now(), attempt, evidence };
    const announce = async (actor) => {
      const t = await desk.get(rec.ticketId);
      if (t.ok && t.record.state === "NEW") await desk.escalate(rec.ticketId, ["approval_required"], "system", { suggestedFix: LOCAL });
      await desk.patch(rec.ticketId, (x) => { x.journeyEscalation = esc; });
      await note(rec.ticketId, actor, "escalated to " + esc.team + ": " + reason + " | " + Object.entries(evidence).map(([k, v]) => k + "=" + v).join(", "));
      ev("sim_escalation", { ticketId: rec.ticketId, repair: LOCAL, reason, team: esc.team });
      await outcome({ ...rec, run }, result, employeeConfirmed, reason);
    };
    return { rec: { ...rec, escalation: esc }, announce };
  }
  /* save a stage together with its escalation, then tell the ticket */
  async function fail(e, rec, actor, stage, reason, extra) {
    const x = await escalation(rec, reason, extra);
    if (!(await save(e, rec.ticketId, step({ ...x.rec, stage }, actor, reason === "kill_switch" ? "stopped" : stage)))) return false;
    await x.announce(actor); return true;
  }

  async function openLocal(actor, deviceId, employeeId, variant) {
    if (!engine) return no("unknown_repair");
    if (!LOCAL_SCENARIOS.includes(variant)) return no("bad_request");
    if (typeof employeeId !== "string" || !(await isEmployee(employeeId))) return no("not_employee");
    const flag = await s.get(stubKey(deviceId, LOCAL));
    if (flag) { const g = await desk.get(flag.value.ticketId); if (g.ok && !["RESOLVED_L2", "CLOSED", "CLOSED_TIMEOUT"].includes(g.record.state)) return no("already_open"); }
    const device = SCENARIOS[variant].build(), d = found(device);
    const made = await desk.openRaw({ description: "[SIMULATED] no network: self-assigned address, reported by the employee", category: "Network", requester: employeeId, channel: "Phone", openedBy: actor.personId, impact: "medium", urgency: "medium" });
    if (!made.ok) return no("ticket_failed");
    const value = { ticketId: made.ticketId, device };
    if (!(flag ? await s.putIfMatch(stubKey(deviceId, LOCAL), value, flag.etag) : await s.putIfNew(stubKey(deviceId, LOCAL), value))) return no("conflict");
    const rec = step({ ticketId: made.ticketId, deviceId, repair: LOCAL, stage: "open", scenario: variant, leaf: d.leaf, employeeId }, actor, "opened");
    if (!(await save(null, made.ticketId, rec))) return no("conflict");
    await note(made.ticketId, actor, "network fault: tree leaf " + d.leaf + "; the device is offline, the repair is run at the device");
    ev("sim_fault", { deviceId, repair: LOCAL, ticketId: made.ticketId });
    return { ok: true, ticketId: made.ticketId, created: true, simulated: true };
  }

  /* run at the device: the model of the repair script, then a second look */
  async function runLocal(actor, p) {
    const { rec } = p, { device, ticket } = p.t, ticketId = rec.ticketId;
    const flag = await s.get(stubKey(device.deviceId, LOCAL)); if (!flag || !found(flag.value.device).card) return no("not_needed");
    try { await auditStrict({ type: "sim_repair_run_intent", ts: now(), tenantId, ticketId, repair: LOCAL, actor: actor.personId, approvedBy: rec.approvedBy }); } catch { return no("audit_unavailable"); }
    if (!(await save(p.e, ticketId, step({ ...rec, stage: "running", startedAt: now() }, actor, "started")))) return no("conflict");   // the approval is consumed here, once
    ev("sim_repair_run_started", { ticketId, repair: LOCAL, actor: actor.personId });
    const finish = async (stage, extra) => { const e = await s.get(key(ticketId)); if (!e || e.value.stage !== "running") return false; return save(e, ticketId, step({ ...e.value, stage, ...extra }, actor, stage)); };
    const gate = await killSwitch.admit({ tenantId, fixId: LOCAL, askedAt: rec.requestedAt });
    if (!gate.ok) {
      const e = await s.get(key(ticketId));
      if (e?.value.stage === "running") await fail(e, e.value, actor, gate.scope === "unknown" ? "approved" : "cancelled", "kill_switch", { result: "stopped" });
      return no("kill_switch");
    }
    if (ticket.state === "ESCALATED_L2") { const k = await desk.takeL2(ticketId, { actor: "l2_engineer" }); if (!k.ok) { await finish("cancelled", {}); return no(k.error); } }
    const dev = flag.value.device, r = renewDhcp(dev), good = r.status === "verified" && verify(dev, r.adapter) === true;
    if (!(await s.putIfMatch(stubKey(device.deviceId, LOCAL), { ticketId, device: dev }, flag.etag))) return no("conflict");
    const stage = good ? "awaiting_user" : "not_verified", run = r.status + ":" + r.reason;
    const facts = { run, adapter: r.adapter, before: "self_assigned", after: good ? "network_address" : "not_verified" };
    if (good) { if (!(await finish(stage, facts))) return no("conflict"); }
    else { const e = await s.get(key(ticketId)); if (!e || e.value.stage !== "running" || !(await fail(e, { ...e.value, ...facts }, actor, stage, await whyFailed(device.deviceId, run), { result: stage }))) return no("conflict"); }
    if (good) await note(ticketId, actor, "repair " + LOCAL + " run at the device: " + run);   // a failure is noted by its escalation
    ev("sim_repair_result", { ticketId, repair: LOCAL, result: stage });
    return { ok: true, stage, simulated: true };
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
    async fault({ actor, deviceId, repair, stubborn = false, failedCheck = null, employeeId = null, variant = LOCAL_SCENARIOS[0] }) {
      if (!staff(actor)) return no("forbidden");
      if (repair !== LOCAL && !Object.prototype.hasOwnProperty.call(SIM_SCENARIOS, repair)) return no("unknown_repair");
      if (!(await simulated()).some((d) => d.deviceId === deviceId)) return no("not_simulated_device");
      if (repair === LOCAL) return openLocal(actor, deviceId, employeeId, variant);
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
      let p = await prepare(actor, ticketId); if (p.err) return p.err;
      if (!OPEN_STATES.includes(p.t.ticket.state)) return no("ticket_closed");
      if (p.t.repair === LOCAL && p.rec?.stage === "approved" && now() - p.rec.approvedAt >= APPROVAL_TTL_MS) {   // the old approval is written off before a new one is asked for
        if (!(await fail(p.e, p.rec, actor, "expired", "approval_expired", { result: "expired" }))) return no("conflict");
        p = await prepare(actor, ticketId); if (p.err) return p.err;
      }
      const { repair, ticket, device } = p.t, rec = p.rec;
      const fresh = rec?.stage === "approved" ? now() - rec.approvedAt < APPROVAL_TTL_MS : rec?.stage === "running" ? now() - rec.startedAt < RUNNING_STUCK_MS : true;
      if (rec && BUSY.includes(rec.stage) && fresh && !(await stopped(repair, rec.requestedAt))) return no("already_requested");
      if (!(repair === LOCAL ? await stillFaulty(device.deviceId) : faulty(await reading(device.deviceId), repair))) return no("not_needed");
      const blocked = await stopped(repair);
      if (blocked) { if (repair === LOCAL) await fail(p.e, rec, actor, rec.stage, "kill_switch", { result: "stopped" }); return no(blocked); }
      if (repair === LOCAL) {   // the card's condition, asked of a copy: a repair the script would refuse gets no approval request
        const dry = renewDhcp(structuredClone((await machine(device.deviceId)).device));
        if (dry.status === "blocked") {
          const run = dry.status + ":" + dry.reason;
          if (!(await fail(p.e, { ...rec, run }, actor, "blocked", await whyFailed(device.deviceId, run), { result: "blocked" }))) return no("conflict");
          return { ok: true, stage: "blocked", simulated: true };
        }
      }
      if (await uncleared(device.deviceId, repair)) return no("spooler_checks_missing");
      if (ticket.state === "NEW") { const x = await desk.escalate(ticketId, ["approval_required"], "system", { suggestedFix: repair }); if (!x.ok) return no(x.error); }
      const next = step({ ticketId, deviceId: device.deviceId, repair, stage: "requested", requestedBy: actor.personId, requestedAt: now(), events: rec?.events, ...(repair === LOCAL ? { scenario: rec.scenario, leaf: rec.leaf, employeeId: rec.employeeId } : {}) }, actor, "requested");   // a new request carries no old escalation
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
        const blocked = await stopped(p.rec.repair, p.rec.requestedAt);
        if (blocked) { if (p.rec.repair === LOCAL) await fail(p.e, p.rec, actor, p.rec.stage, "kill_switch", { result: "stopped" }); return no(blocked); }
        try { await auditStrict({ type: "sim_repair_approve_intent", ts: now(), tenantId, ticketId, repair: p.rec.repair, actor: actor.personId }); } catch { return no("audit_unavailable"); }
      } else ev("sim_repair_rejected", { ticketId, repair: p.rec.repair, actor: actor.personId });
      const what = approve === true ? "approved" : "rejected";
      if (approve !== true && p.rec.repair === LOCAL) { if (!(await fail(p.e, p.rec, actor, what, "approval_rejected", { result: what }))) return no("conflict"); }
      else if (!(await save(p.e, ticketId, step({ ...p.rec, stage: what, ...(approve === true ? { approvedBy: actor.personId, approvedAt: now() } : {}) }, actor, what)))) return no("conflict");
      if (approve === true) ev("sim_repair_approved", { ticketId, repair: p.rec.repair, actor: actor.personId });
      if (approve === true || p.rec.repair !== LOCAL) await note(ticketId, actor, "repair " + p.rec.repair + " " + what);
      return { ok: true };
    },
    async run({ actor, ticketId, local = false }) {
      const p = await prepare(actor, ticketId, "approved"); if (p.err) return p.err;
      const { rec } = p, { repair, device, ticket } = p.t;
      if (!OPEN_STATES.includes(ticket.state)) return no("ticket_closed");
      if (now() - rec.approvedAt >= APPROVAL_TTL_MS) {
        if (repair === LOCAL) await fail(p.e, rec, actor, "expired", "approval_expired", { result: "expired" });
        return no("approval_expired");
      }
      if (repair === LOCAL) return local === true ? runLocal(actor, p) : no("local_execution_required");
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
      if (actor?.role === "employee") {   // only the person the ticket is about, only for the journey that waits for them
        const e = Number.isInteger(ticketId) ? await s.get(key(ticketId)) : null, rec = e?.value;
        if (!rec || rec.repair !== LOCAL || rec.employeeId !== actor.personId) return no("forbidden");
        if (rec.stage !== "awaiting_user") return no("bad_state");
        if (typeof works !== "boolean") return no("bad_request");
        const stage = works && await healthy(rec.deviceId, rec.adapter) ? "verified" : "not_verified";
        const next = { ...rec, employeeConfirmed: works };
        if (stage === "verified") { if (!(await save(e, ticketId, step({ ...next, stage }, actor, stage)))) return no("conflict"); }
        else if (!(await fail(e, next, actor, stage, works ? await whyFailed(rec.deviceId, null) : "employee_says_no", { result: stage, employeeConfirmed: works }))) return no("conflict");
        if (stage === "verified") await note(ticketId, actor, "employee confirmation (simulated): " + stage);
        ev("sim_repair_result", { ticketId, repair: LOCAL, result: stage });
        return { ok: true, stage };
      }
      const p = await prepare(actor, ticketId, "awaiting_user"); if (p.err) return p.err;
      if (p.t.repair === LOCAL) return no("forbidden");   // staff cannot answer for the employee
      if (typeof works !== "boolean") return no("bad_request");
      const stage = works && !faulty(await reading(p.t.device.deviceId), p.t.repair) ? "verified" : "not_verified";
      if (!(await save(p.e, ticketId, step({ ...p.rec, stage }, actor, stage)))) return no("conflict");
      await note(ticketId, actor, "employee check (simulated): " + stage);
      ev("sim_repair_result", { ticketId, repair: p.t.repair, result: stage });
      return { ok: true, stage };
    },
    /* the employee's own journeys: ticket number, repair and stage, nothing else */
    async mine({ actor }) {
      if (actor?.role !== "employee") return no("forbidden");
      const items = (await s.list("simjourney/")).map((e) => e.value).filter((r) => r.repair === LOCAL && r.employeeId === actor.personId).map((r) => ({ ticketId: r.ticketId, repair: r.repair, stage: r.stage, ...(r.escalation ? { escalated: true } : {}) }));
      return { ok: true, simulated: true, items: items.sort((a, b) => b.ticketId - a.ticketId) };
    },
    async close({ actor, ticketId }) {
      const p = await prepare(actor, ticketId, "verified"); if (p.err) return p.err;
      const isLocal = p.t.repair === LOCAL;
      if (isLocal && !(await healthy(p.t.device.deviceId, p.rec.adapter))) { await fail(p.e, p.rec, actor, "not_verified", await whyFailed(p.t.device.deviceId, null), { result: "not_verified", employeeConfirmed: p.rec.employeeConfirmed ?? null }); return no("not_verified"); }
      if (!isLocal && faulty(await reading(p.t.device.deviceId), p.t.repair)) { await save(p.e, ticketId, step({ ...p.rec, stage: "not_verified" }, actor, "not_verified")); return no("not_verified"); }
      const who = { actor: actor.role === "lead" ? "it_approver" : "l2_engineer" };
      if (p.t.ticket.state === "IN_PROGRESS_L2") { const r = await desk.resolveL2(ticketId, who); if (!r.ok) return no(r.error); }
      const now2 = await desk.get(ticketId);
      if (now2.record.state === "RESOLVED_L2") { const c = await desk.close(ticketId, { ...who, closure: { kind: "verified_simulated", by: actor.personId } }); if (!c.ok) return no(c.error); }
      else if (now2.record.state !== "CLOSED") return no("bad_state");
      if (!(await save(p.e, ticketId, step({ ...p.rec, stage: "closed" }, actor, "closed")))) return no("conflict");
      if (isLocal) await outcome(p.rec, "verified", p.rec.employeeConfirmed === true);
      ev("sim_repair_closed", { ticketId, repair: p.t.repair, actor: actor.personId });
      return { ok: true };
    },
    async view({ actor, names = {} }) {
      if (!staff(actor)) return no("forbidden");
      const employeeIds = new Set(); for (const id of Object.keys(names)) if (await isEmployee(id)) employeeIds.add(id);
      const who = (id) => (id ? names[id] || null : null), devs = await simulated(), hosts = new Map(devs.map((d) => [d.deviceId, d.hostname]));
      const records = new Map((await s.list("simjourney/")).map((e) => [e.value.ticketId, e.value])), seen = new Set(), items = [];
      const item = async (ticketId, deviceId, repair, rec, needsRepair) => {
        const g = await desk.get(ticketId); if (!g.ok) return;
        seen.add(ticketId);
        const state = g.record.state, halted = await stopped(repair, rec && ["requested", "approved"].includes(rec.stage) ? rec.requestedAt : undefined);
        // closed_manually: a person finished it at the desk, so it is not a verified repair
        items.push({ ticketId, deviceId, hostname: hosts.get(deviceId) || deviceId, repair, ticketState: state, needsRepair, stage: ["RESOLVED_L2", "CLOSED", "CLOSED_TIMEOUT"].includes(state) && !["verified", "closed"].includes(rec?.stage) ? "closed_manually" : rec?.stage || "open", halted: !!halted,
          requestedBy: who(rec?.requestedBy), approvedBy: who(rec?.approvedBy), mine: rec?.requestedBy === actor.personId, expired: rec?.stage === "approved" && now() - rec.approvedAt >= APPROVAL_TTL_MS,
          before: rec?.before ?? null, after: rec?.after ?? null, local: repair === LOCAL, leaf: rec?.leaf ?? null, escalation: rec?.escalation ?? null, events: (rec?.events || []).map((x) => ({ at: x.at, by: who(x.by), what: x.what })) });
      };
      for (const d of devs) for (const [repair, sc] of Object.entries(SIM_SCENARIOS)) {
        const ticketId = await alertTickets.ticketFor(d.deviceId, sc.metric); if (!ticketId) continue;
        await item(ticketId, d.deviceId, repair, records.get(ticketId), faulty(await reading(d.deviceId), repair));
      }
      for (const [ticketId, rec] of records) if (!seen.has(ticketId)) await item(ticketId, rec.deviceId, rec.repair, rec, rec.repair === LOCAL && (await machine(rec.deviceId))?.ticketId === ticketId && await stillFaulty(rec.deviceId));   // earlier journeys on the same device
      items.sort((a, b) => b.ticketId - a.ticketId);
      return { ok: true, simulated: true, employees: Object.entries(names).filter(([id]) => employeeIds.has(id)).map(([personId, name]) => ({ personId, name })), devices: devs.map((d) => ({ deviceId: d.deviceId, hostname: d.hostname })).sort((a, b) => a.hostname.localeCompare(b.hostname)), repairs: [...Object.keys(SIM_SCENARIOS), ...(engine ? [LOCAL] : [])], variants: engine ? [...LOCAL_SCENARIOS] : [], items };
    },
  };
}
