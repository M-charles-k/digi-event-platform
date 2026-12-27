/* Pieces shared by the three organizer pages. */

import { digiMark } from "../ui/brand.js";
import { h, icon } from "../core/dom.js";
import { fmtMoney, fmtTime } from "../core/format.js";

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Where an event is in its life. The label always says it in words; colour is only a hint. */
export function statusOf(event, now = Date.now()) {
  if (event.cancelled) return { key: "cancelled", label: "Cancelled" };
  const start = new Date(event.start_date).getTime();
  const end = new Date(event.end_date).getTime();
  if (now >= end) return { key: "done", label: "Finished" };
  if (now >= start) return { key: "live", label: "Happening now" };
  if (event.sold_out) return { key: "full", label: "Sold out" };
  return { key: "soon", label: "On sale" };
}

export const statusPill = (event) => {
  const { key, label } = statusOf(event);
  return h("span", { class: `pill pill--${key}` }, label);
};

/** "42 of 120 sold · 78 left" with a bar. Events without a limit just count tickets. */
export function soldMeter(event) {
  const sold = event.tickets_booked ?? 0;
  const cap = event.max_attendees;
  const pct = cap ? Math.min(100, Math.round((sold / cap) * 100)) : 0;
  return h("div", { class: "sold" },
    cap ? h("div", { class: "sold__bar", role: "img", "aria-label": `${pct}% of tickets sold` }, h("span", { style: { "--p": `${pct}%` } })) : null,
    h("p", { class: "sold__text" },
      cap
        ? [h("strong", null, `${sold} of ${cap}`), ` sold · ${event.spots_left} left`]
        : [h("strong", null, plural(sold, "ticket")), " sold · no limit"]));
}

/** One number tile for a <dl class="kpis">. Returns { el, value } so the caller can roll the number. */
export function kpiTile({ iconName, label, note, lead = false }) {
  const value = h("span", { class: "kpi__value" }, "0");
  const noteEl = h("span", { class: "kpi__note" }, note || "");
  return {
    el: h("div", { class: `kpi${lead ? " kpi--lead" : ""}` }, h("dt", null, icon(iconName), label), h("dd", null, value, noteEl)),
    value,
    note: noteEl,
  };
}

export const money = fmtMoney;

/** Copy text and say so in a toast. Falls back quietly when the clipboard is blocked. */
export async function copyText(text, toast, done = "Copied.") {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast("Could not copy. Select the code and copy it by hand.", "error");
  }
}

/** A guest's booking code with a copy button. `note` is the small line underneath (leave it out in tight spaces). */
export function codeBlock(code, toast, note = "Show this code at the door.", bookingId = null) {
  return h("div", { class: "pass__code" },
    bookingId ? qrTile(bookingId, code) : null,
    h("p", { class: "mycode" },
      h("span", { class: "mycode__label" }, "Booking code"),
      h("span", { class: "code" }, code),
      h("button", { class: "icon-btn", type: "button", "aria-label": `Copy booking code ${code}`, onclick: () => copyText(code, toast, "Code copied.") }, icon("copy"))),
    note ? h("small", null, note) : null);
}

/** What a ticket turns into once the door staff have scanned it. */
export function inTile(booking, { isNew = false } = {}) {
  return h("div", { class: `in-tile${isNew ? " is-new" : ""}`, role: "status" },
    digiMark("in-tile__mark"),
    h("div", null,
      h("strong", null, "You’re in."),
      h("span", null, `Checked in at ${fmtTime(booking.checked_in_at)}. Enjoy the night.`),
      booking.code ? h("small", null, "Booking code ", h("span", { class: "code" }, booking.code)) : null));
}

/** The ticket's QR picture. Tapping it opens a big, bright version that is easy for a door scanner to read. */
function qrTile(bookingId, code) {
  const src = `/api/bookings/${encodeURIComponent(bookingId)}/qr.svg`;
  return h("button", {
    class: "qr", type: "button", "aria-label": `Show a larger QR code for booking ${code}`,
    onclick: () => {
      const dlg = h("dialog", { class: "dlg dlg--qr", "aria-labelledby": "qr-title" },
        h("h2", { id: "qr-title" }, "Show this at the door"),
        h("img", { class: "qr__big", src, alt: `QR code for booking ${code}`, width: 320, height: 320 }),
        h("p", { class: "code qr__code" }, code),
        h("p", { class: "qr__tip" }, "Turn your screen brightness up so it scans quickly."),
        h("div", { class: "dlg__actions" }, h("button", { class: "btn btn--primary btn--sm", type: "button", autofocus: true }, "Done")));
      // If the ticket is scanned while this is open, say so right here instead of leaving a QR code on screen.
      const onIn = (e) => {
        if (e.detail?.id !== bookingId) return;
        dlg.replaceChildren(h("h2", { id: "qr-title" }, "You’re in"), inTile(e.detail.booking, { isNew: true }),
          h("div", { class: "dlg__actions" }, h("button", { class: "btn btn--primary btn--sm", type: "button" }, "Done")));
      };
      document.addEventListener("end:checked-in", onIn);
      const close = () => { document.removeEventListener("end:checked-in", onIn); dlg.close(); dlg.remove(); };
      dlg.addEventListener("click", (e) => { if (e.target === dlg || e.target.closest(".btn")) close(); });
      dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
      document.body.append(dlg);
      dlg.showModal();
    },
  }, h("img", { src, alt: "", width: 148, height: 148, loading: "lazy" }), h("span", { class: "qr__hint" }, "Tap to enlarge"));
}
