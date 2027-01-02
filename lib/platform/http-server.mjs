/* Node http adapter for the pure handlers in lib/platform (device-http, auth-http, desk-http, ...). It adds NO business logic: it caps the request body (per route with routes[].maxBody), parses the URL, picks the handler by path
   prefix and writes the handler's {status,headers,body}. Fail closed: it refuses to listen on a non-loopback address without TLS options; unknown prefixes get 404; oversize bodies 413;
   a handler that throws gives 500 with no detail. GET /healthz answers {ok:true} only. */
import http from "node:http";
import net from "node:net";
import https from "node:https";
const plainIp = (x) => (x.startsWith("::ffff:") ? x.slice(7) : x);
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const readBody = (q, cap) => new Promise((res, rej) => { let n = 0; const c = []; q.on("data", (b) => { n += b.length; if (n > cap) { rej(Object.assign(new Error("too_big"), { code: "too_big" })); q.destroy(); } else c.push(b); }); q.on("end", () => res(Buffer.concat(c).toString("utf8"))); q.on("error", rej); });
export function createHttpServer({ routes = [], host = "127.0.0.1", tls = null, maxBody = 1_048_576, ready = null, readyCacheMs = 5000, now = () => Date.now(), trustedProxies = [] } = {}) {
  if (!Array.isArray(trustedProxies) || trustedProxies.some((x) => !net.isIP(x))) throw new Error("trustedProxies: IP addresses only");
  const trusted = new Set(trustedProxies.map(plainIp));
  /* X-Forwarded-For is read ONLY when the connection comes from a trusted proxy. Walk from the right: each proxy appends, so the first entry that is not ours is the client; what the client
     put further left is ignored. Anything malformed falls back to the connection address. */
  const clientIp = (q) => {
    const peer = plainIp(q.socket.remoteAddress || ""); if (!trusted.has(peer)) return peer;
    const chain = String(q.headers["x-forwarded-for"] || "").split(",").map((x) => plainIp(x.trim().replace(/^\[([^\]]+)\](?::\d+)?$|^(\d+\.\d+\.\d+\.\d+):\d+$/, "$1$2"))); // some proxies append ip:port
    for (let i = chain.length - 1; i >= 0; i--) { if (!net.isIP(chain[i])) return peer; if (!trusted.has(chain[i])) return chain[i]; }
    return peer;
  };
  if (!LOOPBACK.has(host) && !tls) throw new Error("refused: a non-loopback host requires TLS options");
  if (!Array.isArray(routes) || routes.some((r) => !r || typeof r.prefix !== "string" || !r.prefix.startsWith("/") || typeof r.handler !== "function")) throw new Error("routes: [{prefix, handler}] required");
  const sorted = [...routes].sort((a, b) => b.prefix.length - a.prefix.length);
  /* M1: GET /readyz = "can this instance serve right now" (database reachable AND row level security in force). Public, so it answers only ready true/false (200/503), no detail, and is cached
     for a few seconds so it cannot be used to hammer the database. /healthz stays "the process is up". */
  let readyAt = -Infinity, readyVal = false, readyPending = null;
  const isReady = async () => { if (typeof ready !== "function") return true; if (now() - readyAt < readyCacheMs) return readyVal; if (!readyPending) readyPending = (async () => { let v = false; try { v = (await ready()) === true; } catch { v = false; } readyVal = v; readyAt = now(); readyPending = null; return v; })(); return readyPending; };
  const listener = async (q, a) => {
    const send = (r) => { a.writeHead(r.status, r.headers || { "content-type": "application/json" }); a.end(r.body || ""); };
    const url = new URL(q.url || "/", "http://x"), p = url.pathname;
    if (p === "/healthz" && q.method === "GET") return send({ status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: "{\"ok\":true}" });
    if (p === "/readyz" && q.method === "GET") { const ok = await isReady(); return send({ status: ok ? 200 : 503, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: ok ? "{\"ready\":true}" : "{\"ready\":false}" }); }
    const r = sorted.find((x) => p === x.prefix || p.startsWith(x.prefix.endsWith("/") ? x.prefix : x.prefix + "/"));
    if (!r) return send({ status: 404, body: "{\"error\":\"not_found\"}" });
    let body = ""; if (q.method !== "GET" && q.method !== "HEAD") { try { body = await readBody(q, Number.isInteger(r.maxBody) ? r.maxBody : maxBody); } catch (e) { return send({ status: e.code === "too_big" ? 413 : 400, body: "{\"error\":\"bad_request\"}" }); } }
    try { send(await r.handler({ method: q.method, path: p, query: Object.fromEntries(url.searchParams), headers: q.headers, body, ip: clientIp(q) })); }
    catch { send({ status: 500, body: "{\"error\":\"internal_error\"}" }); }
  };
  const server = tls ? https.createServer(tls, listener) : http.createServer(listener);
  return {
    server,
    listen: (port = 0) => new Promise((res, rej) => { server.once("error", rej); server.listen(port, host, () => res(server.address())); }),
    close: () => new Promise((res) => { server.close(() => res()); server.closeAllConnections?.(); }),
  };
}
