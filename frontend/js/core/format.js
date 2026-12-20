const LOCALE = "en-KE";

export function fmtDay(iso) {
  return new Intl.DateTimeFormat(LOCALE, { weekday: "short", day: "numeric", month: "short" }).format(new Date(iso));
}
export function fmtDate(iso, extra) {
  return new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short", year: "numeric", ...extra }).format(new Date(iso));
}
export function fmtLongDate(iso) {
  return new Intl.DateTimeFormat(LOCALE, { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));
}
/** The 24-hour clock writes midnight as "0:00"; show it as "00:00" so it lines up with "18:00". */
const midnight = (text) => text.replace(/\b0:(\d\d)\b/, "00:$1");
export function fmtTime(iso) {
  return midnight(new Intl.DateTimeFormat(LOCALE, { hour: "numeric", minute: "2-digit" }).format(new Date(iso)));
}
export function fmtPrice(value) {
  return Number(value) <= 0 ? "Free entry" : `KSh ${Number(value).toLocaleString(LOCALE)}`;
}

/** "in 9 days", "in 3 h 20 min", "Happening now". */
export function countdown(startIso, endIso, now = Date.now()) {
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  if (now >= start && now < end) return "Happening now";
  if (now >= end) return "Finished";
  const mins = Math.max(1, Math.round((start - now) / 60000));
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  if (days >= 2) return `Starts in ${days} days`;
  if (days === 1) return `Starts in 1 day ${hours} h`;
  if (hours >= 1) return `Starts in ${hours} h ${mins % 60} min`;
  return `Starts in ${mins} min`;
}

/** Date + time → value for <input type="datetime-local"> in the viewer's time zone. */
export function toLocalInput(iso) {
  const d = new Date(iso);
  const shifted = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return shifted.toISOString().slice(0, 16);
}

export function spotsText(event) {
  if (event.spots_left == null) return "";
  if (event.sold_out) return "Sold out";
  if (event.spots_left <= 15 || event.spots_left <= (event.max_attendees || 0) * 0.15) {
    return `Only ${event.spots_left} spot${event.spots_left === 1 ? "" : "s"} left`;
  }
  return `${event.spots_left} spots left`;
}

/** Money for dashboards: "KSh 0", "KSh 12,400" (unlike fmtPrice, zero is a number here, not "Free entry"). */
export function fmtMoney(value) {
  return `KSh ${Number(value || 0).toLocaleString(LOCALE)}`;
}
/** "Mon 1" style label for the sales chart. `day` is a calendar date like 2026-12-01 (Nairobi). */
export function fmtChartDay(day) {
  return new Intl.DateTimeFormat(LOCALE, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
}
