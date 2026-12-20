/* A row marked data-dock swells the buttons nearest the pointer, like a dock. Pointer-only, purely visual. */

import { motionOK, finePointer } from "./env.js";

export function initDock() {
  if (!finePointer()) return;
  const ZONE = 130, GROW = 0.13;
  let row = null;
  const clear = (el) => { for (const c of el.children) c.style.setProperty("--s", "1"); };

  document.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || !motionOK()) return;
    const next = e.target.closest?.("[data-dock]") || null;
    if (next !== row) { if (row) clear(row); row = next; }
    if (!row) return;
    for (const c of row.children) {
      const r = c.getBoundingClientRect();
      const d = Math.abs(e.clientX - (r.left + r.width / 2));
      const k = Math.max(0, 1 - d / ZONE);
      c.style.setProperty("--s", (1 + GROW * k * k).toFixed(3));
    }
  }, { passive: true });
  document.addEventListener("pointerleave", () => { if (row) { clear(row); row = null; } }, true);
}
