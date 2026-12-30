/* The whole journey in one command: a real platform server on 127.0.0.1 with a temporary data folder, driven ONLY over HTTP, and one line per link: PASS or FAIL.
     node tools/journey.mjs                  repairs run in SIMULATION (needs PowerShell)
     node tools/journey.mjs --real=audio     that one repair runs for real on THIS Windows machine (test machine, elevated)
     node tools/journey.mjs --keep           leave the server and a simulated runner up, and print logins to click through in a browser
   The device agent here is played by Node (same protocol and signatures), NOT the Windows agent. No deployment, no data kept (unless --keep, until Ctrl+C). */
import crypto from "node:crypto";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { openStores, bootstrapOwner, buildApp } from "../lib/platform/app.mjs";
import { injected } from "./start.mjs";
import { pollOnce } from "./lab-runner.mjs";
import { totpAt, stepOf, unbase32 } from "../lib/platform/totp.mjs";
import { newDeviceKey, signResult } from "../lib/integrity/signed-result.mjs";
import { requestString } from "../lib/platform/device-auth.mjs";
import { SCHEMA_V4, DNS_NAMES } from "../lib/fix/result-v4.mjs";
import { byId } from "../lib/fix/catalog.mjs";

const keep = process.argv.includes("--keep"), real = new Set((process.argv.find((a) => a.startsWith("--real="))?.slice(7) || "").split(",").filter(Boolean));
const results = [];
async function link(name, fn) {
  try { const note = await fn(); results.push({ name, ok: true }); console.log("PASS  " + name + (note ? "  — " + note : "")); }
  catch (e) { if (e.closed) { results.push({ name, ok: null }); console.log("CLOSED " + name + "  — " + e.message); return; } results.push({ name, ok: false }); console.log("FAIL  " + name + "  — " + String(e.message || e).slice(0, 300)); }
}
const want = (cond, msg) => { if (!cond) throw new Error(msg); };

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "vd-journey-")), token = crypto.randomBytes(32).toString("base64url");
const env = { VD_STORE_KEYS: "k1:" + crypto.randomBytes(32).toString("base64"), VD_STORE_KEY_CURRENT: "k1", VD_DATA_DIR: dataDir, HOST: "127.0.0.1", PORT: process.env.PORT || "0", VD_OPS: "1", VD_LAB_REPAIR: "1", VD_LAB_RUNNER_TOKEN: token };
let boot; { const s = openStores({ dataDir, env }); boot = await bootstrapOwner({ store: s.store, login: "owner1", name: "Owner" }); await s.file.close(); }
const app = await buildApp({ ...injected, env, dataDir });
const BASE = "http://127.0.0.1:" + (await app.listen(Number(env.PORT))).port;

/* ---- a browser-like client per person ---- */
const lastStep = new Map();
async function totp(secret) {
  for (;;) { const now = stepOf(Date.now()), next = Math.max(now - 1, (lastStep.get(secret) ?? -1) + 1); if (next <= now + 1) { lastStep.set(secret, next); return totpAt(secret, next); } await new Promise((ok) => setTimeout(ok, 1000)); }
}
function client() {
  const c = { cookie: "", csrf: "", secret: "", login: "", key: "" };
  c.call = async (p, body, method = body === undefined ? "GET" : "POST", ok = true) => {
    const headers = { origin: BASE, ...(c.cookie ? { cookie: c.cookie } : {}), ...(method !== "GET" ? { "content-type": "application/json", "x-csrf": c.csrf } : {}) };
    const r = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get("set-cookie"); if (set) c.cookie = set.split(";")[0];
    const data = await r.json().catch(() => ({}));
    if (ok) want(r.ok, method + " " + p + " -> " + r.status + " " + JSON.stringify(data));
    return { status: r.status, ...data };
  };
  c.activate = async (code) => {
    const s = await c.call("/api/auth/activate/start", { code }); c.login = s.login; c.key = s.accessKey; c.secret = s.totpSecret;
    await c.call("/api/auth/activate/confirm", { code, totp: await totp(c.secret) });
    const l = await c.call("/api/auth/login", { login: c.login, accessKey: c.key, totp: await totp(c.secret) }); c.csrf = l.csrf;
  };
  c.stepUp = async () => c.call("/api/auth/step-up", { totp: await totp(c.secret) });
  return c;
}
const owner = client(), lead = client(), tech = client(), emp = client(), visitor = client();
let signupCode, tenantId, empId, deviceId, ticketId, dnsTicket, deviceKey;

/* ---- the device: enrolled key, signed requests ---- */
const device = async (p, obj) => {
  const body = JSON.stringify(obj || {}), ts = String(Date.now()), nonce = crypto.randomBytes(16).toString("base64url");
  const sig = crypto.sign("sha256", Buffer.from(requestString({ method: "POST", path: p, ts, nonce, body })), { key: deviceKey.privateKeyPem, dsaEncoding: "ieee-p1363" }).toString("base64url");
  const r = await fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", "x-vd-device": deviceId, "x-vd-ts": ts, "x-vd-nonce": nonce, "x-vd-sig": sig }, body });
  const data = await r.json().catch(() => ({})); want(r.ok, p + " -> " + r.status + " " + JSON.stringify(data)); return data;
};
const answerProbe = async (facts) => { const p = await device("/api/device/probe/claim"); want(p.request, "the platform asked the device nothing"); await device("/api/device/probe/result", { requestId: p.request.requestId, facts }); return p.request.probes; };

