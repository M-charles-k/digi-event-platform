/* Shared by the event page, My bookings and the payment pages: the 15-minute seat hold and sending someone to pay. */
import { api } from "../core/api.js";
import { h } from "../core/dom.js";
import { fmtTime } from "../core/format.js";

/** 754000 ms → "12:34". */
export function clock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * "Seats held for 12:34". The ticking number is hidden from screen readers (it would be read out every second);
 * they get the time the hold ends instead. `onDone` runs once when it reaches zero. Returns { el, stop }.
 */
export function holdLine(expiresAt, onDone) {
  const end = new Date(expiresAt).getTime();
  const digits = h("strong", { class: "hold__time", "aria-hidden": "true" }, clock(end - Date.now()));
  const el = h("p", { class: "hold" }, "Seats held for ", digits, h("span", { class: "sr-only" }, ` until ${fmtTime(expiresAt)}`));
  let timer = 0;
  const stop = () => clearInterval(timer);
  const tick = () => {
    const left = end - Date.now();
    digits.textContent = clock(left);
    if (left <= 0) { stop(); onDone?.(); }
  };
  timer = setInterval(tick, 1000);
  if (end - Date.now() <= 0) queueMicrotask(tick);
  return { el, stop };
}

/** Ask the server for a payment page for this booking and go there. Throws an ApiError when it can't be paid. */
export async function startPayment(bookingId) {
  const { payment } = await api.post(`/api/bookings/${encodeURIComponent(bookingId)}/pay`);
  location.assign(payment.url);
}

/** A page that was put in the back/forward cache while the person paid should not come back looking busy. */
export function reloadWhenRestored() {
  addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });
}
