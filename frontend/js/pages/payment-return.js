/* Where Paystack (or the practice checkout) sends people back to. We never believe the address: we ask the server
   what happened to the payment. M-Pesa can take a minute to be approved, so a payment that is still "pending" is
   asked about again every few seconds before we give up and say so. */
import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { requireUser } from "../core/session.js";
import { $, h, icon } from "../core/dom.js";
import { digiLoader, statePanel } from "../ui/components.js";
import { setBusy } from "../core/ui.js";
import { authBackdrop } from "../features/auth-form.js";
import { startPayment } from "../features/payments.js";
import { confetti } from "../motion/confetti.js";

authBackdrop();
initShell();

const params = new URLSearchParams(location.search);
const reference = params.get("reference") || params.get("trxref") || "";
const declined = params.get("demo") === "declined"; // set by the practice checkout only; it can show a failure, never a success
const title = $("#auth-title");
const box = $("#result");
const POLL_MS = 4000;
const POLL_TRIES = 30; // about two minutes

const links = {
  tickets: () => h("a", { class: "btn btn--primary btn--block", href: "/bookings" }, icon("ticket"), "View my tickets"),
  events: () => h("a", { class: "btn btn--ghost btn--block", href: "/" }, "Explore events"),
};

function show(heading, panel) {
  title.textContent = heading;
  box.replaceChildren(panel);
  title.focus({ preventScroll: true });
}

function waiting(text) {
  title.textContent = "Checking your payment…";
  box.replaceChildren(digiLoader("Checking your payment…"), h("p", { class: "paycard__wait" }, text));
}

async function check(tries = 0) {
  let result;
  try {
    result = await api.post("/api/payments/verify", { reference });
  } catch (err) {
    if (err.status === 404) return show("We can’t find that payment.", statePanel({ iconName: "x", title: "That payment link isn’t yours", text: "Open the link from the same account you paid with, or check My bookings.", action: links.tickets() }));
    return show("We couldn’t check your payment.", statePanel({
      iconName: "x", title: "Something went wrong", text: `${err.message} If you already paid, your booking will still be confirmed. Check My bookings in a minute.`,
      action: h("button", { class: "btn btn--primary btn--sm", type: "button", onclick: () => { waiting("Checking again…"); void check(); } }, "Check again"),
    }));
  }

  if (result.status === "paid") {
    show("Payment received.", statePanel({
      iconName: "check", title: "Your tickets are confirmed", text: "Your booking code and QR ticket are in My bookings. Show the QR at the door.",
      action: h("div", { class: "paycard__actions" }, links.tickets(), links.events()),
    }));
    requestAnimationFrame(() => { const r = title.getBoundingClientRect(); confetti({ x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 2) / innerHeight }); });
    return;
  }

  if (result.status === "refund_due") {
    return show("Your payment arrived late.", statePanel({
      iconName: "x", title: "The seats had already gone",
      text: "Your payment reached us after the 15 minutes were up and the event filled. The host can see it and will refund you in full. You don’t need to do anything.",
      action: links.events(),
    }));
  }

  if (result.status === "failed" || (declined && result.status === "pending")) return failed(result.booking_id);

  if (tries < POLL_TRIES) {
    waiting("Waiting for your payment. If you were asked to approve an M-Pesa request on your phone, please do that now.");
    setTimeout(() => void check(tries + 1), POLL_MS);
    return;
  }
  show("Still waiting for your payment.", statePanel({
    iconName: "clock", title: "We haven’t heard back yet",
    text: "If you approved the payment, it can take a minute to arrive. Your booking is confirmed automatically when it does. You can also check again.",
    action: h("div", { class: "paycard__actions" },
      h("button", { class: "btn btn--primary btn--block", type: "button", onclick: () => { waiting("Checking again…"); void check(); } }, "Check again"),
      h("a", { class: "btn btn--ghost btn--block", href: "/bookings" }, "My bookings")),
  }));
}

function failed(bookingId) {
  const message = h("div", { role: "alert" });
  const retry = h("button", { class: "btn btn--primary btn--block", type: "button" }, icon("cash"), "Try paying again");
  retry.addEventListener("click", async () => {
    message.className = ""; message.textContent = "";
    setBusy(retry, true, "Opening payment…");
    try {
      await startPayment(bookingId);
    } catch (err) {
      setBusy(retry, false);
      message.className = "alert alert--error";
      message.textContent = err.message;
    }
  });
  show("The payment didn’t go through.", statePanel({
    iconName: "x", title: "No money was taken",
    text: "Your seats stay held for a few minutes, so you can try again. After that they’re released for other people.",
    action: h("div", { class: "paycard__actions" }, bookingId ? retry : null, message, links.tickets()),
  }));
}

if (!/^[A-Za-z0-9_.-]{6,100}$/.test(reference)) {
  show("This payment link isn’t valid.", statePanel({ iconName: "x", title: "We couldn’t tell which payment this is", text: "Check My bookings to see if your booking went through.", action: links.tickets() }));
} else if (await requireUser()) {
  await check();
}
