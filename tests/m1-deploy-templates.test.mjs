/* M1.3: static checks on the deployment templates + CI files, and a runtime-closure check of the Dockerfile's COPY set. [local only] There is NO Docker daemon in this environment: the image has NOT been built or run.
   What IS proven: the files the Dockerfile copies are enough for the server to load (a copy of exactly those paths starts and reaches the bootstrap check), and the templates carry the security settings listed here. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const SHA = /@[0-9a-f]{40}\b/;

test("D-1: Dockerfile: multi-stage, lockfile install without scripts, non-root runtime user, healthcheck, no secrets, nothing copied that should not ship", () => {
  const d = read("Dockerfile");
  assert.match(d, /npm ci --omit=dev --ignore-scripts/); assert.match(d, /^USER node$/m); assert.match(d, /^HEALTHCHECK /m); assert.match(d, /^CMD \["node", "tools\/start\.mjs"\]/m); assert.equal((d.match(/^FROM /gm) || []).length, 2);
  assert.doesNotMatch(d, /:latest\b/); assert.doesNotMatch(d, /^(ENV|ARG)\s+\w*(KEY|SECRET|PASSWORD|TOKEN)\w*=/im);
  for (const c of d.split("\n").filter((l) => l.startsWith("COPY") && !l.includes("--from"))) assert.doesNotMatch(c, /tests|docs|\.git|\.env|agent|\*/, c);
  assert.equal((d.match(/^FROM node:22-bookworm-slim@sha256:[0-9a-f]{64}/gm) || []).length, 2, "both stages pinned by digest");
});
test("D-2: .dockerignore keeps secrets, git history, tests and the agents out of the build context", () => {
  const i = read(".dockerignore").split("\n"); for (const x of [".git", "node_modules", "tests", "agent", ".env", "*.pem", "*.key", "*.pfx", ".app-data"]) assert.ok(i.includes(x), x);
});
test("D-3: compose (staging): no published ports, no database container, hardened containers, tunnel shares the app namespace, secrets mounted read-only", () => {
  const c = read("deploy/docker-compose.staging.yml");
  assert.doesNotMatch(c, /^\s*ports:/m); assert.doesNotMatch(c, /postgres:|image:\s*postgres/); assert.equal((c.match(/read_only: true/g) || []).length, 2); assert.equal((c.match(/cap_drop: \["ALL"\]/g) || []).length, 2); assert.equal((c.match(/no-new-privileges:true/g) || []).length, 2);
  assert.match(c, /network_mode: "service:app"/); assert.match(c, /:ro\b/); assert.doesNotMatch(c, /privileged|network_mode: "?host|pid: "?host|docker\.sock/); assert.doesNotMatch(c, /:latest\b/); assert.match(c, /cloudflared:[0-9.]+@sha256:[0-9a-f]{64}/, "tunnel image pinned by digest");
});
test("D-4: env example holds <placeholders> only (the P7-SC3 rule), never a real-looking secret; Cloudflare template verifies the origin certificate (no noTLSVerify)", () => {
  const e = read("deploy/staging.env.example"); for (const l of e.split("\n").filter((x) => /^[A-Z_]+=/.test(x))) { const v = l.split("=").slice(1).join("="); assert.match(v, /^<[^>]*>$/, l); }
  assert.match(e, /VD_STORE=<postgres>/); assert.match(e, /VD_RLS_KEY=<r1:/); assert.match(e, /vd_app/); assert.doesNotMatch(e, /vd_owner|vd_backup|vdadmin|postgres:\/\/postgres/); assert.match(e, /VD_ALERT_NTFY/);
  const cf = read("deploy/cloudflare/config.yml.template"); assert.doesNotMatch(cf, /noTLSVerify:\s*true/i); assert.match(cf, /caPool/); assert.match(cf, /http_status:404/); assert.match(cf, /https:\/\/127\.0\.0\.1/);
});
test("D-5: every workflow: windows-2025 (never latest), actions pinned to a full SHA, timeout on every job, read-only permissions; m1-ci caches npm from the lockfile and runs the audit", () => {
  const dir = path.join(root, ".github/workflows"); for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".yml"))) {
    const y = fs.readFileSync(path.join(dir, f), "utf8"); if (f === "m1-image.yml") { assert.match(y, /runs-on: ubuntu-24\.04\b/); assert.doesNotMatch(y.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n"), /secrets\.|docker push|docker login|login-action|packages:\s*write|id-token|deploy|publish/i, "image build check must not push, log in, use secrets or deploy"); assert.equal((y.match(/^\s+runs-on:/gm) || []).length, 1); } else assert.doesNotMatch(y, /windows-latest|ubuntu-|macos-/, f + " runner"); assert.match(y, /^permissions:\n\s+contents: read/m, f + " permissions");
    for (const m of y.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) assert.match(m[1], SHA, f + " " + m[1]);
    const jobs = (y.match(/^  [a-z0-9_-]+:\n(?:    .*\n)*?    runs-on:/gm) || []).length; assert.equal((y.match(/timeout-minutes:/g) || []).length >= jobs, true, f + " timeout");
  }
  const m = read(".github/workflows/m1-ci.yml"); assert.match(m, /runs-on: windows-2025/); assert.match(m, /cache: npm/); assert.match(m, /cache-dependency-path: package-lock\.json/); assert.match(m, /npm ci --ignore-scripts/); assert.match(m, /npm audit --omit=dev --audit-level=high/); assert.match(m, /VELODESK_REQUIRE_PG: "1"/); assert.doesNotMatch(m, /secrets\./);
  assert.ok(fs.existsSync(path.join(root, ".github/workflows/m1-image.yml")));
  for (const t of ["m1-store-contract", "m1-rls", "m1-app-on-postgres", "m1-deploy-templates", "m1-health", "m1-rotation-backup"]) assert.ok(m.includes(t + ".test.mjs"), t);
});
test("D-6: dependabot covers npm, actions and docker; CODEOWNERS covers the store, platform, agents, guard tests, workflows, deploy, ISMS and the dependency files", () => {
  const d = read(".github/dependabot.yml"); for (const e of ["npm", "github-actions", "docker"]) assert.match(d, new RegExp("package-ecosystem: " + e));
  const c = read(".github/CODEOWNERS"); for (const p of ["/lib/store/", "/lib/platform/", "/agent/", "/tests/agent-separation.test.mjs", "/tests/edition-boundary.test.mjs", "/.github/", "/deploy/", "/Dockerfile", "/docs/isms/", "/package.json", "/package-lock.json"]) assert.ok(c.split("\n").some((l) => l.startsWith(p + " ")), p);
});
test("D-7: branch-protection payload is valid for the GitHub API and forbids force-push and deletion", () => {
  const b = JSON.parse(read("deploy/github-branch-protection.json")); assert.equal(b.allow_force_pushes, false); assert.equal(b.allow_deletions, false); assert.equal(b.required_pull_request_reviews.required_approving_review_count, 0); assert.equal(b.required_status_checks, null); assert.equal(b.required_conversation_resolution, true); assert.ok("restrictions" in b && "enforce_admins" in b);
});
test("D-8: systemd units: unprivileged user, no new privileges, read-only filesystem except the named directory; timers persistent/regular", () => {
  for (const f of ["velohood-backup.service", "velohood-health.service"]) { const u = read("deploy/systemd/" + f); assert.match(u, /^User=velohood$/m); assert.match(u, /NoNewPrivileges=true/); assert.match(u, /ProtectSystem=strict/); assert.match(u, /ReadWritePaths=\/(var)/); assert.match(u, /EnvironmentFile=\/etc\/velohood\//); }
  for (const f of ["velohood-backup.service", "velohood-health.service"]) assert.match(read("deploy/systemd/" + f), /^WorkingDirectory=\/opt\/velohood$/m, f);
  const h = read("deploy/health.env.example"), b = read("deploy/backup.env.example");
  for (const t of [h, b]) for (const l of t.split("\n").filter((x) => /^[A-Z_]+=/.test(x))) assert.match(l.split("=").slice(1).join("="), /^<[^>]*>$/, l);
  assert.doesNotMatch(h, /VD_STORE_KEYS=/, "the health tool needs no master keys"); assert.match(h, /VD_HEALTH_STATE=<\/var\/lib\/velohood\//, "state file inside ReadWritePaths"); assert.match(read("deploy/systemd/velohood-health.service"), /ReadWritePaths=\/var\/lib\/velohood/);
  assert.match(b, /VD_PG_BACKUP_URL=<postgres:\/\/vd_backup:/); assert.match(b, /vd_restore/); assert.match(read("deploy/systemd/velohood-backup.service"), /ReadWritePaths=\/var\/backups\/velohood/);
  assert.match(read("deploy/systemd/velohood-backup.timer"), /Persistent=true/); assert.match(read("deploy/systemd/velohood-health.timer"), /OnUnitActiveSec=5min/);
});
test("D-9: runtime closure: a copy of EXACTLY the paths the Dockerfile copies loads the server and stops at the bootstrap check (nothing missing at import time)", () => {
  const d = read("Dockerfile"), out = fs.mkdtempSync(path.join(os.tmpdir(), "vd-img-"));
  try {
    for (const line of d.split("\n").filter((l) => l.startsWith("COPY") && !l.includes("--from"))) { const parts = line.replace(/--\w+=\S+\s+/g, "").split(/\s+/).slice(1); const dest = parts.pop(); for (const src of parts) { const to = dest.endsWith("/") ? path.join(out, dest, path.basename(src)) : path.join(out, dest === "./" ? src : dest); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.cpSync(path.join(root, src), to, { recursive: true }); } }
    fs.symlinkSync(path.join(root, "node_modules"), path.join(out, "node_modules"), "dir");
    for (const f of ["tools/start.mjs", "tools/bootstrap.mjs", "tools/db-migrate.mjs", "tools/healthcheck.mjs", "public/app", "lib/platform/app.mjs", "scenario-gym/trees/index.mjs"]) assert.ok(fs.existsSync(path.join(out, f)), f);
    const r = spawnSync(process.execPath, ["tools/start.mjs"], { cwd: out, encoding: "utf8", timeout: 30000, env: { PATH: process.env.PATH, VD_DATA_DIR: path.join(out, "data"), VD_STORE_KEYS: "k1:" + Buffer.alloc(32, 3).toString("base64"), VD_STORE_KEY_CURRENT: "k1" } });
    assert.equal(r.status, 2, r.stderr); assert.match(r.stderr, /not bootstrapped/, "reached the bootstrap check, so every import resolved");
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});
test("D-10: healthcheck.mjs: exit 0 only for 200 + {ok:true}; exit 1 for a bad body, a bad status or no server", async () => {
  const run = (port) => new Promise((res) => { const c = spawn(process.execPath, [path.join(root, "tools/healthcheck.mjs")], { env: { PATH: process.env.PATH, PORT: String(port) }, stdio: "ignore" }); const t = setTimeout(() => c.kill(), 15000); c.on("exit", (code) => { clearTimeout(t); res(code); }); });
  let mode = "good"; const s = http.createServer((q, a) => { if (mode === "good") { a.writeHead(200); a.end('{"ok":true}'); } else if (mode === "badbody") { a.writeHead(200); a.end('{"ok":false}'); } else { a.writeHead(500); a.end('{"ok":true}'); } });
  await new Promise((r) => s.listen(0, "127.0.0.1", r)); const port = s.address().port;
  try { assert.equal(await run(port), 0); mode = "badbody"; assert.equal(await run(port), 1); mode = "500"; assert.equal(await run(port), 1); } finally { s.close(); }
  assert.equal(await run(1), 1);
});
