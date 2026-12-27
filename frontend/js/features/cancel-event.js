/* The host's "Cancel event" step. It says exactly what will happen, asks for a reason that guests will read, and only then
   sends the request. The server does the cancelling; this is the confirmation. */

import { h } from "../core/dom.js";

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const money = (n) => `KSh ${Number(n || 0).toLocaleString("en-KE")}`;

/** Resolves to the reason the host typed, or null if they kept the event. `guests` is the host's current guest list. */
export function askToCancel({ event, guests }) {
  const waiting = guests.filter((g) => !g.checked_in_at); // guests already at the door are left alone
  const paid = waiting.filter((g) => Number(g.total_price) > 0);
  const owed = paid.reduce((n, g) => n + Number(g.total_price), 0);
  return new Promise((resolve) => {
    const reason = h("textarea", { class: "input", id: "cancel-reason", rows: 3, maxlength: 500, required: true, "aria-describedby": "cancel-reason-hint" });
    const error = h("p", { class: "field__error", role: "alert", hidden: true }, "Tell guests why the event is cancelled.");
    const dlg = h("dialog", { class: "dlg dlg--cancel", "aria-labelledby": "cancel-title" },
      h("h2", { id: "cancel-title" }, `Cancel ${event.title}?`),
      h("p", null, "This can’t be undone. The event page stays up, marked as cancelled, and nobody can book it any more."),
      h("ul", { class: "dlg__list" },
        h("li", null, waiting.length
          ? `${plural(waiting.length, "booking")} (${plural(waiting.reduce((n, g) => n + g.number_of_attendees, 0), "ticket")}) will be cancelled, and each guest is told in their notifications, and by browser notification if they allowed it.`
          : "Nobody has a confirmed booking right now. Anyone holding seats while they pay is told too."),
        paid.length ? h("li", null, `${plural(paid.length, "guest")} paid ${money(owed)}. They go on your refund list, and you send the money back yourself from your Paystack dashboard. digi does not move it for you.`) : null,
        guests.length !== waiting.length ? h("li", null, "Guests who are already checked in are left alone.") : null),
      h("div", { class: "field" },
        h("label", { class: "field__label", for: "cancel-reason" }, "Why is it cancelled? Guests will read this."),
        reason,
        h("span", { class: "field__hint", id: "cancel-reason-hint" }, "Up to 500 characters."),
        error),
      h("div", { class: "dlg__actions" },
        h("button", { class: "btn btn--ghost btn--sm", type: "button", "data-act": "no" }, "Keep the event"),
        h("button", { class: "btn btn--danger btn--sm", type: "button", "data-act": "yes" }, "Cancel event")));
    const finish = (value) => { dlg.close(); dlg.remove(); resolve(value); };
    dlg.addEventListener("click", (e) => {
      const act = e.target.closest?.("[data-act]")?.dataset.act;
      if (act === "no" || e.target === dlg) finish(null);
      else if (act === "yes") {
        const text = reason.value.trim();
        error.hidden = text.length >= 3;
        if (text.length < 3) { reason.setAttribute("aria-invalid", "true"); reason.focus(); return; }
        finish(text);
      }
    });
    reason.addEventListener("input", () => { if (reason.value.trim().length >= 3) { error.hidden = true; reason.removeAttribute("aria-invalid"); } });
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); finish(null); });
    document.body.append(dlg);
    dlg.showModal();
    reason.focus();
  });
}
