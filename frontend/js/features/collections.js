/* The quick-pick collections on the home page. Every one is worked out from the events the server already sent
   (their dates, prices, seats left and when they were added), so nothing here is made up, and a collection with
   nothing in it simply isn't shown. Pure functions: no page, no network. */

const DAY = 86_400_000;
const NEW_FOR_DAYS = 14;
const FILLING_FROM = 0.5; // "Selling fast" once half the seats are taken

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** Friday 5 pm to the end of Sunday, in the visitor's own time. If it is already the weekend, it runs from now. */
export function weekendWindow(now = new Date()) {
  const day = now.getDay(); // 0 Sunday … 6 Saturday
  const inWeekend = day === 6 || day === 0 || (day === 5 && now.getHours() >= 17);
  const today = startOfDay(now);
  if (inWeekend) {
    const sunday = new Date(today.getTime() + ((7 - day) % 7) * DAY);
    return { start: now, end: new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate(), 23, 59, 59, 999) };
  }
  const friday = new Date(today.getTime() + ((5 - day + 7) % 7) * DAY);
  const start = new Date(friday.getFullYear(), friday.getMonth(), friday.getDate(), 17, 0, 0, 0);
  const sunday = new Date(start.getTime() + 2 * DAY);
  return { start, end: new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate(), 23, 59, 59, 999) };
}

const t = (iso) => new Date(iso).getTime();

export function thisWeekend(events, now = new Date()) {
  const { start, end } = weekendWindow(now);
  return events.filter((e) => t(e.start_date) <= end.getTime() && t(e.end_date) >= start.getTime());
}

export const freeEvents = (events) => events.filter((e) => Number(e.price) <= 0);

/** How full an event is (0 to 1), or null when it has no seat limit. */
export function fillRatio(e) {
  if (e.max_attendees == null || e.spots_left == null || e.max_attendees <= 0) return null;
  return Math.min(1, Math.max(0, 1 - e.spots_left / e.max_attendees));
}

/** Events with a seat limit that are at least half booked and not yet sold out, fullest first. */
export function sellingFast(events) {
  return events
    .filter((e) => !e.sold_out && (fillRatio(e) ?? 0) >= FILLING_FROM)
    .sort((a, b) => fillRatio(b) - fillRatio(a) || t(a.start_date) - t(b.start_date));
}

/** Put on the site in the last two weeks, newest first. */
export function justAdded(events, now = new Date()) {
  return events
    .filter((e) => e.created_at && now.getTime() - t(e.created_at) <= NEW_FOR_DAYS * DAY && t(e.created_at) <= now.getTime() + DAY)
    .sort((a, b) => t(b.created_at) - t(a.created_at));
}

/** The person's saved events that are still coming up, in the order they were saved (ids are newest first). */
export function savedEvents(events, ids) {
  const byId = new Map(events.map((e) => [e.id, e]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

/** The shelves to show, in order, with empty ones left out. */
export function buildPicks(events, { now = new Date(), saved = [] } = {}) {
  return [
    { key: "saved", label: "Saved by you", events: savedEvents(events, saved) },
    { key: "weekend", label: "This weekend", events: thisWeekend(events, now) },
    { key: "filling", label: "Selling fast", events: sellingFast(events) },
    { key: "free", label: "Free to attend", events: freeEvents(events) },
    { key: "new", label: "Just added", events: justAdded(events, now) },
  ].filter((p) => p.events.length > 0);
}

/** Events to suggest under an event page. Same category first (when at least two share it, the shelf says so);
    otherwise simply what's coming up soonest. Never the event itself, never one that has finished. */
export function relatedEvents(current, events, { now = new Date(), limit = 3 } = {}) {
  const open = events
    .filter((e) => e.id !== current.id && t(e.end_date) >= now.getTime())
    .sort((a, b) => t(a.start_date) - t(b.start_date));
  const same = current.category ? open.filter((e) => e.category === current.category) : [];
  if (same.length >= 2) return { kind: "category", items: same.slice(0, limit) };
  const rest = open.filter((e) => !same.includes(e));
  return { kind: "upcoming", items: [...same, ...rest].slice(0, limit) };
}

/**
 * The cards for "Surprise me": upcoming events that still have room and that the person has not saved yet, in a
 * random order. `rng` can be replaced so the order is repeatable in tests.
 */
export function surpriseDeck(events, { now = Date.now(), saved = [], limit = 12, rng = Math.random } = {}) {
  const skip = new Set(saved.map(String));
  const pool = events.filter((e) => !e.sold_out && Date.parse(e.end_date) > now && !skip.has(String(e.id)));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, limit);
}
