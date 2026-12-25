/* P7 device telemetry. Evidence: [simulated] T0. (1) the platform route with a fake auth and the REAL telemetry service; (2) the REAL agent function Send-VdTelemetry (pwsh 7 on LINUX, synthetic facts) against a local
   HTTP server: the recorded request must carry a signature the platform's own verifier accepts. The COLLECTOR (Get-VdTelemetry) reads Windows CIM: here it can only be shown not to throw and to return nothing on Linux.
   Whether its numbers are right is a T1/T2 question (see docs/design/P7-telemetry-agent-design.md), NOT proven by this file. */
import test from "node:test"; import assert from "node:assert/strict"; import http from "node:http"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import crypto from "node:crypto"; import { spawn } from "node:child_process"; import { fileURLToPath } from "node:url";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createTelemetryService } from "../lib/platform/mon-telemetry.mjs"; import { createDeviceApi } from "../lib/platform/device-http.mjs"; import { requestString } from "../lib/platform/device-auth.mjs";
import { scopedStore } from "../lib/store/tenant-store.mjs"; import { PWSH } from "./helpers/ps-host.mjs";
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url))), DRV = path.join(ROOT, "agent/device/tests/Drive-DeviceAgent.ps1"), T = "acme-corp", DEV = "dv_" + "1".repeat(32);
const verifyBytes = (str, sigB64, pem) => crypto.verify("sha256", Buffer.from(str), { key: pem, dsaEncoding: "ieee-p1363" }, Buffer.from(sigB64, "base64"));
const mk = ({ telemetry = true } = {}) => { const store = createMemoryStore(), svc = createTelemetryService({ store, now: () => 1e12 }), seen = [], audit = [];
  const auth = { verify: async (r) => (r.headers["x-test-device"] === "ok" ? { ok: true, device: { tenantId: T, deviceId: DEV } } : { ok: false, reason: "unauthenticated" }) };
  const api = createDeviceApi({ auth, orders: {}, devices: {}, limiter: { hit: async () => ({ ok: true }) }, ...(telemetry ? { telemetry: svc, onTelemetry: async (x) => { seen.push(x); } } : {}), audit: (e) => audit.push(e) });
  const call = async (body, headers = { "x-test-device": "ok" }) => { const r = await api({ method: "POST", path: "/api/device/telemetry", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: JSON.parse(r.body) }; };
  return { call, svc, store, seen, audit }; };
test("P7-D1 route: authenticated device -> stored as source 'agent' with tenant+device from the AUTH (never the body); alerts reach onTelemetry", async () => {
  const w = mk(); const r = await w.call({ facts: { cpu_pct: 97, mem_pct: 40 }, tenantId: "evil-co", deviceId: "dv_" + "9".repeat(32), source: "synthetic" }); assert.deepEqual([r.status, r.body.ok], [200, true]);
  const f = await w.svc.fleet(T); assert.equal(f.devices.length, 1); assert.deepEqual([f.devices[0].deviceId, f.devices[0].source], [DEV, "agent"]); assert.equal((await w.svc.fleet("evil-co")).devices.length, 0);
  assert.equal(w.seen.length, 1); assert.equal(w.seen[0].tenantId, T); assert.equal(w.seen[0].alerts[0].metric, "cpu_pct");
});
test("P7-D2 route: unauthenticated -> 401 and nothing stored; empty/garbage facts -> 400; not configured -> 404 (an old platform stays harmless)", async () => {
  const w = mk(); assert.equal((await w.call({ facts: { cpu_pct: 5 } }, {})).status, 401); assert.equal((await w.svc.fleet(T)).devices.length, 0);
  for (const facts of [undefined, {}, { evil: 1 }, "x", [1], { cpu_pct: 400 }]) assert.equal((await w.call({ facts })).status, 400, JSON.stringify(facts)); assert.equal((await mk({ telemetry: false }).call({ facts: { cpu_pct: 5 } })).status, 404);
});
test("P7-D3 route: a failing onTelemetry (ticket creation down) never turns a stored reading into an error; it is audited", async () => {
  const store = createMemoryStore(), svc = createTelemetryService({ store, now: () => 1e12 }), audit = [];
  const api = createDeviceApi({ auth: { verify: async () => ({ ok: true, device: { tenantId: T, deviceId: DEV } }) }, orders: {}, devices: {}, limiter: { hit: async () => ({ ok: true }) }, telemetry: svc, onTelemetry: async () => { throw new Error("x"); }, audit: (e) => audit.push(e), now: () => 1 });
  const r = await api({ method: "POST", path: "/api/device/telemetry", headers: { "content-type": "application/json" }, body: JSON.stringify({ facts: { disk_used_pct: 99 } }) }); assert.equal(r.status, 200); assert.ok(audit.some((e) => e.type === "on_telemetry_failed")); assert.equal((await svc.fleet(T)).devices.length, 1);
});
const T2 = (n, fn) => test(n, { skip: PWSH ? false : "pwsh not available: agent transport NOT verified" }, fn);
const drive = (c) => new Promise((res, rej) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "vd-tel-")), f = path.join(d, "c.json"); fs.writeFileSync(f, JSON.stringify(c)); const p = spawn(PWSH, ["-NoProfile", "-File", DRV, "-CasePath", f], { env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: "1" } }); let o = "", e = ""; p.stdout.on("data", (b) => (o += b)); p.stderr.on("data", (b) => (e += b)); p.on("close", (code) => (code === 0 ? res(JSON.parse(o)) : rej(new Error(e + o)))); });
const recorder = () => new Promise((r) => { const got = []; const s = http.createServer((q, a) => { let b = ""; q.on("data", (x) => (b += x)); q.on("end", () => { got.push({ path: q.url, method: q.method, headers: q.headers, body: b }); a.writeHead(200, { "content-type": "application/json" }); a.end('{"ok":true}'); }); }); s.listen(0, "127.0.0.1", () => r({ s, got, url: "http://127.0.0.1:" + s.address().port })); });
T2("P7-D4 the REAL agent function sends a body whose signature the platform's verifier accepts, to the right path, with only the facts it was given; the platform then stores it", async () => {
  const rec = await recorder(); try {
    const facts = { cpu_pct: 91, mem_pct: 55, disk_used_pct: 70, uptime_days: 12, services: [{ name: "Spooler", state: "stopped" }, { name: "Dnscache", state: "running" }] };
    const out = await drive({ op: "telemetry", deviceId: DEV, url: rec.url, facts }); assert.equal(out.sent, true); assert.equal(rec.got.length, 1); const q = rec.got[0], h = q.headers;
    assert.deepEqual([q.method, q.path], ["POST", "/api/device/telemetry"]); const body = JSON.parse(q.body); assert.deepEqual(Object.keys(body).sort(), ["agentVersion", "facts"]); assert.deepEqual(body.facts, facts);
    const str = requestString({ method: "POST", path: "/api/device/telemetry", ts: h["x-vd-ts"], nonce: h["x-vd-nonce"], body: q.body }); assert.equal(verifyBytes(str, h["x-vd-sig"], out.publicKeyPem), true, "genuine PS signature verifies in Node");
    assert.equal(verifyBytes(requestString({ method: "POST", path: "/api/device/telemetry", ts: h["x-vd-ts"], nonce: h["x-vd-nonce"], body: q.body.replace("91", "10") }), h["x-vd-sig"], out.publicKeyPem), false, "a changed body breaks it");
    const svc = createTelemetryService({ store: createMemoryStore(), now: () => 1e12 }); assert.equal((await svc.ingest({ tenantId: T, deviceId: DEV, source: "agent", facts: body.facts })).alerts.map((a) => a.metric).sort().join(), "cpu_pct,service:Spooler");
  } finally { rec.s.close(); }
});
T2("P7-D5 nothing to send -> nothing sent (no empty request); a platform that is down or answers an error gives false and never throws; the collector never throws and returns a table", async () => {
  const rec = await recorder(); try { const e = await drive({ op: "telemetry", deviceId: DEV, url: rec.url, emptyFacts: true }); assert.equal(e.sent, false); assert.equal(rec.got.length, 0); assert.ok(e.collectedType === "Hashtable"); } finally { rec.s.close(); }
  const dead = await drive({ op: "telemetry", deviceId: DEV, url: "http://127.0.0.1:9", facts: { cpu_pct: 1 } }); assert.equal(dead.sent, false);
  if (process.platform !== "win32") assert.equal((await drive({ op: "telemetry", deviceId: DEV, url: "http://127.0.0.1:9", facts: { cpu_pct: 1 } })).collectedKeys.length, 0, "on Linux there is no CIM: nothing is invented");
});
test("P7-D6 static: the telemetry code is read-only and local: no Invoke-Expression, no new network client, no write cmdlet, only the four fixed service names; the cycle wraps it so a failure cannot stop the claim", () => {
  const a = fs.readFileSync(path.join(ROOT, "agent/device/VeloDesk-DeviceAgent.ps1"), "utf8"), t = a.slice(a.indexOf("# ---------- telemetry (P7)"), a.indexOf("# ---------- hardware inventory (P7)")).replace(/#.*$/gm, "");
  assert.ok(t.length > 500); assert.doesNotMatch(t, /Invoke-Expression|\biex\b|Start-Process|Set-|New-|Remove-|Stop-Service|Restart-|Invoke-WebRequest|Invoke-RestMethod|TcpClient|HttpListener|\[scriptblock\]/i);
  assert.match(t, /\$TelemetryServices=@\('Spooler','Dnscache','W32Time','WinDefend'\)/); assert.doesNotMatch(t, /\[double\]\[math\]|\.\d+\)/); assert.match(a, /try\{ \[void\]\(Send-VdTelemetry \$cfg \$key \(Get-VdTelemetry\)\) \}catch\{\}/);
  const cyc = a.slice(a.indexOf("function Invoke-VdCycle")); assert.ok(cyc.indexOf("Send-VdTelemetry") < cyc.indexOf("/api/device/claim"), "telemetry goes before claim and can never block it");
});
