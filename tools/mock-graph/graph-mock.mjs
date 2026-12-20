/* [SIMULATED] Microsoft Graph mock for P7 tests.  THIS IS NOT MICROSOFT GRAPH.
   - It answers a SMALL, read-only subset in the OData shape Graph uses (users, groups, members, signIns, organization).
   - Everything is deterministic (seeded) and in-process: it opens NO port, makes NO network call and imports only node:crypto.
   - Every response carries header  x-velo-simulated: 1 . Any evidence produced with it must be tagged [simulated].
   - Error codes/messages are APPROXIMATIONS of Graph's behaviour, not copies: real behaviour is a T3 question (a real tenant).
   - Requests other than GET are refused with 403 whatever the token holds: the app registration being modelled is read-only (contract S8). */
import crypto from "node:crypto";

export const SIMULATED = true;
export const MOCK_VERSION = "1";
const HOST = "https://graph.mock.invalid";   // .invalid never resolves: a nextLink can never reach a real server
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const guid = (s) => { const h = sha(s); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };

// roles (application permissions) that satisfy each endpoint. A SIMPLIFICATION of Microsoft's least-privilege tables.
const NEEDS = {
  users:   [["User.Read.All"], ["Directory.Read.All"]],
  groups:  [["Group.Read.All"], ["Directory.Read.All"]],
  members: [["GroupMember.Read.All"], ["Group.Read.All"], ["Directory.Read.All"]],
  signIns: [["AuditLog.Read.All", "Directory.Read.All"]]              // both are required (verified against Microsoft Learn on 2026-12-18)
};
export const READ_ROLES = ["User.Read.All", "Group.Read.All", "GroupMember.Read.All", "AuditLog.Read.All", "Directory.Read.All"];

