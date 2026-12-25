/* M1: platform health monitoring. A set of checks, each ok / warn / crit with a plain reason, and an alert pipeline that tells the OWNER when something changes:
     database   : round trip + row level security enabled and forced on the data table
     disk       : free space of the volumes you name (backups, logs)
     tls        : days left on the origin certificate file
     backup     : age of the newest valid backup bundle
     keys       : the server's store key ring is loaded and its current key exists (no secret is read out)
   Alerting: a webhook (https POST, JSON {level, check, message, at, host}) set by the operator (Teams/Slack/ntfy/an email gateway all accept this). Dedupe: an alert is sent when a check CHANGES level,
   and again every `repeatMs` while it stays bad; a recovery is sent once. If the webhook itself fails the failure is returned (and shown in the exit code of tools/health-check.mjs): a monitor that cannot
   reach its recipient must not look healthy. NOT covered: monitoring the monitor (an external uptime probe on /readyz is an owner action, see docs/ops/monitoring.md). */
import fs from "node:fs";
import crypto from "node:crypto";
import { latestBackup } from "../store/backup-runner.mjs";

const RANK = { ok: 0, warn: 1, crit: 2 };
export const DEFAULTS = Object.freeze({ diskWarnFreePct: 20, diskCritFreePct: 10, tlsWarnDays: 21, tlsCritDays: 7, backupWarnHours: 26, backupCritHours: 50, repeatMs: 6 * 3600_000 });

export function createHealthMonitor({ store = null, diskPaths = [], tlsCertFile = null, backupDir = null, keyring = null, thresholds = {}, now = () => Date.now(), statfs = fs.promises.statfs, readFile = fs.readFileSync } = {}) {
  const th = { ...DEFAULTS, ...thresholds };
  const checks = {
    async database() {
      if (!store || typeof store.ping !== "function") return { level: "crit", message: "no database store configured" };
      try { const r = await store.ping(); if (!r.ok) return { level: "crit", message: "database answered not ok" }; if (!r.rls || !r.forced) return { level: "crit", message: "row level security is NOT enforced on the data table" }; if (r.roleBypassesRls !== false) return { level: "crit", message: "the database role in use bypasses row level security (superuser or BYPASSRLS)" }; if (r.policyInPlace !== true) return { level: "crit", message: "the tenant row policy is missing or has an unexpected definition" }; if (r.unprovenSeesNothing !== true) return { level: "crit", message: "a session without a company proof can read rows" }; if (r.proofAccepted !== true) return { level: "crit", message: "the database does not accept this server's company proof (VD_RLS_KEY not installed or different)" }; if (r.cannotCreateObjects !== true) return { level: "crit", message: "the database role can create temporary or public objects (REVOKE TEMPORARY ON DATABASE ... FROM PUBLIC)" }; return { level: "ok", message: "reachable, row level security enforced, role subject to it, tenant policy in place" }; }
      catch (e) { return { level: "crit", message: "database unreachable (" + String(e.code || e.message).slice(0, 60) + ")" }; }
    },
    async disk() {
      if (!diskPaths.length) return { level: "ok", message: "no volumes configured" }; let worst = { level: "ok", message: "" }; const parts = [];
      for (const p of diskPaths) { try { const s = await statfs(p), pct = (Number(s.bavail) / Number(s.blocks)) * 100; parts.push(`${p}: ${pct.toFixed(1)}% free`); const l = pct < th.diskCritFreePct ? "crit" : pct < th.diskWarnFreePct ? "warn" : "ok"; if (RANK[l] > RANK[worst.level]) worst = { level: l }; } catch { parts.push(`${p}: unreadable`); worst = { level: "crit" }; } }
      return { level: worst.level, message: parts.join("; ") };
    },
    async tls() {
      if (!tlsCertFile) return { level: "ok", message: "no certificate configured (TLS terminates elsewhere)" };
      try { const c = new crypto.X509Certificate(readFile(tlsCertFile)), days = (new Date(c.validTo).getTime() - now()) / 86_400_000; const l = days < th.tlsCritDays ? "crit" : days < th.tlsWarnDays ? "warn" : "ok"; return { level: l, message: days < 0 ? "certificate EXPIRED" : `${Math.floor(days)} day(s) left` }; }
      catch { return { level: "crit", message: "certificate file unreadable or invalid" }; }
    },
    async backup() {
      if (!backupDir) return { level: "warn", message: "no backup directory configured" }; const b = latestBackup(backupDir, { now }); if (!b.ok) return { level: "crit", message: "no valid backup found (" + b.reason + ")" };
      const h = b.ageMs / 3600_000; const l = h > th.backupCritHours ? "crit" : h > th.backupWarnHours ? "warn" : "ok"; return { level: l, message: `newest backup is ${h.toFixed(1)} h old` };
    },
    /* checks the key ring of the PROCESS RUNNING THIS MONITOR, only when it was given one. The health tool does not need the master keys and by default is not given them (fewer places hold a secret); whether the SERVER has its keys is shown by /readyz (it cannot start without them). */
    async keys() { if (!keyring) return { level: "ok", message: "not checked (the monitor holds no keys; the server cannot start without its own)" }; return keyring.keys && keyring.keys[keyring.current] ? { level: "ok", message: `monitor key ring loaded (${Object.keys(keyring.keys).length} key(s))` } : { level: "crit", message: "current store key missing" }; },
  };
  async function run() {
    const results = []; for (const [name, fn] of Object.entries(checks)) { let r; try { r = await fn(); } catch { r = { level: "crit", message: "check crashed" }; } results.push({ check: name, ...r }); }
    const level = results.reduce((a, r) => (RANK[r.level] > RANK[a] ? r.level : a), "ok"); return { level, at: now(), results };
  }
  return { run, thresholds: th };
}

