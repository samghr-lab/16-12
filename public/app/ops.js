import { api, say, t, el, $, onLang, paint } from "/app/common.js";
import { bootOps, get, table, tr, title } from "/app/ops-common.js";
const s = await bootOps(["lead", "technician"]);
let data = {};
const cls = { ok: "ok", warn: "", crit: "bad", unknown: "mute" };
function render() {
  if (!s) return;
  const lead = s.user.role === "lead";
  $("actions").replaceChildren(...(lead ? [el("button", { type: "button", textContent: t("op_seed"), on: { click: seed } })] : []), el("button", { type: "button", className: "alt", textContent: t("refresh"), on: { click: load } }));
  const live = new Map((data.fleet?.devices || []).map((d) => [d.deviceId, d]));
  $("fleet").replaceChildren(title("devices"), table([t("op_device"), t("op_health"), t("op_alerts"), t("op_age"), t("op_tickets"), t("state")], (data.assets?.devices || []).map((d) => {
    const l = live.get(d.deviceId);
    return tr(d.hostname, el("span", { className: cls[d.health], textContent: t("h_" + d.health) }), (l?.alerts || []).map((a) => a.metric + " = " + a.value).join("، ") || "—", d.lastReportAgeMinutes, String(d.openTickets), d.state);
  })));
  const n = data.discovery;
  $("network").hidden = !n;
  if (n) $("network").replaceChildren(title("op_network"),
    el("h3", { textContent: t("op_unmanaged") }), table([t("host"), "IP"], n.unmanaged.map((x) => tr(x.host, x.ip))),
    el("h3", { textContent: t("op_risky") }), table([t("host"), t("op_risky")], n.risky.map((x) => tr(x.host, x.service + " (" + x.port + ")"))),
    el("h3", { textContent: t("op_stale") }), table([t("host")], n.stale.map((x) => tr(x.host))));
  $("security").replaceChildren(title("op_security"), table([t("what"), t("who"), t("priority"), t("op_ticket")], (data.security?.open || []).map((f) => tr(f.rule, f.subject, f.severity, f.ticketId ? "#" + f.ticketId : "—"))));
}
async function load() {
  const [fleet, assets, security, discovery] = await Promise.all([get("fleet"), get("assets"), get("security"), s.user.role === "lead" ? get("discovery") : null]);
  data = { fleet, assets, security, discovery }; render(); paint();
}
async function seed() { const r = await api("/api/ops/sim/seed", { method: "POST", body: {} }); await load(); say($("out"), r); }
if (s) { onLang(render); await load(); }
