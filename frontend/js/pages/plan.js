/* Plan my week: saved events and booked tickets across a week, clashes called out, one click to the calendar.
   Everything shown is real: the saved list and bookings come from the server, nothing is invented. */
import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { requireUser } from "../core/session.js";
import { h, icon, $, clear } from "../core/dom.js";
import { fmtTime } from "../core/format.js";
import { digiLoader, statePanel } from "../ui/components.js";
import { initSaved, savedIds, saveButton } from "../features/saved.js";
import { toast } from "../core/ui.js";
import { downloadIcsMany } from "../features/calendar.js";
import { clashesWith, findClashes, nextAfter, placeInWeek, planItems, weekDays, weekOffset } from "../features/plan.js";

const root = $("#plan");
const L = "en-KE";
const fmt = (date, opts) => new Intl.DateTimeFormat(L, opts).format(date);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

let known = [];     // every event we have details for
let bookings = [];
let offset = 0;     // weeks away from this one
let items = [];

(async function init() {
  initShell();
  if (!(await requireUser())) return;
  root.replaceChildren(digiLoader("Laying out your week…", { block: true }));
  try {
    const [{ events }, { bookings: mine }] = await Promise.all([api.get("/api/events"), api.get("/api/bookings"), initSaved()]);
    known = events; bookings = mine;
    // Saved events that the public list doesn't carry (older or full ones) are fetched one by one.
    const have = new Set(events.map((e) => String(e.id)));
    const missing = savedIds().filter((id) => !have.has(String(id))).slice(0, 30);
    const extra = await Promise.all(missing.map((id) => api.get(`/api/events/${encodeURIComponent(id)}`).then((r) => r.event).catch(() => null)));
    known = [...events, ...extra.filter(Boolean)];
    recompute();
    render();
  } catch (err) {
    root.replaceChildren(statePanel({
      iconName: "x", title: "We couldn’t load your week", text: err.message,
      action: h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: () => location.reload() }, "Try again"),
    }));
  }
})();

function recompute() { items = planItems({ events: known, savedIds: savedIds(), bookings }); }

document.addEventListener("saved:change", (e) => {
  recompute();
  render();
  if (e.detail && !e.detail.saved) toast("Removed from your week.");
});

function render() {
  clear(root);
  if (!items.length) {
    root.append(statePanel({
      iconName: "calendar", title: "Nothing to plan yet",
      text: "Tap the heart on any event to save it, or book a ticket. Both show up here, by day.",
      action: h("a", { class: "btn btn--primary btn--sm", href: "/" }, "Find events"),
    }));
    return;
  }

  const days = weekDays(new Date(), offset);
  const placed = placeInWeek(items, days);
  const inWeek = placed.flat();
  const clashes = findClashes(inWeek);
  const first = days[0].date, last = days[6].date;
  const label = `${fmt(first, { day: "numeric", month: "short" })} to ${fmt(last, { day: "numeric", month: "short", year: "numeric" })}`;
  const todayStart = weekDays(new Date(), 0).find((d) => Date.now() >= d.start && Date.now() < d.end)?.start;

  const bar = h("div", { class: "plan__bar" },
    h("div", { class: "plan__nav" },
      h("button", { class: "btn btn--ghost btn--sm", type: "button", "aria-label": "Previous week", onclick: () => { offset -= 1; render(); } }, icon("chevron-left")),
      h("h2", { class: "plan__label", id: "plan-label" }, offset === 0 ? "This week" : label, offset === 0 ? h("small", null, label) : null),
      h("button", { class: "btn btn--ghost btn--sm", type: "button", "aria-label": "Next week", onclick: () => { offset += 1; render(); } }, icon("chevron-right")),
      offset !== 0 ? h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: () => { offset = 0; render(); } }, "This week") : null),
    h("button", {
      class: "btn btn--primary btn--sm", type: "button", disabled: inWeek.length === 0,
      onclick: () => { downloadIcsMany(inWeek.map((i) => i.event), `my-week-${fmt(first, { day: "numeric", month: "short" }).replace(/\s+/g, "-").toLowerCase()}`); toast("Calendar file downloaded."); },
    }, icon("download"), "Add this week to my calendar"));

  const booked = inWeek.filter((i) => i.booked).length;
  const summary = h("p", { class: "plan__summary" },
    inWeek.length
      ? `${plural(inWeek.length, "plan")} this week: ${booked} booked, ${inWeek.length - booked} saved only.`
      : "Nothing planned for this week.");

  const clash = clashes.length
    ? h("div", { class: "plan__clash", role: "status" }, icon("info"), h("div", null,
        h("strong", null, clashes.length === 1 ? "Two plans overlap." : `${clashes.length} pairs of plans overlap.`),
        h("ul", null, ...clashes.map(([a, b]) => h("li", null, `${a.event.title} and ${b.event.title}`)))))
    : null;

  const later = !inWeek.length ? nextAfter(items, days[6].end) : null;
  const jump = later
    ? h("div", { class: "plan__jump" },
        h("p", null, `Your next plan is ${later.event.title}, on ${fmt(new Date(later.event.start_date), { weekday: "long", day: "numeric", month: "long" })}.`),
        h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: () => { offset = weekOffset(new Date(later.event.start_date)); render(); } }, "Go to that week"))
    : null;

  const grid = h("div", { class: "plan__days" }, ...days.map((d, i) => day(d, placed[i], clashes, d.start === todayStart)));
  root.append(...[bar, summary, clash, jump, grid].filter(Boolean));
}

