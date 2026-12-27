import { initShell } from "../core/shell.js";
import { api, ApiError } from "../core/api.js";
import { h, icon, $, clear } from "../core/dom.js";
import { fmtLongDate, fmtTime, fmtPrice, spotsText, countdown } from "../core/format.js";
import { eventImage } from "../ui/art.js";
import { eventCard, statePanel } from "../ui/components.js";
import { reveal, setBusy, toast } from "../core/ui.js";
import { downloadIcs } from "../features/calendar.js";
import { confetti } from "../motion/confetti.js";
import { rollNumber } from "../motion/numroll.js";
import { codeBlock } from "../features/organizer-shared.js";
import { holdLine, reloadWhenRestored, startPayment } from "../features/payments.js";
import { scramble } from "../motion/scramble.js";
import { initSaved, saveButton } from "../features/saved.js";
import { followButton, initFollows } from "../features/follow.js";
import { mountHostsStrip } from "../features/hostsstrip.js";
import { shareControl } from "../features/share.js";
import { avatar } from "../features/hostprofile.js";
import { relatedEvents } from "../features/collections.js";
import { motionOK } from "../motion/env.js";
import { splitWords } from "../motion/split.js";
import { pageAtmosphere } from "../fx/atmosphere.js";
import { cancelledNotice, changeLog } from "../features/cancelled.js";

const MAX_TICKETS = 10; // mirrors the server's per-booking limit
const eventId = location.pathname.split("/")[2];
const root = $("#event-root");
let event = null;
let user = null;
let existingBooking = null; // a confirmed booking
let heldBooking = null;     // seats held while the person pays
let cancelledBooking = null; // my own booking, cancelled because the host cancelled the event (it may be owed a refund)
let stopHold = () => {};
let quantity = 1;

reloadWhenRestored();

(async function init() {
  user = await initShell();
  try {
    [{ event }] = await Promise.all([api.get(`/api/events/${encodeURIComponent(eventId)}`), initSaved(), initFollows()]);
  } catch (err) {
    clear(root).append(statePanel({
      iconName: "x", title: err.status === 404 ? "We couldn't find that event" : "This event didn't load",
      text: err.message,
      action: h("a", { class: "btn btn--primary btn--sm", href: "/" }, "Back to discover"),
    }));
    return;
  }
  if (user) await findExistingBooking();
  render();
  void showRelated();
  void mountHostsStrip();
})();

async function findExistingBooking() {
  try {
    const { bookings } = await api.get("/api/bookings");
    const mine = bookings.filter((b) => b.event.id === event.id);
    existingBooking = mine.find((b) => b.booking_status === "confirmed") || null;
    heldBooking = mine.find((b) => b.booking_status === "pending") || null;
    cancelledBooking = event.cancelled ? mine.find((b) => b.booking_status === "cancelled" && b.refund) || mine.find((b) => b.booking_status === "cancelled") || null : null;
  } catch { existingBooking = null; heldBooking = null; cancelledBooking = null; }
}

const finished = () => new Date(event.end_date) < new Date();
const maxQty = () => Math.max(1, Math.min(MAX_TICKETS, event.spots_left ?? MAX_TICKETS));

function render() {
  document.title = `${event.cancelled ? "Cancelled: " : ""}${event.title} | digi`;
  const panel = bookingPanel();
  const title = h("h1", { class: "detail__title" }, event.title);
  if (motionOK()) splitWords(title); // the one entrance on this page: the title's words rise in (still when motion is off)
  clear(root).append(
    h("div", { class: "detail" },
      h("div", { class: "detail__main" },
        coverBlock(),
        title,
        event.cancelled ? cancelledNotice(event, cancelledBooking) : null,
        actionRow(),
        changeLog(event),
        keyInfo(),
        h("section", { class: "prose", "aria-labelledby": "about-h", "data-reveal": true },
          h("h2", { id: "about-h" }, "About this event"),
          h("p", null, event.description || "More information about this event will be available soon.")),
        availability(),
        hostCard(),
        event.cancelled ? null : goodToKnow()),
      panel),
    h("div", { id: "related-root" }));
  reveal(root); // the sections below the title ease in as they come into view
  pageAtmosphere()?.setEvent(eventImage(event), root.querySelector(".detail__cover")); // the artwork blooms behind the page
  wireBookBar(panel);
}

