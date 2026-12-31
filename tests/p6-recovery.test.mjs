/* P6-A: owner/account recovery codes over the real http app (loopback, encrypted file store in a temp dir, fake clock).
   Evidence: [simulated] one process, no Windows. */
import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import crypto from "node:crypto";
import { buildApp, bootstrapOwner, openStores } from "../lib/platform/app.mjs";
import { totpAt, stepOf } from "../lib/platform/totp.mjs";
import { RECOVERY_COUNT } from "../lib/platform/accounts.mjs";
import { injected } from "../tools/start.mjs";

const ENV = () => ({ VD_STORE_KEYS: "k1:" + crypto.randomBytes(32).toString("base64"), VD_STORE_KEY_CURRENT: "k1" });
async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vdp6-")), env = ENV(); let clock = Date.now(); const now = () => clock, tick = () => (clock += 31_000);
  const s = openStores({ dataDir: dir, env }); const owner = await bootstrapOwner({ store: s.store, login: "owner1", now }); await s.file.close(); assert.equal(owner.ok, true);
  const app = await buildApp({ ...injected, env, dataDir: dir, now }); const a = await app.listen(0), base = "http://127.0.0.1:" + a.port;
  const call = async (p, body, origin = base) => { const r = await fetch(base + p, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) }); let data = null; try { data = await r.json(); } catch { /* none */ } return { status: r.status, data }; };
  const activate = async (code) => { const st = await call("/api/auth/activate/start", { code }); assert.equal(st.status, 200); tick(); const cf = await call("/api/auth/activate/confirm", { code, totp: totpAt(st.data.totpSecret, stepOf(clock)) }); assert.equal(cf.status, 200, JSON.stringify(cf.data)); return { key: st.data.accessKey, secret: st.data.totpSecret, codes: cf.data.recoveryCodes }; };
  const session = async (l, k, sec) => { tick(); const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ login: l, accessKey: k, totp: totpAt(sec, stepOf(clock)) }) }); return r.headers.getSetCookie()[0].split(";")[0]; };
  const whoami = async (cookie) => { const r = await fetch(base + "/api/app/status", { headers: { cookie } }); return (await r.json()).user || null; };
  const login = async (l, k, sec) => { tick(); return call("/api/auth/login", { login: l, accessKey: k, totp: totpAt(sec, stepOf(clock)) }); };
  return { owner, call, activate, login, session, whoami, tick, base, app, dir };
}

test("P6-R1 activation issues distinct single-use recovery codes, shown once; login still works", async () => {
  const w = await boot(); const a = await w.activate(w.owner.activationCode);
  assert.equal(a.codes.length, RECOVERY_COUNT); assert.equal(new Set(a.codes).size, RECOVERY_COUNT); assert.ok(a.codes.every((c) => c.length >= 21));
  assert.equal((await w.login("owner1", a.key, a.secret)).status, 200);
  await w.app.close?.();
});

test("P6-R2 a wrong or unknown code answers exactly like an unknown login, and 5 failures lock the account", async () => {
  const w = await boot(); const a = await w.activate(w.owner.activationCode);
  const bad = await w.call("/api/auth/recover", { login: "owner1", recoveryCode: "nope" }), ghost = await w.call("/api/auth/recover", { login: "nobody", recoveryCode: a.codes[0] });
  assert.deepEqual([bad.status, bad.data], [ghost.status, ghost.data]); assert.equal(bad.status, 401);
  for (let i = 0; i < 5; i++) await w.call("/api/auth/recover", { login: "owner1", recoveryCode: "x" + i });
  const locked = await w.call("/api/auth/recover", { login: "owner1", recoveryCode: a.codes[0] }); assert.equal(locked.status, 401, "locked: even the right code is refused");
  await w.app.close?.();
});

