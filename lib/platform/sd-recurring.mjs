/* P7: recurring-problem report. Pure, read-only, no store. [simulated T0 on synthetic or test tickets]. It counts FREQUENCY only: it never states a cause and never predicts.
   device_recurring: the same device + category with >= deviceMin tickets inside the window.  widespread: the same category on >= fleetMin DIFFERENT devices inside the window (a pointer to a common cause, not proof of one).
   Tickets without a device are counted in `unattributed` and never in the device lists. Output carries ticket ids and counts only (no free text, so nothing a device sent can leak into a report). */
const DAY = 86_400_000;
export function recurringReport(records, { now = Date.now(), windowDays = 30, deviceMin = 3, fleetMin = 5 } = {}) {
  if (!Array.isArray(records) || !Number.isFinite(now) || !(windowDays > 0) || !(deviceMin >= 2) || !(fleetMin >= 2)) return { ok: false, reason: "bad_input" };
  const from = now - windowDays * DAY, perDev = new Map(), perCat = new Map(); let unattributed = 0, counted = 0;
  for (const r of records) {
    const at = Date.parse(r && r.createdAt); if (!r || !Number.isFinite(at) || at < from || at > now || typeof r.category !== "string") continue;
    counted++; const dev = r.deviceId || r.deviceRef || null; if (!dev) { unattributed++; continue; }
    const k = dev + "\u0001" + r.category, a = perDev.get(k) || { deviceId: dev, category: r.category, count: 0, firstAt: at, lastAt: at, ticketIds: [] };
    a.count++; a.firstAt = Math.min(a.firstAt, at); a.lastAt = Math.max(a.lastAt, at); a.ticketIds.push(r.id); perDev.set(k, a);
    const c = perCat.get(r.category) || { category: r.category, devices: new Set(), count: 0 }; c.devices.add(dev); c.count++; perCat.set(r.category, c);
  }
  const iso = (t) => new Date(t).toISOString();
  const device_recurring = [...perDev.values()].filter((a) => a.count >= deviceMin).sort((a, b) => b.count - a.count || a.deviceId.localeCompare(b.deviceId) || a.category.localeCompare(b.category)).map((a) => ({ ...a, ticketIds: [...a.ticketIds].sort((x, y) => x - y), firstAt: iso(a.firstAt), lastAt: iso(a.lastAt) }));
  const widespread = [...perCat.values()].filter((c) => c.devices.size >= fleetMin).sort((a, b) => b.devices.size - a.devices.size || a.category.localeCompare(b.category)).map((c) => ({ category: c.category, devices: c.devices.size, tickets: c.count }));
  return { ok: true, windowDays, ticketsInWindow: counted, unattributed, device_recurring, widespread, note: "frequency only; no cause is claimed" };
}
