/* COMPOSITION ROOT (owner order P4): every service of the platform on one server, plus the pages in public/app. Knows nothing about scenario-gym: the trees, the engine and the rule router
   are INJECTED by tools/start.mjs (or a test). Everything persisted goes through the encrypted store (AES-256-GCM) over a single-process file store.
   It is not a deployment: no certificates, keys or hosting are created here; a non-loopback HOST needs TLS. The file store is a development store. */
import fs from "node:fs";
import path from "node:path";
import { createFileStore } from "../store/file-store.mjs";
import { createPgStore } from "../store/pg-store.mjs";
import { proofKeyFromEnv } from "../store/rls-proof.mjs";
import { createPgPool } from "../store/pg-config.mjs";
import { createEncryptedStore, keyringFromEnv } from "../store/encrypted-store.mjs";
import { scopedStore } from "../store/tenant-store.mjs";
import { createSessionService } from "../identity/session.mjs";
import { createDeviceRegistry } from "../identity/device.mjs";
import { createOwnershipRegistry } from "../identity/device-ownership.mjs";
import { createPersonRegistry } from "../authority/persons.mjs";
import { createCompanyRegistry, COMPANY_SCHEMA } from "../authority/companies.mjs";
import { createMatrixService } from "../authority/matrix.mjs";
import { createPermitAuthority } from "../authority/authority.mjs";
import { createRunStart } from "../authority/run-start.mjs";
import { createAuditChain } from "../authority/audit-chain.mjs";
import { canonicalJson, signBytes, keyFingerprint, generateSigningKey } from "../integrity/manifest.mjs";
import { newDeviceKey } from "../integrity/signed-result.mjs";
import { agentApproval } from "../business/fix-registry.mjs";
import { createLimiter } from "./ratelimit.mjs";
import { createHttpServer } from "./http-server.mjs";
import { sessionAuthorizer, serverConfigFromEnv } from "./compose.mjs";
import { composeRepairs } from "./compose-repairs.mjs";
import { createDeskApi } from "./desk-http.mjs";
import { COLLAB_LIMITS } from "./desk-collab.mjs";
import { createDeskApprovals } from "./desk-approval.mjs";
import { createLabRepair, createLabRunnerApi } from "./lab-repair.mjs";
import { createAlertTickets } from "./mon-alert-tickets.mjs";
import { createDeviceApi } from "./device-http.mjs";
import { createDeviceAuth } from "./device-auth.mjs";
import { createProbeService } from "./probe-service.mjs";
import { createBot, createBotApi, BOT_LIMITS } from "./bot-service.mjs";
import { createAiSettings, createAdminApi, platformOwnersFromEnv } from "./ai-settings.mjs";
import { createPolicyService, createPolicyApi } from "./policy-service.mjs";
import { createOnboardingApi } from "./onboarding.mjs";
import { createAccounts } from "./accounts.mjs";
import { createLocalAuthApi } from "./auth-local.mjs";
import { createAppApi } from "./app-api.mjs";
import { createSignup, createSignupApi } from "./signup.mjs";
import { createOpsApi } from "./ops-http.mjs";
import { createKillSwitchApi } from "./kill-switch.mjs";
import { createOpsServices } from "./ops-compose.mjs";
import { createContractAuthority } from "./psa-authority.mjs";
import { createMonitorScheduler } from "./mon-scheduler.mjs";
import { createTelemetryService } from "./mon-telemetry.mjs";
import { createHardwareInventory } from "./asset-hw.mjs";

export const PAGES = Object.freeze({ "/app/login": "login.html", "/app/support": "support.html", "/app/admin/ai": "admin-ai.html", "/app/stop": "stop.html", "/app/admin/policy": "admin-policy.html", "/app/desk": "desk.html", "/app/onboard": "onboard.html", "/app/signup": "signup.html", "/app/permissions": "permissions.html", "/app/ops": "ops.html", "/app/patch": "patch.html", "/app/journey": "journey.html", "/app/reports": "reports.html", "/app/admin/signups": "admin-signups.html" });
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const BOOT = "platform/bootstrap";

