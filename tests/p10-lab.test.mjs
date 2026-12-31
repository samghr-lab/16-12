/* Lab repair bridge. Evidence: [simulated]. In-process, memory store, fake identities; no PowerShell. */
import { NO_KILL_SWITCH } from "../lib/platform/kill-switch.mjs";
import test from "node:test"; import assert from "node:assert/strict";
const CLEARED = async () => ({ no_job_in_progress: true, no_continuous_sender: true, no_repeated_crash: true, allowed_by_policy: true }); // P24: these tests are about the queue, not the spooler checks
import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createDeskApi } from "../lib/platform/desk-http.mjs";
import { createLabRepair, createLabRunnerApi } from "../lib/platform/lab-repair.mjs";
import { buildApp } from "../lib/platform/app.mjs";
import { injected } from "../tools/start.mjs";
import { world, T } from "./helpers/attack-world.mjs";

const TOKEN = "t".repeat(40);
async function stack() {
  const w = await world(), desk = createNativeDesk({ store: w.store, tenantId: T, now: w.now }), lab = createLabRepair({ spoolerChecks: CLEARED, killSwitch: NO_KILL_SWITCH, store: w.store, deskFor: () => desk, token: TOKEN, now: w.now });
  const api = createDeskApi({ deskFor: () => desk, lab, now: w.now, authorize: async (r) => ({ ok: true, tenantId: T, ...r.as }) }), runner = createLabRunnerApi({ lab }), P = w.P;
  const call = async (as, p, body) => { const r = await api({ as, method: body ? "POST" : "GET", path: "/api/desk/" + p, headers: {}, body: body ? JSON.stringify(body) : "" }); return { status: r.status, ...JSON.parse(r.body) }; };
  const run = async (p, body, headers = { "x-vd-lab-token": TOKEN }) => { const r = await runner({ method: "POST", path: "/api/lab/repair/" + p, headers, body: JSON.stringify(body || {}) }); return { status: r.status, ...JSON.parse(r.body) }; };
  const t = await desk.openRaw({ description: "printer", requester: { personId: P.emp }, openedBy: P.emp }); await desk.escalate(t.ticketId, ["needs_triage"]);
  return { w, desk, call, run, id: t.ticketId, emp: { actor: "employee", personId: P.emp }, tech: { actor: "l2_engineer", personId: P.tech1 }, lead: { actor: "it_approver", personId: P.lead1 }, self: { actor: "it_approver", personId: P.emp } };
}

test("P10-1 only a lead who is not the requester starts a run; the repair must be on the list; one pending run per ticket", async () => {
  const s = await stack(), p = `tickets/${s.id}/lab-run`;
  assert.equal((await s.call(s.emp, p, { repair: "spooler" })).status, 403);
  assert.equal((await s.call(s.tech, p, { repair: "spooler" })).status, 403);
  assert.equal((await s.call(s.self, p, { repair: "spooler" })).status, 403);
  assert.equal((await s.call(s.lead, p, { repair: "spooler; calc" })).status, 400);
  assert.equal((await s.call(s.lead, p, { repair: "spooler" })).status, 202);
  assert.equal((await s.call(s.lead, p, { repair: "audio" })).status, 409);
});
test("P10-2 the runner needs the token and no browser origin; a job is handed out once and answered once; the result never resolves the ticket; the employee sees none of it", async () => {
  const s = await stack(); await s.call(s.lead, `tickets/${s.id}/lab-run`, { repair: "spooler", consent: true });
  assert.equal((await s.run("claim", {}, {})).status, 401);
  assert.equal((await s.run("claim", {}, { "x-vd-lab-token": "x".repeat(40) })).status, 401);
  assert.equal((await s.run("claim", {}, { "x-vd-lab-token": TOKEN, origin: "http://evil.test" })).status, 401);
  const { job } = await s.run("claim"); assert.deepEqual(Object.keys(job).sort(), ["consent", "jobId", "repair"]); assert.equal((await s.run("claim")).job, null);
  const res = { jobId: job.jobId, status: "verified", reason: "ok", mode: "execute", evidence: "simulated" };
  assert.equal((await s.run("result", { ...res, status: "resolved" })).status, 400);
  assert.equal((await s.run("result", res)).status, 200);
  assert.equal((await s.run("result", res)).status, 404);
  const staff = await s.call(s.tech, `tickets/${s.id}`); assert.equal(staff.view.lab.runs[0].status, "verified"); assert.equal(staff.record.state, "IN_PROGRESS_L2");
  const mine = JSON.stringify(await s.call(s.emp, `tickets/${s.id}`)); assert.ok(!/lab|spooler/i.test(mine), mine);
});
test("P10-3 an old job is never handed out", async () => {
  const s = await stack(); await s.call(s.lead, `tickets/${s.id}/lab-run`, { repair: "spooler" }); s.w.clock.t += 11 * 60_000; assert.equal((await s.run("claim")).job, null);
});
test("P10-4 lab mode is refused in production and on a non-loopback host", async () => {
  for (const env of [{ VD_LAB_REPAIR: "1", VD_ENV: "production" }, { VD_LAB_REPAIR: "1", HOST: "0.0.0.0" }]) await assert.rejects(buildApp({ ...injected, env }), /refused/);
});
