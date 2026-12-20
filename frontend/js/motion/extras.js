/* More motion, all gated the same way as the rest (html.motion: off for reduced motion and Calm motion).
   - initSpotlight: a soft glow follows the pointer across cards and panels.
   - initScrollBar: a thin bar at the top that fills as the page scrolls (browsers with scroll-driven animation).
   - slideTabs: the underline of a tab list glides to the selected tab.
   - celebrate: a short "stamp" for a successful check-in (rings from the element, a small burst of confetti). */

import { motionOK, finePointer } from "./env.js";
import { confetti } from "./confetti.js";

const GLOW = ".kpi, .hostcard, .panel, .row-card, .state";

export function initSpotlight() {
  if (!finePointer()) return;
  let lit = null, frame = 0, last = null;
  const off = () => { lit?.classList.remove("is-glow"); lit = null; };
  const run = () => {
    frame = 0;
    if (!last || !motionOK()) return off();
    const card = last.target.closest?.(GLOW);
    if (card !== lit) { off(); lit = card; lit?.classList.add("is-glow"); }
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty("--gx", `${Math.round(last.clientX - r.left)}px`);
    card.style.setProperty("--gy", `${Math.round(last.clientY - r.top)}px`);
  };
  document.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    last = e;
    if (!frame) frame = requestAnimationFrame(run);
  }, { passive: true });
  document.documentElement.addEventListener("mouseleave", off);
}

export function initScrollBar() {
  if (!motionOK() || !window.CSS?.supports?.("animation-timeline: scroll()")) return;
  const bar = document.createElement("div");
  bar.className = "scrollbar";
  bar.setAttribute("aria-hidden", "true");
  document.body.append(bar);
}

/** Keep the sliding underline under the selected tab. Call again after the selection or the layout changes. */
export function slideTabs(list) {
  if (!list) return;
  const place = () => {
    const tab = list.querySelector('[aria-selected="true"]');
    if (!tab) return;
    list.style.setProperty("--tab-x", `${tab.offsetLeft}px`);
    list.style.setProperty("--tab-w", `${tab.offsetWidth}px`);
    list.dataset.slide = "";
  };
  place();
  if (!list._slideBound) {
    list._slideBound = true;
    addEventListener("resize", place);
    document.fonts?.ready?.then(place);
  }
}

/** Rings and a small burst from an element, for something that just succeeded. */
export function celebrate(el, { burst = true } = {}) {
  if (!el || !motionOK()) return;
  const r = el.getBoundingClientRect();
  for (let i = 0; i < 2; i++) {
    const ring = document.createElement("span");
    ring.className = "ring";
    ring.setAttribute("aria-hidden", "true");
    ring.style.setProperty("animation-delay", `${i * 160}ms`);
    el.append(ring);
    ring.addEventListener("animationend", () => ring.remove(), { once: true });
  }
  if (burst) confetti({ x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 3) / innerHeight }, 34);
}