/* sink(alert) -> Promise<void>. State is kept by the caller (state object, persisted by the tool) so a restart does not re-alert everything. */
export async function notify({ report, state = {}, sink, repeatMs = DEFAULTS.repeatMs, now = () => Date.now(), host = "velohood" }) {
  const sent = [], failed = []; const next = state && typeof state === "object" ? { ...state } : {};
  for (const r of report.results) {
    const raw = state && typeof state === "object" ? state[r.check] : null, prev = raw && typeof raw === "object" && typeof raw.level === "string" && Number.isFinite(raw.lastAlertAt) ? raw : { level: "ok", lastAlertAt: 0 }; const changed = prev.level !== r.level, due = r.level !== "ok" && now() - prev.lastAlertAt >= repeatMs;
    if (changed || due) {
      const alert = { level: r.level === "ok" ? "recovered" : r.level, check: r.check, message: r.message, at: new Date(now()).toISOString(), host };
      try { await sink(alert); sent.push(alert); next[r.check] = { level: r.level, lastAlertAt: now() }; } catch (e) { failed.push({ check: r.check, error: String(e.message || e).slice(0, 100) }); next[r.check] = { level: prev.level, lastAlertAt: prev.lastAlertAt }; }
    } else next[r.check] = prev;
  }
  return { sent, failed, state: next };
}

/* webhook sink: HTTPS only (plain http only to a loopback address, for tests), no redirects followed, 8 s timeout, body is the alert and nothing else (no secrets are ever in an alert) */
export function webhookSink(url, { fetchImpl = globalThis.fetch } = {}) {
  let u; try { u = new URL(url); } catch { throw new Error("bad_webhook_url"); }
  const loop = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname); if (u.protocol !== "https:" && !(loop && u.protocol === "http:")) throw new Error("webhook_needs_https");
  if (u.username || u.password) throw new Error("webhook_url_must_not_embed_credentials");
  return async (alert) => { const r = await fetchImpl(u.href, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(alert), redirect: "error", signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error("webhook_status_" + r.status); };
}

/* ntfy sink (https://docs.ntfy.sh): POST the message as the body, Title/Priority/Tags as headers. The TOPIC IS THE SECRET (anyone who knows it can read and publish), so:
   a topic shorter than 20 characters or made only of letters is refused, the URL is never logged, and the message carries only check name, level and a short reason (no customer data, no keys).
   Use a self-hosted ntfy or ntfy.sh; either way the alert text must stay free of customer data (it does: see notify()). https only (http only on loopback, for tests). */
/* a topic is a password: >= 20 characters, at least 12 different ones, at least two of lower/upper/digit, and none of the words people choose */
export function topicStrong(t) {
  if (new Set(t).size < 12) return false; if ([/[a-z]/, /[A-Z]/, /[0-9]/].filter((r) => r.test(t)).length < 2) return false;
  return !/velohood|velodesk|alert|staging|prod|password|secret|test|ntfy|admin|notif/i.test(t);
}
export function ntfySink(url, { fetchImpl = globalThis.fetch } = {}) {
  let u; try { u = new URL(url); } catch { throw new Error("bad_ntfy_url"); }
  const loop = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname); if (u.protocol !== "https:" && !(loop && u.protocol === "http:")) throw new Error("ntfy_needs_https");
  if (u.username || u.password) throw new Error("ntfy_url_must_not_embed_credentials");
  const topic = u.pathname.replace(/^\/+|\/+$/g, ""); if (!/^[A-Za-z0-9_-]{20,64}$/.test(topic) || !topicStrong(topic)) throw new Error("ntfy_topic_too_guessable");
  const prio = { crit: "5", warn: "3", recovered: "3" }, tag = { crit: "rotating_light", warn: "warning", recovered: "white_check_mark" };
  return async (alert) => {
    const r = await fetchImpl(u.href, { method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { Title: ("VeloHood " + alert.level + ": " + alert.check).replace(/[^\x20-\x7e]/g, "?").slice(0, 80), Priority: prio[alert.level] || "3", Tags: tag[alert.level] || "bell", "Content-Type": "text/plain; charset=utf-8" },
      body: `${alert.message}\n${alert.at} ${alert.host}` });
    if (!r.ok) throw new Error("ntfy_status_" + r.status);
  };
}
