/* Owner decision (2027-01-01): VeloHood has NO remote access, remote assistance or remote control, and nothing replaces it. This test keeps it that way.
   NOT covered here: safety preconditions that mention the USER's own remote session (they stop a repair from cutting it) and the signed, fixed repair orders the device agent claims itself. */
import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url";
import { boot, client } from "./helpers/app-harness.mjs";
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "node_modules" ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
const BANNED = /teamviewer|anydesk|rustdesk|quickassist|quick assist|\bmstsc\b|\bvnc:|rdp:\/\/|Enter-PSSession|New-PSSession|rs-session|createRemoteSessions|recordRemoteSession|remote-session|remoteSessions|ops\/remote|remote\/(request|approve|consent|start)/i;

test("P34-1 no code, agent, page or tool carries a remote access path", () => {
  const hits = [];
  for (const d of ["lib", "agent", "public/app", "tools"]) for (const f of walk(path.join(ROOT, d))) { if (f.endsWith("Test-LabStaticSafety.ps1")) continue; /* a guard: this file lists the commands it BANS */ const text = fs.readFileSync(f, "utf8"); text.split("\n").forEach((line, i) => { if (BANNED.test(line)) hits.push(path.relative(ROOT, f) + ":" + (i + 1)); }); }
  assert.deepEqual(hits, []);
});
test("P34-2 on the running server the routes do not exist and a client cannot store a remote-tool id", async () => {
  const w = await boot({ VD_OPS: "1" });
  try {
    const c = client(w); await c.activate(w.owner.activationCode, "owner1"); await c.signIn(); await c.stepUp();
    const made = await c.call("POST", "/api/desk/tickets", { description: "printer is broken", teamviewerClientId: "123456789" }); assert.equal(made.status, 201, made.text);
    const rec = (await c.call("GET", "/api/desk/tickets/" + made.data.ticketId)).data.record; assert.equal(JSON.stringify(rec).includes("123456789"), false); assert.equal("teamviewerClientId" in rec, false);
    assert.equal((await c.call("POST", "/api/desk/tickets/" + made.data.ticketId + "/remote-session", { startedAt: new Date().toISOString() })).status, 404);
    for (const p of ["request", "approve", "consent", "start", "end", "deny"]) assert.equal((await c.call("POST", "/api/ops/remote/" + p, {})).status, 404, p);
  } finally { await w.app.close(); }
});
