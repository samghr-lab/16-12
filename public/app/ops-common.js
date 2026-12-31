/* shared by the operations pages (simulation only) */
import { boot, api, say, t, el, $ } from "/app/common.js";
export async function bootOps(roles) {
  const s = await boot(roles); if (!s) return null;
  if (!s.ops) { document.querySelector("main").replaceChildren(el("div", { className: "card", textContent: t("op_off") })); return null; }
  return s;
}
export async function get(path) { const r = await api("/api/ops/" + path); if (!r.ok) say($("out"), r); return r.ok ? r.data : null; }
export const table = (heads, rows) => (rows.length ? el("table", {}, el("thead", {}, el("tr", {}, ...heads.map((h) => el("th", { textContent: h })))), el("tbody", {}, ...rows)) : el("p", { className: "mute", textContent: t("empty") }));
export const tr = (...cells) => el("tr", {}, ...cells.map((c) => el("td", {}, c === null || c === undefined ? "—" : c)));
export const title = (key) => el("h2", { textContent: t(key) });