test("P6-R3 a right code restarts activation: old key+TOTP die, new ones work, new codes are issued, the used and old codes are dead", async () => {
  const w = await boot(); const a = await w.activate(w.owner.activationCode);
  const r = await w.call("/api/auth/recover", { login: "owner1", recoveryCode: a.codes[2] }); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.ok(r.data.activationCode);
  assert.equal((await w.login("owner1", a.key, a.secret)).status, 401, "old secrets stopped at once");
  assert.equal((await w.call("/api/auth/recover", { login: "owner1", recoveryCode: a.codes[2] })).status, 401, "single use (account is no longer active)");
  const b = await w.activate(r.data.activationCode); assert.notEqual(b.secret, a.secret); assert.notEqual(b.key, a.key);
  assert.equal((await w.login("owner1", b.key, b.secret)).status, 200);
  assert.equal(b.codes.length, RECOVERY_COUNT); assert.ok(!b.codes.some((c) => a.codes.includes(c)));
  assert.equal((await w.call("/api/auth/recover", { login: "owner1", recoveryCode: a.codes[0] })).status, 401, "a code from the previous set no longer works");
  await w.app.close?.();
});

test("P6-R4 the route needs the configured Origin and the plaintext codes are not in the data directory", async () => {
  const w = await boot(); const a = await w.activate(w.owner.activationCode);
  assert.equal((await w.call("/api/auth/recover", { login: "owner1", recoveryCode: a.codes[0] }, "https://evil.example")).status, 403);
  const blob = fs.readdirSync(w.dir, { recursive: true }).map((f) => { try { return fs.readFileSync(path.join(w.dir, f)).toString("latin1"); } catch { return ""; } }).join("\n");
  assert.ok(!a.codes.some((c) => blob.includes(c)), "no plaintext recovery code on disk (the store is encrypted and keeps only SHA-256)");
  await w.app.close?.();
});

test("P6-R5 a recovery revokes the sessions the person already holds (a stolen session stops working), without touching the response shape", async () => {
  const w = await boot(); const a = await w.activate(w.owner.activationCode);
  const cookie = await w.session("owner1", a.key, a.secret); assert.ok(await w.whoami(cookie), "the session works before the recovery");
  const r = await w.call("/api/auth/recover", { login: "owner1", recoveryCode: a.codes[0] }); assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.data).sort(), ["activationCode", "expiresAt", "login", "ok"], "no tenant or person id leaks to the caller");
  assert.equal(await w.whoami(cookie), null, "the old session is dead");
  await w.app.close?.();
});

test("P6-R6 if the side effect before the commit fails or throws, the account is untouched and the same recovery code still works (no lock-out)", async () => {
  const { createAccounts } = await import("../lib/platform/accounts.mjs");
  const m = new Map(); let n = 0;
  const store = { async get(k) { const e = m.get(k); return e ? { value: structuredClone(e.value), etag: e.etag } : null; },
    async putIfNew(k, v) { if (m.has(k)) return false; m.set(k, { value: structuredClone(v), etag: ++n }); return true; },
    async putIfMatch(k, v, et) { const e = m.get(k); if (!e || e.etag !== et) return false; m.set(k, { value: structuredClone(v), etag: ++n }); return true; } };
  let clock = Date.now(); const now = () => clock;
  const acc = createAccounts({ store, persons: { getActive: async () => ({ id: "p1" }) }, now });
  const inv = await acc.invite({ tenantId: "t1", personId: "p1", login: "owner1", actor: "test", recoveryEligible: true }); assert.equal(inv.ok, true);
  const st = await acc.activateStart(inv.activationCode); clock += 31_000;
  const cf = await acc.activateConfirm(inv.activationCode, totpAt(st.totpSecret, stepOf(clock))); assert.equal(cf.ok, true);
  const [c0] = cf.recoveryCodes;
  for (const hook of [async () => false, async () => { throw new Error("store down"); }]) {
    const r = await acc.recover({ login: "owner1", recoveryCode: c0, beforeCommit: hook }); assert.deepEqual([r.ok, r.reason], [false, "not_committed"]);
    clock += 31_000; assert.equal((await acc.login({ login: "owner1", accessKey: st.accessKey, totp: totpAt(st.totpSecret, stepOf(clock)) })).ok, true, "old credentials still work: nothing was changed");
  }
  const seen = []; const ok = await acc.recover({ login: "owner1", recoveryCode: c0, beforeCommit: async (x) => { seen.push(x); return true; } });
  assert.equal(ok.ok, true, "the same code is still valid after the failed attempts"); assert.deepEqual(seen, [{ tenantId: "t1", personId: "p1" }]); assert.ok(!("tenantId" in ok) && !("personId" in ok));
});

