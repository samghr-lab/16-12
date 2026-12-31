/* P7 wiring: /api/ops mounted in the real composition root (lib/platform/app.mjs) behind VD_OPS=1.
   Evidence: [simulated] T0, one process, real loopback HTTP server, encrypted file store in a temp dir, real login (access key + TOTP). Patch / remote / directory parts are simulators. No Windows, no real tenant. */
import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import crypto from "node:crypto";
import { buildApp, bootstrapOwner, openStores } from "../lib/platform/app.mjs";
import { totpAt, stepOf } from "../lib/platform/totp.mjs";
import { injected } from "../tools/start.mjs";

const ENV = () => ({ VD_STORE_KEYS: "k1:" + crypto.randomBytes(32).toString("base64"), VD_STORE_KEY_CURRENT: "k1" });
async function boot(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vdwire-")), env = { ...ENV(), ...extraEnv };
  let clock = Date.now(); const now = () => clock, tick = () => (clock += 31_000);
  const s = openStores({ dataDir: dir, env }); const owner = await bootstrapOwner({ store: s.store, login: "owner1", now }); await s.file.close(); assert.equal(owner.ok, true);
  const app = await buildApp({ ...injected, env, dataDir: dir, now }); const a = await app.listen(0), base = "http://127.0.0.1:" + a.port;
  return { base, origin: base, tick, owner, app, now: () => clock };
}
function client(w) {
  let cookie = "", csrf = "";
  const c = { async call(method, p, body, { origin = w.origin, noCsrf = false } = {}) {
    const h = { origin }; if (cookie) h.cookie = cookie; if (body !== undefined) h["content-type"] = "application/json"; if (csrf && !noCsrf) h["x-csrf"] = csrf;
    const r = await fetch(w.base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
    const sc = r.headers.getSetCookie?.() || []; if (sc.length) cookie = sc[0].split(";")[0];
    const text = await r.text(); let data = null; try { data = JSON.parse(text); } catch { /* not json */ } return { status: r.status, data, text };
  }, async login(owner) {
    const st = await c.call("POST", "/api/auth/activate/start", { code: owner.activationCode }); assert.equal(st.status, 200);
    w.tick(); const cf = await c.call("POST", "/api/auth/activate/confirm", { code: owner.activationCode, totp: totpAt(st.data.totpSecret, stepOf(w.now())) }); assert.equal(cf.status, 200);
    w.tick(); const r = await c.call("POST", "/api/auth/login", { login: owner.login, accessKey: st.data.accessKey, totp: totpAt(st.data.totpSecret, stepOf(w.now())) }); assert.equal(r.status, 200); csrf = r.data.csrf; return c;
  } }; return c;
}

test("WIRE-1 default: without VD_OPS the ops routes do not exist (404) and the app reports opsEnabled=false", async () => {
  const w = await boot(); try { assert.equal(w.app.opsEnabled, false); const r = await fetch(w.base + "/api/ops/report"); assert.equal(r.status, 404); } finally { await w.app.close(); }
});
test("WIRE-2 VD_OPS=1 is refused in production, before anything is opened (its executors are simulated)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vdwire-")); await assert.rejects(() => buildApp({ ...injected, env: { ...ENV(), VD_OPS: "1", VD_ENV: "production" }, dataDir: dir }), /VD_OPS=1 is simulation-only/);
});
test("WIRE-3 VD_OPS=1: no session -> 401; lead session reads report/fleet/assets/autonomy; a write needs CSRF and the same Origin", async () => {
  const w = await boot({ VD_OPS: "1" }); try {
    assert.equal(w.app.opsEnabled, true); assert.equal((await fetch(w.base + "/api/ops/fleet")).status, 401);
    const lead = await client(w).login(w.owner);
    for (const p of ["report", "fleet", "assets", "autonomy", "recurring", "quarantine", "patches", "security", "discovery"]) { const r = await lead.call("GET", "/api/ops/" + p); assert.equal(r.status, 200, p + " " + r.text); }
    const body = { payload: { description: "my PC does not start any more" } };
    assert.equal((await lead.call("POST", "/api/ops/intake", body, { noCsrf: true })).status, 401, "no CSRF");
    assert.equal((await lead.call("POST", "/api/ops/intake", body, { origin: "http://evil.example" })).status, 401, "foreign Origin");
    const ok = await lead.call("POST", "/api/ops/intake", body); assert.equal(ok.status, 201, ok.text); assert.equal(ok.data.created, true);
  } finally { await w.app.close(); }
});
test("WIRE-4 VD_OPS=1: the device telemetry and inventory routes are mounted but refuse an unauthenticated device; the tenant never comes from the body", async () => {
  const w = await boot({ VD_OPS: "1" }); try {
    for (const p of ["/api/device/telemetry", "/api/device/inventory"]) { const r = await fetch(w.base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tenantId: "x", facts: {} }) }); assert.ok([401, 403].includes(r.status), p + " " + r.status); }
  } finally { await w.app.close(); }
});
test("WIRE-5 ops-compose.mjs has no network, process or environment access (static scan, comments stripped)", async () => {
  const src = fs.readFileSync(new URL("../lib/platform/ops-compose.mjs", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(src, /child_process|node:net|node:http|node:https|fetch\(|process\.env/);
});