/* stores + keys shared by the server and the bootstrap command */
export function openStores({ dataDir, env = process.env }) {
  /* M1: VD_STORE=postgres uses the RLS-protected Postgres store (lib/store/pg-store.mjs); default stays the local encrypted file store */
  let file;
  if (env.VD_STORE === "postgres") { const proofKey = proofKeyFromEnv(env), pool = createPgPool(env), base = createPgStore({ pool, proofKey }); let ended = false; file = Object.assign(base, { async close() { if (!ended) { ended = true; await pool.end(); } } }); }
  else if (env.VD_STORE && env.VD_STORE !== "file") throw new Error("refused: VD_STORE must be file or postgres");
  else file = createFileStore(dataDir);
  let ring; try { ring = keyringFromEnv(env); } catch (e) { void file.close(); throw new Error("refused: set VD_STORE_KEYS and VD_STORE_KEY_CURRENT (node tools/bootstrap.mjs --new-keys prints a fresh set): " + e.message); }
  return { file, ring, store: createEncryptedStore({ store: file, keys: ring.keys, current: ring.current }) };
}
async function once(store, key, make) { let e = await store.get(key); if (!e) { await store.putIfNew(key, make()); e = await store.get(key); } return e.value; }

/* FIRST RUN: creates the owner's own company, the owner (its first lead) and a one-time activation code. Refused as soon as an owner exists: the marker is claimed atomically before anything else.
   This is a command run by somebody who already holds the data directory and the store keys; there is no HTTP route for it. */
export async function bootstrapOwner({ store, login, name = "Owner", tenantId = "velodesk-owner", company = "VeloDesk", now = () => Date.now(), ownerKeyExternal = false }) {
  if (await store.get(BOOT)) return { ok: false, reason: "already_bootstrapped" };
  if (!(await store.putIfNew(BOOT, { state: "creating", at: now() }))) return { ok: false, reason: "already_bootstrapped" };
  const release = async (reason) => { const e = await store.get(BOOT); if (e) await store.deleteIfMatch(BOOT, e.etag); return { ok: false, reason }; };
  const chain = createAuditChain({ store, now }), key = generateSigningKey();
  const bootstrapPersons = createPersonRegistry({ store, now, audit: chain.sink });
  const companies = createCompanyRegistry({ store, persons: bootstrapPersons, ownerPublicKeyPem: key.publicKeyPem, now, audit: chain.sink, auditStrict: (e) => chain.append(e) });
  const record = companyRecord({ tenantId, name: company, leadName: name, publicKeyPem: key.publicKeyPem, now: now() });
  const made = await companies.create(record, signBytes(canonicalJson(record), key.privateKeyPem));
  if (!made.ok) return release(made.reason);
  const accounts = createAccounts({ store, persons: bootstrapPersons, now, audit: chain.sink });
  const inv = await accounts.invite({ tenantId, personId: made.firstLeadPersonId, login, actor: "bootstrap", recoveryEligible: true });
  if (!inv.ok) return release(inv.reason);
  await store.putIfNew("platform/owner-key", { publicKeyPem: key.publicKeyPem, privateKeyPem: ownerKeyExternal ? null : key.privateKeyPem });
  const e = await store.get(BOOT); await store.putIfMatch(BOOT, { state: "done", ownerPersonId: made.firstLeadPersonId, tenantId, at: now() }, e.etag);
  return { ok: true, ownerPersonId: made.firstLeadPersonId, tenantId, activationCode: inv.activationCode, login: inv.login, ...(ownerKeyExternal ? { ownerPrivateKeyPem: key.privateKeyPem } : {}) };
}
const LOOPBACK = ["127.0.0.1", "localhost", "::1"];
const loopbackOrigin = (v) => { try { return LOOPBACK.includes(new URL(v).hostname.replace(/^\[|\]$/g, "")); } catch { return false; } };
const uuid = () => globalThis.crypto.randomUUID();
export const companyRecord = ({ tenantId, name, leadName, publicKeyPem, now }) => ({ schema: COMPANY_SCHEMA, tenantId, name, issuedAt: now, notAfter: now + 3600_000, firstLead: { entraObjectId: uuid(), displayName: leadName }, ownerFingerprint: keyFingerprint(publicKeyPem) });