test("P6-R7 the activation-code index is written before the account changes: if that write fails, nothing changed and the code still works", async () => {
  const { createAccounts } = await import("../lib/platform/accounts.mjs");
  const m = new Map(); let n = 0, failIndex = false;
  const store = { async get(k) { const e = m.get(k); return e ? { value: structuredClone(e.value), etag: e.etag } : null; },
    async putIfNew(k, v) { if (failIndex && k.startsWith("acctcode/")) return false; if (m.has(k)) return false; m.set(k, { value: structuredClone(v), etag: ++n }); return true; },
    async putIfMatch(k, v, et) { const e = m.get(k); if (!e || e.etag !== et) return false; m.set(k, { value: structuredClone(v), etag: ++n }); return true; } };
  let clock = Date.now(); const now = () => clock; const acc = createAccounts({ store, persons: { getActive: async () => ({ id: "p1" }) }, now });
  const inv = await acc.invite({ tenantId: "t1", personId: "p1", login: "owner1", actor: "test", recoveryEligible: true }); const st = await acc.activateStart(inv.activationCode); clock += 31_000;
  const cf = await acc.activateConfirm(inv.activationCode, totpAt(st.totpSecret, stepOf(clock))); const [c0] = cf.recoveryCodes;
  failIndex = true; const bad = await acc.recover({ login: "owner1", recoveryCode: c0 }); assert.deepEqual([bad.ok, bad.reason], [false, "not_committed"]);
  clock += 31_000; assert.equal((await acc.login({ login: "owner1", accessKey: st.accessKey, totp: totpAt(st.totpSecret, stepOf(clock)) })).ok, true, "account untouched");
  failIndex = false; const ok = await acc.recover({ login: "owner1", recoveryCode: c0 }); assert.equal(ok.ok, true); assert.equal((await acc.activateStart(ok.activationCode)).ok, true);
});

test("P6-R8 only the owner gets recovery codes: an account invited without recoveryEligible gets none and recover is refused; re-inviting the owner keeps the flag", async () => {
  const { createAccounts } = await import("../lib/platform/accounts.mjs");
  const m = new Map(); let n = 0;
  const store = { async get(k) { const e = m.get(k); return e ? { value: structuredClone(e.value), etag: e.etag } : null; },
    async putIfNew(k, v) { if (m.has(k)) return false; m.set(k, { value: structuredClone(v), etag: ++n }); return true; },
    async putIfMatch(k, v, et) { const e = m.get(k); if (!e || e.etag !== et) return false; m.set(k, { value: structuredClone(v), etag: ++n }); return true; } };
  let clock = Date.now(); const now = () => clock; const acc = createAccounts({ store, persons: { getActive: async () => ({}) }, now });
  const act = async (inv) => { const st = await acc.activateStart(inv.activationCode); clock += 31_000; return acc.activateConfirm(inv.activationCode, totpAt(st.totpSecret, stepOf(clock))); };
  const emp = await act(await acc.invite({ tenantId: "t1", personId: "p2", login: "emp1", actor: "lead" })); assert.equal(emp.ok, true); assert.deepEqual(emp.recoveryCodes, []);
  assert.equal((await acc.recover({ login: "emp1", recoveryCode: "anything" })).ok, false);
  const own = await act(await acc.invite({ tenantId: "t1", personId: "p1", login: "owner1", actor: "bootstrap", recoveryEligible: true })); assert.equal(own.recoveryCodes.length, RECOVERY_COUNT);
  const again = await act(await acc.invite({ tenantId: "t1", personId: "p1", login: "owner1", actor: "someone" })); assert.equal(again.recoveryCodes.length, RECOVERY_COUNT, "a re-invite does not drop the owner's eligibility");
});
