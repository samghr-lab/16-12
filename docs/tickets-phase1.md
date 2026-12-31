# Tickets (phase 1)

Evidence level: simulated (in-process tests and a local Chrome run on Linux, file store). Not verified on Windows, Postgres or a deployed server.

## What a ticket carries
- Requester, the employee/bot conversation, public and internal comments, image attachments.
- Priority = impact x urgency (P1..P4, default medium x medium = P3); category; assignee (technician or lead).
- SLA countdown from `lib/platform/sd-sla.mjs` defaults, shown while the ticket is open. A closed ticket shows no SLA result: the engine does not record when a target was met.

## Rules
- State changes only go through `lib/business/l1l2.mjs`; terminal states stay terminal.
- Reopen creates a linked new ticket (`reopenOf` / `reopenedAs`) in the support queue. Once per ticket; the employee has 14 days, staff have no window.
- Merge closes a duplicate (from the support queue only) and links it to the original. It does not count as a device repair.
- The employee sees only their own tickets, and never internal comments, diagnostics, handoff, triage or assignee.
- Attachments: PNG/JPEG/WebP, 2 MB, 5 per ticket, metadata stripped, stored in the company's store. Text visible inside a picture is NOT removed.

## Languages
`router-i18n.mjs` and `guide-texts-i18n.mjs` add French and English beside the unchanged Arabic texts and router. The French/English router is a keyword matcher with no measured accuracy.

## Open items
- DPA / privacy notice must mention stored attachments and ticket conversations, and their retention period (owner and legal).
- No retention or deletion job for attachments yet.
- No e-mail or push notification on new comments.
- SLA targets are defaults; a per-company editor does not exist.
