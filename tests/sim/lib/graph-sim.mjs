// Shared Graph/Entra simulator core (real HTTP). Used by entra-sim.sim.mjs and world.sim.mjs.
// Result is [simulated]: models documented Graph behaviour, not a real tenant.
import http from "node:http";

const GRAPH = "https://graph.microsoft.com", SKU = "6fd2c87f-b296-42f0-b197-1e91e994b900";
const iso = (d) => d.toISOString().slice(0, 19) + "Z", daysAgo = (n) => new Date(Date.now() - n * 864e5);
let seed = 1; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

const CA = {
  mfaAll: { displayName: "Require MFA for all users", state: "enabled", conditions: { clientAppTypes: ["all"], users: { includeUsers: ["All"], excludeUsers: [] } }, grantControls: { builtInControls: ["mfa"] } },
  blockLegacy: { displayName: "Block legacy authentication", state: "enabled", conditions: { clientAppTypes: ["exchangeActiveSync", "other"], users: { includeUsers: ["All"], excludeUsers: [] } }, grantControls: { builtInControls: ["block"] } },
  blockLegacyReportOnly: { displayName: "Block legacy authentication (pilot)", state: "enabledForReportingButNotEnforced", conditions: { clientAppTypes: ["exchangeActiveSync", "other"], users: { includeUsers: ["All"], excludeUsers: [] } }, grantControls: { builtInControls: ["block"] } },
};

function buildTenant(sc) {
  seed = sc.seed || 7; const users = [];
  for (let i = 0; i < sc.users; i++) users.push({ id: "u" + i, userPrincipalName: `user${i}@contoso.test`, accountEnabled: true, userType: "Member", createdDateTime: iso(daysAgo(500)),
    licensed: true, lastSignIn: iso(daysAgo(1 + Math.floor(rnd() * 60))), mfa: true, hasManager: true, roles: [] });
  let idx = 0; const take = (k) => { const r = []; for (let j = 0; j < (k || 0); j++) r.push(users[idx++]); return r; };
  take(sc.admins).forEach((u) => { u.roles = ["Global Administrator"]; u.mfa = !sc.adminsNoMfa; });
  take(sc.noMfa).forEach((u) => { u.mfa = false; });
  take(sc.dormant).forEach((u) => { u.lastSignIn = iso(daysAgo(120 + Math.floor(rnd() * 300))); });
  take(sc.disabledLicensed).forEach((u) => { u.accountEnabled = false; });
  take(sc.noManager).forEach((u) => { u.hasManager = false; });
  for (let i = 0; i < (sc.guests || 0); i++) users.push({ id: "g" + i, userPrincipalName: `guest${i}_ext#EXT#@contoso.onmicrosoft.com`, accountEnabled: true, userType: "Guest", createdDateTime: iso(daysAgo(100)), licensed: false, lastSignIn: null, mfa: false, hasManager: false, roles: [] });
  return { users, ca: (sc.ca || []).map((k) => CA[k]) };
}

function startSim(sc) {
  const T = sc.tenant || buildTenant(sc), stats = { requests: 0, throttled: 0, byPath: {} }, throttled = new Set(), pageCap = sc.pageSize || 999;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://sim"), p = u.pathname.replace(/^\/v1\.0/, "");
    stats.requests++; stats.byPath[p] = (stats.byPath[p] || 0) + 1;
    const send = (code, body, h = {}) => { res.writeHead(code, { "content-type": "application/json", ...h }); res.end(JSON.stringify(body)); };
    const err = (code, c, m) => send(code, { error: { code: c, message: m } });
    if (req.headers.authorization !== "Bearer test-token") return err(401, "InvalidAuthenticationToken", "Access token is empty.");
    if ((sc.throttle || []).includes(p) && !throttled.has(p)) { throttled.add(p); stats.throttled++; return send(429, { error: { code: "TooManyRequests", message: "Too many requests." } }, { "Retry-After": "1" }); }
    if (sc.fail && sc.fail[p]) return err(sc.fail[p], sc.fail[p] === 403 ? "Authorization_RequestDenied" : "InternalServerError", "simulated " + sc.fail[p]);
    const page = (list, def) => {
      const top = Math.min(+u.searchParams.get("$top") || def, pageCap), skip = +u.searchParams.get("$skiptoken") || 0, body = { value: list.slice(skip, skip + top) };
      if (skip + top < list.length) { const q = new URLSearchParams(u.search); q.set("$skiptoken", String(skip + top)); body["@odata.nextLink"] = GRAPH + "/v1.0" + p + "?" + q.toString(); }
      send(200, body);
    };
    const members = T.users.filter((x) => x.userType === "Member");
    if (p === "/subscribedSkus") return send(200, { value: [{ skuId: SKU, skuPartNumber: "ENTERPRISEPACK", prepaidUnits: { enabled: members.length + 25 }, consumedUnits: members.filter((x) => x.licensed).length }] });
    if (p === "/identity/conditionalAccess/policies") return send(200, { value: T.ca.map((x, i) => ({ id: "ca" + i, ...x })) });
    if (p === "/policies/identitySecurityDefaultsEnforcementPolicy") return send(200, { id: "sd", isEnabled: !!sc.securityDefaults });
    if (p === "/policies/authorizationPolicy") return send(200, { id: "authorizationPolicy", allowInvitesFrom: sc.inviteFrom || "adminsAndGuestInviters" });
    if (p === "/directoryRoles") return send(200, { value: [{ id: "role-ga", displayName: "Global Administrator" }, { id: "role-ua", displayName: "User Administrator" }] });
    if (p === "/directoryRoles/role-ga/members") return page(T.users.filter((x) => x.roles.includes("Global Administrator")).map((x) => ({ "@odata.type": "#microsoft.graph.user", id: x.id })), 100);
    if (p === "/directoryRoles/role-ua/members") return page([], 100);
    if (p === "/reports/authenticationMethods/userRegistrationDetails") {
      if (!sc.p1 && sc.p1 !== undefined) return err(403, "Authentication_RequestFromNonPremiumTenantOrB2CTenant", "Neither tenant is B2C or tenant doesn't have premium license");
      return page(members.map((x) => ({ id: x.id, userPrincipalName: x.userPrincipalName, isMfaRegistered: x.mfa })), 100);
    }
    if (p === "/users") {
      const sel = u.searchParams.get("$select") || "", wantSign = sel.includes("signInActivity"), wantMgr = (u.searchParams.get("$expand") || "").includes("manager");
      if (wantSign && sc.p1 === false) return err(403, "Authentication_RequestFromNonPremiumTenantOrB2CTenant", "Neither tenant is B2C or tenant doesn't have premium license");
      return page(T.users.map((x) => { const o = { id: x.id, userPrincipalName: x.userPrincipalName, accountEnabled: x.accountEnabled, userType: x.userType, createdDateTime: x.createdDateTime, assignedLicenses: x.licensed ? [{ disabledPlans: [], skuId: SKU }] : [] };
        if (wantSign) o.signInActivity = x.lastSignIn ? { lastSignInDateTime: x.lastSignIn, lastSuccessfulSignInDateTime: x.lastSignIn } : {};
        if (wantMgr && x.hasManager) o.manager = { "@odata.type": "#microsoft.graph.user", id: "mgr-1" }; return o; }), 100);
    }
    return err(404, "Request_ResourceNotFound", "Resource not found for the segment '" + p + "'.");
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ base: "http://127.0.0.1:" + srv.address().port, stats, T, close: () => { srv.closeAllConnections && srv.closeAllConnections(); srv.close(); } })));
}

export { GRAPH, SKU, iso, daysAgo, CA, buildTenant, startSim };
