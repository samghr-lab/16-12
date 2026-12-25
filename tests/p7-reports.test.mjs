/* P7 reports. Evidence: [simulated] T0, injected sources. */
import test from "node:test"; import assert from "node:assert/strict";
import { createReports } from "../lib/platform/reports.mjs";
const NOW = 1e12, MIN = 60000;
const tk = (id, state, ageMin, channel = "Self-service", extra = {}) => ({ id, state, createdAt: NOW - ageMin * MIN, channel, category: "Hardware/Endpoint", deviceId: null, ...extra });
const src = (o = {}) => ({ tickets: async () => [tk(1, "NEW", 5), tk(2, "NEW", 200), tk(3, "CLOSED", 500), tk(4, "ESCALATED_L2", 100000)], fleet: async () => ({ devices: [{ severity: "crit", stale: false }, { severity: "ok", stale: true }, { severity: "ok", stale: false }], synthetic: 3, real: 0 }),
  assets: async () => ({ assets: [{ owner: "p1" }, { owner: null }, { owner: null, revoked: true, health: "unknown" }] }), patches: async () => ({ reported: 2, compliantPct: 50, simulated: true }), security: async () => [{ severity: "high", source: "synthetic" }, { severity: "medium", source: "agent" }],
  identity: async () => ({ at: NOW, anomalies: [1, 2], proposals: [1], suspiciousShrink: false }), risks: async () => ({ risks: [{ deviceId: "dv_x", metric: "disk_used_pct", etaHours: 12, simulated: true }] }), ...o });
test("P7-RP1 every section is computed from its source and simulated sections are listed", async () => {
  const r = await createReports({ tenantId: "acme-corp", now: () => NOW, sources: src() }).build(); const s = r.sections;
  assert.deepEqual([s.tickets.total, s.tickets.open, s.tickets.closed], [4, 3, 1]); assert.equal(s.tickets.sla.breached, 1, "the 100000-minute-old open ticket is breached"); assert.equal(s.tickets.byChannel["Self-service"], 4);
  assert.deepEqual([s.fleet.devices, s.fleet.crit, s.fleet.stale], [3, 1, 1]); assert.deepEqual([s.assets.total, s.assets.unowned, s.assets.revoked, s.assets.healthUnknown], [3, 1, 1, 1]); assert.equal(s.security.open, 2); assert.equal(s.security.bySeverity.high, 1);
  assert.equal(s.risks.soonest.etaHours, 12); assert.deepEqual(r.simulatedSections, ["fleet", "identity", "patches", "risks", "security"]); assert.match(r.note, /SIMULATED/);
});
test("P7-RP2 one failing or missing source never hides or fakes the others; no data is null, not 0", async () => {
  const r = await createReports({ tenantId: "acme-corp", now: () => NOW, sources: src({ fleet: async () => { throw new Error("db down"); }, patches: undefined, tickets: async () => [] }) }).build();
  assert.deepEqual(r.sections.fleet, { available: false, error: "source_failed" }); assert.deepEqual(r.sections.patches, { available: false, error: "no_source" }); assert.equal(r.sections.tickets.slaMetPct, null); assert.equal(r.sections.assets.available, true);
  assert.ok(!JSON.stringify(r).includes("db down"), "error text is not leaked");
});
test("P7-RP3 CSV is valid and neutralises formulas; nothing in a cell can start with = + - @", async () => {
  const rp = createReports({ tenantId: "acme-corp", now: () => NOW, sources: src({ tickets: async () => [tk(1, "NEW", 5, "=HYPERLINK(\"http://x\")"), tk(2, "NEW", 5, "+cmd|' /C calc'!A0"), tk(3, "NEW", 5, "a,b\"c")] }) }); const csv = rp.toCsv(await rp.build());
  const parse = (t) => { const rows = []; let row = [], cell = "", q = false; for (let i = 0; i < t.length; i++) { const c = t[i]; if (q) { if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; } else if (c === '"') q = true; else if (c === ",") { row.push(cell); cell = ""; } else if (c === "\r") { /* skip */ } else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; } else cell += c; } return rows; };
  const rows = parse(csv); assert.deepEqual(rows[0], ["section", "metric", "value"]); assert.ok(rows.length > 10);
  for (const r of rows) { assert.equal(r.length, 3); for (const cell of r) assert.ok(!/^[=+\-@\t]/.test(cell), "unsafe cell: " + cell); }
  assert.ok(rows.some((r) => r[1].startsWith("byChannel.=HYPERLINK")), "hostile channel appears only as the tail of a safe metric name"); assert.ok(rows.some((r) => r[1] === "byChannel.a,b\"c" || r.join("|").includes("a,b\"c")), "quoted cell round-trips");
});
test("P7-RP4 reports are read-only: sources are only called for reading and the module holds no store or writer", async () => {
  const calls = []; const wrap = Object.fromEntries(Object.entries(src()).map(([k, f]) => [k, async (...a) => { calls.push(k); return f(...a); }])); await createReports({ tenantId: "acme-corp", now: () => NOW, sources: wrap }).build();
  assert.ok(calls.length >= 7); const fs = await import("node:fs"); const code = fs.readFileSync(new URL("../lib/platform/reports.mjs", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//, ""); assert.ok(!/putIf|deleteIf|auditStrict|scopedStore/.test(code));
});
test("P7-RP5 a VALUE that starts with a formula character is neutralised (direct)", () => {
  const rp = createReports({ tenantId: "acme-corp" }); const csv = rp.toCsv({ sections: { x: { a: "=1+1", b: "@SUM(A1)", c: "-2+3", d: "\tx", e: 7, f: null } } });
  assert.ok(csv.includes("x,a,'=1+1") && csv.includes("x,b,'@SUM(A1)") && csv.includes("x,c,'-2+3") && csv.includes("x,e,7") && csv.includes("x,f,\r\n"));
});