export async function buildApp({ env = process.env, dataDir = env.VD_DATA_DIR || "./.app-data", publicDir, trees, decide, verifyMap = {}, routeText, fetchImpl, now = () => Date.now(), origin = env.VD_ORIGIN || null } = {}) {
  if (!trees || typeof decide !== "function" || typeof routeText !== "function" || !publicDir) throw new Error("trees, decide, routeText and publicDir are required (injected)");
  const { host, port } = serverConfigFromEnv(env);
  const tls = env.VD_TLS_CERT && env.VD_TLS_KEY ? { cert: fs.readFileSync(env.VD_TLS_CERT), key: fs.readFileSync(env.VD_TLS_KEY) } : null;
  const simulation = env.VD_ENV !== "production";
  /* P7 ops surface: OFF unless VD_OPS=1, and refused outright in production: the patch / directory parts are simulations (labelled as such) and must never be reachable on a real deployment without a reviewed decision. */
  const opsOn = env.VD_OPS === "1";
  if (opsOn && !simulation) throw new Error("refused: VD_OPS=1 is simulation-only (its executors are simulated); it cannot run with VD_ENV=production");
  if (opsOn && !LOOPBACK.includes(host)) throw new Error("refused: VD_OPS=1 is simulation-only: only on a loopback HOST");
  /* LAB repair runner (lab-repair.mjs): OFF unless VD_LAB_REPAIR=1; simulation + loopback only, so it can never be exposed by a deployment. */
  const labOn = env.VD_LAB_REPAIR === "1";
  if (labOn && (!simulation || !LOOPBACK.includes(host))) throw new Error("refused: VD_LAB_REPAIR=1 is a lab mode: not in production and only on a loopback HOST");
  /* a loopback bind does not protect a server that sits behind a proxy or a tunnel (the staging layout), so for both modes a shared environment or a public origin is refused too */
  for (const [on, flag] of [[opsOn, "VD_OPS=1 is simulation-only"], [labOn, "VD_LAB_REPAIR=1 is a lab mode"]]) {
    if (on && !["", "development", "test"].includes(env.VD_ENV || "")) throw new Error("refused: " + flag + ": not with VD_ENV=" + env.VD_ENV);
    if (on && env.VD_ORIGIN && !loopbackOrigin(env.VD_ORIGIN)) throw new Error("refused: " + flag + ": VD_ORIGIN must be a loopback address");
  }
  if (!simulation && (!tls || !origin?.startsWith("https://"))) throw new Error("refused: VD_ENV=production needs TLS and an https VD_ORIGIN");
  const { file, ring, store } = openStores({ dataDir, env });
  try {
    const boot = (await store.get(BOOT))?.value;
    if (!boot || boot.state !== "done") throw new Error("refused: not bootstrapped. Run: node tools/bootstrap.mjs --login <name>");
    const ownerKey = (await store.get("platform/owner-key")).value;
    const externalKey = env.VD_OWNER_KEY_FILE ? fs.readFileSync(env.VD_OWNER_KEY_FILE, "utf8") : null, ownerPrivate = externalKey || ownerKey.privateKeyPem;
    const owners = platformOwnersFromEnv(env).length ? platformOwnersFromEnv(env) : env.VD_PLATFORM_OWNERS ? [] : [boot.ownerPersonId]; // a set but unusable list means nobody
    const chain = createAuditChain({ store, now }), audit = chain.sink, auditStrict = (e) => chain.append(e);
    const companies = createCompanyRegistry({ store, persons: createPersonRegistry({ store, now, audit }), ownerPublicKeyPem: ownerKey.publicKeyPem, now, audit, auditStrict });
    const persons = createPersonRegistry({ store, now, audit, companies });
    const devices = createDeviceRegistry({ store, now, audit, companies });
    const limiter = createLimiter({ store, now });
    const sessionSecret = env.VD_SESSION_SECRET || (await once(store, "platform/session-secret", () => ({ s: generateSigningKey().privateKeyPem }))).s;
    const sessions = createSessionService({ store, secrets: { current: sessionSecret }, now });
    const accounts = createAccounts({ store, persons, now, audit });
    const signer = await once(store, "platform/exec-key", () => ({ kid: "x1", ...newDeviceKey() }));
    const matrices = createMatrixService({ store, persons, classify: agentApproval, now, audit });
    const authority = createPermitAuthority({ store, persons, matrices, devices, classify: agentApproval, now, audit, auditStrict });
    const runStart = createRunStart({ store, authority, devices, auditStrict, audit, now });
    const ownership = createOwnershipRegistry({ store, devices, persons, now, auditStrict, audit });
    const policy = createPolicyService({ store, trees, auditStrict, now });
    const settings = createAiSettings({ store: file, keys: ring.keys, current: ring.current, fetchImpl, audit, now });
    const probes = createProbeService({ store, now, audit });
    const repairs = composeRepairs({ store, now, audit, trees, decide, verifyMap, route: routeText, matrixFor: policy.matrixFor,
      orderDeps: { store, devices, runStart, authority, signer: { kid: signer.kid, privateKeyPem: signer.privateKeyPem }, auditStrict, audit, limiter, persons } });
    const approvals = createDeskApprovals({ authority, bridge: repairs.bridge, ownership, deskFor: repairs.deskFor, audit, now });
    const bot = createBot({ store, deskFor: repairs.deskFor, coordinatorFor: repairs.coordinatorFor, bridge: repairs.bridge, probes, ownership, devices, trees, decide, routeText, settings, matrixFor: policy.matrixFor, limiter, now, audit });
    probes.setListener(bot.onProbeFacts);

    /* last_seen = the last authenticated device request (written at most once a minute) */
    const seenKey = (d) => "seen/" + d, deviceAuth = createDeviceAuth({ store, devices, now });
    const auth = { ...deviceAuth, async verify(req) {
      const r = await deviceAuth.verify(req);
      if (r.ok && !(await signup.entitled(r.device.tenantId))) return { ok: false, reason: "company_suspended" };
      if (r.ok) { try { const s = scopedStore(store, r.device.tenantId), k = seenKey(r.device.deviceId), e = await s.get(k); if (!e) await s.putIfNew(k, { at: now() }); else if (now() - e.value.at >= 60_000) await s.putIfMatch(k, { at: now() }, e.etag); } catch { /* monitoring only */ } }
      return r;
    } };
    const seenOf = async (t, d) => { const e = await scopedStore(store, t).get(seenKey(d)); return e ? new Date(e.value.at).toISOString() : null; };
    const telemetry = opsOn ? createTelemetryService({ store, now, audit }) : null, hardware = opsOn ? createHardwareInventory({ store, now }) : null;
    const lab = labOn ? createLabRepair({ store, deskFor: repairs.deskFor, token: env.VD_LAB_RUNNER_TOKEN, audit, now, killSwitch: repairs.killSwitch }) : null;
    /* monitoring alert -> ticket (mon-alert-tickets.mjs), with the telemetry that VD_OPS=1 turns on */
    const alertsFor = (tenantId) => createAlertTickets({ store, tenantId, desk: repairs.deskFor(tenantId), audit, now });
    const onTelemetry = opsOn ? ({ tenantId, deviceId, alerts, observed }) => alertsFor(tenantId).open({ deviceId, source: "agent", alerts, observed }) : null;
    const onInventory = opsOn ? ({ tenantId, deviceId }) => alertsFor(tenantId).drain("hw/" + deviceId) : null;
    const deviceApi = createDeviceApi({ auth, orders: repairs.orders, devices, limiter, probes, telemetry, onTelemetry, inventory: hardware, onInventory, onSettled: repairs.onSettled, audit, now });

    const signRecord = ownerPrivate ? ({ tenantId, name, leadName }) => { const record = companyRecord({ tenantId, name, leadName, publicKeyPem: ownerKey.publicKeyPem, now: now() }); return { record, signature: signBytes(canonicalJson(record), ownerPrivate) }; } : null;
    const signup = signRecord ? createSignup({ store, now, companies, accounts, signRecord, limiter, audit, ownerTenantId: boot.tenantId }) : null;
    if (!signup) throw new Error("refused: the owner signing key is not available (VD_OWNER_KEY_FILE missing or stored key removed); sign-up and subscriptions need it");
    const local = ["http://127.0.0.1", "http://localhost"];
    const originList = () => (origin ? [origin] : local.map((o) => o + ":" + (http.server.address()?.port ?? port)));
    /* the authorizer needs one origin: accept the request's own when it is in the list */
    const baseAuthorize = async (req) => { const o = req.headers?.origin, list = originList(); return sessionAuthorizer({ sessions, persons, origin: list.includes(o) ? o : list[0] })(req); };
    const authorize = async (req) => { const a = await baseAuthorize(req); return a.ok && !(await signup.entitled(a.tenantId)) ? { ok: false } : a; }; // a suspended or expired company cannot act
    const origins = { includes: (o) => originList().includes(o), length: 1 };

    const onboarding = createOnboardingApi({ companies, persons, devices, ownership, authorize, ownerPersonIds: owners, accounts, audit,
      platformKey: signer.publicKeyPem,
      signRecord,
      stepUp: (a) => accounts.steppedUp({ personId: a.personId, sid: a.sid }) });
    const companiesList = async () => (await store.list("company/")).map((e) => ({ tenantId: e.value.tenantId, name: e.value.record.name, status: e.value.status }));

    const files = new Map();
    for (const f of fs.readdirSync(publicDir)) if (TYPES[path.extname(f)]) files.set(f, fs.readFileSync(path.join(publicDir, f)));
    const page = (name) => ({ status: 200, headers: { "content-type": TYPES[path.extname(name)], "cache-control": "no-store", "content-security-policy": CSP, "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer" }, body: files.get(name) });
    const pages = async (req) => {
      if (req.method !== "GET") return { status: 405, body: "" };
      const p = req.path.replace(/\/+$/, "");
      if (p === "" || p === "/app") return { status: 302, headers: { location: "/app/login" }, body: "" };
      const name = PAGES[p] || (p.startsWith("/app/") ? p.slice(5) : null); // only names read at start-up: no path reaches the disk
      return name && files.has(name) ? page(name) : { status: 404, body: "not found" };
    };

    /* R-1: the monitoring sweep runs by itself (VD_OPS=1 only, like everything it touches). VD_SCHEDULER=off stops it; VD_SCHEDULER_MS sets the interval */
    const opsFor = opsOn ? createOpsServices({ trees, decide, store, persons, devices, ownership, repairs, policy, telemetry, hardware, auditStrict, audit, now }) : null;
    const activeCompanies = async () => { const out = []; for (const c of await companiesList()) if (c.status === "active" && (await signup.entitled(c.tenantId))) out.push(c.tenantId); return out; };
    const scheduler = opsOn ? createMonitorScheduler({ store, opsFor, listTenants: activeCompanies, auditStrict, audit, now, intervalMs: Number(env.VD_SCHEDULER_MS) > 0 ? Number(env.VD_SCHEDULER_MS) : undefined, minIntervalMs: 50 }) : null;
    const http = createHttpServer({ host, tls, trustedProxies: String(env.VD_TRUSTED_PROXIES || "").split(",").map((x) => x.trim()).filter(Boolean), ready: async () => { if (typeof file.ping !== "function") return true; const r = await file.ping(); return r.ok === true && r.rls === true && r.forced === true && r.roleBypassesRls === false && r.policyInPlace === true && r.unprovenSeesNothing === true && r.proofAccepted === true && r.cannotCreateObjects === true; }, routes: [
      { prefix: "/api/auth", handler: createLocalAuthApi({ accounts, sessions, limiter, origins }) },
      { prefix: "/api/signup", handler: createSignupApi({ service: signup, authorize, ownerPersonIds: owners, stepUp: (a) => accounts.steppedUp({ personId: a.personId, sid: a.sid }), origins }) },
      { prefix: "/api/app", handler: createAppApi({ auditEntries: async () => chain.entries(Math.max(1, (await chain.head()).seq - 500)), entitled: signup.entitled, sessions, authorize, persons, accounts, devices, store, ownership, companiesList, policy, trees, settings, simulation, ops: opsOn, ownerPersonIds: owners, seenOf }) },
      { prefix: "/api/device", handler: deviceApi },
      { prefix: "/api/desk", handler: createDeskApi({ deskFor: repairs.deskFor, authorize, stepUp: (a) => accounts.steppedUp({ personId: a.personId, sid: a.sid }), bridge: repairs.bridge, approvals, lab, audit, now, trees, peopleOf: async (t) => (await store.list("person/")).map((e) => e.value).filter((p) => p.tenantId === t && p.status === "active").map((p) => ({ personId: p.personId, name: p.displayName, role: p.role })) }), maxBody: COLLAB_LIMITS.bodyBytes },
      ...(lab ? [{ prefix: "/api/lab", handler: createLabRunnerApi({ lab }) }] : []),
      { prefix: "/api/bot", handler: createBotApi({ bot, authorize }), maxBody: BOT_LIMITS.bodyBytes },
      { prefix: "/api/admin", handler: createAdminApi({ settings, authorize, ownerPersonIds: owners, stepUp: (a) => accounts.steppedUp({ personId: a.personId, sid: a.sid }) }) },
      { prefix: "/api/killswitch", handler: createKillSwitchApi({ killSwitch: repairs.killSwitch, authorize, companiesList, ownerPersonIds: owners, stepUp: (a) => accounts.steppedUp({ personId: a.personId, sid: a.sid }) }) },
      { prefix: "/api/policy", handler: createPolicyApi({ policy, authorize, stepUp: (a) => accounts.steppedUp({ personId: a.personId, sid: a.sid }) }) },
      { prefix: "/api/onboarding", handler: onboarding },
      ...(opsOn ? [{ prefix: "/api/ops", handler: createOpsApi({ authorize, contracts: createContractAuthority({ store, ownerTenantId: boot.tenantId, ownerPersonIds: owners, people: async () => (await store.list("person/")).map((e) => e.value), auditStrict, now }), companyExists: async (t) => (await companiesList()).some((c) => c.tenantId === t && c.status === "active"), stepUp: (a) => accounts.steppedUp({ personId: a.personId, sid: a.sid }), opsFor, scheduler, limiter }) }] : []),
      { prefix: "/app", handler: pages },
      { prefix: "/", handler: async (req) => (req.path === "/" ? { status: 302, headers: { location: "/app/login" }, body: "" } : { status: 404, body: "not found" }) },
    ] });
    return {
      server: http.server, owners, simulation, opsEnabled: opsOn, services: { signup, store, persons, devices, ownership, accounts, companies, repairs, probes, settings },
      async listen(p = port) { const a = await http.listen(p); if (scheduler && env.VD_SCHEDULER !== "off") scheduler.start(); return a; },
      async close() { if (scheduler) await scheduler.stop(); await http.close(); await file.close(); },
    };
  } catch (e) { await file.close(); throw e; }
}
