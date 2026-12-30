/* docs/action-map.csv is a reference file: nothing reads it at run time. It must never point at a leaf or a route that does not exist. */
import test from "node:test"; import assert from "node:assert/strict";
import fs from "node:fs";
import { TREES } from "../scenario-gym/trees/index.mjs";
import { routeFor } from "../lib/platform/action-routes.mjs";
import { FIXES } from "../lib/platform/unified-fixes.mjs";

const parse = (t) => { const rows = [[""]]; let q = false; for (let i = 0; i < t.length; i++) { const c = t[i], r = rows.at(-1); if (q) { if (c === '"' && t[i + 1] === '"') { r[r.length - 1] += '"'; i++; } else if (c === '"') q = false; else r[r.length - 1] += c; } else if (c === '"') q = true; else if (c === ",") r.push(""); else if (c === "\n") rows.push([""]); else if (c !== "\r") r[r.length - 1] += c; } return rows.filter((r) => r.length > 1); };
const [head, ...rows] = parse(fs.readFileSync(new URL("../docs/action-map.csv", import.meta.url), "utf8").replace(/^\uFEFF/, ""));
const at = (r, name) => { const i = head.indexOf(name); assert.ok(i >= 0, "missing column " + name); return r[i]; };
const list = (v) => v.split("; ").filter(Boolean);

export function broken(code, leafRefs, route) {
  const bad = [];
  for (const ref of list(leafRefs)) {
    const [tree, id] = ref.split(":"), leaf = Object.prototype.hasOwnProperty.call(TREES, tree) ? TREES[tree].leaves.find((l) => l.id === id) : null;
    if (!leaf) bad.push("no such leaf " + ref); else if (!(leaf.actions || []).includes(code)) bad.push(ref + " does not have action " + code);
  }
  const real = routeFor(code);
  if (route && route !== (real ? real.kind + ":" + real.route : "")) bad.push("no such route " + route + " for " + code);
  return bad;
}

test("P25-1 179 actions, each once, and every row has the added columns", () => {
  assert.equal(rows.length, 179); assert.equal(new Set(rows.map((r) => at(r, "Code name"))).size, 179);
  for (const r of rows) { assert.equal(r.length, head.length, r[0]); assert.ok(["موجود", "ناقص", "متعارض"].includes(at(r, "الحالة")), r[0]); if (at(r, "الحالة") !== "موجود") assert.ok(at(r, "السبب"), r[0]); }
});
test("P25-2 no row points at a leaf or a route that does not exist, or at an unknown registry family", () => {
  for (const r of rows) {
    assert.deepEqual(broken(at(r, "Code name"), at(r, "الورقة"), at(r, "route")), [], at(r, "Code name"));
    for (const f of list(at(r, "التعريف في السجلّ الموحّد"))) assert.ok(f === "UNCARDED" || Object.prototype.hasOwnProperty.call(FIXES, f), "no such family " + f);
  }
});
test("P25-3 the check itself catches a missing leaf, a wrong leaf and a wrong route", () => {
  assert.equal(broken("dns_reset", "network:N-999", "").length, 1);
  assert.equal(broken("dns_reset", "nowhere:N-8", "").length, 1);
  assert.equal(broken("dns_reset", "network:N-4", "").length, 1);
  assert.equal(broken("dns_reset", "network:N-8", "script:automatic").length, 1);
});
test("P25-4 no row keeps «No approval»; the file is read by nothing at run time", () => {
  for (const r of rows) assert.notEqual(at(r, "AI permission"), "No approval");
  const lib = new URL("../lib/", import.meta.url);
  for (const f of fs.readdirSync(lib, { recursive: true })) if (String(f).endsWith(".mjs")) assert.ok(!fs.readFileSync(new URL(String(f), lib), "utf8").includes("action-map"), String(f));
});
test("P25-5 «مرشّح L4» only on a row whose action the trees run with no approval, never on a guide or hand-off row", () => {
  const byHuman = ["AI guides user", "Person (AI opens ticket)"];
  let n = 0;
  for (const r of rows) {
    const perm = at(r, "AI permission");
    if (perm !== "مرشّح L4 مستقبلًا") continue;
    n++;
    const runsFree = list(at(r, "الورقة")).some((ref) => { const [t, id] = ref.split(":"), l = TREES[t].leaves.find((x) => x.id === id); return l.cls === "X" && !l.approval; });
    assert.ok(runsFree && !byHuman.includes(at(r, "How it happens")), at(r, "Code name"));
  }
  assert.ok(n > 0);
});
