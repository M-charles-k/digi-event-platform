/* Elements marked data-magnet drift a little toward the pointer when it is near, then settle back. */

import { motionOK, finePointer } from "./env.js";

const PULL = 0.3;   // fraction of the pointer's offset the element follows
const RANGE = 64;   // px around the element where the pull starts

export function initMagnet() {
  if (!finePointer()) return;
  const pulled = new Set();
  let last = null, frame = 0;

  const release = (el) => {
    el.classList.remove("is-magnet");
    el.style.setProperty("--mx", "0px");
    el.style.setProperty("--my", "0px");
    el._mx = el._my = 0;
    pulled.delete(el);
  };
  const run = () => {
    frame = 0;
    if (!last) return;
    for (const el of document.querySelectorAll("[data-magnet]")) {
      const r = el.getBoundingClientRect();
      if (r.bottom < -RANGE || r.top > innerHeight + RANGE) continue;
      // Measure from where the element sits without its own pull, so it does not chase itself.
      const cx = r.left + r.width / 2 - (el._mx || 0);
      const cy = r.top + r.height / 2 - (el._my || 0);
      const dx = last.clientX - cx, dy = last.clientY - cy;
      const near = Math.abs(dx) < r.width / 2 + RANGE && Math.abs(dy) < r.height / 2 + RANGE;
      if (near) {
        el._mx = dx * PULL; el._my = dy * PULL;
        el.style.setProperty("--mx", `${el._mx.toFixed(1)}px`);
        el.style.setProperty("--my", `${el._my.toFixed(1)}px`);
        el.classList.add("is-magnet");
        pulled.add(el);
      } else if (pulled.has(el)) release(el);
    }
  };

  document.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || !motionOK()) return;
    last = e;
    if (!frame) frame = requestAnimationFrame(run);
  }, { passive: true });
  document.documentElement.addEventListener("mouseleave", () => { pulled.forEach(release); });
}
