/* Container health check: GET /healthz on the local server (TLS with the origin certificate if configured; the certificate is not verified for a loopback self-call). Exit 0 = healthy. */
import http from "node:http";
import https from "node:https";
const port = Number(process.env.PORT || 8787), tls = !!(process.env.VD_TLS_CERT && process.env.VD_TLS_KEY);
const req = (tls ? https : http).get({ host: "127.0.0.1", port, path: "/healthz", timeout: 4000, ...(tls ? { rejectUnauthorized: false } : {}) }, (r) => { let b = ""; r.on("data", (d) => (b += d)); r.on("end", () => process.exit(r.statusCode === 200 && /"ok":\s*true/.test(b) ? 0 : 1)); });
req.on("timeout", () => { req.destroy(); process.exit(1); }); req.on("error", () => process.exit(1));
