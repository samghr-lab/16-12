/* P7 Microsoft Graph client, READ-ONLY (contract S8). [simulated T0: tested only against an injected fake fetch; never run against Microsoft].
   Least privilege: the FIRST app registration asks only for REQUIRED_SCOPES (all read-only). Writes (disable account) are a later, separate registration behind approval: not here.
   Only GET, only an allow-list of paths, and a `nextLink` is followed only if it stays on the same Graph host (no SSRF by a crafted link). The token comes from an injected getToken() on every call,
   is never stored, logged or returned. 429/503 honour Retry-After (bounded). `signInActivity` needs Entra ID P1/P2: when Graph refuses it, users are returned with signInKnown:false so that
   "dormant"/"never signed in" rules stay silent instead of flagging every account (unknown is not "never").
   Unverified against the real service: throttling limits, token lifetime / CAE behaviour, and the exact 403 shape for missing licences. This module must not import any local Windows/agent code (S9). */
export const REQUIRED_SCOPES = Object.freeze(["User.Read.All", "Group.Read.All", "AuditLog.Read.All"]);
const SELECT = "id,userPrincipalName,mail,accountEnabled,onPremisesSyncEnabled,createdDateTime";
const ALLOWED = [/^\/v1\.0\/users(\?[A-Za-z0-9%$=,&_.-]*)?$/, /^\/v1\.0\/users\/[A-Za-z0-9-]{8,64}(\?[A-Za-z0-9%$=,&_.-]*)?$/, /^\/v1\.0\/groups(\?[A-Za-z0-9%$=,&_.-]*)?$/];
const fail = (code) => Object.assign(new Error(code), { code });
export function createGraphClient({ fetchImpl, getToken, baseUrl = "https://graph.microsoft.com", sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxRetries = 3, maxPages = 100, maxUsers = 20000 } = {}) {
  if (typeof fetchImpl !== "function" || typeof getToken !== "function") throw new Error("fetchImpl and getToken required");
  const base = new URL(baseUrl).origin;
  async function get(urlOrPath) {
    const url = urlOrPath.startsWith("http") ? urlOrPath : base + urlOrPath, u = new URL(url);
    if (u.origin !== base) throw fail("bad_next_link"); if (!ALLOWED.some((r) => r.test(u.pathname + u.search))) throw fail("path_not_allowed");
    for (let attempt = 0; ; attempt++) {
      let res; try { res = await fetchImpl(url, { method: "GET", headers: { Authorization: "Bearer " + (await getToken()), Accept: "application/json" } }); } catch { throw fail("network"); }
      if (res.status === 429 || res.status === 503) { if (attempt >= maxRetries) throw fail("throttled"); const ra = Number(res.headers && res.headers.get && res.headers.get("Retry-After")); await sleep(Math.min(60, Number.isFinite(ra) && ra > 0 ? ra : 2 ** attempt) * 1000); continue; }
      if (res.status === 401) throw fail("unauthorized"); if (res.status === 403) throw fail("forbidden"); if (res.status === 404) throw fail("not_found"); if (!res.ok) throw fail("http_" + res.status);
      try { return await res.json(); } catch { throw fail("bad_json"); }
    }
  }
  async function pages(first) { const out = []; let next = first, n = 0; while (next) { if (++n > maxPages) throw fail("too_many_pages"); const j = await get(next); if (!Array.isArray(j.value)) throw fail("bad_shape"); out.push(...j.value); if (out.length > maxUsers) throw fail("too_many_items"); next = j["@odata.nextLink"] || null; } return out; }
  const ts = (v) => { const t = Date.parse(v); return Number.isFinite(t) ? t : null; };
  const map = (g, signInKnown) => ({ kind: "graph", id: String(g.id), email: g.mail || g.userPrincipalName || null, synced: g.onPremisesSyncEnabled === true, enabled: g.accountEnabled !== false, refreshTokensRevoked: false, groups: [], roles: [], roleNames: [], ownedItems: 0, lastSignInAt: signInKnown ? ts(g.signInActivity && g.signInActivity.lastSignInDateTime) : null, signInKnown, mfa: null, manager: null, createdAt: ts(g.createdDateTime), privilegedSince: null });
  return {
    kind: "graph", scopes: REQUIRED_SCOPES,
    /* directory interface used by id-sync */
    async listUsers() {
      try { return (await pages("/v1.0/users?$select=" + SELECT + ",signInActivity")).map((g) => map(g, true)); }
      catch (e) { if (e.code !== "forbidden" && e.code !== "http_400") throw e; return (await pages("/v1.0/users?$select=" + SELECT)).map((g) => map(g, false)); }
    },
    async getUser(id) { const g = await get("/v1.0/users/" + encodeURIComponent(id) + "?$select=" + SELECT); return map(g, false); },
    async listGroups() { return (await pages("/v1.0/groups?$select=id,displayName")).map((g) => ({ id: String(g.id), name: typeof g.displayName === "string" ? g.displayName.slice(0, 120) : null })); },
  };
}
