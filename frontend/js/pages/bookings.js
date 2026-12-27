import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { requireUser } from "../core/session.js";
import { h, icon, $, clear } from "../core/dom.js";
import { fmtDay, fmtTime, fmtPrice } from "../core/format.js";
import { statePanel } from "../ui/components.js";
import { confirmDialog, setBusy, toast } from "../core/ui.js";
import { codeBlock, inTile } from "../features/organizer-shared.js";
import { watchTickets } from "../features/liveticket.js";
import { confetti } from "../motion/confetti.js";
import { holdLine, startPayment } from "../features/payments.js";

const list = $("#list");
const alertBox = $("#alert");
const LABEL = { confirmed: "confirmed", pending: "awaiting payment", cancelled: "cancelled" };
const REFUND = {
  due: "The host still has to send your money back. You’ll get a notification when they mark it as sent.",
  refunded: "The host marked your refund as sent. It can take a little while to reach your account.",
};
let stops = []; // the seat-hold countdowns on screen

// On the night, a guest's ticket checks on itself and opens the moment the door staff scan it.
const live = watchTickets({
  fetchAll: async () => (await api.get("/api/bookings")).bookings,
  onChange(all, arrived) {
    for (const booking of arrived) {
      const old = list.querySelector(`[data-booking-id="${CSS.escape(booking.id)}"]`);
      if (!old) continue;
      const fresh = row(booking, { isNew: true });
      old.replaceWith(fresh);
      document.dispatchEvent(new CustomEvent("end:checked-in", { detail: { id: booking.id, booking } }));
      toast("You’re checked in. Enjoy!");
      const tile = fresh.querySelector(".in-tile");
      if (tile) requestAnimationFrame(() => { const r = tile.getBoundingClientRect(); confetti({ x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 2) / innerHeight }, 70); });
    }
  },
});

(async function init() {
  initShell();
  if (!(await requireUser())) return;
  await load();
})();

async function load() {
  try {
    const { bookings } = await api.get("/api/bookings");
    alertBox.className = ""; alertBox.textContent = "";
    render(bookings);
    live.set(bookings);
  } catch (err) {
    clear(list).append(statePanel({
      iconName: "x", title: "We couldn't load your bookings", text: err.message,
      action: h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: load }, "Try again"),
    }));
  }
}

function render(bookings) {
  for (const stop of stops) stop();
  stops = [];
  clear(list);
  if (!bookings.length) {
    list.append(statePanel({
      iconName: "ticket", title: "No bookings yet.", text: "Your next story is still out there waiting.",
      action: h("a", { class: "btn btn--primary btn--sm", href: "/" }, "Explore events"),
    }));
    return;
  }
  for (const booking of bookings) list.append(row(booking));
}

function row(booking, { isNew = false } = {}) {
  const { event } = booking;
  const cancelled = booking.booking_status === "cancelled";
  const held = booking.booking_status === "pending";
  const over = new Date(event.end_date) < new Date();
  const tickets = booking.number_of_attendees;
  const payMessage = h("div", { role: "alert" });
  let hold = null;
  if (held && booking.hold_expires_at) {
    hold = holdLine(booking.hold_expires_at, () => { toast("The 15 minutes ran out, so those seats were released."); void load(); });
    stops.push(hold.stop);
  }
  return h("article", { class: "row-card booking-row", "data-booking-id": booking.id },
    h("div", { class: "booking-row__date" }, icon("calendar"), `${fmtDay(event.start_date)} · ${fmtTime(event.start_date)}`),
    h("div", { class: "booking-row__main" },
      h("h2", null, h("a", { href: `/events/${event.id}` }, event.title)),
      h("p", null, event.location || "Location to be announced"),
      h("span", { class: `pill pill--${booking.booking_status}` }, cancelled && event.cancelled ? "cancelled by the host" : LABEL[booking.booking_status] ?? booking.booking_status),
      cancelled && event.cancelled && event.cancel_reason ? h("p", { class: "booking-row__why" }, `The host says: ${event.cancel_reason}`) : null,
      booking.refund ? h("p", { class: `booking-row__refund booking-row__refund--${booking.refund}` }, icon("cash"), REFUND[booking.refund]) : null,
      hold?.el,
      payMessage,
      booking.checked_in_at && !cancelled && !held ? inTile(booking, { isNew })
        : !cancelled && !held && !over && booking.code ? codeBlock(booking.code, toast, "", booking.id) : null),
    h("div", { class: "booking-row__price" },
      h("strong", null, fmtPrice(booking.total_price)),
      h("small", null, `${tickets} ticket${tickets === 1 ? "" : "s"}`)),
    h("div", { class: "booking-row__actions" },
      held ? h("button", { class: "btn btn--primary btn--sm", type: "button", onclick: (e) => void pay(booking, e.currentTarget, payMessage) }, icon("cash"), "Pay now") : null,
      !cancelled && !over && !booking.checked_in_at
        ? h("button", { class: "btn btn--danger btn--sm", type: "button", onclick: () => cancel(booking) }, held ? "Release seats" : "Cancel")
        : null));
}

async function pay(booking, button, message) {
  message.className = ""; message.textContent = "";
  setBusy(button, true, "Opening…");
  try {
    await startPayment(booking.id);
  } catch (err) {
    setBusy(button, false);
    message.className = "alert alert--error";
    message.textContent = err.message;
    if (err.code === "hold_expired" || err.code === "already_paid") setTimeout(() => void load(), 1500);
  }
}

async function cancel(booking) {
  const held = booking.booking_status === "pending";
  const n = booking.number_of_attendees;
  const paidFor = !held && Number(booking.total_price) > 0;
  const ok = await confirmDialog({
    title: held ? "Release these seats?" : "Cancel this booking?",
    body: held
      ? `Your ${n} seat${n === 1 ? "" : "s"} for ${booking.event.title} will be released so other people can book them.`
      : `Your ${n} ticket${n === 1 ? "" : "s"} for ${booking.event.title} will be released.${paidFor ? " If you paid for this booking, the host is told to refund you." : ""}`,
    confirmLabel: held ? "Release seats" : "Cancel booking",
    danger: true,
  });
  if (!ok) return;
  try {
    await api.post(`/api/bookings/${encodeURIComponent(booking.id)}/cancel`);
    toast(held ? "Seats released." : "Booking cancelled.");
    await load();
  } catch (err) {
    alertBox.className = "alert alert--error";
    alertBox.textContent = err.message;
  }
}
