/* Poster morph between pages. When someone opens an event, the picture they clicked is given the
   view-transition name "poster" for the hand-over; the event page's cover carries the same name in CSS,
   so the browser flies one into the other. Browsers without cross-document view transitions (or with
   motion off) simply navigate as normal. */

import { motionOK } from "./env.js";

export function initPosterTransition() {
  if (!motionOK() || !("onpageswap" in window)) return;
  let clicked = null;
  document.addEventListener("click", (e) => { clicked = e.target.closest?.('a[href^="/events/"]') || null; }, true);
  window.addEventListener("pageswap", (event) => {
    if (!event.viewTransition || !clicked) return;
    const img = clicked.closest(".event-card, .nextup, .cc__card")?.querySelector("img");
    if (!img) return;
    img.style.viewTransitionName = "poster";
    event.viewTransition.finished.finally(() => { img.style.viewTransitionName = ""; });
  });
}
