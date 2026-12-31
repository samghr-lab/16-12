import { api, say, t, el, $, stepUpBox, onLang, paint } from "/app/common.js";
import { bootOps, get, table, tr, title } from "/app/ops-common.js";
const s = await bootOps(["lead", "technician", "employee"]);
let data = null;
async function post(action, body) { const r = await api("/api/ops/journey/" + action, { method: "POST", body }); await load(); say($("out"), r); }
const button = (key, fn, cls) => el("button", { type: "button", className: cls || "", textContent: t(key), on: { click: fn } });
const select = (options) => el("select", {}, ...options.map(([value, label]) => el("option", { value, textContent: label })));
function actions(x) {
  const go = (key, action, extra, cls) => button(key, () => post(action, { ticketId: x.ticketId, ...extra }), cls);
  const lead = s.user.role === "lead", open = !["CLOSED", "CLOSED_TIMEOUT", "RESOLVED_L2"].includes(x.ticketState);
  if (x.stage === "verified") return [go("jn_close", "close")];
  if (x.stage === "awaiting_user" && x.local) return [el("span", { className: "mute", textContent: t("jn_s_awaiting_user") })];
  if (x.stage === "awaiting_user") return [go("jn_works", "confirm", { works: true }), go("jn_broken", "confirm", { works: false }, "alt")];
  if (!open || !x.needsRepair) return [];
  if (x.local && x.stage === "approved" && x.expired) return [go("jn_expired", "run", { local: true }, "alt"), go("jn_request", "request")];
  if (x.halted) return [el("span", { className: "bad", textContent: t("jn_halted") }), go("jn_request", "request", {}, "alt")];
  if (x.stage === "requested") return lead && !x.mine ? [go("jn_approve", "approve"), go("jn_reject", "reject", {}, "alt")] : [el("span", { className: "mute", textContent: t("jn_wait") })];
  if (x.stage === "approved" && !x.expired) return x.local ? [el("code", { textContent: "VeloDesk-Repair.ps1 -Id dhcp -Execute" }), go("jn_run_local", "run", { local: true })] : [go("jn_run", "run")];
  if (x.stage === "running") return [go("jn_request", "request", {}, "alt")];
  return [go("jn_request", "request")];
}
const reading = (x, v) => (v === null ? "—" : x.local ? t("jn_v_" + v) : x.repair === "disk_cleanup" ? v + "%" : v);
const code = (v) => (v === null || v === undefined ? "—" : String(v));
function escalation(e) {
  return el("div", {}, el("p", { className: "bad", textContent: t("jn_escalated") + " " + t("jn_team_" + e.team) + " · " + t("jn_why_" + e.reason) }),
    table([t("jn_evidence"), ""], Object.entries(e.evidence).map(([k, v]) => tr(t("jn_e_" + k), code(v)))));
}
function card(x) {
  const rows = x.events.map((e) => tr(new Date(e.at).toLocaleTimeString(), t("jn_ev_" + e.what), e.by || "—"));
  return el("div", { className: "card scroll" },
    el("h2", { textContent: "#" + x.ticketId + " · " + x.hostname + " · " + t("jn_r_" + x.repair) }),
    el("p", {}, el("strong", { textContent: t("state") + ": " + t("jn_s_" + x.stage) }), el("span", { className: "mute", textContent: " · " + x.ticketState })),
    x.local ? el("p", { className: "bad", textContent: t("jn_offline") + " · " + x.leaf }) : el("span", {}),
    x.before === null ? el("span", {}) : el("p", { textContent: t("jn_reading") + ": " + reading(x, x.before) + " → " + reading(x, x.after) }),
    x.escalation ? escalation(x.escalation) : el("span", {}),
    rows.length ? table([t("when"), t("what"), t("who")], rows) : el("span", {}),
    el("p", {}, ...actions(x)));
}
/* the employee sees only their own tickets and answers one question */
function mine(x) {
  const answer = (key, works, cls) => button(key, () => post("confirm", { ticketId: x.ticketId, works }), cls);
  return el("div", { className: "card" }, el("h2", { textContent: "#" + x.ticketId + " · " + t("jn_r_" + x.repair) }),
    el("p", { textContent: t("state") + ": " + t("jn_s_" + x.stage) }),
    x.escalated ? el("p", { textContent: t("jn_user_escalated") }) : el("span", {}),
    x.stage === "awaiting_user" ? el("p", {}, el("span", { textContent: t("jn_ask_user") + " " }), answer("jn_user_yes", true), answer("jn_user_no", false, "alt")) : el("span", {}));
}
function render() {
  if (!s || !data) return;
  if (s.user.role === "employee") { $("fault").hidden = true; $("items").replaceChildren(...(data.items.length ? data.items.map(mine) : [el("p", { className: "mute", textContent: t("empty") })])); return; }
  const device = select(data.devices.map((d) => [d.deviceId, d.hostname])), repair = select(data.repairs.map((r) => [r, t("jn_r_" + r)]));
  const person = select((data.employees || []).map((p) => [p.personId, p.name]));
  const variant = select(data.variants.map((v) => [v, t("jn_var_" + v)]));
  const stubborn = el("input", { type: "checkbox", id: "stubborn" });
  $("fault").replaceChildren(title("jn_break"), ...(data.devices.length ? [el("label", { textContent: t("op_device") }), device, el("label", { textContent: t("jn_problem") }), repair,
    el("label", { textContent: t("jn_for") }), person,
    el("label", { textContent: t("jn_variant") }), variant,
    el("label", { htmlFor: "stubborn" }, stubborn, el("span", { textContent: " " + t("jn_stubborn") })),
    el("p", {}, button("jn_do_break", () => post("fault", { deviceId: device.value, repair: repair.value, stubborn: stubborn.checked, employeeId: person.value, variant: repair.value === "dhcp" ? variant.value : undefined })))]
    : [el("p", {}, el("span", { textContent: t("jn_seed") + " " }), el("a", { href: "/app/ops", textContent: t("nav_ops") }))]));
  $("items").replaceChildren(...(data.items.length ? data.items.map(card) : [el("p", { className: "mute", textContent: t("empty") })]));
}
async function load() { const r = await get(s.user.role === "employee" ? "journey/mine" : "journey"); if (r) data = r; render(); paint(); }
if (s) { if (s.user.role === "lead") { $("mfa").hidden = false; stepUpBox($("mfa")); } onLang(render); await load(); }
