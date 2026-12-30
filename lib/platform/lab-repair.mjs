/* LAB ONLY bridge: ticket -> repair card -> runner on a test machine -> result back on the ticket. OFF unless VD_LAB_REPAIR=1 (app.mjs refuses it in production and on a non-loopback host).
   It is NOT the agent order channel: it grants nothing there, never touches OWNER_CONFIRMED, and nothing is automatic: a lead (never the requester) starts each run.
   The server sends the runner a repair ID from a fixed list, never a command. A result never resolves a ticket by itself. */
import { isHalted } from "./kill-switch.mjs";
import crypto from "node:crypto";
import { REPAIR_CARDS } from "./repair-cards.mjs";
import { redact } from "../business/redact.mjs";
import { spoolerCleared } from "./spooler-checks.mjs";

const JOB_TTL_MS = 10 * 60_000, STATES = ["ESCALATED_L2", "IN_PROGRESS_L2"];
const STATUS = new Set(["planned", "blocked", "not_needed", "verified", "needs_user_confirmation", "no_effect", "failed", "rolled_back", "rollback_failed", "undone", "nothing_to_undo"]);
const REASON = /^[A-Za-z0-9_:-]{1,80}$/, JOB = /^lj_[0-9a-f]{32}$/;
const sha = (x) => crypto.createHash("sha256").update(String(x)).digest();

