/** Numbers for the organizer dashboard. Days are Nairobi days, matching organizer_sales_by_day() in the SQL. */
export const SALES_TZ = 'Africa/Nairobi';
export const SALES_DAYS = 14;

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: SALES_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
/** "2026-12-04" for the Nairobi calendar day that `date` falls on. */
export const dayKey = (date) => dayFormat.format(date);

/** The last `count` Nairobi days as "YYYY-MM-DD", oldest first, ending today. */
export function lastDays(count = SALES_DAYS, now = new Date()) {
  const days = [];
  for (let i = count - 1; i >= 0; i -= 1) days.push(dayKey(new Date(now.getTime() - i * 86_400_000)));
  return days;
}

const NO_STATS = { tickets_sold: 0, bookings_count: 0, revenue: 0, checked_in: 0 };

/**
 * events: public event views (spots_left unknown); stats: Map(event id -> numbers from the database);
 * daily: sparse [{ day, tickets, revenue }]. Returns what GET /api/organizer/summary sends.
 */
export function buildSummary({ events, stats, daily, now = new Date() }) {
  const t = now.getTime();
  const hosted = events.map((e) => {
    const s = stats.get(e.id) ?? NO_STATS;
    const spotsLeft = e.max_attendees == null ? null : Math.max(0, e.max_attendees - s.tickets_sold);
    return {
      ...e,
      spots_left: spotsLeft,
      sold_out: spotsLeft === 0,
      tickets_booked: s.tickets_sold,
      bookings_count: s.bookings_count,
      revenue: s.revenue,
      checked_in: s.checked_in,
    };
  });
  const sum = (key) => hosted.reduce((n, e) => n + e[key], 0);
  const byDay = new Map(daily.map((r) => [String(r.day).slice(0, 10), r]));
  return {
    totals: {
      events: hosted.length,
      upcoming: hosted.filter((e) => !e.cancelled && new Date(e.end_date).getTime() >= t).length,
      tickets_sold: sum('tickets_booked'),
      revenue: sum('revenue'),
      checked_in: sum('checked_in'),
    },
    sales_by_day: lastDays(SALES_DAYS, now).map((day) => ({ day, tickets: Number(byDay.get(day)?.tickets ?? 0), revenue: Number(byDay.get(day)?.revenue ?? 0) })),
    events: hosted,
  };
}
