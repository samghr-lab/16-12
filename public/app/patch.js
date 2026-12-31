import { api, say, t, el, $, stepUpBox, onLang, paint } from "/app/common.js";
import { bootOps, get, table, tr, title } from "/app/ops-common.js";
const s = await bootOps(["lead", "technician"]);
let data = {};
const chosen = new Set();
let patchId = null;
async function post(action, body) { const r = await api("/api/ops/patch/" + action, { method: "POST", body }); await load(); say($("out"), r); }
const button = (key, fn, cls) => el("button", { type: "button", className: cls || "", textContent: t(key), on: { click: fn } });
function actions(j) {
  const go = (key, action, cls) => button(key, () => post(action, { jobId: j.id }), cls);
  return [j.state === "planned" && go("pa_dry", "dry-run"), j.state === "dry_run_ok" && s.user.role === "lead" && go("pa_approve", "approve"), j.state === "approved" && go("pa_apply", "apply"),
    ["planned", "dry_run_ok", "dry_run_failed", "approved"].includes(j.state) && go("pa_cancel", "cancel", "alt")].filter(Boolean);
}
function render() {
  if (!s || !data.patches) return;
  const { compliance, jobs, catalog } = data.patches, names = new Map((data.assets?.devices || []).map((d) => [d.deviceId, d.hostname]));
  const name = (id) => names.get(id) || id.slice(0, 10);
  const pick = el("select", {}, ...catalog.map((p) => el("option", { value: p.patchId, textContent: p.patchId + " — " + p.severity })));
  if (patchId) pick.value = patchId;
  pick.addEventListener("change", () => { patchId = pick.value; });
  $("summary").replaceChildren(title("pa_compliance"), el("p", { textContent: compliance.compliantPct === null ? "—" : compliance.compliantPct + "%" }), el("p", { className: "mute", textContent: t("pa_rule") }),
    el("label", { textContent: t("pa_patch") }), pick, button("pa_plan", () => post("plan", { patchId: pick.value, deviceIds: [...chosen] })));
  $("devices").replaceChildren(title("pa_select"), table(["", t("op_device"), t("pa_missing")], compliance.devices.map((d) => {
    const box = el("input", { type: "checkbox", checked: chosen.has(d.deviceId) }); box.setAttribute("aria-label", name(d.deviceId));
    box.addEventListener("change", () => (box.checked ? chosen.add(d.deviceId) : chosen.delete(d.deviceId)));
    return tr(box, name(d.deviceId), String(d.missingTotal));
  })));
  $("jobs").replaceChildren(title("pa_jobs"), table([t("pa_patch"), t("state"), t("devices"), ""], [...jobs].reverse().map((j) =>
    tr(j.patchId, j.state, el("span", { textContent: j.results.map((r) => name(r.deviceId) + (r.result ? " (" + r.result + ")" : "")).join("، ") }), el("span", {}, ...actions(j))))));
}
async function load() { const [patches, assets] = await Promise.all([get("patches"), get("assets")]); data = { patches, assets }; chosen.clear(); render(); paint(); }
if (s) { if (s.user.role === "lead") { $("mfa").hidden = false; stepUpBox($("mfa")); } onLang(render); await load(); }
