import { t, el, $, onLang, paint } from "/app/common.js";
import { bootOps, get, table, tr } from "/app/ops-common.js";
const s = await bootOps(["lead"]);
let report = null;
const flat = (o, prefix = "") => Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" && !Array.isArray(v) ? flat(v, prefix + k + ".") : [[prefix + k, v]]));
function render() {
  if (!report) return;
  $("sections").replaceChildren(...Object.entries(report.sections).map(([name, sec]) => el("div", { className: "card scroll" }, el("h2", { textContent: t("rp_" + name) + (sec.simulated ? " — SIMULATED" : "") }),
    sec.available === false ? el("p", { className: "mute", textContent: t("rp_none") }) : table([], flat(sec).filter(([k]) => !["available", "simulated"].includes(k)).map(([k, v]) => tr(t("rk_" + k), v === null ? "—" : Array.isArray(v) ? String(v.length) : String(v)))))));
}
if (s) { onLang(render); report = await get("report"); render(); paint(); }