export function createMockGraph(opts = {}) {
  const o = { seed: 1, userCount: 250, groupCount: 12, tenantId: guid("tenant-" + (opts.seed ?? 1)), premium: false,
              now: () => Date.now(), tokenTtlSec: 3600, throttleEvery: 0, faults: [], defaultPageSize: 100, ...opts };
  const tenantId = o.tenantId;
  const first = ["Amel", "Sami", "Ines", "Karim", "Nour", "Omar", "Salma", "Youssef", "Rania", "Hichem"], last = ["Gharbi", "Mansour", "Jlassi", "Haddad", "Trabelsi", "Dridi"];
  let rev = 0;                                       // bumps on every mutation so tests can detect change
  const users = new Map(), groups = new Map(), members = new Map();
  for (let i = 0; i < o.userCount; i++) {
    const id = guid(`u-${o.seed}-${i}`), f = first[parseInt(sha(`f${o.seed}${i}`).slice(0, 4), 16) % first.length], l = last[parseInt(sha(`l${o.seed}${i}`).slice(0, 4), 16) % last.length];
    const guest = parseInt(sha(`g${o.seed}${i}`).slice(0, 2), 16) % 20 === 0;
    users.set(id, { id, displayName: `${f} ${l}`, userPrincipalName: `${f}.${l}${i}@mock.invalid`.toLowerCase(), mail: `${f}.${l}${i}@mock.invalid`.toLowerCase(), accountEnabled: true, userType: guest ? "Guest" : "Member", createdDateTime: "2026-01-01T00:00:00Z" });
  }
  const uids = [...users.keys()];
  for (let g = 0; g < o.groupCount; g++) {
    const id = guid(`g-${o.seed}-${g}`); groups.set(id, { id, displayName: `Group-${g}`, securityEnabled: true, mailEnabled: false });
    members.set(id, uids.filter((_, i) => (i + g) % (g + 2) === 0).map((u) => ({ "@odata.type": "#microsoft.graph.user", id: u })));
  }
  const gids = [...groups.keys()];
  if (gids.length > 1) members.get(gids[0]).push({ "@odata.type": "#microsoft.graph.group", id: gids[1] });   // one NESTED group

  const tokens = new Map(); let tokenSeq = 0, requestSeq = 0, served = 0;
  const stats = { requests: 0, byStatus: {} };
  const faultState = (o.faults || []).map((f) => ({ ...f, left: f.times ?? 1 }));

  function issueToken({ roles = READ_ROLES, tid = tenantId, ttlSec = o.tokenTtlSec, expired = false } = {}) {
    const t = `mock-token-${++tokenSeq}-${sha(String(tokenSeq) + o.seed).slice(0, 12)}`;
    tokens.set(t, { roles: [...roles], tid, exp: expired ? o.now() - 1000 : o.now() + ttlSec * 1000 });
    return t;
  }
  const reply = (status, body, extra = {}) => {
    stats.requests++; stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;
    return { status, headers: { "content-type": "application/json", "x-velo-simulated": "1", "x-velo-mock-version": MOCK_VERSION, "request-id": guid("req-" + (++requestSeq)), ...extra }, body };
  };
  const err = (status, code, message, extra) => reply(status, { error: { code, message: `[simulated] ${message}` } }, extra);
  const page = (items, query, path, ctx) => {
    const top = Math.min(Math.max(parseInt(query.get("$top") || o.defaultPageSize, 10) || o.defaultPageSize, 1), 999);
    const skip = query.get("$skiptoken") ? parseInt(String(query.get("$skiptoken")).replace("mockskip:", ""), 10) : 0;
    if (!(skip >= 0)) return err(400, "Request_BadRequest", "invalid $skiptoken");
    const slice = items.slice(skip, skip + top); const body = { "@odata.context": `${HOST}/v1.0/$metadata#${ctx}`, value: slice };
    if (skip + top < items.length) { const q = new URLSearchParams(query); q.set("$skiptoken", "mockskip:" + (skip + top)); body["@odata.nextLink"] = `${HOST}${path}?${q.toString()}`; }
    return reply(200, body);
  };
  const select = (obj, q) => { const s = q.get("$select"); if (!s) return obj; const keep = new Set(["id", ...s.split(",")]); return Object.fromEntries(Object.entries(obj).filter(([k]) => keep.has(k))); };

  function handle(req) {
    const method = String(req.method || "GET").toUpperCase();
    const u = new URL(req.url, HOST); const path = u.pathname.replace(/\/+$/, ""); const q = u.searchParams;
    const auth = (req.headers && (req.headers.authorization || req.headers.Authorization)) || "";
    served++;
    // fault injection first: it models infrastructure trouble, independent of auth
    for (const f of faultState) if (f.left > 0 && new RegExp(f.pathRe).test(path + (u.search || ""))) { f.left--; return err(f.status, f.code || "serviceNotAvailable", f.message || "injected fault", f.status === 429 ? { "retry-after": String(f.retryAfter ?? 2) } : {}); }
    if (o.throttleEvery > 0 && served % o.throttleEvery === 0) return err(429, "TooManyRequests", "throttled", { "retry-after": "2" });
    const m = /^Bearer (\S+)$/.exec(auth); const tok = m && tokens.get(m[1]);
    if (!tok) return err(401, "InvalidAuthenticationToken", "Access token is missing or invalid.");
    if (tok.exp <= o.now()) return err(401, "InvalidAuthenticationToken", "The access token has expired.");
    if (tok.tid !== tenantId) return err(401, "InvalidAuthenticationToken", "The access token belongs to another tenant.");
    if (method !== "GET") return err(403, "Authorization_RequestDenied", "Insufficient privileges to complete the operation.");
    const has = (kind) => NEEDS[kind].some((set) => set.every((r) => tok.roles.includes(r)));
    let r;
    if (path === "/v1.0/organization") return reply(200, { value: [{ id: tenantId, displayName: "Mock Organization" }] });
    if (path === "/v1.0/users") { if (!has("users")) return err(403, "Authorization_RequestDenied", "Insufficient privileges to complete the operation."); return page([...users.values()].map((x) => select(x, q)), q, path, "users"); }
    if ((r = /^\/v1\.0\/users\/([^/]+)$/.exec(path))) { if (!has("users")) return err(403, "Authorization_RequestDenied", "Insufficient privileges to complete the operation."); const x = users.get(r[1]); return x ? reply(200, select(x, q)) : err(404, "Request_ResourceNotFound", "Resource does not exist."); }
    if (path === "/v1.0/groups") { if (!has("groups")) return err(403, "Authorization_RequestDenied", "Insufficient privileges to complete the operation."); return page([...groups.values()], q, path, "groups"); }
    if ((r = /^\/v1\.0\/groups\/([^/]+)\/members$/.exec(path))) { if (!has("members")) return err(403, "Authorization_RequestDenied", "Insufficient privileges to complete the operation."); const mm = members.get(r[1]); return mm ? page(mm, q, path, "directoryObjects") : err(404, "Request_ResourceNotFound", "Resource does not exist."); }
    if (path === "/v1.0/auditLogs/signIns") {
      if (!has("signIns")) return err(403, "Authorization_RequestDenied", "Insufficient privileges to complete the operation.");
      if (!o.premium) return err(403, "Forbidden", "the tenant has no premium licence for sign-in reports (APPROXIMATED message and code)");
      return page(uids.slice(0, 40).map((id, i) => ({ id: guid("si" + i), userId: id, createdDateTime: "2026-12-01T08:00:00Z", status: { errorCode: i % 7 === 0 ? 50126 : 0 } })), q, path, "auditLogs/signIns");
    }
    return err(404, "Request_ResourceNotFound", "Unknown path in the mock.");
  }

  // Test-only mutations. NOT reachable through handle(): the HTTP surface is read-only.
  const mutate = {
    disableUser: (id) => { users.get(id).accountEnabled = false; rev++; },
    deleteUser: (id) => { users.delete(id); for (const [g, list] of members) members.set(g, list.filter((x) => x.id !== id)); rev++; },
    addUser: (name) => { const id = guid(`added-${rev}-${name}`); users.set(id, { id, displayName: name, userPrincipalName: `${name}@mock.invalid`.toLowerCase(), mail: null, accountEnabled: true, userType: "Member", createdDateTime: "2026-12-18T00:00:00Z" }); rev++; return id; },
    emptyTenant: () => { users.clear(); for (const g of groups.keys()) members.set(g, []); rev++; }
  };
  const mockFetch = async (url, init = {}) => { const r = handle({ method: init.method || "GET", url: String(url), headers: init.headers || {} }); return new Response(JSON.stringify(r.body), { status: r.status, headers: r.headers }); };
  return { handle, mockFetch, issueToken, mutate, stats, tenantId, userIds: () => [...users.keys()], groupIds: () => [...groups.keys()], revision: () => rev };
}
