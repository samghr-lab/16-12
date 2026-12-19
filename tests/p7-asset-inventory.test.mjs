/* P7 asset inventory. Evidence: [simulated] T0, in-memory stores, but the REAL device registry (token + key enrolment). Proves the merge logic and its honesty rules; says nothing about real fleets. */
import test from "node:test"; import assert from "node:assert/strict"; import crypto from "node:crypto";
import { createDeviceRegistry } from "../lib/identity/device.mjs"; import { createMemoryStore } from "../lib/store/cas-store.mjs"; import { newDeviceKey } from "../lib/integrity/signed-result.mjs";
import { createNativeDesk } from "../lib/platform/native-desk.mjs"; import { createTelemetryService } from "../lib/platform/mon-telemetry.mjs"; import { createAssetInventory } from "../lib/platform/asset-inventory.mjs";
const T = "acme-corp", ADMIN = "admin:ali", MIN = 60_000;
const world = () => { const store = createMemoryStore(); let t = 1_800_000_000_000; const now = () => t, reg = createDeviceRegistry({ store, now }), tele = createTelemetryService({ store, now }), desk = createNativeDesk({ store, tenantId: T, now, policy: undefined, classify: () => ({ allowed: false }) });
  const owners = new Map(); const ownership = { ownerOf: async (_t, id) => owners.get(id) || null }; const inv = createAssetInventory({ devices: reg, ownership, telemetry: tele, desk, now });
  const enroll = async (cls, host, os = "26100") => { if (cls === "managed") await reg.addAllowList({ tenantId: T, hostnames: [host], actor: ADMIN }); const tok = (await reg.issueEnrollmentToken({ tenantId: T, deviceClass: cls, actor: ADMIN })).token; const r = await reg.enroll({ token: tok, publicKeyPem: newDeviceKey().publicKeyPem, keyStorage: "software", hostname: host, osBuild: os }); assert.equal(r.ok, true); return r.deviceId; };
  return { reg, tele, desk, owners, inv, enroll, adv: (m) => { t += m * MIN; } }; };
test("P7-J1 inventory merges registry + owner + telemetry + open tickets; worst health first; never-reported is 'unknown' (not ok)", async () => {
  const w = world(); const a = await w.enroll("managed", "pc-01"), b = await w.enroll("managed", "pc-02"), c = await w.enroll("managed", "pc-03"); w.owners.set(a, "emp-1");
  await w.tele.ingest({ tenantId: T, deviceId: a, facts: { cpu_pct: 10 } }); await w.tele.ingest({ tenantId: T, deviceId: b, facts: { disk_used_pct: 97 } });
  await w.desk.openRaw({ description: "disque plein sur pc-02", category: "Hardware/Endpoint", deviceId: b }); const r = await w.inv.list(T);
  assert.equal(r.ok, true); assert.deepEqual(r.devices.map((d) => [d.hostname, d.health]), [["pc-02", "crit"], ["pc-03", "unknown"], ["pc-01", "ok"]].sort((x, y) => ({ crit: 0, unknown: 2, ok: 3 }[x[1]] - { crit: 0, unknown: 2, ok: 3 }[y[1]])));
  const row = (id) => r.devices.find((d) => d.deviceId === id); assert.equal(row(a).ownerPersonId, "emp-1"); assert.equal(row(b).openTickets, 1); assert.equal(row(c).telemetrySource, null);
  assert.deepEqual([r.summary.total, r.summary.unowned, r.summary.neverReported, r.summary.critical, r.summary.withOpenTickets], [3, 2, 1, 1, 1]);
});
test("P7-J2 honesty: device-reported fields are labelled self-reported/unattested; the note says it is enrolled devices only; no public key or token ever appears", async () => {
  const w = world(); const id = await w.enroll("self", "laptop-9", "22631"); const r = await w.inv.list(T), row = r.devices[0];
  assert.ok(!("keyStorage" in row) && !("keyStorageAttested" in row), "key-storage claims are not exposed (guard S5-K2)"); assert.equal(row.state, "pending"); assert.match(r.note, /enrolled devices only/); assert.match(r.note, /self-reported/); assert.doesNotMatch(JSON.stringify(r), /BEGIN PUBLIC KEY|publicKeyPem|tokenRef|fingerprint/); assert.equal(row.deviceId, id);
});
test("P7-J3 tenant isolation and bad tenant: another company sees nothing; malformed id is refused", async () => {
  const w = world(); await w.enroll("managed", "pc-01"); assert.equal((await w.inv.list("other-co")).devices.length, 0); assert.deepEqual(await w.inv.list("x"), { ok: false, error: "bad_tenant" }); assert.equal((await w.inv.list(T)).devices.length, 1);
});
test("P7-J4 stale devices are counted; closed tickets are not counted as open; revoked devices keep their row, lose the owner and are not 'unowned'", async () => {
  const w = world(); const a = await w.enroll("managed", "pc-01"), b = await w.enroll("managed", "pc-02"); w.owners.set(b, "emp-2"); await w.tele.ingest({ tenantId: T, deviceId: a, facts: { cpu_pct: 5 } }); w.adv(130);
  const o = await w.desk.openRaw({ description: "écran noir encore", category: "Hardware/Endpoint", deviceId: a }); await w.desk.rejectResolution(o.ticketId); await w.desk.takeL2(o.ticketId); await w.desk.resolveL2(o.ticketId); await w.desk.close(o.ticketId);
  await w.reg.revoke({ deviceId: b, actor: ADMIN, reason: "lost" }); const r = await w.inv.list(T), ra = r.devices.find((d) => d.deviceId === a), rb = r.devices.find((d) => d.deviceId === b);
  assert.equal(ra.stale, true); assert.equal(ra.health, "crit"); assert.equal(ra.openTickets, 0); assert.equal(rb.state, "revoked"); assert.equal(rb.ownerPersonId, null); assert.deepEqual([r.summary.unowned, r.summary.stale], [1, 1]); // pc-01 (active, no owner) counts; the revoked pc-02 does not
});
test("P7-J5 summary breakdowns by state, class and OS build; unknown OS counted as 'unknown'", async () => {
  const w = world(); await w.enroll("managed", "pc-01", "26100"); await w.enroll("managed", "pc-02", "26100"); await w.enroll("self", "pc-03", ""); const s = (await w.inv.list(T)).summary;
  assert.deepEqual(s.byState, { active: 2, pending: 1 }); assert.deepEqual(s.byClass, { managed: 2, self: 1 }); assert.deepEqual(s.byOsBuild, { "26100": 2, unknown: 1 });
});
