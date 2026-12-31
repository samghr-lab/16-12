/* Phase 1A: the verification logic (really executed). The static checks of the old Phase 1 agent were removed with it. */
import test from "node:test"; import assert from "node:assert/strict";
import { CATALOG, IDS } from "../lib/fix/catalog.mjs";
import { evaluate, SPECS } from "../lib/fix/verify.mjs";

/* ---------- verify: network without a gateway ---------- */
const R = (o) => ["OS: Windows", ...o];
const nogw = R(["Gateway present: False", "Ping 8.8.8.8 ok: False", "DNS resolve ok: False", "HTTPS test status: failed"]);
const good = R(["Gateway present: True", "Ping gateway ok: True", "Ping 8.8.8.8 ok: True", "DNS resolve ok: True", "HTTPS test status: 200"]);
test("network: no gateway after the fix -> not_verified (a failed connection), not cannot_verify", () => {
  const r = evaluate("network", nogw, nogw); assert.equal(r.status, "not_verified");
  assert.ok(r.results.some((x) => x.pass === false && /gateway/i.test(x.label)));
});
test("network: no gateway before, healthy after -> verified (the before-report IS evidence)", () => assert.equal(evaluate("network", nogw, good).status, "verified"));
test("network: no gateway and no before-report -> never verified", () => assert.notEqual(evaluate("network", null, nogw).status, "verified"));
test("network: gateway present but its ping line missing -> still cannot_verify (absence alone is not a pass or a fail)", () => {
  const a = good.filter((l) => !l.startsWith("Ping gateway ok"));
  assert.equal(evaluate("network", nogw, a).status, "cannot_verify");
});
test("network: 'Gateway present' itself missing -> cannot_verify, the exemption needs an explicit False", () => {
  const a = good.filter((l) => !l.startsWith("Gateway present") && !l.startsWith("Ping gateway ok"));
  assert.equal(evaluate("network", nogw, a).status, "cannot_verify");
});
test("verify: a proven failure outranks missing lines (still broken is a real answer)", () => {
  assert.equal(evaluate("network", nogw, R(["Gateway present: True", "DNS resolve ok: False"])).status, "not_verified");
  assert.equal(evaluate("dns", ["DNS resolve ok: False"], ["DNS resolve ok: False"]).status, "not_verified");
});

/* ---------- verify: printer / unreadable ---------- */
const pr = (n) => R(["Service Spooler : Running", "Stuck print files: " + n]);
test("printer: unreadable spool folder -> cannot_verify, never verified", () => {
  const r = evaluate("printer", pr(4), pr("unreadable")); assert.equal(r.status, "cannot_verify");
  assert.ok(r.results.some((x) => x.pass === null && /could not read/.test(x.reason)));
});
test("printer: blank or non-numeric value is unreadable, not zero", () => {
  for (const v of ["", "n/a", "NaN", "-"]) assert.notEqual(evaluate("printer", pr(4), pr(v)).status, "verified", JSON.stringify(v));
  assert.equal(evaluate("printer", pr(4), pr("")).status, "cannot_verify");
});
test("printer: real zero is still verified; unreadable BEFORE gives no baseline (not 'verified')", () => {
  assert.equal(evaluate("printer", pr(4), pr(0)).status, "verified");
  assert.equal(evaluate("printer", pr("unreadable"), pr(0)).status, "state_ok_no_baseline");
  assert.equal(evaluate("printer", null, pr(0)).status, "state_ok_no_baseline");
  assert.equal(evaluate("printer", pr(4), pr(2)).status, "not_verified");
});
test("printer: spooler stopped with unreadable folder -> not_verified (failure outranks)", () =>
  assert.equal(evaluate("printer", pr(4), R(["Service Spooler : Stopped", "Stuck print files: unreadable"])).status, "not_verified"));
test("other numeric checks: unreadable is never healthy (audio sound devices, slow disk)", () => {
  assert.equal(evaluate("audio", R(["Service Audiosrv : Stopped", "Sound devices: 0"]), R(["Service Audiosrv : Running", "Sound devices: unreadable"])).status, "cannot_verify");
  assert.equal(evaluate("slow", R(["Disk C: free pct: 5"]), R(["Disk C: free pct: unreadable"])).status, "cannot_verify");
  assert.equal(evaluate("slow", R(["Disk C: free pct: unreadable"]), R(["Disk C: free pct: 9"])).status, "cannot_verify");
});

/* ---------- negative property: degraded evidence can never yield 'verified' ---------- */
test("negative: for every fix, reports with failed / unreadable / missing evidence are never 'verified'", () => {
  const degraded = [
    [], ["x: y"], ["Stuck print files: unreadable"], ["Stuck print files: "], ["DNS resolve ok: False"],
    ["Gateway present: False"], ["Service Spooler : Stopped", "Stuck print files: 0"],
    ["Service Audiosrv : Stopped", "Sound devices: 0"], ["Service wuauserv : Stopped", "Service bits : Running"],
  ];
  // These two are broken NETWORK reports; for a fix such as dns (which only checks the DNS line) the same text is legitimately healthy.
  const networkOnly = [
    ["Gateway present: True", "Ping gateway ok: False", "Ping 8.8.8.8 ok: True", "DNS resolve ok: True", "HTTPS test status: 200"],
    ["Gateway present: True", "Ping gateway ok: True", "Ping 8.8.8.8 ok: True", "DNS resolve ok: True", "HTTPS test status: failed"],
  ];
  const befores = [null, [], ["DNS resolve ok: False"], ["Stuck print files: 4", "Service Spooler : Running"], nogw];
  for (const id of IDS) for (const a of (id === "network" ? [...degraded, ...networkOnly] : degraded)) for (const b of befores)
    assert.notEqual(evaluate(id, b, R(a)).status, "verified", id + " / " + JSON.stringify(a) + " / " + JSON.stringify(b));
});
test("negative: explorer and sfc stay cannot_verify (their success is not measured)", () => {
  for (const id of ["explorer", "sfc"]) assert.equal(evaluate(id, null, good).status, "cannot_verify");
});
test("specs: only the gateway ping carries the absentIf exemption", () => {
  const ex = Object.values(SPECS).flatMap((s) => s.checks).filter((c) => c.absentIf).map((c) => c.key);
  assert.deepEqual(ex, ["Ping gateway ok"]);
});
