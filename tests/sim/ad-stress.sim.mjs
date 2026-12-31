// Scale + ground-truth test for public/audit/analysis.js (the /audit page logic).
// Generates a large, messy hybrid directory in the style of adsimulator (https://github.com/nicolas-carolo/adsimulator):
// N users with PLANTED problems (leavers, dormant, cloud-only admins without MFA, licensed dormant), mixed date formats,
// unicode names, duplicates and junk rows. Then checks the real analyze() finds every planted problem and invents none.
//   node --test tests/sim/ad-stress.sim.mjs        (N=20000 by default; AD_STRESS_N=50000 to go bigger)
// Result is [simulated]: synthetic data, not a real directory.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ctx = {}; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "public/audit/analysis.js"), "utf8"), ctx);
const { analyze } = ctx.VDAudit;

const N = +process.env.AD_STRESS_N || 20000, NOW = Date.parse("2026-11-08T12:00:00Z");
let seed = 20261219; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const pad = (n) => String(n).padStart(2, "0");
const adDate = (d) => `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} 08:00`;   // dd/mm/yyyy
const isoDate = (d) => d.toISOString().slice(0, 19) + "Z";
const daysAgo = (n) => new Date(NOW - n * 86400000);
const NAMES = ["Sam", "Léa", "Мария", "أحمد", "O'Brien", "Zoë", "李雷", "Müller", "Núñez", "Amine"];
const DEPTS = ["IT", "HR", "Sales", "Finance", "Ops"];

function build(blank = false) {
  const AD = [], EN = [], truth = { leaver: new Set(), dormant: new Set(), nomfa: new Set(), priv: new Set() };
  for (let i = 0; i < N; i++) {
    const sam = "u" + i, upnAd = `${sam}@corp.local`, upnCl = `${sam}@corp.com`, name = pick(NAMES) + i;
    const kind = rnd();
    let adEnabled = "True", enEnabled = "True", adLogon = adDate(daysAgo(1 + Math.floor(rnd() * 60))), enSign = isoDate(daysAgo(1 + Math.floor(rnd() * 60)));
    let roles = "", mfa = "True", priv = "False", lic = "SPE_E3";
    if (kind < 0.02) { adEnabled = "False"; truth.leaver.add(upnAd); }                                   // leaver gap: off in AD, on in cloud
    else if (kind < 0.06) { const d = 120 + Math.floor(rnd() * 400); adLogon = adDate(daysAgo(d)); enSign = isoDate(daysAgo(d)); truth.dormant.add(upnAd); } // dormant in BOTH
    EN.push({ userprincipalname: upnCl, onpremsam: sam, accountenabled: enEnabled, usertype: "Member", onpremsync: "True", department: pick(DEPTS), manager: "boss@corp.com", lastsignin: enSign, licenses: lic, roles, mfaregistered: mfa });
    AD.push({ samaccountname: sam, userprincipalname: upnAd, enabled: adEnabled, lastlogondate: adLogon, passwordlastset: "01/01/2026 00:00", passwordneverexpires: "False", manager: "boss", department: DEPTS[i % 5], privileged: priv, displayname: name });
  }
  for (let i = 0; i < 25; i++) {                                                                          // cloud-only Global Admins, no MFA
    const upn = `cloudadmin${i}@corp.com`;
    EN.push({ userprincipalname: upn, onpremsam: "", accountenabled: "True", usertype: "Member", onpremsync: "False", department: "IT", manager: "boss@corp.com", lastsignin: isoDate(daysAgo(2)), licenses: "SPE_E5", roles: "Global Administrator", mfaregistered: "False" });
    truth.nomfa.add(upn); truth.priv.add(upn);
  }
  for (let i = 0; i < 200; i++) EN.push({ userprincipalname: `guest${i}_ext#EXT#@corp.onmicrosoft.com`, onpremsam: "", accountenabled: "True", usertype: "Guest", onpremsync: "False", department: "", manager: "", lastsignin: "", licenses: "", roles: "", mfaregistered: "" });
  const junk = 50;                                                                                        // junk rows the page must survive
  for (let i = 0; i < junk; i++) AD.push({ samaccountname: "junk" + i, userprincipalname: `junk${i}@corp.local`, enabled: "True", lastlogondate: "not-a-date", passwordlastset: "", passwordneverexpires: "", manager: "", department: "", privileged: "False" });
  if (blank) AD.push({ samaccountname: "", userprincipalname: "", enabled: "", lastlogondate: "", passwordlastset: "", passwordneverexpires: "", manager: "", department: "", privileged: "" }); // blank row, e.g. trailing line in an export
  AD.push({ ...AD[0] });                                                                                  // exact duplicate
  return { AD, EN, truth, junk };
}

test("AD-STRESS-00 non-vacuity: generator plants the problems it claims to", () => {
  const { AD, EN, truth } = build();
  assert.ok(AD.length >= N && EN.length >= N);
  assert.ok(truth.leaver.size > 0 && truth.dormant.size > 0 && truth.nomfa.size === 25);
});

const runCase = (blank) => {
  const { AD, EN, truth, junk } = build(blank);
  const t0 = performance.now(); const r = analyze(AD, EN, 90, 10, NOW); const ms = Math.round(performance.now() - t0);
  const by = (k) => new Set(r.F.filter((f) => f.k === k).map((f) => f.who));
  const score = (k, want) => { const got = by(k); const hit = [...want].filter((w) => got.has(w)).length; const extra = [...got].filter((g) => !want.has(g)).length; return { kind: k, planted: want.size, found: hit, missed: want.size - hit, extra }; };
  const rows = [score("leaver", truth.leaver), score("dormant", truth.dormant), score("nomfa", truth.nomfa), score("priv", truth.priv)];
  console.log(`\nAD STRESS: ${AD.length} AD rows, ${EN.length} cloud rows, ${r.F.length} findings, ${ms} ms, badDates=${r.stats.badDates}`);
  console.table(rows);
  assert.ok(ms < 15000, "analysis took " + ms + " ms");
  assert.ok(r.stats.badDates >= junk, `unreadable dates must be counted, not dropped: ${r.stats.badDates} < ${junk}`);
  for (const x of rows) { assert.equal(x.missed, 0, `${x.kind}: missed ${x.missed} planted problems`); }
  for (const x of rows) { assert.equal(x.extra, 0, `${x.kind}: ${x.extra} findings that were never planted (false positives)`); }
};
test("AD-STRESS-01 messy directory (junk dates, duplicates, unicode): no crash, bounded time, every planted problem found, none invented", () => runCase(false));
test("AD-STRESS-02 same data plus ONE blank AD row: cloud-only accounts must still be analysed (analysis.js line 74: aS.get(\"\") matches the blank row)", () => runCase(true));
