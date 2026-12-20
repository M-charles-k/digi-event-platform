/* "Add to calendar": builds a standard .ics file in the browser and downloads it. Nothing is sent anywhere. */

const stamp = (iso) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const esc = (text) => String(text ?? "").replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([,;])/g, "\\$1");

const vevent = (event, origin) => [
  "BEGIN:VEVENT",
  `UID:${event.id}@eventnextdoor`,
  `DTSTAMP:${stamp(new Date().toISOString())}`,
  `DTSTART:${stamp(event.start_date)}`,
  `DTEND:${stamp(event.end_date)}`,
  `SUMMARY:${esc(event.title)}`,
  event.location ? `LOCATION:${esc(event.location)}` : null,
  `DESCRIPTION:${esc(`${event.description ? event.description.slice(0, 400) + "\n\n" : ""}${origin}/events/${event.id}`)}`,
  "END:VEVENT",
];

/** One calendar file holding any number of events. */
export function icsForMany(events, origin = location.origin) {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//digi//EN", "CALSCALE:GREGORIAN", ...events.flatMap((e) => vevent(e, origin)), "END:VCALENDAR"]
    .filter(Boolean).join("\r\n");
}

export const icsFor = (event, origin = location.origin) => icsForMany([event], origin);

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function downloadIcs(event) { saveIcs(icsFor(event), slug(event.title) || "event"); }

/** Download several events as one file, e.g. everything planned for the week. */
export function downloadIcsMany(events, name = "my-week") { saveIcs(icsForMany(events), name); }

function saveIcs(text, name) {
  const blob = new Blob([text], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}.ics`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