export function createLabRepair({ store, deskFor, token, now = () => Date.now(), audit = () => {}, killSwitch, spoolerChecks = async () => null } = {}) {
  if (typeof killSwitch?.check !== "function" || typeof killSwitch.admit !== "function") throw new Error("lab repair: killSwitch is required");
  if (!store || !deskFor || typeof token !== "string" || token.length < 32) throw new Error("lab repair: store, deskFor and a runner token of 32+ characters are required");
  const ev = (type, d) => { try { audit({ type, ts: now(), ...d }); } catch { /* never changes a decision */ } };
  const no = (error, status = 409) => ({ ok: false, error, status });
  const iso = () => new Date(now()).toISOString();
  const note = (desk, ticketId, run) => desk.patch(ticketId, (t) => { t.labRuns = (t.labRuns || []).filter((r) => r.jobId !== run.jobId).concat(run).slice(-20); });
  const halted = (tenantId, fixId) => killSwitch.check({ tenantId, fixId });
  /* no source of checks is wired into the platform, so a spooler run is refused */
  const uncleared = async (tenantId, ticketId, repair) => { if (repair !== "spooler") return false; try { return !spoolerCleared(await spoolerChecks({ tenantId, ticketId })); } catch { return true; } };
  return {
    runnerAllowed: (presented) => typeof presented === "string" && crypto.timingSafeEqual(sha(presented), sha(token)),
    async request({ tenantId, ticketId, repair, consent, personId }) {
      if (!Object.prototype.hasOwnProperty.call(REPAIR_CARDS, repair)) return no("unknown_repair", 400);
      const desk = deskFor(tenantId), g = await desk.get(ticketId); if (!g.ok) return no("not_found", 404);
      const t = g.record, askedAt = now();
      if ((await halted(tenantId, repair)).stopped) return no("kill_switch");
      if (!STATES.includes(t.state)) return no("ticket_not_ready");
      if (personId === t.requester?.personId || personId === t.openedBy) return no("self_approval", 403);
      if ((t.labRuns || []).some((r) => r.status === "queued" && now() - Date.parse(r.at) < JOB_TTL_MS)) return no("run_already_pending");
      if (await uncleared(tenantId, ticketId, repair)) return no("spooler_checks_missing");
      if (t.state === "ESCALATED_L2") { const k = await desk.takeL2(ticketId, { actor: "l2_engineer" }); if (!k.ok) return no(k.error); }
      const jobId = "lj_" + crypto.randomBytes(16).toString("hex");
      if (isHalted(await halted(tenantId, repair), askedAt)) return no("kill_switch");
      if (!(await store.putIfNew("labjob/" + jobId, { askedAt, jobId, tenantId, ticketId, repair, consent: consent === true, state: "queued", createdAt: now() }))) return no("unavailable", 503);
      const n = await note(desk, ticketId, { jobId, repair, status: "queued", reason: null, approvedBy: personId, at: iso() }); if (!n.ok) return no(n.error);
      ev("lab_run_requested", { tenantId, ticketId, repair, approver: personId });
      return { ok: true, jobId };
    },
    /* one job, handed out once; an old one is never run */
    async claim() {
      for (const e of (await store.list("labjob/")).sort((a, b) => a.value.createdAt - b.value.createdAt)) {
        if (e.value.state !== "queued" || now() - e.value.createdAt >= JOB_TTL_MS) continue;
        const k = await halted(e.value.tenantId, e.value.repair);
        const asked = e.value.askedAt ?? e.value.createdAt;
        if (isHalted(k, asked)) { if (k.scope !== "unknown") await store.putIfMatch(e.key, { ...e.value, state: "cancelled" }, e.etag); continue; }
        if (await uncleared(e.value.tenantId, e.value.ticketId, e.value.repair)) { await store.putIfMatch(e.key, { ...e.value, state: "cancelled" }, e.etag); continue; }
        if (!(await store.putIfMatch(e.key, { ...e.value, state: "claimed" }, e.etag))) continue;
        const gate = await killSwitch.admit({ tenantId: e.value.tenantId, fixId: e.value.repair, askedAt: asked }); // last step: the hand-out is committed against the switch itself
        if (!gate.ok) { const c = await store.get(e.key); if (c && c.value.state === "claimed") await store.putIfMatch(e.key, { ...c.value, state: gate.scope === "unknown" ? "queued" : "cancelled" }, c.etag); continue; }
        const { jobId, repair, consent } = e.value; return { jobId, repair, consent };
      }
      return null;
    },
    async submit({ jobId, status, reason, mode, evidence }) {
      if (!JOB.test(String(jobId)) || !STATUS.has(status) || !REASON.test(String(reason)) || mode !== "execute" || !["simulated", "real"].includes(evidence)) return no("bad_result", 400);
      const e = await store.get("labjob/" + jobId); if (!e || e.value.state !== "claimed") return no("unknown_job", 404);
      if (!(await store.putIfMatch("labjob/" + jobId, { ...e.value, state: "done" }, e.etag))) return no("conflict");
      const { tenantId, ticketId, repair } = e.value, desk = deskFor(tenantId), g = await desk.get(ticketId); if (!g.ok) return no("not_found", 404);
      const prev = (g.record.labRuns || []).find((r) => r.jobId === jobId) || {};
      await note(desk, ticketId, { ...prev, jobId, repair, status, reason: redact(String(reason), {}).text || "redacted", evidence, finishedAt: iso() });
      ev("lab_run_result", { tenantId, ticketId, repair, status, evidence });
      return { ok: true };
    },
  };
}

/* runner side only. No session, no cookie: a shared lab token in x-vd-lab-token; the server listens on loopback in lab mode. */
export function createLabRunnerApi({ lab }) {
  const json = (status, body) => ({ status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }, body: JSON.stringify(body) });
  return async function handle(req = {}) {
    const route = String(req.path || "").split("?")[0].replace(/\/+$/, "");
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    if (req.headers?.origin !== undefined || !lab.runnerAllowed(req.headers?.["x-vd-lab-token"])) return json(401, { error: "unauthorized" });
    let b; try { b = req.body ? JSON.parse(req.body) : {}; } catch { return json(400, { error: "bad_request" }); }
    try {
      if (route === "/api/lab/repair/claim") return json(200, { job: await lab.claim() });
      if (route === "/api/lab/repair/result") { const r = await lab.submit(b || {}); return r.ok ? json(200, { ok: true }) : json(r.status, { ok: false, error: r.error }); }
      return json(404, { error: "not_found" });
    } catch { return json(500, { error: "internal_error" }); }
  };
}
