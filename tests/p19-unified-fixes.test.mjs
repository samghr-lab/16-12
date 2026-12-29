/* Unified fix registry: complete, read-only, and still true of the sources it describes. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CATALOG } from "../lib/fix/catalog.mjs";
import { WAVE1_CARDS } from "../lib/business/wave1-cards.mjs";
import { REPAIR_CARDS } from "../lib/platform/repair-cards.mjs";
import { FIXES, FAMILY_IDS, PLAYBOOKS, WAVE_SCRIPT, REPAIR_SCRIPT_IDS, UNCARDED, SOURCES, playbookFile, renderMarkdown } from "../lib/platform/unified-fixes.mjs";

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n");
const sorted = (a) => [...a].sort();
const members = (k) => Object.values(FAMILY_IDS).flatMap((f) => [f[k]].flat()).filter(Boolean);

test("every id of the four definition sources is in exactly one family", () => {
  assert.deepEqual(sorted(members("catalog")), sorted(CATALOG.map((f) => f.id)));
  assert.deepEqual(sorted(members("repairCard")), sorted(Object.keys(REPAIR_CARDS)));
  assert.deepEqual(sorted(members("wave1")), sorted(Object.keys(WAVE1_CARDS)));
  assert.deepEqual(sorted(members("playbook")), sorted(Object.keys(PLAYBOOKS)));
});

test("playbook files and the runner list match the registry", () => {
  const files = fs.readdirSync(path.join(root, "agent/enterprise/playbooks")).map((f) => f.replace(/\.ps1$/, ""));
  assert.deepEqual(sorted(files), sorted(Object.keys(PLAYBOOKS)));
  const list = read(SOURCES.runner).match(/\$script:VdePlaybookIds=@\(([^)]*)\)/)[1].match(/[a-z_]+/g);
  assert.deepEqual(sorted(list), sorted(Object.keys(PLAYBOOKS)));
});

test("Repair.ps1 ids match", () => {
  const list = read(SOURCES.repairPs).match(/\$RepairIds=@\(([^)]*)\)/)[1].match(/[a-z_]+/g);
  assert.deepEqual(sorted(list), sorted(Object.keys(REPAIR_SCRIPT_IDS)));
  assert.deepEqual(sorted(members("repairScript")), sorted(list));
});

test("Wave.ps1: same ids and same consent/approval gates; each id is in a family or listed as uncarded", () => {
  const found = {};
  for (const m of read(SOURCES.wavePs).matchAll(/^Add-VdRepair '([^']+)' @\{wave='([AB])';([^\n]*)/gm)) {
    const head = m[3].split("ok=")[0];
    found[m[1]] = { wave: m[2], consent: head.includes("consent=$true"), approval: m[2] === "B" || head.includes("approval=$true") };
  }
  assert.deepEqual(sorted(Object.keys(found)), sorted(Object.keys(WAVE_SCRIPT)));
  for (const [id, g] of Object.entries(found)) assert.deepEqual({ ...WAVE_SCRIPT[id] }, g, id);
  assert.deepEqual(sorted([...members("wave"), ...UNCARDED]), sorted(Object.keys(found)));
});

test("every entry: approval, never automatic, simulated, with condition, verification, rollback and an executor", () => {
  for (const e of Object.values(FIXES)) {
    assert.equal(e.approval, "required", e.key); assert.equal(e.automatic, false, e.key); assert.equal(e.maturity, "simulated", e.key);
    for (const k of ["risk", "condition", "verification", "rollback", "textFrom"]) assert.ok(typeof e[k] === "string" && e[k].length > 0, e.key + " " + k);
    assert.ok(e.executors.length > 0, e.key);
  }
  assert.ok(Object.isFrozen(FIXES) && Object.isFrozen(FIXES.dns.definitions.catalog[0]));
});

test("conflict evidence is still present in the sources", () => {
  for (const e of Object.values(FIXES)) for (const c of e.conflicts) {
    assert.ok(["high", "medium", "low"].includes(c.severity) && c.evidence.length > 0, e.key);
    for (const x of c.evidence) assert.ok(read(x.file).includes(x.text), `${e.key}: "${x.text}" not found in ${x.file}; review this conflict`);
  }
});

test("read-only: carries no catalog command and nothing uses it at run time", () => {
  const out = JSON.stringify(FIXES);
  for (const f of CATALOG) assert.ok(!out.includes(f.cmd), f.id);
  const walk = (d) => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(d + "/" + e.name) : [d + "/" + e.name]);
  const users = ["lib", "tools", "netlify", "public", "agent", "host"].filter((d) => fs.existsSync(path.join(root, d))).flatMap(walk)
    .filter((f) => /\.(m?js|ps1|py)$/.test(f) && f !== "lib/platform/unified-fixes.mjs" && read(f).includes("unified-fixes"));
  assert.deepEqual(users, []);
});

test("the review document is the one the registry renders", () => {
  assert.equal(read("docs/fix-registry-unified.md"), renderMarkdown());
});