function coverBlock() {
  const out = event.sold_out;
  const low = !event.cancelled && !out && event.spots_left != null && spotsText(event).startsWith("Only");
  return h("div", { class: `detail__cover${out || event.cancelled ? " is-sold-out" : ""}${event.cancelled ? " is-cancelled" : ""}` },
    h("img", { src: eventImage(event), alt: `${event.title}: event artwork`, width: 640, height: 400 }),
    h("span", { class: "badge" }, event.category || "Experience"),
    event.cancelled ? h("span", { class: "status status--out" }, "Cancelled")
      : out || low ? h("span", { class: `status${out ? " status--out" : ""}` }, out ? "Sold out" : spotsText(event)) : null);
}

/** Save, share, add to calendar, and how long until it starts. */
function actionRow() {
  const left = h("p", { class: `when when--${finished() || event.cancelled ? "done" : "soon"}`, "aria-live": "off" });
  const tick = () => {
    if (event.cancelled) { left.textContent = "Cancelled"; left.className = "when when--done"; return; }
    const text = countdown(event.start_date, event.end_date);
    left.textContent = text;
    left.className = `when ${text === "Happening now" ? "when--live" : text === "Finished" ? "when--done" : "when--soon"}`;
  };
  tick();
  setInterval(tick, 60_000);
  const heart = saveButton(event, { className: "btn btn--ghost btn--sm save-inline" });
  heart?.append("Save");
  return h("div", { class: "detail__actions" },
    left,
    h("div", { class: "detail__buttons" },
      heart,
      shareControl(event),
      event.cancelled ? null : h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: () => downloadIcs(event) }, icon("calendar"), "Add to calendar")));
}

