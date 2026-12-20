/* The door screen for one event, for the host or for staff. Staff see names and ticket counts only. */
import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { requireUser } from "../core/session.js";
import { h, icon, $ } from "../core/dom.js";
import { fmtDay, fmtTime } from "../core/format.js";
import { statePanel } from "../ui/components.js";
import { statusOf, statusPill } from "../features/organizer-shared.js";
import { createDoor } from "../features/door.js";

const id = decodeURIComponent((location.pathname.match(/^\/door\/events\/([^/]+)\/?$/) || [])[1] || "");
const base = `/api/door/events/${encodeURIComponent(id)}`;
let guests = [];
let timer = 0;
let eventNow = null;

const door = createDoor({
  base,
  getGuests: () => guests,
  onUnknown: () => void refresh(),
});

initShell();

(async function init() {
  if (!(await requireUser())) return;
  try {
    const data = await api.get(base);
    guests = data.guests;
    eventNow = data.event;
    show(data.event, data.role);
    $("#door-slot").replaceChildren(door.el);
    door.update();
    const tick = () => { timer = setTimeout(async () => { await refresh(); tick(); }, statusOf(eventNow).key === "live" ? 8000 : 15000); }; // quicker while the doors are open
    tick();
    document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
    addEventListener("pagehide", () => clearTimeout(timer));
  } catch (err) {
    const denied = err.status === 403 || err.status === 404;
    $("#title").textContent = denied ? "You can’t work this door" : "We couldn’t load this event";
    $("#door-slot").replaceChildren(statePanel({
      iconName: "x",
      title: denied ? "You’re not on this event’s door team" : "Something went wrong",
      text: denied ? "Ask the host to send you an invite link, or check you’re signed in with the right account." : err.message,
      action: h("a", { class: "btn btn--primary btn--sm", href: "/door" }, "Back to door events"),
    }));
  }
})();

function show(event, role) {
  document.title = `${event.title}: door | digi`;
  $("#title").textContent = event.title;
  $("#meta").textContent = `${fmtDay(event.start_date)}, ${fmtTime(event.start_date)}${event.location ? ` · ${event.location}` : ""}`;
  $("#head-top").replaceChildren(statusPill(event), h("span", { class: "pill" }, role === "host" ? "You host this" : "Door staff"));
  if (role === "host") {
    $("#head-actions").replaceChildren(h("a", { class: "btn btn--ghost btn--sm", href: `/organize/events/${encodeURIComponent(id)}#door` }, icon("chart"), "Host view"));
  }
}

async function refresh() {
  if (door.busy || document.hidden) return;
  try {
    guests = (await api.get(`${base}/guests`)).guests;
    door.update();
  } catch { /* the next tick tries again */ }
}
