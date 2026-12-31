import { boot, api, say, t, el, $, stepUpBox, onLang, paint, when } from "/app/common.js";
import { stateLabel, catLabel, call, dialogBox, commentsBox, attachmentsBox, reopenBox, repairBox, routesBox, labBox } from "/app/tickets.js";
const s = await boot(["technician", "lead"]);
const CATS = ["network", "signin", "performance", "software", "printer", "cloud", "email", "files", "mobile", "av", "rooms", "boot", "field", "security", "Other"];
const DONE = ["RESOLVED_AUTO", "RESOLVED_GUIDED", "RESOLVED_L2", "CLOSED", "CLOSED_TIMEOUT"];
let tickets = [], devices = [], agents = [], meId = null, opened = null;
const lead = s && s.user.role === "lead";
const btn = (key, fn, cls) => el("button", { type: "button", className: cls || "", textContent: t(key), on: { click: fn } });
const slaText = (sla) => (sla ? t("sla_" + (sla.resolution === "ok" ? sla.response === "met" ? "ok" : sla.response : sla.resolution)) : "—");
const slaBad = (sla) => sla && (sla.response === "breached" || sla.resolution === "breached");
async function act(id, action, body = {}) {
  const r = await call(id, action, body);
  say($("out"), r); await load(); if (opened === id) await openTicket(id);
  return r;
}
function select(options, value, onChange) {
  const x = el("select", {}, ...options.map(([v, label]) => el("option", { value: v, textContent: label })));
  x.value = value; if (onChange) x.addEventListener("change", () => onChange(x.value)); return x;
}
const field = (key, control) => el("div", {}, el("label", { textContent: t(key) }), control);
async function openTicket(id, keepScroll) {
  const r = await api("/api/desk/tickets/" + id); if (!r.ok) return say($("out"), r);
  const k = r.data.record, v = r.data.view, box = $("detail"), note = el("p"); opened = id; box.hidden = false;
  const done = async () => { await load(); await openTicket(id, true); };
  const section = (title, x) => (x && (typeof x !== "object" || Object.keys(x).length) ? [el("h2", { textContent: title }), el("pre", { textContent: typeof x === "string" ? x : JSON.stringify(x, null, 2) })] : []);
  const buttons = [];
  const mfa = lead && ["ESCALATED_L2", "PENDING_APPROVAL"].includes(k.state) ? el("div") : null;
  if (mfa) stepUpBox(mfa);
  if (lead && ["ESCALATED_L2", "PENDING_APPROVAL"].includes(k.state)) {
    const approve = btn("approve", async () => {
      const res = await api("/api/desk/tickets/" + id + "/approve", { method: "POST", body: { approve: true } });
      say(note, res, res.data.run && res.data.run.queued ? t("queued") : t("saved") + (res.data.run ? " (" + res.data.run.reason + ")" : "")); await load();
    });
    approve.disabled = !k.proposedFix; buttons.push(approve, btn("refuse", () => act(id, "approve", { approve: false }), "alt"));
  }
  if (["ESCALATED_L2", "PENDING_APPROVAL", "IN_PROGRESS_L2"].includes(k.state)) {
    const tv = btn("tv", async () => {
      const res = await api("/api/desk/tickets/" + id + "/remote-session", { method: "POST", body: { purpose: "L2 support", startedAt: new Date().toISOString() } });
      if (!res.ok || !res.data.connectUrl) return say(note, res);
      note.replaceChildren(el("span", { textContent: t("tvlink") + ": " }), el("a", { href: res.data.connectUrl, textContent: res.data.connectUrl }));
      location.href = res.data.connectUrl;
    }, "alt");
    tv.disabled = !k.teamviewerClientId; buttons.push(tv);
  }
  if (k.state === "ESCALATED_L2") buttons.push(btn("take", async () => { const res = await act(id, "take"); if (res.ok && !v.assigneeId) await act(id, "update", { assigneeId: meId }); }, "alt"));
  if (k.state === "IN_PROGRESS_L2") buttons.push(btn("resolve", () => act(id, "resolve"), "alt"));
  if (k.state === "RESOLVED_L2") {
    const why = el("input", { maxLength: 500 });
    buttons.push(el("label", { textContent: t("close_reason") }), why, btn("close", () => act(id, "close", { reason: why.value }), "alt"));
  }

  const levels = ["high", "medium", "low"].map((x) => [x, t("lv_" + x)]);
  const fields = el("div", { className: "row" },
    field("impact", select(levels, v.impact, (x) => act(id, "update", { impact: x }))),
    field("urgency", select(levels, v.urgency, (x) => act(id, "update", { urgency: x }))),
    field("category", select(CATS.map((c) => [c, catLabel(c)]), v.category, (x) => act(id, "update", { category: x }))),
    field("assignee", select([["", t("nobody")], ...agents.map((a) => [a.personId, a.name])], v.assigneeId || "", (x) => act(id, "update", { assigneeId: x || null }))));
  const sla = v.sla ? el("p", { className: slaBad(v.sla) ? "bad" : "mute", textContent: t("sla_response") + ": " + t("sla_" + v.sla.response) + " (" + t("due") + " " + when(v.sla.dueResponseAt) + ") · " + t("sla_resolution") + ": " + t("sla_" + v.sla.resolution) + " (" + t("due") + " " + when(v.sla.dueResolveAt) + ")" }) : null;
  const link = (key, n) => (n ? el("p", {}, t(key) + " ", el("button", { type: "button", className: "alt", textContent: "#" + n, on: { click: () => openTicket(n) } })) : null);
  const tail = [];
  if (DONE.includes(k.state) && !v.reopenedAs && !v.mergedInto) tail.push(...reopenBox(k, { done: async (n) => { await load(); await openTicket(n); } }));
  if (["ESCALATED_L2", "IN_PROGRESS_L2"].includes(k.state)) {
    const into = el("input", { type: "number", min: 1 });
    tail.push(el("label", { textContent: t("merge_into") }), into, btn("merge", () => act(id, "merge", { into: Number(into.value) }), "alt"));
  }
  box.replaceChildren(...[
    el("button", { type: "button", className: "alt", textContent: t("back"), on: { click: () => { opened = null; box.hidden = true; } } }),
    el("h2", { textContent: "#" + k.id + " · " + stateLabel(k.state) + " · " + v.priority + " · " + k.level }),
    el("p", {}, el("strong", { textContent: t("requester") + ": " }), v.requesterName || "—"),
    el("p", { textContent: k.summary }), sla, v.closure ? el("p", { className: "mute", textContent: t("closure_" + v.closure.kind) + (v.closure.reason ? ": " + v.closure.reason : "") + (v.closure.byName ? " — " + v.closure.byName : "") }) : null, link("reopen_of", v.reopenOf), link("reopened_as", v.reopenedAs), link("merged_into", v.mergedInto),
    ...(v.duplicates.length ? v.duplicates.map((n) => link("duplicates", n)) : []),
    fields, el("div", {}, ...buttons), note, mfa,
    ...repairBox(v.repair), ...routesBox(v.routes), ...labBox({ ...v, id, state: k.state }, { done }), ...dialogBox(v), ...commentsBox({ ...v, id }, { staff: true, done }), ...attachmentsBox({ ...v, id }, { closed: DONE.includes(k.state), done }), ...tail,
    el("details", {}, el("summary", { textContent: t("tech_details") }),
      ...section("L2 Handoff Bundle", k.handoff), ...section("L2 summary", k.l2Summary), ...section("Proposed fix", k.proposedFix), ...section("Diagnostics", k.diagnostics), ...section("Attempts", k.attempts), ...section("Runs", k.runs), ...section("Remote sessions", k.remoteSessions), ...section("History", k.events))].filter(Boolean)); // replaceChildren would print "null"
  if (!keepScroll) box.scrollIntoView();
}
function matches(x) {
  const q = $("q").value.trim().toLowerCase(), st = $("fstate").value, pr = $("fprio").value, as = $("fwho").value;
  if (st === "open" && DONE.includes(x.state)) return false;
  if (st === "closed" && !DONE.includes(x.state)) return false;
  if (pr && x.priority !== pr) return false;
  if (as === "me" && x.assigneeId !== meId) return false;
  if (as === "none" && x.assigneeId) return false;
  return !q || ["#" + x.id, x.title, x.requesterName, catLabel(x.category), x.assigneeName].some((s) => String(s || "").toLowerCase().includes(q));
}
function filters() {
  const keep = { st: $("fstate").value || "open", pr: $("fprio").value, as: $("fwho").value };
  const fill = (node, options, value) => { node.replaceChildren(...options.map(([v, label]) => el("option", { value: v, textContent: label }))); node.value = value; };
  fill($("fstate"), [["open", t("f_open")], ["closed", t("f_closed")], ["all", t("all")]], keep.st);
  fill($("fprio"), [["", t("priority") + ": " + t("all")], ...["P1", "P2", "P3", "P4"].map((p) => [p, p])], keep.pr);
  fill($("fwho"), [["", t("assignee") + ": " + t("all")], ["me", t("me")], ["none", t("nobody")]], keep.as);
  $("q").placeholder = t("search");
}
function row(x) {
  const td = (textContent, className) => el("td", { textContent, className: className || "" });
  return el("tr", {}, td("#" + x.id), td(x.title), td(x.requesterName || "—"), td(catLabel(x.category)), td(x.priority), td(stateLabel(x.state)), td(slaText(x.sla), slaBad(x.sla) ? "bad" : ""), td(x.assigneeName || t("nobody")), td(when(x.updatedAt)), el("td", {}, btn("open", () => openTicket(x.id), "alt")));
}
function render() {
  filters();
  const rank = (x) => (DONE.includes(x.state) ? "Z" : x.priority) + String(1e9 - x.id);
  const list = tickets.filter(matches).sort((a, b) => rank(a).localeCompare(rank(b)));
  $("head").replaceChildren(el("tr", {}, ...["", "subject", "requester", "category", "priority", "state", "sla", "assignee", "updated", ""].map((k) => el("th", { textContent: k ? t(k) : "" }))));
  $("list").replaceChildren(...(list.length ? list.map(row) : [el("tr", {}, el("td", { colSpan: 10, textContent: t("empty") }))]));
  $("dev").replaceChildren(...devices.map((d) => el("tr", {}, el("td", { textContent: d.hostname || d.deviceId }), el("td", { textContent: d.ownerName || "—" }), el("td", { textContent: d.state }), el("td", { textContent: d.lastSeen || t("never") }), ...["apipa", "disk_low", "smart_bad", "spooler_stopped", "tuntrust_down"].map((k) => el("td", { className: d.watch && d.watch[k] ? "bad" : "mute", textContent: d.watch && d.watch[k] ? d.watch[k].at.slice(0, 16).replace("T", " ") : "—" })))));
}
async function load() {
  const [a, b, c] = await Promise.all([api("/api/desk/tickets"), api("/api/app/devices"), api("/api/desk/agents")]);
  if (!a.ok) return say($("out"), a);
  tickets = a.data.tickets; devices = b.ok ? b.data.devices : []; agents = c.ok ? c.data.agents : []; meId = c.ok ? c.data.me : null; render();
}
if (s) {
  onLang(() => { render(); if (opened) openTicket(opened, true); });
  $("reload").addEventListener("click", load);
  for (const id of ["q", "fstate", "fprio", "fwho"]) $(id).addEventListener("input", render);
  await load(); paint();
}