function keyInfo() {
  const start = event.start_date, end = event.end_date;
  const sameDay = new Date(start).toDateString() === new Date(end).toDateString();
  const when = `${fmtTime(start)} – ${sameDay ? "" : fmtLongDate(end) + ", "}${fmtTime(end)}`;
  const item = (iconName, label, ...value) => h("div", { class: "keyinfo__item", "data-reveal": true },
    h("dt", null, icon(iconName), label), h("dd", null, ...value));
  const where = event.location
    ? [event.location, h("a", { class: "keyinfo__link", href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.location)}`, target: "_blank", rel: "noopener noreferrer" },
        "Open in Maps", icon("external"), h("span", { class: "sr-only" }, " (opens in a new tab)"))]
    : ["Location to be announced"];
  const entry = Number(event.price) > 0 ? `${fmtPrice(event.price)} per ticket` : "Free entry";
  return h("dl", { class: "keyinfo" },
    item("calendar", "Date", fmtLongDate(start)),
    item("clock", "Time", when),
    item("map-pin", "Venue", ...where),
    item("ticket", "Entry", entry));
}

/** How full it is, when the host set a limit. */
function availability() {
  if (event.max_attendees == null || event.spots_left == null) return null;
  const taken = Math.max(0, event.max_attendees - event.spots_left);
  const ratio = Math.min(1, taken / event.max_attendees);
  const label = event.sold_out ? "Sold out" : `${event.spots_left} of ${event.max_attendees} spots left`;
  const fill = h("span", { class: "fillbar__fill" });
  const meter = h("div", { class: "fillbar", role: "img", "aria-label": `${taken} of ${event.max_attendees} spots taken` }, fill);
  requestAnimationFrame(() => requestAnimationFrame(() => fill.style.setProperty("--fill", String(ratio)))); // lets the bar grow in
  return h("section", { class: "avail", "aria-labelledby": "avail-h", "data-reveal": true },
    h("h2", { id: "avail-h" }, "Availability"),
    h("p", { class: "avail__text" }, label),
    meter);
}

/** Who is hosting, when they have a profile. The card is one link to their page, with a Follow button beside it (not inside the link). */
function hostCard() {
  const host = event.host;
  if (!host) return null;
  const mine = Boolean(user) && user.id === host.id;
  const follow = mine ? null : followButton({ id: host.id, display_name: host.name });
  const card = h("a", { class: "hostedby", href: `/hosts/${encodeURIComponent(host.id)}` },
    avatar(host.name, host.logo_url),
    h("span", { class: "hostedby__text" },
      h("span", { class: "hostedby__label" }, "Hosted by"),
      h("span", { class: "hostedby__name" }, host.name)),
    h("span", { class: "hostedby__go" }, "View host", icon("arrow-right")));
  return h("div", { class: "hostedby-row", "data-reveal": true }, card, follow);
}

/** Only rules the site really enforces (see the booking API), worded for the person reading them. */
function goodToKnow() {
  const free = Number(event.price) <= 0;
  const lines = [
    ["ticket", `One booking per account, up to ${MAX_TICKETS} tickets.`],
    paying()
      ? ["clock", "Your seats are held for 15 minutes while you pay with M-Pesa or card."]
      : !free ? ["cash", "Payment is not collected through this site."] : null,
    ["scan", "Your ticket, a QR code and a booking code, appears in My bookings once the booking is confirmed. Show it at the door."],
    ["undo", paying()
      ? "You can cancel from My bookings until you check in. If you paid, the host is told to refund you."
      : "You can cancel from My bookings until you check in, and your seats go back on sale."],
  ].filter(Boolean);
  return h("section", { class: "know", "aria-labelledby": "know-h", "data-reveal": true },
    h("h2", { id: "know-h" }, "Good to know"),
    h("ul", { class: "know__list" }, lines.map(([name, text]) => h("li", null, icon(name), h("span", null, text)))));
}

/** More to look at: same category first, otherwise what's coming up soonest. Left out when there is nothing to show. */
async function showRelated() {
  let events;
  try { ({ events } = await api.get("/api/events")); } catch { return; }
  const { kind, items } = relatedEvents(event, events);
  const slot = $("#related-root");
  if (!slot || !items.length) return;
  const grid = h("div", { class: "grid-events" }, items.map((e) => eventCard(e)));
  slot.append(h("section", { class: "related", "aria-labelledby": "related-h" },
    h("h2", { id: "related-h" }, kind === "category" ? `More in ${event.category}` : "More events coming up"),
    grid));
  reveal(slot);
}

/* ---------- Phones and tablets: the booking panel sits below the details, so a bar keeps "Book" in reach ---------- */
function barLabel() {
  if (event.cancelled || finished() || event.sold_out || existingBooking) return null;
  if (heldBooking) return { text: "Finish paying", detail: "Seats held" };
  return { text: paying() ? "Book and pay" : "Book this event", detail: fmtPrice(event.price) };
}

let bar = null;
let panelOnScreen = false;
function wireBookBar(panel) {
  bar = h("div", { class: "book-bar", hidden: true },
    h("p", { class: "book-bar__info" }, h("strong", null), h("span", null)),
    h("button", { class: "btn btn--primary", type: "button" }, icon("ticket"), h("span", null)));
  bar.querySelector("button").addEventListener("click", () => {
    panel.scrollIntoView({ behavior: motionOK() ? "smooth" : "auto", block: "center" });
    const heading = panel.querySelector("#booking-h"); // not interactive, but focusing it tells screen readers where they landed
    heading?.setAttribute("tabindex", "-1");
    heading?.focus({ preventScroll: true });
  });
  document.body.append(bar);
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([entry]) => { panelOnScreen = entry.isIntersecting; syncBar(); }).observe(panel);
  }
  syncBar();
}

function syncBar() {
  if (!bar) return;
  const state = barLabel();
  const show = Boolean(state) && !panelOnScreen;
  bar.hidden = !show;
  document.querySelector("main")?.classList.toggle("has-bar", Boolean(state));
  if (state) {
    bar.querySelector("strong").textContent = state.detail;
    bar.querySelector(".book-bar__info span").textContent = spotsText(event) || event.title;
    bar.querySelector("button span").textContent = state.text;
  }
}

function bookingPanel() {
  const panel = h("aside", { class: "booking ticket", "aria-labelledby": "booking-h" });
  fillPanel(panel);
  return panel;
}

const paying = () => Boolean(event.requires_payment);

/** Seats are held while the person pays: a countdown, "Pay now", or let the seats go. */
function holdPanel(panel, booking, notice = "") {
  const n = booking.number_of_attendees;
  const message = h("div", { "aria-live": "polite" });
  if (notice) message.append(h("p", { class: "alert alert--error", role: "alert" }, notice));
  const payNow = h("button", { class: "btn btn--primary btn--block", type: "button" }, icon("cash"), `Pay ${fmtPrice(booking.total_price)}`);
  const release = h("button", { class: "btn btn--ghost btn--block", type: "button" }, "Release these seats");
  const hold = holdLine(booking.hold_expires_at, () => void expired());
  stopHold = hold.stop;
  async function expired() {
    heldBooking = null;
    try { event = (await api.get(`/api/events/${encodeURIComponent(event.id)}`)).event; } catch { /* keep what we have */ }
    toast("The 15 minutes ran out, so the seats were released.");
    fillPanel(panel);
  }
  payNow.addEventListener("click", async () => {
    clear(message);
    setBusy(payNow, true, "Opening payment…");
    try {
      await startPayment(booking.id);
    } catch (err) {
      setBusy(payNow, false);
      message.append(h("p", { class: "alert alert--error", role: "alert" }, err.message));
      if (err.code === "hold_expired" || err.code === "already_paid") location.reload();
    }
  });
  release.addEventListener("click", async () => {
    setBusy(release, true, "Releasing…");
    try {
      await api.post(`/api/bookings/${encodeURIComponent(booking.id)}/cancel`);
      heldBooking = null;
      event = (await api.get(`/api/events/${encodeURIComponent(event.id)}`)).event;
      fillPanel(panel);
    } catch (err) {
      setBusy(release, false);
      message.append(h("p", { class: "alert alert--error", role: "alert" }, err.message));
    }
  });
  panel.classList.remove("ticket");
  panel.append(h("div", { class: "pass pass--hold" },
    h("span", { class: "booking__check booking__check--wait" }, icon("clock")),
    h("h2", { id: "booking-h" }, "Your seats are held."),
    h("p", null, `${n} ticket${n === 1 ? "" : "s"} · ${fmtPrice(booking.total_price)}`),
    hold.el,
    h("p", { class: "booking__note" }, "Finish paying with M-Pesa or card to get your ticket and QR code."),
    message,
    h("div", { class: "pass__actions" }, payNow, release)));
}

function fillPanel(panel, justBooked = null, notice = "") {
  stopHold();
  if (justBooked) existingBooking = justBooked;
  syncBar();
  clear(panel);
  if (event.cancelled) { cancelledPanel(panel); return; }
  panel.classList.toggle("ticket", !(justBooked || existingBooking));
  if (!justBooked && !existingBooking && heldBooking) { holdPanel(panel, heldBooking, notice); return; }
  if (justBooked || existingBooking) {
    const booking = justBooked || existingBooking;
    const check = h("span", { class: "booking__check" }, icon("check"),
      h("span", { class: "pass__rings", "aria-hidden": "true" }, h("i"), h("i"), h("i")));
    panel.append(h("div", { class: "pass" },
      check,
      h("h2", { id: "booking-h" }, justBooked ? "You’re in." : "You’re booked."),
      h("p", null, `${booking.number_of_attendees} ticket${booking.number_of_attendees === 1 ? "" : "s"} · ${fmtPrice(booking.total_price)}`),
      booking.code ? codeBlock(booking.code, toast, undefined, booking.id) : null,
      h("p", { class: "booking__note" }, `${fmtLongDate(event.start_date)}, ${fmtTime(event.start_date)}.${paying() ? " Payment received." : Number(event.price) > 0 ? " Payment is not collected through this site." : ""}`),
      h("div", { class: "pass__actions" },
        h("button", { class: "btn btn--primary btn--block", type: "button", onclick: () => downloadIcs(event) }, icon("calendar"), "Add to calendar"),
        h("a", { class: "btn btn--ghost btn--block", href: "/bookings" }, "View my bookings"))));
    if (justBooked) {
      const codeEl = panel.querySelector(".pass__code .code");
      const split = booking.code && /^(ENT-)(.+)$/.exec(booking.code);
      if (codeEl && split) { // only the six characters after ENT- decode; the copy button always copies the real code
        const rest = h("span", null, split[2]);
        codeEl.replaceChildren(split[1], rest);
        scramble(rest, split[2], 900, "ABCDEFGHJKMNPQRSTUVWXYZ23456789");
      }
      requestAnimationFrame(() => {
        const r = check.getBoundingClientRect();
        confetti({ x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 2) / innerHeight });
      });
    }
    return;
  }

  const blocked = finished() ? "This event has finished." : event.sold_out ? "This event is sold out." : "";
  const spots = spotsText(event);
  const total = h("dd", null, event.price * quantity <= 0 ? "Free" : fmtPrice(event.price * quantity));
  const lineQty = h("dd");
  const out = h("output", { "aria-live": "polite" }, String(quantity));
  const minus = h("button", { type: "button", "aria-label": "Remove one ticket", onclick: () => setQty(quantity - 1) }, icon("minus"));
  const plus = h("button", { type: "button", "aria-label": "Add one ticket", onclick: () => setQty(quantity + 1) }, icon("plus"));
  const message = h("div", { "aria-live": "polite" });
  const book = h("button", { class: "btn btn--primary btn--block", type: "button" }, icon("ticket"), blocked ? "Not available" : paying() ? "Book and pay" : "Book this event");
  if (blocked) book.disabled = true;

  function setQty(value) {
    quantity = Math.max(1, Math.min(maxQty(), value));
    out.textContent = String(quantity);
    const free = Number(event.price) <= 0;
    lineQty.textContent = free ? `${quantity} ticket${quantity === 1 ? "" : "s"}` : `${quantity} × ${fmtPrice(event.price)}`;
    rollNumber(total, event.price * quantity, (n) => (n <= 0 ? "Free" : fmtPrice(n)));
    minus.disabled = quantity <= 1;
    plus.disabled = quantity >= maxQty();
  }

  book.addEventListener("click", async () => {
    if (!user) { location.assign(`/login?redirect=${encodeURIComponent(location.pathname)}`); return; }
    clear(message);
    setBusy(book, true, paying() ? "Reserving seats…" : "Booking…");
    try {
      const { booking, payment, message: payNotice } = await api.post(`/api/events/${encodeURIComponent(event.id)}/bookings`, { tickets: quantity });
      if (payment?.url) { toast("Taking you to payment…"); location.assign(payment.url); return; } // stays busy until the page changes
      event = (await api.get(`/api/events/${encodeURIComponent(event.id)}`)).event;
      if (booking.booking_status === "pending") { // the seats are held, but the payment page didn't open
        heldBooking = booking;
        fillPanel(panel, null, payNotice || "We couldn’t open the payment page. Your seats are held, so try Pay again.");
        return;
      }
      toast("Your spot is saved.");
      fillPanel(panel, booking);
    } catch (err) {
      setBusy(book, false);
      message.append(h("p", { class: "alert alert--error", role: "alert" }, err instanceof ApiError ? err.message : "Something went wrong."));
      if (err.status === 401) location.assign(`/login?redirect=${encodeURIComponent(location.pathname)}`);
    }
  });

  panel.append(
    h("div", { class: "ticket__main" },
      h("p", { class: "eyebrow" }, "Save your spot"),
      h("h2", { id: "booking-h" }, "Be part of it."),
      h("p", { class: "booking__price" }, fmtPrice(event.price)),
      spots ? h("p", { class: "booking__note" }, spots) : null,
      h("div", { class: "field" },
        h("span", { class: "field__label", id: "qty-l" }, "Number of tickets"),
        h("div", { class: "qty", role: "group", "aria-labelledby": "qty-l" }, minus, out, plus))),
    h("div", { class: "ticket__stub" },
      h("dl", { class: "ticket__lines" },
        h("div", null, h("dt", null, "Tickets"), lineQty),
        h("div", { class: "ticket__total" }, h("dt", null, paying() ? "Total to pay" : "Estimated total"), total)),
      blocked ? h("p", { class: "alert alert--error", role: "status" }, blocked) : null,
      book,
      h("p", { class: "booking__note" }, bookingNote()),
      message));
  setQty(quantity);
}

/** A cancelled event can’t be booked. Say so, and point to what the person can do next. */
function cancelledPanel(panel) {
  panel.classList.remove("ticket");
  panel.append(h("div", { class: "pass pass--cancelled" },
    h("span", { class: "booking__check booking__check--off" }, icon("x")),
    h("h2", { id: "booking-h" }, "This event was cancelled."),
    h("p", { class: "booking__note" }, "Tickets can’t be booked any more."),
    h("div", { class: "pass__actions" },
      event.host ? h("a", { class: "btn btn--primary btn--block", href: `/hosts/${encodeURIComponent(event.host.id)}` }, `More from ${event.host.name}`) : null,
      h("a", { class: event.host ? "btn btn--ghost btn--block" : "btn btn--primary btn--block", href: "/" }, "Find another event"),
      cancelledBooking ? h("a", { class: "btn btn--ghost btn--block", href: "/bookings" }, "View my bookings") : null)));
}

function bookingNote() {
  const signIn = user ? "" : "You’ll be asked to sign in first. ";
  if (paying()) return `${signIn}Pay with M-Pesa or card. Your seats are held for 15 minutes while you pay. One booking per account.`;
  if (Number(event.price) > 0) return `${signIn}One booking per account. Payment is not collected through this site.`;
  return `${signIn}One booking per account.`;
}
