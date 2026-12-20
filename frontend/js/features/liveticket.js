/* The ticket that opens. On the night of an event, a guest's ticket checks on itself every few seconds. The moment
   the door staff scan it, the ticket on the guest's phone changes to "You're in" and the two doors swing open.
   Nothing here decides whether someone is checked in: it only asks the server (GET /api/bookings) and shows
   what the server says. A screenshot of a QR code can't do this, which is part of the point. */

const BEFORE_MS = 2 * 3_600_000;   // start watching two hours before the doors open
const POLL_MS = 6_000;
const SLOW_POLL_MS = 20_000;       // after a failed check, back off

/** Is this booking one we should keep asking about? Confirmed, not yet in, and the event is on or about to be. */
export function isWatched(booking, now = Date.now()) {
  if (!booking || booking.booking_status !== "confirmed" || booking.checked_in_at) return false;
  const start = Date.parse(booking.event?.start_date), end = Date.parse(booking.event?.end_date);
  if (Number.isNaN(start) || Number.isNaN(end)) return false;
  return now >= start - BEFORE_MS && now <= end;
}

/** Bookings that were not checked in before and are now. */
export function newlyCheckedIn(before, after) {
  const was = new Map(before.map((b) => [b.id, Boolean(b.checked_in_at)]));
  return after.filter((b) => b.checked_in_at && was.get(b.id) === false);
}

/**
 * Keeps asking while there is something to watch and the tab is in view.
 *   fetchAll()    resolves to the current bookings
 *   onChange(all, arrived)   called after every successful check with the full list and the newly checked-in ones
 */
export function watchTickets({ fetchAll, onChange, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout }) {
  let bookings = [], timer = 0, stopped = false, failing = false;
  const wanted = () => bookings.some((b) => isWatched(b, now()));
  const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";

  function schedule() {
    clearTimer(timer); timer = 0;
    if (stopped || !wanted() || !visible()) return;
    timer = setTimer(check, failing ? SLOW_POLL_MS : POLL_MS);
  }
  async function check() {
    timer = 0;
    if (stopped) return;
    try {
      const next = await fetchAll();
      failing = false;
      const arrived = newlyCheckedIn(bookings, next);
      bookings = next;
      onChange(bookings, arrived);
    } catch { failing = true; }
    schedule();
  }
  const onVisible = () => { if (visible() && wanted() && !timer) void check(); else schedule(); };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);

  return {
    /** Call after every normal load of the list. */
    set(list) { bookings = list; schedule(); },
    stop() { stopped = true; clearTimer(timer); if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible); },
  };
}
