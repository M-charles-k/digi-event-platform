/* "Surprise me": upcoming events as a deck of cards. Drag a card right to save it or left to skip it, or use the
   buttons or the arrow keys. Saving uses the same saved list as the heart on every card, so nothing here is separate
   or pretend: a signed-out visitor is asked to sign in, and a card is only counted as saved if the server agreed. */

import { h, icon } from "../core/dom.js";
import { fmtDay, fmtTime, fmtPrice } from "../core/format.js";
import { eventImage } from "../ui/art.js";
import { ensureSaved, canSave, canSaveNow } from "./saved.js";
import { getUser } from "../core/session.js";
import { motionOK } from "../motion/env.js";

const THRESHOLD = 90; // px of drag that counts as a decision

export function openSurprise(deck) {
  const cards = [...deck];
  let index = 0, savedCount = 0, busy = false;

  const live = h("p", { class: "sr-only", role: "status", "aria-live": "polite" });
  const count = h("p", { class: "deck__count" });
  const stage = h("div", { class: "deck__stage" });
  const note = h("p", { class: "deck__note", hidden: true });
  const actions = h("div", { class: "deck__actions" });
  const dlg = h("dialog", { class: "dlg dlg--deck", "aria-labelledby": "deck-title" },
    h("div", { class: "deck__top" },
      h("h2", { id: "deck-title" }, "Surprise me"),
      h("button", { class: "icon-btn", type: "button", "aria-label": "Close", onclick: close }, icon("x"))),
    count, stage, note, actions,
    h("p", { class: "deck__tip" }, "Drag a card right to save it, left to skip. Or use the buttons or the arrow keys."),
    live);

  function close() { document.removeEventListener("keydown", onKey); dlg.close(); dlg.remove(); }
  dlg.addEventListener("click", (e) => { if (e.target === dlg) close(); });
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });

  function onKey(e) {
    if (!dlg.open || busy) return;
    if (e.key === "ArrowRight") { e.preventDefault(); void decide("save"); }
    if (e.key === "ArrowLeft") { e.preventDefault(); void decide("skip"); }
  }

  function render() {
    stage.replaceChildren();
    actions.replaceChildren();
    if (index >= cards.length) { finish(); return; }
    count.textContent = `${index + 1} of ${cards.length}`;
    if (cards[index + 1]) stage.append(h("div", { class: "deck__card deck__card--peek", "aria-hidden": "true" }));
    const card = cardFor(cards[index]);
    stage.append(card);
    actions.append(
      h("button", { class: "btn btn--ghost", type: "button", onclick: () => void decide("skip") }, icon("x"), "Skip"),
      h("a", { class: "btn btn--ghost", href: `/events/${encodeURIComponent(cards[index].id)}` }, icon("eye"), "Details"),
      h("button", { class: "btn btn--primary", type: "button", onclick: () => void decide("save") }, icon("heart"), "Save"));
    wireDrag(card);
  }

  function cardFor(event) {
    const free = Number(event.price) <= 0;
    return h("article", { class: "deck__card", "aria-label": event.title },
      h("div", { class: "deck__media" },
        h("img", { src: eventImage(event), alt: "", width: 640, height: 400, draggable: "false" }),
        h("span", { class: "badge" }, event.category || "Experience"),
        h("span", { class: "deck__stamp deck__stamp--save", "aria-hidden": "true" }, "Save"),
        h("span", { class: "deck__stamp deck__stamp--skip", "aria-hidden": "true" }, "Skip")),
      h("div", { class: "deck__body" },
        h("p", { class: "deck__when" }, `${fmtDay(event.start_date)} · ${fmtTime(event.start_date)}`),
        h("h3", null, event.title),
        event.location ? h("p", { class: "deck__where" }, icon("map-pin"), event.location) : null,
        h("p", { class: `price${free ? " price--free" : ""}` }, fmtPrice(event.price))));
  }

  function wireDrag(card) {
    let startX = null, dx = 0;
    card.addEventListener("pointerdown", (e) => {
      if (busy || e.button > 0) return;
      startX = e.clientX; dx = 0;
      card.setPointerCapture(e.pointerId);
      card.classList.add("is-dragging");
    });
    card.addEventListener("pointermove", (e) => {
      if (startX == null) return;
      dx = e.clientX - startX;
      card.style.setProperty("--dx", String(Math.round(dx)));
    });
    const release = () => {
      if (startX == null) return;
      startX = null;
      card.classList.remove("is-dragging");
      if (dx > THRESHOLD) void decide("save", dx);
      else if (dx < -THRESHOLD) void decide("skip", dx);
      else card.style.setProperty("--dx", "0"); // not far enough: it settles back
    };
    card.addEventListener("pointerup", release);
    card.addEventListener("pointercancel", release);
  }

  async function decide(kind, from = 0) {
    if (busy || index >= cards.length) return;
    busy = true;
    const event = cards[index];
    const card = stage.querySelector(".deck__card:not(.deck__card--peek)");
    if (kind === "save") {
      if (canSave() && !canSaveNow()) {
        // Signed out. A toast would sit behind this dialog, so the message is shown here instead.
        note.replaceChildren("Sign in to save events. ", h("a", { href: `/login?redirect=${encodeURIComponent(location.pathname + location.search)}` }, "Sign in"));
        note.hidden = false;
        live.textContent = "Sign in to save events.";
        busy = false;
        return;
      }
      const ok = await ensureSaved(event);
      if (!ok) {
        card?.style.setProperty("--dx", "0");
        live.textContent = canSave() ? "That could not be saved." : "Saving is not available right now.";
        busy = false;
        return;
      }
      savedCount += 1;
      live.textContent = `Saved ${event.title}.`;
    } else {
      live.textContent = `Skipped ${event.title}.`;
    }
    const away = kind === "save" ? 1 : -1;
    if (card && motionOK()) {
      card.classList.add("is-leaving");
      card.style.setProperty("--dx", String(away * Math.max(Math.abs(from), 420)));
      await new Promise((r) => setTimeout(r, 260));
    }
    index += 1; busy = false; note.hidden = true;
    render();
  }

  async function finish() {
    count.textContent = "";
    const user = await getUser();
    stage.append(h("div", { class: "deck__done" },
      h("h3", null, cards.length ? "That’s everything for now." : "Nothing new to show."),
      h("p", null, cards.length
        ? (savedCount ? `You saved ${savedCount} ${savedCount === 1 ? "event" : "events"}.` : "You didn’t save any this time.")
        : "You have already seen or saved everything that is coming up.")));
    actions.append(
      user && savedCount ? h("a", { class: "btn btn--primary", href: "/plan" }, icon("calendar"), "See my week") : null,
      h("button", { class: "btn btn--ghost", type: "button", onclick: close }, "Back to events"));
  }

  document.addEventListener("keydown", onKey);
  document.body.append(dlg);
  dlg.showModal();
  render();
}
