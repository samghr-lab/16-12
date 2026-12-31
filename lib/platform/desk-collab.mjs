/* Ticket collaboration on top of the native desk (phase 1): public/internal comments, impact x urgency priority, category, assignee, reopen, duplicate merge,
   image attachments, the employee/bot dialog and the two read views (staff, employee).
   It never decides or runs a repair. Every state change still goes through the desk and l1l2.step; terminal states stay terminal, so "reopen" opens a LINKED new ticket. */
import { repairFor } from "./repair-cards.mjs";
import { routesForLeaf } from "./action-routes.mjs";
/* trees are injected by the composition root: the platform does not import them */
const leafRoutes = (trees, tri) => (tri && trees && Object.hasOwn(trees, tri.tree) ? routesForLeaf(trees[tri.tree].leaves.find((l) => l.id === tri.leafId)) : []);
import crypto from "node:crypto";
import { redact } from "../business/redact.mjs";
import { sanitizeImage } from "../business/image-sanitize.mjs";
import { slaStatus, TERMINAL_STATES } from "./sd-sla.mjs";
import { clip } from "../fix/util.mjs";

export const CATEGORIES = Object.freeze(["network", "signin", "performance", "software", "printer", "cloud", "email", "files", "mobile", "av", "rooms", "boot", "field", "security", "Other"]);
export const LEVELS = Object.freeze(["high", "medium", "low"]);
const MATRIX = { high: { high: "P1", medium: "P2", low: "P3" }, medium: { high: "P2", medium: "P3", low: "P4" }, low: { high: "P3", medium: "P4", low: "P4" } };
export const priorityOf = (impact, urgency) => MATRIX[impact]?.[urgency] || null;
export const COLLAB_LIMITS = Object.freeze({ comments: 200, commentChars: 2000, attachments: 5, attachmentBytes: 2 * 1024 * 1024, dialog: 60, bodyBytes: 3 * 1024 * 1024, employeeReopenMs: 14 * 24 * 3600_000 });
const MIME_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const rid = (p) => p + "_" + crypto.randomBytes(8).toString("hex");
const fail = (error, status = 409) => ({ ok: false, error, status });
const isStaff = (actor) => actor === "l2_engineer" || actor === "it_approver";

export const isTerminal = (state) => TERMINAL_STATES.includes(state);
export const effectiveCategory = (t) => (t.category && t.category !== "Other" ? t.category : CATEGORIES.includes(t.triage?.tree) ? t.triage.tree : "Other");
export const priorityFields = (t) => { const impact = t.impact || "medium", urgency = t.urgency || "medium"; return { impact, urgency, priority: priorityOf(impact, urgency) }; };
/* a closed ticket shows no SLA: the engine has no record of WHEN a target was met, so it must not claim "met" */
function slaOf(t, now) {
  if (isTerminal(t.state)) return null;
  const s = slaStatus({ priority: priorityFields(t).priority, createdAt: Date.parse(t.createdAt), state: t.state, now });
  return s.ok ? { response: s.response, resolution: s.resolution, dueResponseAt: s.dueResponseAt, dueResolveAt: s.dueResolveAt } : null;
}
const meta = ({ id, mime, size, at, byRole }) => ({ id, mime, size, at, byRole });

export function staffRow(t, names, now) {
  return { id: t.id, state: t.state, level: t.level, category: effectiveCategory(t), deviceRef: t.deviceRef, createdAt: t.createdAt, updatedAt: t.updatedAt, title: clip(String(t.summary || ""), 120), channel: t.channel,
    ...priorityFields(t), sla: slaOf(t, now), requesterName: names.get(t.requester?.personId) || null, assigneeId: t.assigneeId || null, assigneeName: names.get(t.assigneeId) || null,
    reopenOf: t.reopenOf || null, reopenedAs: typeof t.reopenedAs === "number" ? t.reopenedAs : null, mergedInto: t.mergedInto || null };
}
export function staffView(t, names, now, trees = null) {
  return { ...staffRow(t, names, now), repair: repairFor(t.triage?.tree, t.triage?.leafId), routes: leafRoutes(trees, t.triage), dialog: t.dialog || [], attachments: (t.attachments || []).map(meta), duplicates: t.duplicates || [],
    closure: t.closure ? { ...t.closure, byName: names.get(t.closure.by) || null } : null,
    comments: (t.comments || []).map((c) => ({ ...c, byName: names.get(c.by) || null })) };
}
/* the employee's view of the employee's OWN ticket: no diagnostics, handoff, triage, internal comment or staff identity */
export function employeeRow(t) {
  return { id: t.id, state: t.state, level: t.level, category: effectiveCategory(t), createdAt: t.createdAt, updatedAt: t.updatedAt, title: clip(String(t.summary || ""), 120),
    reopenOf: t.reopenOf || null, reopenedAs: typeof t.reopenedAs === "number" ? t.reopenedAs : null, mergedInto: t.mergedInto || null };
}
export function employeeView(t, now) {
  return { ...employeeRow(t), summary: t.summary, dialog: t.dialog || [], attachments: (t.attachments || []).map(meta), canReopen: canEmployeeReopen(t, now),
    comments: (t.comments || []).filter((c) => c.visibility === "public").map(({ id, at, text, byRole }) => ({ id, at, text, byRole, visibility: "public" })) };
}
const closedAt = (t) => Date.parse(t.events?.[t.events.length - 1]?.at || t.updatedAt);
export const canEmployeeReopen = (t, now) => isTerminal(t.state) && !t.reopenedAs && !t.mergedInto && now - closedAt(t) <= COLLAB_LIMITS.employeeReopenMs;

