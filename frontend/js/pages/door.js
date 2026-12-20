/* The events where I check guests in: ones I host, and ones a host invited me to. */
import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { requireUser } from "../core/session.js";
import { h, icon, $ } from "../core/dom.js";
import { fmtDay, fmtTime } from "../core/format.js";
import { statePanel } from "../ui/components.js";
import { statusPill } from "../features/organizer-shared.js";

initShell();

(async function init() {
  if (!(await requireUser())) return;
  const box = $("#door-events");
  try {
    const { events } = await api.get("/api/door/events");
    if (!events.length) {
      box.replaceChildren(statePanel({
        iconName: "door", title: "You’re not on a door team yet",
        text: "When a host invites you, open the link they send. Their events show up here.",
        action: h("a", { class: "btn btn--ghost btn--sm", href: "/organize" }, "Go to your own events"),
      }));
      return;
    }
    box.replaceChildren(h("ul", { class: "doorlist" }, events.map((e) => h("li", { class: "doorcard" },
      h("div", null,
        h("div", { class: "hostcard__top" }, statusPill(e), h("span", { class: "pill" }, e.role === "host" ? "You host this" : "Door staff")),
        h("h2", null, e.title),
        h("p", { class: "hostcard__meta" }, `${fmtDay(e.start_date)} · ${fmtTime(e.start_date)}${e.location ? ` · ${e.location}` : ""}`)),
      h("a", { class: "btn btn--primary", href: `/door/events/${encodeURIComponent(e.id)}`, "aria-label": `Open the door screen for ${e.title}` }, icon("door"), "Open door")))));
  } catch (err) {
    box.replaceChildren(statePanel({ iconName: "x", title: "We couldn’t load your door events", text: err.message, action: h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: () => location.reload() }, "Try again") }));
  }
})();