await link("1. طلب تسجيل شركة (trial)", async () => { const r = await visitor.call("/api/signup", { company: "Acme Tunisie", contact: "Test Lead", email: "lead@example.test", login: "lead1" }); signupCode = r.statusCode; want(signupCode, "no status code: " + JSON.stringify(r)); });
await link("2. صاحب المنصة يقبل الشركة", async () => {
  await owner.activate(boot.activationCode); await owner.stepUp();
  const list = await owner.call("/api/signup/list"); const d = await owner.call("/api/signup/decide", { id: list.requests[0].id, decision: "accept" }); tenantId = d.tenantId;
});
await link("3. مسؤول الشركة يفعّل حسابه", async () => { const s = await visitor.call("/api/signup?code=" + encodeURIComponent(signupCode)); await lead.activate(s.activationCode); await lead.stepUp(); });
await link("4. إضافة تقني وموظف", async () => {
  for (const [who, role, name] of [[tech, "technician", "Tech One"], [emp, "employee", "Salma"]]) {
    const r = await lead.call("/api/onboarding", { step: "employee", role, displayName: name, login: role + "1" }); if (who === emp) empId = r.personId; await who.activate(r.activationCode);
  }
});
await link("5. تسجيل حاسوب الموظف وربطه به", async () => {
  const t = await lead.call("/api/onboarding", { step: "device_token", hostname: "PC-SALMA" }); deviceKey = newDeviceKey();
  const r = await fetch(BASE + "/api/device/enroll", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: t.enrollmentToken, publicKeyPem: deviceKey.publicKeyPem, keyStorage: "tpm", hostname: "PC-SALMA", osBuild: "26100" }) });
  const e = await r.json(); want(e.deviceId, "enroll: " + JSON.stringify(e)); deviceId = e.deviceId;
  await lead.call("/api/onboarding", { step: "device_mapping", deviceId, personId: empId });
});
await link("6. الموظف يبلّغ البوت ← الجهاز يُفحص ← تذكرة", async () => {
  const r = await emp.call("/api/bot/message", { text: "الطابعة لا تطبع" }); ticketId = r.ticketId; want(ticketId, JSON.stringify(r));
  const asked = await answerProbe({ spooler: "stopped", spooler_start_type: "automatic", scope: "device", queue_jobs: 1 });
  /* the engine wants more proof than the probes give, so the bot asks yes/no questions before handing over */
  let n = 0, s = await emp.call("/api/bot/message", { action: "status", conversationId: r.conversationId });
  while (s.answers && n < 12) { n++; s = await emp.call("/api/bot/message", { action: "no", conversationId: r.conversationId }); }
  return "تذكرة #" + ticketId + "، فحوص: " + asked.join(",") + "، أسئلة للموظف: " + n;
});
await link("7. التقني يرى التذكرة وبطاقة الإصلاح", async () => {
  const d = await tech.call("/api/desk/tickets/" + ticketId); want(d.view.repair?.id === "spooler", "no spooler card on the ticket (state " + d.record.state + ", leaf " + d.record.triage?.tree + ":" + d.record.triage?.leafId + ")");
  want(!JSON.stringify(await emp.call("/api/desk/tickets/" + ticketId)).includes("lab"), "the employee can see lab data");
});
const labRun = async (id, repair) => {
  const a = await lead.call("/api/desk/tickets/" + id + "/lab-run", { repair, consent: true });
  const r = await pollOnce({ url: BASE, token, sim: !real.has(repair) }); want(r && r.accepted, "the runner got no job");
  const d = await tech.call("/api/desk/tickets/" + id), run = d.view.lab.runs.find((x) => x.jobId === a.jobId);
  return { r, run, note: r.status + " (" + r.reason + ") " + (real.has(repair) ? "[حقيقي]" : "[محاكاة]") };
};
await link("8. spooler بلا الفحوص الأربعة ← المنصة ترفض التشغيل", async () => {
  want((await tech.call("/api/desk/tickets/" + ticketId + "/lab-run", { repair: "spooler" }, "POST", false)).status === 403, "a technician could start a run");
  const r = await lead.call("/api/desk/tickets/" + ticketId + "/lab-run", { repair: "spooler", consent: true }, "POST", false); want(r.status === 409 && r.error === "spooler_checks_missing", "expected a refusal, got " + r.status + " " + r.error);
  await tech.call("/api/desk/tickets/" + ticketId + "/take", {});
  return "لا يوجد مصدر للفحوص بعد، فالتقني يكمل يدويًا";
});
await link("9. التقني يحلّ ويغلق ← الموظف يرى التذكرة مغلقة", async () => {
  await tech.call("/api/desk/tickets/" + ticketId + "/comment", { text: "جرّب الطباعة من فضلك", visibility: "public" });
  await tech.call("/api/desk/tickets/" + ticketId + "/resolve", {}); await tech.call("/api/desk/tickets/" + ticketId + "/close", { reason: "resolved and checked by the technician" });
  const e = await emp.call("/api/desk/tickets/" + ticketId); want(e.record.state === "CLOSED", e.record.state);
});
for (const [n, repair, text] of [[10, "audio", "لا صوت في الحاسوب"], [11, "dhcp", "لا يوجد انترنت"], [12, "time_sync", "لا استطيع تسجيل الدخول"], [13, "disk_cleanup", "الحاسوب بطيء والقرص ممتلئ"], [14, "teams_cache", "مشكلة في teams برك الصوت"]]) {
  await link(n + ". إصلاح " + repair + " من تذكرة إلى نتيجة", async () => {
    const t = await emp.call("/api/desk/tickets", { description: text });
    await tech.call("/api/desk/tickets/" + t.ticketId + "/escalate", { reason: "needs_triage" });
    await tech.call("/api/desk/tickets/" + t.ticketId + "/take", {});
    await tech.call("/api/desk/tickets/" + t.ticketId + "/update", { assigneeId: (await tech.call("/api/desk/agents")).me });
    /* the desk opens it without a device; a repair needs the ticket only, the runner is the test machine */
    const x = await labRun(t.ticketId, repair); want(x.run?.status === x.r.status, "result not on the ticket");
    want(["verified", "needs_user_confirmation", "not_needed"].includes(x.r.status), x.note); return "البطاقة يختارها المسؤول يدويًا: " + x.note;
  });
}
await link("15. الإصلاح التلقائي من التذكرة (DNS عبر agent الجهاز)", async () => {
  await lead.stepUp();
  const pol = await lead.call("/api/policy"); /* the company opts in: the default is approval for everything */
  await lead.call("/api/policy", { revision: pol.revision, matrix: { version: 1, default: "APPROVAL_L2", entries: { "fix:dns": "AUTO_L1" } } }, "PUT");
  const r = await emp.call("/api/bot/message", { text: "المواقع لا تفتح لكن الانترنت متصل" }); dnsTicket = r.ticketId;
  await answerProbe({ ip_ok_name_fail: true, ip_apipa: false, proxy_manual: false, hosts_polluted: false });
  const c = await device("/api/device/claim"), d = await tech.call("/api/desk/tickets/" + dnsTicket), why = d.record.events.at(-1).reasons || [];
  want(!c.order && d.record.state === "ESCALATED_L2" && why.includes("fix_not_owner_confirmed"), "unexpected: order=" + JSON.stringify(c.order) + " " + d.record.state + " " + why);
  throw Object.assign(new Error("مغلق عمدًا: سجل الإصلاحات ownerConfirmed=false، فيذهب للتقني. فتحه قرارك."), { closed: true });
});
await link("16. مراقبة: قرص ممتلئ ← تنبيه ← تذكرة", async () => {
  const before = (await tech.call("/api/desk/tickets")).tickets.length;
  await device("/api/device/telemetry", { agentVersion: 1, facts: { disk_used_pct: 97 } });
  const after = (await tech.call("/api/desk/tickets")).tickets.length; want(after === before + 1, "no ticket opened (" + before + " -> " + after + ")");
});