export function createCollab({ desk, now = () => Date.now(), audit = () => {} }) {
  const ev = (type, d) => { try { audit({ type, ts: now(), ...d }); } catch { /* never changes a decision */ } };
  const iso = () => new Date(now()).toISOString();
  const cleanText = (text, min = 1) => {
    if (typeof text !== "string" || text.trim().length < min || text.length > COLLAB_LIMITS.commentChars) return null;
    const r = redact(text.trim(), {}); return r.ok ? r.text : null;
  };
  async function comment(id, { actor, personId, text, visibility }) {
    const vis = isStaff(actor) && visibility === "internal" ? "internal" : "public";
    const clean = cleanText(text); if (clean === null) return fail("bad_text", 422);
    const entry = { id: rid("cm"), at: iso(), by: personId, byRole: isStaff(actor) ? "support" : "employee", visibility: vis, text: clean };
    const r = await desk.patch(id, (t) => { t.comments = t.comments || []; if (t.comments.length >= COLLAB_LIMITS.comments) return "too_many_comments"; t.comments.push(entry); });
    return r.ok ? { ok: true, commentId: entry.id, visibility: vis } : fail(r.error);
  }
  /* staff only: the caller checks the actor */
  async function update(id, { personId, impact, urgency, category, assigneeId, staffIds }) {
    if (impact !== undefined && !LEVELS.includes(impact)) return fail("bad_impact", 400);
    if (urgency !== undefined && !LEVELS.includes(urgency)) return fail("bad_urgency", 400);
    if (category !== undefined && !CATEGORIES.includes(category)) return fail("bad_category", 400);
    if (assigneeId !== undefined && assigneeId !== null && !staffIds.has(assigneeId)) return fail("assignee_not_staff", 422);
    if ([impact, urgency, category, assigneeId].every((v) => v === undefined)) return fail("nothing_to_change", 400);
    const r = await desk.patch(id, (t) => {
      if (impact !== undefined) t.impact = impact;
      if (urgency !== undefined) t.urgency = urgency;
      if (category !== undefined) t.category = category;
      if (assigneeId !== undefined) t.assigneeId = assigneeId;
    });
    if (!r.ok) return fail(r.error);
    ev("ticket_updated", { tenantId: r.record.tenantId, ticketId: id, by: personId, impact, urgency, category, assigneeId });
    return { ok: true };
  }
  async function reopen(id, { actor, personId, reason }) {
    const clean = cleanText(reason, 5); if (clean === null) return fail("reason_required", 422);
    const g = await desk.get(id); if (!g.ok) return fail("not_found", 404);
    const old = g.record;
    if (!isTerminal(old.state)) return fail("not_closed");
    if (old.mergedInto) return fail("merged_ticket");
    if (!isStaff(actor) && !canEmployeeReopen(old, now())) return fail(old.reopenedAs ? "already_reopened" : "reopen_window_over");
    const claim = await desk.patch(id, (t) => { if (t.reopenedAs) return "already_reopened"; t.reopenedAs = "pending"; });
    if (!claim.ok) return fail(claim.error);
    const summary = String(old.summary || "").trim().length >= 5 ? old.summary : "Reopened ticket #" + id;
    const made = await desk.openRaw({ description: summary, category: effectiveCategory(old), asset: old.deviceRef, deviceId: old.deviceId, requester: old.requester, channel: "Reopen", openedBy: old.openedBy });
    if (!made.ok) { await desk.patch(id, (t) => { delete t.reopenedAs; }); return fail(made.error, 422); }
    await desk.patch(made.ticketId, (t) => { t.reopenOf = id; t.impact = old.impact; t.urgency = old.urgency; t.dialog = old.dialog || []; });
    await comment(made.ticketId, { actor, personId, text: clean, visibility: "public" });
    const e = await desk.escalate(made.ticketId, ["reopened"], "system");
    await desk.patch(id, (t) => { t.reopenedAs = made.ticketId; });
    ev("ticket_reopened", { tenantId: old.tenantId, ticketId: id, newTicketId: made.ticketId, by: personId });
    return e.ok ? { ok: true, ticketId: made.ticketId, state: e.state } : { ok: true, ticketId: made.ticketId, state: "NEW" };
  }
  async function merge(id, { actor, personId, into }) {
    if (!Number.isInteger(into) || into === id) return fail("bad_target", 400);
    const [a, b] = [await desk.get(id), await desk.get(into)];
    if (!a.ok || !b.ok) return fail("not_found", 404);
    if (b.record.mergedInto || isTerminal(b.record.state)) return fail("target_closed");
    if (a.record.mergedInto || (a.record.duplicates || []).length) return fail("source_already_linked");
    const closed = await desk.closeDuplicate(id, { actor, by: personId }); if (!closed.ok) return fail(closed.error);
    await desk.patch(id, (t) => { t.mergedInto = into; });
    await desk.patch(into, (t) => { t.duplicates = [...new Set([...(t.duplicates || []), id])].slice(-50); });
    await comment(id, { actor, personId, text: "Merged as a duplicate of #" + into, visibility: "internal" });
    await comment(into, { actor, personId, text: "Duplicate #" + id + " merged into this ticket", visibility: "internal" });
    ev("ticket_merged", { tenantId: a.record.tenantId, ticketId: id, into, by: personId });
    return { ok: true };
  }
  /* images only, metadata stripped; text visible inside the picture is NOT removed (same limit as image-sanitize) */
  async function attach(id, { actor, data }) {
    const L = COLLAB_LIMITS;
    if (typeof data !== "string" || data.length > Math.ceil(L.attachmentBytes / 3) * 4 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return fail("bad_image", 422);
    const clean = sanitizeImage(Buffer.from(data, "base64")); if (!clean.ok || clean.bytes.length > L.attachmentBytes || !MIME_EXT[clean.mime]) return fail("bad_image", 422);
    const g = await desk.get(id); if (!g.ok) return fail("not_found", 404);
    if (isTerminal(g.record.state)) return fail("ticket_closed");
    if ((g.record.attachments || []).length >= L.attachments) return fail("too_many_attachments");
    const entry = { id: rid("at"), mime: clean.mime, size: clean.bytes.length, at: iso(), byRole: isStaff(actor) ? "support" : "employee" };
    await desk.putBlob(id, entry.id, { data: clean.bytes.toString("base64") });
    const r = await desk.patch(id, (t) => { t.attachments = t.attachments || []; if (t.attachments.length >= L.attachments) return "too_many_attachments"; t.attachments.push(entry); });
    return r.ok ? { ok: true, attachmentId: entry.id } : fail(r.error);
  }
  async function attachment(id, attachmentId) {
    const g = await desk.get(id); if (!g.ok) return fail("not_found", 404);
    const m = (g.record.attachments || []).find((x) => x.id === attachmentId); if (!m) return fail("not_found", 404);
    const b = await desk.getBlob(id, attachmentId); return b ? { ok: true, mime: m.mime, data: b.data } : fail("not_found", 404);
  }
  return { comment, update, reopen, merge, attach, attachment };
}

/* the conversation the employee had with the bot, kept on the ticket so the engineer does not ask again. Entries are {from, kind, text?, key?} */
export async function appendDialog(desk, ticketId, entries, now = Date.now()) {
  const at = new Date(now).toISOString();
  return desk.patch(ticketId, (t) => { t.dialog = [...(t.dialog || []), ...entries.map((e) => ({ at, from: e.from === "employee" ? "employee" : "bot", kind: clip(String(e.kind || "text"), 20), text: clip(String(e.text || ""), 1000) }))].slice(-COLLAB_LIMITS.dialog); });
}