function day(d, list, clashes, today) {
  return h("section", { class: `plan-day${today ? " is-today" : ""}${list.length ? "" : " is-empty"}`, "aria-label": fmt(d.date, { weekday: "long", day: "numeric", month: "long" }), "aria-current": today ? "date" : null },
    h("h3", { class: "plan-day__head" },
      h("span", { class: "plan-day__name" }, fmt(d.date, { weekday: "short" })),
      h("span", { class: "plan-day__num" }, fmt(d.date, { day: "numeric" })),
      today ? h("span", { class: "plan-day__today" }, "Today") : null),
    list.length
      ? h("ul", { class: "plan-day__list" }, ...list.map((i) => item(i, clashes)))
      : h("p", { class: "plan-day__none" }, "Nothing planned"));
}

function item(i, clashes) {
  const { event } = i;
  const over = clashesWith(clashes, i);
  return h("li", { class: `plan-item${over.length ? " has-clash" : ""}`, "data-id": event.id },
    h("p", { class: "plan-item__time" }, icon("clock"), `${fmtTime(event.start_date)} to ${fmtTime(event.end_date)}`),
    h("h4", { class: "plan-item__title" }, h("a", { href: `/events/${encodeURIComponent(event.id)}` }, event.title)),
    event.location ? h("p", { class: "plan-item__place" }, icon("map-pin"), event.location) : null,
    h("p", { class: "plan-item__tags" },
      i.booked ? h("span", { class: "plan-tag plan-tag--booked" }, icon("ticket"), "Booked") : null,
      i.saved ? h("span", { class: "plan-tag" }, icon("heart"), "Saved") : null),
    over.length ? h("p", { class: "plan-item__clash" }, icon("info"), `Overlaps with ${over.map((o) => o.event.title).join(" and ")}`) : null,
    h("div", { class: "plan-item__actions" },
      i.booked ? h("a", { class: "btn btn--ghost btn--sm", href: "/bookings" }, "My ticket") : null,
      i.saved ? withLabel(saveButton(event, { className: "btn btn--ghost btn--sm save-inline" }), "Saved") : null));
}

/** The heart button on its own is only a picture; say what it is. Pressing it removes the event from the plan. */
function withLabel(button, text) { button?.append(text); return button; }
