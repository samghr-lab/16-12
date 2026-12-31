/* Parts of a ticket shared by the technician and employee pages. Data is only ever set as text (images come back as base64 from the desk and are shown as data: URLs). */
import { api, say, t, el, when, curLang } from "/app/common.js";

export const stateLabel = (s) => t("st_" + s);
export const catLabel = (c) => t("cat_" + c);
export const call = (id, action, body) => api("/api/desk/tickets/" + id + "/" + action, { method: "POST", body });

/* staff only: one line per action of the leaf. Written steps are Arabic for now. Information only. */
export function routesBox(routes) {
  if (!routes || !routes.length) return [];
  return [el("h2", { textContent: t("routes_title") }), ...routes.map((r) => el("div", { className: "msg bot" }, el("strong", { textContent: r.action + " · " + t("rk_" + r.kind) }), el("p", { textContent: r.kind === "guided" ? r.impl : "" })))];
}
/* staff only: the repair card linked to the ticket's leaf. Information only: there is no run button. */
export function repairBox(card) {
  if (!card) return [];
  const L = (x) => x[curLang()] || x.ar;
  const row = (k, v) => el("p", {}, el("strong", { textContent: t(k) + ": " }), v);
  return [el("h2", { textContent: t("repair_card") }), el("div", { className: "msg bot" }, el("strong", { textContent: L(card.title) + " · " + card.risk }),
    row("rc_condition", L(card.condition)), row("rc_verify", L(card.verification)), row("rc_rollback", L(card.rollback)), row("rc_stop", L(card.stop)),
    el("small", { textContent: t("rc_simulated") + " · agent/repair: -Id " + card.id }))];
}

/* shown only when the server runs in LAB mode (it sends k.lab to staff) */
export function labBox(k, { done }) {
  if (!k.lab) return [];
  const rows = k.lab.runs.map((r) => el("p", { textContent: when(r.at) + " · " + r.repair + " · " + r.status + (r.reason ? " (" + r.reason + ")" : "") + (r.evidence ? " · " + r.evidence : "") }));
  const out = el("p"), head = el("h2", { textContent: t("lab_title") });
  if (!k.lab.canRun || !["ESCALATED_L2", "IN_PROGRESS_L2"].includes(k.state)) return rows.length ? [head, ...rows] : [];
  const pick = el("select", {}, ...k.lab.repairs.map((id) => el("option", { value: id, textContent: id }))); if (k.repair) pick.value = k.repair.id;
  const consent = el("input", { type: "checkbox" }); consent.style.width = "auto";
  const run = el("button", { type: "button", textContent: t("lab_run"), on: { click: async () => {
    const r = await call(k.id, "lab-run", { repair: pick.value, consent: consent.checked });
    if (!r.ok) return say(out, r); done(); } } });
  return [head, ...rows, pick, el("label", {}, consent, " " + t("lab_consent")), run, el("button", { type: "button", className: "alt", textContent: t("lab_refresh"), on: { click: done } }), out];
}

export function dialogBox(k) {
  if (!k.dialog || !k.dialog.length) return [];
  const rows = k.dialog.map((d) => {
    const text = d.kind === "yes" || d.kind === "no" ? t(d.kind) : d.kind === "solved" ? t("solved") : d.kind === "still_broken" ? t("still") : d.text;
    return el("div", { className: "msg " + (d.from === "employee" ? "me" : "bot") }, el("small", { textContent: t("who_" + d.from) + " · " + when(d.at) }), el("div", { textContent: text }));
  });
  return [el("h2", { textContent: t("dialog") }), ...rows];
}

/* staff = may choose internal/public; done() reloads the ticket */
export function commentsBox(k, { staff, done }) {
  const area = el("textarea", { rows: 2, maxLength: 2000 }), vis = el("select", {}, el("option", { value: "internal", textContent: t("internal") }), el("option", { value: "public", textContent: t("public") })), out = el("p");
  const send = el("button", { type: "button", textContent: t("add"), on: { click: async () => {
    const r = await call(k.id, "comment", { text: area.value, visibility: staff ? vis.value : "public" });
    if (!r.ok) return say(out, r); await done();
  } } });
  return [el("h2", { textContent: t("comments") }),
    ...(k.comments || []).map((c) => el("div", { className: "note" + (c.visibility === "internal" ? " internal" : "") },
      el("small", { textContent: (c.byName || t("who_" + c.byRole)) + " · " + when(c.at) + (staff ? " · " + t(c.visibility) : "") }), el("div", { textContent: c.text }))),
    el("label", { textContent: t("comment") }), area, ...(staff ? [vis] : []), send, out];
}

export function attachmentsBox(k, { closed, done }) {
  const out = el("p"), file = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp" });
  const view = (a) => {
    const holder = el("div", {}), open = el("button", { type: "button", className: "alt", textContent: t("open") + " · " + t("who_" + a.byRole) + " · " + when(a.at), on: { click: async () => {
      const r = await api("/api/desk/tickets/" + k.id + "/attachments/" + a.id); if (!r.ok) return say(out, r);
      holder.replaceChildren(el("img", { className: "shot", src: "data:" + r.data.mime + ";base64," + r.data.data, alt: t("files_att") }));
    } } });
    return el("div", {}, open, holder);
  };
  const send = el("button", { type: "button", textContent: t("attach"), on: { click: async () => {
    const f = file.files[0]; if (!f) return;
    if (f.size > 2 * 1024 * 1024) return say(out, { ok: false, data: { error: "image > 2 MB" } });
    const data = await new Promise((res, rej) => { const rd = new FileReader(); rd.onload = () => res(String(rd.result).split(",")[1]); rd.onerror = rej; rd.readAsDataURL(f); });
    const r = await call(k.id, "attach", { data }); if (!r.ok) return say(out, r); await done();
  } } });
  return [el("h2", { textContent: t("files_att") }), ...(k.attachments || []).map(view), ...(closed ? [] : [el("p", { className: "mute", textContent: t("att_note") }), file, send]), out];
}

export function reopenBox(k, { done }) {
  const area = el("textarea", { rows: 2, maxLength: 1000 }), out = el("p");
  const send = el("button", { type: "button", textContent: t("reopen"), on: { click: async () => {
    const r = await call(k.id, "reopen", { reason: area.value }); if (!r.ok) return say(out, r); await done(r.data.ticketId);
  } } });
  return [el("label", { textContent: t("reopen_why") }), area, send, out];
}
