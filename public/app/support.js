import { boot, api, say, t, el, $, onLang, curLang, when, paint } from "/app/common.js";
import { stateLabel, dialogBox, commentsBox, attachmentsBox, reopenBox } from "/app/tickets.js";
const s = await boot(["employee"]);
let conv = null, poll = null, mine = [], opened = null;
async function openTicket(id, keepScroll) {
  const r = await api("/api/desk/tickets/" + id); if (!r.ok) return say($("out"), r);
  const k = r.data.record, box = $("detail"); opened = id; box.hidden = false;
  const done = async () => { await loadMine(); await openTicket(id, true); };
  const closed = ["RESOLVED_AUTO", "RESOLVED_GUIDED", "RESOLVED_L2", "CLOSED", "CLOSED_TIMEOUT"].includes(k.state);
  const link = (key, n) => (n && mine.some((x) => x.id === n) ? el("p", {}, t(key) + " ", el("button", { type: "button", className: "alt", textContent: "#" + n, on: { click: () => openTicket(n) } })) : n ? el("p", { textContent: t(key) + " #" + n }) : null);
  box.replaceChildren(...[
    el("button", { type: "button", className: "alt", textContent: t("back"), on: { click: () => { opened = null; box.hidden = true; } } }),
    el("h2", { textContent: "#" + k.id + " · " + stateLabel(k.state) }), el("p", { textContent: k.summary }),
    link("reopen_of", k.reopenOf), link("reopened_as", k.reopenedAs), link("merged_into", k.mergedInto),
    ...dialogBox(k), ...commentsBox(k, { staff: false, done }), ...attachmentsBox(k, { closed, done }),
    ...(k.canReopen ? reopenBox(k, { done: async (n) => { await loadMine(); await openTicket(n); } }) : [])].filter(Boolean));
  if (!keepScroll) box.scrollIntoView();
}
function renderMine() {
  $("mine").replaceChildren(...(mine.length ? mine.slice().reverse().map((x) => el("tr", {}, el("td", { textContent: "#" + x.id }), el("td", { textContent: x.title }), el("td", { textContent: stateLabel(x.state) }), el("td", { textContent: when(x.updatedAt) }), el("td", {}, el("button", { type: "button", className: "alt", textContent: t("open"), on: { click: () => openTicket(x.id) } })))) : [el("tr", {}, el("td", { textContent: t("empty") }))]));
}
async function loadMine() { const r = await api("/api/desk/tickets"); if (!r.ok) return say($("out"), r); mine = r.data.tickets; renderMine(); }
const bubble = (who, text) => $("log").append(el("div", { className: "msg " + who, textContent: text }));
function show(d) {
  conv = d.conversationId || conv;
  for (const n of d.notes || []) bubble("bot", n);
  if (d.reply) bubble("bot", d.reply);
  $("steps").replaceChildren(...(d.steps || []).map((x) => el("li", { textContent: x })));
  $("answers").hidden = !(d.answers && d.answers.includes("yes"));
  $("verify").hidden = !(d.phase === "guided" && (!d.state || d.state === "DIAGNOSING")) && d.state !== "VERIFYING";
  $("status").hidden = $("fresh").hidden = !conv; $("f").hidden = !!conv;
  clearTimeout(poll); if (d.phase === "probing") poll = setTimeout(() => call({ action: "status", conversationId: conv }, true), 5000);
}
async function call(body, quiet) {
  const r = await api("/api/bot/message", { method: "POST", body: { ...body, lang: curLang() } });
  if (!r.ok) return say($("out"), r);
  $("out").textContent = "";
  if (quiet && r.data.phase === "probing") { clearTimeout(poll); poll = setTimeout(() => call(body, true), 5000); return; }
  show(r.data);
  await loadMine();
}
if (s) {
  if (!s.imageEnabled) { $("img").disabled = true; $("shotoff").hidden = false; }
  $("f").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = { action: "message", text: $("text").value }, file = $("img").files[0];
    if (file && !$("img").disabled) {
      if (file.size > 2 * 1024 * 1024) return say($("out"), { ok: false, data: { error: "image > 2 MB" } });
      body.image = await new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result).split(",")[1]); f.onerror = rej; f.readAsDataURL(file); });
    }
    bubble("me", body.text); await call(body);
  });
  for (const b of document.querySelectorAll("[data-a]")) b.addEventListener("click", () => { bubble("me", b.textContent); call({ action: b.dataset.a, conversationId: conv }); });
  $("status").addEventListener("click", () => call({ action: "status", conversationId: conv }));
  onLang(() => { renderMine(); if (opened) openTicket(opened, true); });
  $("mreload").addEventListener("click", loadMine);
  await loadMine(); paint();
  $("fresh").addEventListener("click", () => { conv = null; clearTimeout(poll); $("log").replaceChildren(); $("steps").replaceChildren(); for (const id of ["answers", "verify", "status", "fresh"]) $(id).hidden = true; $("f").hidden = false; $("f").reset(); });
}
