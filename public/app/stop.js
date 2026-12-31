import { boot, api, say, t, el, $, stepUpBox, onLang, paint } from "/app/common.js";
const s = await boot(["lead", "technician"]);
let data = null;
const reason = el("input", { type: "text", maxLength: 200 });
async function post(body) { const r = await api("/api/killswitch", { method: "POST", body: { ...body, ...(body.action === "stop" && reason.value ? { reason: reason.value } : {}) } }); say($("out"), r); await load(); }
const btn = (key, body, cls) => el("button", { type: "button", className: cls || "", textContent: t(key), on: { click: () => post(body) } });
function row(label, state, target) {
  const on = !!state && state.active !== false, may = data.owner || (data.lead && target.scope === "company" && !(on && state.byOwner));
  return el("tr", {}, el("td", { textContent: label }), el("td", { className: on ? "bad" : "ok", textContent: t(on ? "ks_on" : "ks_off") + (on && state.reason ? " — " + state.reason : "") }),
    el("td", {}, ...(may ? [on ? btn("ks_release", { action: "release", ...target }, "alt") : btn("ks_stop", { action: "stop", ...target })] : [])));
}
function render() {
  if (!data) return;
  reason.placeholder = t("ks_reason");
  const rows = [row(t("ks_platform"), data.platform, { scope: "platform" })];
  if (data.owner) for (const c of data.companies) rows.push(row(c.name + " (" + c.tenantId + ")", c.stop, { scope: "company", tenantId: c.tenantId }));
  else rows.push(row(t("ks_company"), data.company, { scope: "company" }));
  for (const [id, state] of Object.entries(data.repairs)) if (state.active) rows.push(row(id, state, { scope: "repair", fixId: id }));
  $("rows").replaceChildren(...rows);
  const pick = data.owner ? el("select", {}, ...data.stoppable.map((id) => el("option", { value: id, textContent: id }))) : null;
  $("repair").replaceChildren(el("label", { textContent: t("ks_reason") }), reason, ...(pick ? [el("label", { textContent: t("ks_repairs") }), pick, el("button", { type: "button", textContent: t("ks_stop"), on: { click: () => post({ action: "stop", scope: "repair", fixId: pick.value }) } })] : []));
}
async function load() { const r = await api("/api/killswitch"); if (r.ok) data = r.data; else say($("out"), r); render(); paint(); }
if (s) { stepUpBox($("mfa")); onLang(render); await load(); }
