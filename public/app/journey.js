import { api, say, t, el, $, stepUpBox, onLang, paint } from "/app/common.js";
import { bootOps, get, table, tr, title } from "/app/ops-common.js";
const s = await bootOps(["lead", "technician"]);
let data = null;
async function post(action, body) { const r = await api("/api/ops/journey/" + action, { method: "POST", body }); await load(); say($("out"), r); }
const button = (key, fn, cls) => el("button", { type: "button", className: cls || "", textContent: t(key), on: { click: fn } });
const select = (options) => el("select", {}, ...options.map(([value, label]) => el("option", { value, textContent: label })));
function actions(x) {
  const go = (key, action, extra, cls) => button(key, () => post(action, { ticketId: x.ticketId, ...extra }), cls);
  const lead = s.user.role === "lead", open = !["CLOSED", "CLOSED_TIMEOUT", "RESOLVED_L2"].includes(x.ticketState);
  if (x.stage === "verified") return [go("jn_close", "close")];
  if (x.stage === "awaiting_user") return [go("jn_works", "confirm", { works: true }), go("jn_broken", "confirm", { works: false }, "alt")];
  if (!open || !x.needsRepair) return [];
  if (x.halted) return [el("span", { className: "bad", textContent: t("jn_halted") }), go("jn_request", "request", {}, "alt")];
  if (x.stage === "requested") return lead && !x.mine ? [go("jn_approve", "approve"), go("jn_reject", "reject", {}, "alt")] : [el("span", { className: "mute", textContent: t("jn_wait") })];
  if (x.stage === "approved" && !x.expired) return [go("jn_run", "run")];
  if (x.stage === "running") return [go("jn_request", "request", {}, "alt")];
  return [go("jn_request", "request")];
}
const reading = (x, v) => (v === null ? "—" : x.repair === "disk_cleanup" ? v + "%" : v);
function card(x) {
  const rows = x.events.map((e) => tr(new Date(e.at).toLocaleTimeString(), t("jn_ev_" + e.what), e.by || "—"));
  return el("div", { className: "card scroll" },
    el("h2", { textContent: "#" + x.ticketId + " · " + x.hostname + " · " + t("jn_r_" + x.repair) }),
    el("p", {}, el("strong", { textContent: t("state") + ": " + t("jn_s_" + x.stage) }), el("span", { className: "mute", textContent: " · " + x.ticketState })),
    x.before === null ? el("span", {}) : el("p", { textContent: t("jn_reading") + ": " + reading(x, x.before) + " → " + reading(x, x.after) }),
    rows.length ? table([t("when"), t("what"), t("who")], rows) : el("span", {}),
    el("p", {}, ...actions(x)));
}
function render() {
  if (!s || !data) return;
  const device = select(data.devices.map((d) => [d.deviceId, d.hostname])), repair = select(data.repairs.map((r) => [r, t("jn_r_" + r)]));
  const stubborn = el("input", { type: "checkbox", id: "stubborn" });
  $("fault").replaceChildren(title("jn_break"), ...(data.devices.length ? [el("label", { textContent: t("op_device") }), device, el("label", { textContent: t("jn_problem") }), repair,
    el("label", { htmlFor: "stubborn" }, stubborn, el("span", { textContent: " " + t("jn_stubborn") })),
    el("p", {}, button("jn_do_break", () => post("fault", { deviceId: device.value, repair: repair.value, stubborn: stubborn.checked })))]
    : [el("p", {}, el("span", { textContent: t("jn_seed") + " " }), el("a", { href: "/app/ops", textContent: t("nav_ops") }))]));
  $("items").replaceChildren(...(data.items.length ? data.items.map(card) : [el("p", { className: "mute", textContent: t("empty") })]));
}
async function load() { const r = await get("journey"); if (r) data = r; render(); paint(); }
if (s) { if (s.user.role === "lead") { $("mfa").hidden = false; stepUpBox($("mfa")); } onLang(render); await load(); }
