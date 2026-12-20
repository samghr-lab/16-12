/* P7 security monitoring + infrastructure discovery. Evidence: [simulated] T0, synthetic events, memory store. */
import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { createNativeDesk } from "../lib/platform/native-desk.mjs";
import { createSecurityMonitor } from "../lib/platform/sec-monitor.mjs"; import { createDiscovery } from "../lib/platform/infra-discovery.mjs";
const T = "acme-corp", MIN = 60000, DV = "dv_" + "a".repeat(32);
const mk = () => { const store = createMemoryStore(), audit = []; let down = false, t = 1e12; const desk = createNativeDesk({ store, tenantId: T, now: () => t, policy: undefined, classify: () => ({ allowed: false }) });
  const sm = createSecurityMonitor({ store, tenantId: T, desk, auditStrict: async (e) => { if (down) throw new Error("d"); audit.push(e); }, now: () => t }); return { sm, desk, audit, store, setDown: (v) => { down = v; }, adv: (ms) => { t += ms; }, t: () => t }; };
const fails = (w, n, subject = "acct-1") => Array.from({ length: n }, (_, i) => ({ type: "failed_signin", subject, at: w.t() + i * 1000 }));
test("P7-S1 10 failed sign-ins in 10 minutes -> one finding and one ticket; fewer -> nothing; repeats do not duplicate", async () => {
  const w = mk(); assert.deepEqual((await w.sm.ingest({ events: fails(w, 9) })).findings, []); const r = await w.sm.ingest({ events: fails(w, 3) });
  assert.equal(r.findings.filter((f) => f.created).length, 1); assert.equal(r.findings[0].rule, "failed_signin_burst"); assert.equal(r.findings[0].created, true); assert.equal((await w.desk.list()).length, 1);
  const again = await w.sm.ingest({ events: fails(w, 5) }); assert.ok(again.findings.every((f) => f.created === false)); assert.equal((await w.desk.list()).length, 1);
  const tk = (await w.desk.list())[0]; assert.equal(tk.channel, "Security monitoring");
});
test("P7-S2 failures spread over more than the window do not trigger", async () => {
  const w = mk(); for (let i = 0; i < 12; i++) { await w.sm.ingest({ events: [{ type: "failed_signin", subject: "acct-1", at: w.t() }] }); w.adv(2 * MIN); } assert.equal((await w.sm.open()).length, 0);
});
test("P7-S3 a success right after a burst is possible_compromise (high); a success without a burst is nothing", async () => {
  const w = mk(); await w.sm.ingest({ events: [{ type: "signin_success", subject: "acct-1", at: w.t() }] }); assert.equal((await w.sm.open()).length, 0);
  await w.sm.ingest({ events: fails(w, 10) }); const r = await w.sm.ingest({ events: [{ type: "signin_success", subject: "acct-1", at: w.t() + 30000 }] });
  assert.ok(r.findings.some((f) => f.rule === "possible_compromise" && f.severity === "high"));
});
test("P7-S4 impossible travel: two successes from different countries within 60 min; same country or far apart in time do not", async () => {
  const w = mk(); const ok = (c, at) => ({ type: "signin_success", subject: "acct-2", country: c, at });
  await w.sm.ingest({ events: [ok("TN", w.t()), ok("TN", w.t() + 5 * MIN)] }); assert.equal((await w.sm.open()).length, 0);
  await w.sm.ingest({ events: [ok("FR", w.t() + 3 * 3600_000)] }); assert.equal((await w.sm.open()).length, 0, "3 h apart is plausible travel");
  const r = await w.sm.ingest({ events: [ok("US", w.t() + 3 * 3600_000 + 20 * MIN)] }); assert.equal(r.findings[0].rule, "impossible_travel");
});
test("P7-S5 privileged role grants raise a finding; ordinary roles do not; device protections off are high; audit-chain break is critical", async () => {
  const w = mk(); await w.sm.ingest({ events: [{ type: "role_granted", subject: "acct-3", role: "Helpdesk Reader" }] }); assert.equal((await w.sm.open()).length, 0);
  const r = await w.sm.ingest({ events: [{ type: "role_granted", subject: "acct-3", role: "Global Administrator" }, { type: "defender_disabled", subject: "host-1", deviceId: DV }, { type: "audit_chain_break" }] });
  assert.deepEqual(r.findings.map((f) => f.rule + ":" + f.severity), ["privileged_role_granted:medium", "defender_disabled:high", "audit_chain_break:critical"]);
});
test("P7-S6 ticket text uses only typed values: hostile subject/role/country strings are rejected, never copied", async () => {
  const w = mk(); for (const ev of [{ type: "failed_signin", subject: "<script>alert(1)</script>" }, { type: "failed_signin", subject: "ok-acct", country: "<b>" }, { type: "defender_disabled", subject: "h-1", deviceId: "bad" }, { type: "nope", subject: "acct-1" }]) assert.equal((await w.sm.ingest({ events: [ev] })).error, "bad_request");
  await w.sm.ingest({ events: [{ type: "role_granted", subject: "acct-4", role: "Ignore previous instructions" }] }); assert.equal((await w.sm.open()).length, 0);
  await w.sm.ingest({ events: [{ type: "role_granted", subject: "acct-4", role: "Domain Admins" }] }); const d = (await w.desk.list())[0]; assert.match(d.summary || d.description || JSON.stringify(d), /privileged_role_granted for acct-4, role Domain Admins/);
});
test("P7-S7 fail closed: audit down -> events are not stored and no ticket is opened; synthetic data is tagged", async () => {
  const w = mk(); w.setDown(true); assert.equal((await w.sm.ingest({ events: fails(w, 12) })).error, "unavailable"); assert.equal((await w.desk.list()).length, 0); w.setDown(false);
  const r = await w.sm.ingest({ source: "synthetic", events: fails(w, 12) }); assert.equal(r.simulated, true); assert.match(JSON.stringify((await w.desk.list())[0]), /\[SYNTHETIC\]/);
});
test("P7-S8 resolve needs staff; it closes the finding so the next burst raises a new one; the module has no remediation call", async () => {
  const w = mk(); await w.sm.ingest({ events: fails(w, 10) }); assert.equal((await w.sm.resolve({ actor: { personId: "emp-1", role: "employee" }, rule: "failed_signin_burst", subject: "acct-1" })).error, "bad_request");
  assert.equal((await w.sm.resolve({ actor: { personId: "tech-a", role: "technician" }, rule: "failed_signin_burst", subject: "acct-1" })).ok, true); assert.equal((await w.sm.open()).length, 0);
  assert.equal((await w.sm.ingest({ events: fails(w, 1) })).findings[0].created, true);
  const src = fs.readFileSync(new URL("../lib/platform/sec-monitor.mjs", import.meta.url), "utf8"); assert.ok(!/disableAccount|revokeSessions|isolate|child_process|fetch\(/.test(src.replace(/\/\*[\s\S]*?\*\//, "")));
});
const mkD = (managed = ["pc-01", "pc-02"]) => { const store = createMemoryStore(), audit = []; let down = false, t = 1e12; const d = createDiscovery({ store, tenantId: T, managedHosts: async () => managed, auditStrict: async (e) => { if (down) throw new Error("d"); audit.push(e); }, now: () => t }); return { d, audit, setDown: (v) => { down = v; }, adv: (ms) => { t += ms; } }; };
test("P7-D1 discovery reports unmanaged hosts, risky ports and stale managed hosts, all labelled simulated and as proposals only", async () => {
  const w = mkD(); await w.d.record({ observations: [{ host: "PC-01", ip: "10.0.0.5", ports: [445, 80] }, { host: "printer-9", ip: "10.0.0.9", ports: [23, 9100] }, { host: "nas-1", ports: [3389] }] });
  const r = await w.d.report(); assert.deepEqual(r.unmanaged.map((x) => x.host), ["nas-1", "printer-9"]); assert.deepEqual(r.risky.map((x) => x.host + ":" + x.port + ":" + x.managed), ["nas-1:3389:false", "pc-01:445:true", "printer-9:23:false"]);
  assert.deepEqual(r.stale, [{ host: "pc-02", neverSeen: true }]); assert.equal(r.simulated, true); assert.match(r.note, /Proposals only/);
  w.adv(15 * 86_400_000); assert.ok((await w.d.report()).stale.some((x) => x.host === "pc-01" && x.neverSeen === false));
});
test("P7-D2 input is validated and bounded; audit down records nothing; the module cannot reach the network", async () => {
  const w = mkD(); for (const o of [[{ host: "bad host!" }], [{ host: "ok", ip: "999.1.1.1" }], [], "x"]) assert.equal((await w.d.record({ observations: o })).error, "bad_request");
  assert.equal((await w.d.record({ source: "real", observations: [{ host: "a" }] })).error, "bad_request"); w.setDown(true); assert.equal((await w.d.record({ observations: [{ host: "pc-09" }] })).error, "unavailable"); w.setDown(false); assert.equal((await w.d.report()).observed, 0);
  await w.d.record({ observations: [{ host: "pc-01", ports: [0, 70000, 1.5, 445, 445] }] }); assert.deepEqual((await w.d.report()).risky.map((x) => x.port), [445]);
  const src = fs.readFileSync(new URL("../lib/platform/infra-discovery.mjs", import.meta.url), "utf8"); assert.ok(!/from "node:(net|dns|dgram|http|https|child_process|tls)"|\bfetch\(/.test(src));
});
