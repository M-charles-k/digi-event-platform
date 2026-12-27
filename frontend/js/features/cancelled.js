/* What a guest sees when an event has been cancelled or moved: the host's reason, what happens to money already paid, and the
   public list of changes. The server decides all of it; this only shows it. */

import { h, icon } from "../core/dom.js";
import { fmtDay, fmtPrice, fmtTime } from "../core/format.js";

const FIELDS = { start_date: "Starts", end_date: "Ends", location: "Place" };
const when = (iso) => `${fmtDay(iso)}, ${fmtTime(iso)}`;
const show = (field, value) => (field === "location" ? value || "not set" : when(value));

/** The banner at the top of a cancelled event. `booking` is the person's own cancelled booking, when they had one. */
export function cancelledNotice(event, booking = null) {
  const paid = booking && Number(booking.total_price) > 0 && booking.refund;
  return h("section", { class: "cancelled", role: "status", "aria-labelledby": "cancelled-h" },
    h("span", { class: "cancelled__icon" }, icon("x")),
    h("div", null,
      h("h2", { id: "cancelled-h" }, "This event was cancelled."),
      event.cancel_reason ? h("p", { class: "cancelled__reason" }, h("strong", null, "The host says: "), event.cancel_reason) : null,
      booking ? h("p", null, "Your ticket was cancelled, and you were told in Notifications.") : null,
      paid ? h("p", null, booking.refund === "due"
        ? `The host still has to send your ${fmtPrice(booking.total_price)} back. digi doesn’t move the money itself, so you’ll get a notification when the host marks it as sent.`
        : `The host marked your ${fmtPrice(booking.total_price)} refund as sent. It can take a little while to reach your account.`) : null));
}

/** What the host moved, newest first, for everyone who opens the page. Null when nothing has moved. */
export function changeLog(event) {
  const rows = (event.changes ?? []).filter((c) => c.kind === "updated" && Object.keys(c.changes ?? {}).length);
  if (!rows.length) return null;
  return h("section", { class: "changes", "aria-labelledby": "changes-h", "data-reveal": true },
    h("h2", { id: "changes-h" }, "What has changed"),
    h("ul", { class: "changes__list" }, rows.map((c) => h("li", null,
      h("small", null, `${fmtDay(c.changed_at)}, ${fmtTime(c.changed_at)}`),
      h("ul", null, Object.entries(c.changes).filter(([field]) => FIELDS[field]).map(([field, v]) =>
        h("li", null, h("strong", null, `${FIELDS[field]}: `), show(field, v.to), h("span", { class: "changes__was" }, ` (was ${show(field, v.from)})`))))))));
}
