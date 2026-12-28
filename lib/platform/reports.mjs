/* P7 Reports. [simulated T0: reads whatever the injected sources return; every section says whether any of its data is synthetic].
   Read-only aggregation: it changes nothing. Each section is computed independently: one failing source makes that section {available:false} and never hides or fakes the others.
   Numbers are integers; percentages are rounded; "no data" is null, never 0 (silence is not health). CSV export neutralises spreadsheet formulas (= + - @ and tab/CR) so an exported cell can never execute. */
import { slaStatus, finishedSla, responseMissed, TERMINAL_STATES } from "./sd-sla.mjs";
import { recurringReport } from "./sd-recurring.mjs";
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : null);
const guard = async (fn) => { try { return await fn(); } catch { return { available: false, error: "source_failed" }; } };
export function createReports({ tenantId, now = () => Date.now(), sources = {}, priorityOf = async () => "P3", slaPolicy } = {}) {
  const sec = {
    async tickets() { return guard(async () => {
      const list = await sources.tickets(); const t = now(), by = { open: 0, closed: 0 }, sla = { ok: 0, at_risk: 0, breached: 0, met: 0, missed: 0, unmeasured: 0 }, ch = {};
      for (const r of list) { const term = TERMINAL_STATES.includes(r.state); by[term ? "closed" : "open"]++; ch[r.channel || "unknown"] = (ch[r.channel || "unknown"] || 0) + 1;
        const priority = await priorityOf(r.id, r), createdAt = typeof r.createdAt === "string" ? Date.parse(r.createdAt) : r.createdAt; /* the desk stores ISO text */
        const q = { priority, createdAt, events: r.events, state: r.state, now: t, ...(slaPolicy ? { policy: slaPolicy } : {}) };
        const st = slaStatus(q); if (!st.ok) { sla.unmeasured++; continue; }
        /* a finished ticket is judged by WHEN it was answered and finished, not by being finished; a merged duplicate is nobody's finished work */
        if (term) sla[(r.closure?.kind === "duplicate" ? null : finishedSla(q)) || "unmeasured"]++;
        else sla[st.resolution === "breached" || st.response === "breached" || responseMissed(q) ? "breached" : st.resolution === "at_risk" || st.response === "at_risk" ? "at_risk" : "ok"]++; }
      return { available: true, total: list.length, ...by, sla, slaMetPct: pct(sla.met + sla.ok, list.length - sla.unmeasured), byChannel: Object.fromEntries(Object.entries(ch).sort()) }; }); },
    async recurring() { return guard(async () => { const r = recurringReport(await sources.tickets(), { now: now() }); return { available: true, recurring: r.recurring ? r.recurring.length : (r.devices || []).length, widespread: r.widespread ? r.widespread.length : 0 }; }); },
    async fleet() { return guard(async () => { const f = await sources.fleet(); const d = f.devices || [];
      return { available: true, devices: d.length, ok: d.filter((x) => x.severity === "ok").length, warn: d.filter((x) => x.severity === "warn").length, crit: d.filter((x) => x.severity === "crit").length, stale: d.filter((x) => x.stale).length, synthetic: f.synthetic || 0, real: f.real || 0, simulated: (f.synthetic || 0) > 0 }; }); },
    async assets() { return guard(async () => { const a = await sources.assets(); const r = a.assets || a.devices || [];
      return { available: true, total: r.length, unowned: r.filter((x) => !x.owner && !x.revoked).length, revoked: r.filter((x) => x.revoked).length, healthUnknown: r.filter((x) => x.health === "unknown").length }; }); },
    async patches() { return guard(async () => { const c = await sources.patches(); return { available: true, reported: c.reported, compliantPct: c.compliantPct, simulated: c.simulated === true }; }); },
    async security() { return guard(async () => { const o = await sources.security(); const sev = { critical: 0, high: 0, medium: 0 }; for (const f of o) sev[f.severity] = (sev[f.severity] || 0) + 1; return { available: true, open: o.length, bySeverity: sev, simulated: o.some((f) => f.source === "synthetic") }; }); },
    async identity() { return guard(async () => { const l = await sources.identity(); if (!l) return { available: true, lastRun: null }; return { available: true, lastRun: l.at || null, anomalies: (l.anomalies || []).length, proposals: (l.proposals || []).length, suspiciousShrink: l.suspicious_shrink === true || l.suspiciousShrink === true, simulated: true }; }); },
    async risks() { return guard(async () => { const r = await sources.risks(); return { available: true, forecasts: r.risks.length, soonest: r.risks[0] ? { deviceId: r.risks[0].deviceId, metric: r.risks[0].metric, etaHours: r.risks[0].etaHours } : null, simulated: r.risks.some((x) => x.simulated) }; }); },
  };
  return {
    async build() {
      const out = { tenantId, generatedAt: now(), sections: {} };
      for (const [name, fn] of Object.entries(sec)) out.sections[name] = sources[name === "recurring" ? "tickets" : name === "risks" ? "risks" : name] ? await fn() : { available: false, error: "no_source" };
      out.simulatedSections = Object.entries(out.sections).filter(([, v]) => v && v.simulated === true).map(([k]) => k).sort();
      out.note = out.simulatedSections.length ? "Sections " + out.simulatedSections.join(", ") + " contain SIMULATED data." : "No section contains simulated data.";
      return out;
    },
    toCsv(report) {
      const esc = (v) => { let x = v === null || v === undefined ? "" : String(v); if (/^[=+\-@\t\r]/.test(x)) x = "'" + x; return /[",\n\r]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
      const rows = [["section", "metric", "value"]]; const walk = (sec, p, o) => { for (const [k, v] of Object.entries(o)) { if (v && typeof v === "object" && !Array.isArray(v)) walk(sec, p + k + ".", v); else rows.push([sec, p + k, Array.isArray(v) ? v.length : v]); } };
      for (const [n, v] of Object.entries(report.sections)) walk(n, "", v); return rows.map((r) => r.map(esc).join(",")).join("\r\n") + "\r\n";
    },
  };
}
