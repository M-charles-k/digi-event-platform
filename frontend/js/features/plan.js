/* Plan my week: the events a person has saved and the tickets they have booked, laid across a week, with clashes
   called out. Plain functions over data the pages already load, so the logic is checked without a browser. */

/** Monday 00:00 (the visitor's own time) of the week holding `date`. */
export function startOfWeek(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

/** Seven days, Monday to Sunday, `offset` weeks away from the week holding `anchor`. */
export function weekDays(anchor = new Date(), offset = 0) {
  const mon = startOfWeek(anchor);
  mon.setDate(mon.getDate() + offset * 7);
  return Array.from({ length: 7 }, (_, i) => {
    const date = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i);
    const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
    return { date, start: date.getTime(), end: next.getTime() };
  });
}

/**
 * One entry per event that is saved or booked. A cancelled booking is not a plan. Events that are only known from a
 * booking (finished or no longer listed) still appear, using the event details that come with the booking.
 */
export function planItems({ events = [], savedIds = [], bookings = [] }) {
  const byId = new Map();
  const add = (event) => { if (event && !byId.has(String(event.id))) byId.set(String(event.id), { event, saved: false, booked: false, booking: null }); return byId.get(String(event?.id)); };
  for (const b of bookings) {
    if (b.booking_status !== "confirmed" || !b.event) continue;
    const item = add(b.event);
    item.booked = true; item.booking = b;
  }
  const saved = new Set(savedIds.map(String));
  for (const e of events) if (saved.has(String(e.id))) { const item = add(e); item.saved = true; }
  // A saved event that was only found through a booking still counts as saved.
  for (const item of byId.values()) if (saved.has(String(item.event.id))) item.saved = true;
  return [...byId.values()].sort((a, b) => Date.parse(a.event.start_date) - Date.parse(b.event.start_date));
}

/** Items grouped by the day they start on: an array parallel to `days`. */
export function placeInWeek(items, days) {
  return days.map((d) => items.filter((i) => { const t = Date.parse(i.event.start_date); return t >= d.start && t < d.end; }));
}

/** Pairs of items whose times overlap (touching end-to-start is not a clash). */
export function findClashes(items) {
  const out = [];
  const list = items.map((i) => ({ i, s: Date.parse(i.event.start_date), e: Date.parse(i.event.end_date) })).filter((x) => !Number.isNaN(x.s) && !Number.isNaN(x.e));
  for (let a = 0; a < list.length; a++) {
    for (let b = a + 1; b < list.length; b++) {
      if (list[a].s < list[b].e && list[b].s < list[a].e) out.push([list[a].i, list[b].i]);
    }
  }
  return out;
}

/** For one item, the other items it clashes with. */
export const clashesWith = (clashes, item) => clashes.filter(([a, b]) => a === item || b === item).map(([a, b]) => (a === item ? b : a));

/** The first item that starts after the given time, or null. Used to say where the next plan is. */
export function nextAfter(items, time) {
  return items.find((i) => Date.parse(i.event.start_date) >= time) ?? null;
}

/** How many whole weeks `date`'s week is from the week holding `now`. */
export const weekOffset = (date, now = new Date()) => Math.round((startOfWeek(date) - startOfWeek(now)) / (7 * 86_400_000));
