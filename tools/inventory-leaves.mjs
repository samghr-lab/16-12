// P6 phase 0: read-only inventory of decision-tree leaves. Prints JSON. Touches no tree, no card, no catalog.
import { TREES } from "../scenario-gym/trees/index.mjs";
import { ACTION_TO_CARD, WAVE1_CARDS } from "../lib/business/wave1-cards.mjs";
// Heuristic, reviewable: B = needs AD / Entra / M365 / MDM (identity or mailbox side), S = server or policy side, A = acts on the one device.
const B = new Set(["pw_reset_task","sd_task:pw_reset","sd_task:unlock","sd_task:mfa_reregister","access_rotation","revoke_sessions","license_rebind","mailbox_archive_quota","quota_task","mail_quarantine_block_sender","mail_restore_task","quarantine_release","token_cache_clear:app","remote_lock","remote_wipe","admin_session_close","rules_fix","review_backdoors","bitlocker_key_task","catalog_install","resource_policy_change","share_policy_change","room_account_relogin","secure_channel_repair"]);
const S = new Set(["server_session_close","service_restart:db"]);
const kind = (r) => r.cls === "E" ? "D" : r.cls === "G" ? "C" : r.cls !== "X" ? "-" : r.actions.some(a => B.has(a)) ? "B" : r.actions.some(a => S.has(a)) ? "S" : "A";
const rows = [];
for (const [tree, t] of Object.entries(TREES)) for (const l of t.leaves) {
  const acts = l.actions || [];
  const mapped = acts.filter(a => ACTION_TO_CARD[a]);
  rows.push({ tree, id: l.id, cls: l.cls, actions: acts, mapped, unmapped: acts.filter(a => !ACTION_TO_CARD[a] && !a.startsWith("escalate")), approval: l.approval || null, kind: null });
  rows[rows.length-1].kind = kind(rows[rows.length-1]);
}
const by = (f) => rows.reduce((m, r) => { const k = f(r); m[k] = (m[k] || 0) + 1; return m; }, {});
const xRows = rows.filter(r => r.cls === "X");
const cards = Object.fromEntries(Object.entries(WAVE1_CARDS).map(([k, c]) => [k, { proof: c.proofLevel, signed: !!c.ownerSignature }]));
const byKind = by(r => r.kind);
const out = { byKind, noClsLeaves: rows.filter(r=>r.cls==null).length,
  trees: Object.keys(TREES).length, leaves: rows.length, byCls: by(r => r.cls),
  byTree: Object.fromEntries(Object.keys(TREES).map(t => { const m = {}; for (const r of rows) if (r.tree === t) m[r.kind] = (m[r.kind]||0)+1; return [t, m]; })),
  X: { total: xRows.length, withCard: xRows.filter(r => r.mapped.length).length, noCard: xRows.filter(r => !r.mapped.length).length },
  cards, cardsVerifiedWindows: Object.values(cards).filter(c => c.proof === "verified_windows").length, cardsTotal: Object.keys(cards).length,
  unmappedXActions: [...new Set(xRows.flatMap(r => r.unmapped))].sort(), rows };
console.log(JSON.stringify(out, null, 1));