const failed = results.filter((r) => r.ok === false).length, closed = results.filter((r) => r.ok === null).length;
console.log("\n" + (results.length - failed - closed) + " pass, " + failed + " fail, " + closed + " closed by design. Device agent: played by Node. Repairs: " + (real.size ? "real for " + [...real].join(",") + ", the rest simulated" : "simulated") + ".");
console.log("غير مربوط بعد: البريد والإشعارات، Jira/ServiceNow، الفوترة، Active Directory حقيقي، جلسة التحكم عن بعد، فحوص الجهاز للصوت وTeams.");
if (keep) {
  console.log("\nالمنصة تعمل: " + BASE + "/app/login   (runner محاكاة يعمل؛ Ctrl+C للإيقاف)");
  for (const [n, c] of [["lead", lead], ["technician", tech], ["employee", emp]]) console.log(n + ": login=" + c.login + "  access key=" + c.key + "  TOTP secret=" + c.secret);
  /* keep mode: the Node "device" also answers the bot's probes (a stopped spooler), so a chat typed in the browser moves on */
  const fake = { spooler: "stopped", spooler_start_type: "automatic", scope: "device", queue_jobs: 1 };
  setInterval(async () => { try { await pollOnce({ url: BASE, token, sim: true }); const p = await device("/api/device/probe/claim"); if (p.request) await device("/api/device/probe/result", { requestId: p.request.requestId, facts: fake }); } catch { /* next tick */ } }, 3000);
} else { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); process.exit(failed ? 1 : 0); }
