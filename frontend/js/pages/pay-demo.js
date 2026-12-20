/* The practice checkout (PAYMENTS=demo). It looks like a payment page and moves no money. */
import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { requireUser } from "../core/session.js";
import { $, h, icon } from "../core/dom.js";
import { statePanel } from "../ui/components.js";
import { setBusy } from "../core/ui.js";
import { authBackdrop } from "../features/auth-form.js";
import { reloadWhenRestored } from "../features/payments.js";

authBackdrop();
initShell();
reloadWhenRestored();

const reference = new URLSearchParams(location.search).get("reference") || "";
const box = $("#checkout");
// "declined" only changes the wording on the next page (the practice checkout has nothing else to tell it with).
const back = (declined = false) => location.assign(`/payment/return?reference=${encodeURIComponent(reference)}${declined ? "&demo=declined" : ""}`);

function unavailable(text) {
  box.replaceChildren(statePanel({ iconName: "x", title: "This practice page isn’t available", text, action: h("a", { class: "btn btn--ghost btn--sm", href: "/bookings" }, "My bookings") }));
}

if (!/^[A-Za-z0-9_.-]{6,100}$/.test(reference)) {
  unavailable("The payment link is missing or broken.");
} else if (await requireUser()) {
  try {
    const { payment } = await api.get(`/api/payments/demo/${encodeURIComponent(reference)}`);
    if (payment.status !== "initiated") back();
    else render(payment);
  } catch (err) {
    unavailable(err.status === 404 ? "Practice payments are switched off, or this payment isn’t yours." : err.message);
  }
}

function render(payment) {
  const message = h("div", { role: "alert" });
  const pay = h("button", { class: "btn btn--primary btn--block", type: "button" }, icon("cash"), `Pay KSh ${payment.amount.toLocaleString("en-KE")}`);
  const decline = h("button", { class: "btn btn--ghost btn--block", type: "button" }, "Decline the payment");
  const finish = async (outcome, button, busy) => {
    message.className = ""; message.textContent = "";
    pay.disabled = decline.disabled = true;
    setBusy(button, true, busy);
    try {
      await api.post(`/api/payments/demo/${encodeURIComponent(reference)}`, { outcome });
      back(outcome === "failed");
    } catch (err) {
      pay.disabled = decline.disabled = false;
      setBusy(button, false);
      message.className = "alert alert--error";
      message.textContent = err.message;
    }
  };
  pay.addEventListener("click", () => void finish("success", pay, "Paying…"));
  decline.addEventListener("click", () => void finish("failed", decline, "Declining…"));
  box.replaceChildren(
    h("dl", { class: "paycard__lines" },
      h("div", null, h("dt", null, "For"), h("dd", null, payment.event_title)),
      h("div", { class: "paycard__total" }, h("dt", null, "Total"), h("dd", null, `KSh ${payment.amount.toLocaleString("en-KE")}`))),
    h("p", { class: "field__hint" }, "With real payments on, this is where Paystack asks for your M-Pesa number or card."),
    message, pay, decline);
}
