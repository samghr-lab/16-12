/* Rate limit on /api/ops. Evidence: [simulated] handler with the real store-based limiter, memory store, fake clock; plus one run on the composed loopback server. */
import test from "node:test"; import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createLimiter } from "../lib/platform/ratelimit.mjs"; import { createOpsApi, OPS_LIMITS } from "../lib/platform/ops-http.mjs";
import { boot, client } from "./helpers/app-harness.mjs";

const mk = ({ limiter } = {}) => {
  const clock = { t: 1e12 }, seen = { auth: 0, ticks: 0 };
  const sessions = { a: { ok: true, tenantId: "co-a", actor: "it_approver", personId: "p-a" }, b: { ok: true, tenantId: "co-a", actor: "it_approver", personId: "p-b" }, c: { ok: true, tenantId: "co-b", actor: "it_approver", personId: "p-c" } };
  const api = createOpsApi({ limiter: limiter ?? createLimiter({ store: createMemoryStore(), now: () => clock.t }), authorize: async (r) => { seen.auth++; return sessions[r.headers.s] || { ok: false }; },
    opsFor: () => ({ autonomy: async () => [], sd: { tick: async () => { seen.ticks++; return { ok: true, sla: { applied: 0 } }; } } }) });
  const call = (s, { ip = "10.0.0.1", method = "GET", path = "/api/ops/autonomy" } = {}) => api({ method, path, ip, headers: { s }, body: "" });
  return { clock, seen, call };
};

test("P36-1 one person is limited with 429 and retry-after; another person is not; the window resets", async () => {
  const w = mk(); for (let i = 0; i < OPS_LIMITS.subject.max; i++) assert.equal((await w.call("a")).status, 200, "call " + i);
  const r = await w.call("a"); assert.equal(r.status, 429); assert.equal(JSON.parse(r.body).error, "rate_limited"); assert.ok(Number(r.headers["retry-after"]) >= 1);
  assert.equal((await w.call("b")).status, 200); w.clock.t += OPS_LIMITS.subject.windowMs; assert.equal((await w.call("a")).status, 200);
});
test("P36-2 unauthenticated floods are stopped by address BEFORE the session is looked up", async () => {
  const w = mk(); for (let i = 0; i < OPS_LIMITS.ip.max; i++) assert.equal((await w.call("nobody")).status, 401);
  const before = w.seen.auth; assert.equal((await w.call("nobody")).status, 429); assert.equal(w.seen.auth, before);
  assert.equal((await w.call("a", { ip: "10.0.0.2" })).status, 200);
});
test("P36-3 the manual tick is limited per company, not per person; other companies are not affected", async () => {
  const w = mk(), tick = (s) => w.call(s, { method: "POST", path: "/api/ops/tick" });
  for (let i = 0; i < OPS_LIMITS.tick.max; i++) assert.equal((await tick(i % 2 ? "a" : "b")).status, 200);
  assert.equal((await tick("b")).status, 429); assert.equal(w.seen.ticks, OPS_LIMITS.tick.max); assert.equal((await tick("c")).status, 200);
});
test("P36-4 a broken limiter refuses (503), it never lets calls through unmetered", async () => {
  const w = mk({ limiter: { hit: async () => { throw new Error("store down"); } } }); const r = await w.call("a"); assert.equal(r.status, 503); assert.equal(w.seen.auth, 0);
});
test("P36-5 the composed server really wires the limiter", async () => {
  const w = await boot({ VD_OPS: "1" });
  try { const c = client(w); let last = 0; for (let i = 0; i <= OPS_LIMITS.ip.max; i++) last = (await c.call("GET", "/api/ops/autonomy")).status; assert.equal(last, 429); } finally { await w.app.close(); }
});
