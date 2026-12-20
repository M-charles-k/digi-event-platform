/* Cards marked data-tilt lean toward the pointer and catch a soft light (the --glare gradient in motion.css).
   One delegated listener serves every card, including ones added later. Mouse and trackpad only. */

import { motionOK, finePointer } from "./env.js";

const MAX_DEG = 7;

export function initTilt() {
  if (!finePointer()) return;
  let current = null, last = null, frame = 0;

  const reset = (el) => {
    el.classList.remove("is-tilting");
    el.style.setProperty("--tx", "0deg");
    el.style.setProperty("--ty", "0deg");
  };
  const apply = () => {
    frame = 0;
    if (!current || !last) return;
    const r = current.getBoundingClientRect();
    const px = (last.clientX - r.left) / r.width;
    const py = (last.clientY - r.top) / r.height;
    current.classList.add("is-tilting");
    current.style.setProperty("--tx", `${((0.5 - py) * MAX_DEG).toFixed(2)}deg`);
    current.style.setProperty("--ty", `${((px - 0.5) * MAX_DEG).toFixed(2)}deg`);
    current.style.setProperty("--gx", `${(px * 100).toFixed(1)}%`);
    current.style.setProperty("--gy", `${(py * 100).toFixed(1)}%`);
  };

  document.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || !motionOK()) return;
    const el = e.target.closest?.("[data-tilt]") || null;
    if (el !== current) { if (current) reset(current); current = el; }
    if (!el) return;
    last = e;
    if (!frame) frame = requestAnimationFrame(apply);
  }, { passive: true });
  document.documentElement.addEventListener("mouseleave", () => { if (current) { reset(current); current = null; } });
}
