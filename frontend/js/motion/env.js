/* One source of truth for "may things move?". theme-init.js sets html.motion before first paint:
   it is absent when the device asks for reduced motion or the visitor chose Calm motion. */

export const motionOK = () => document.documentElement.classList.contains("motion");
export const isCalm = () => document.documentElement.hasAttribute("data-calm");
export const deviceWantsLess = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
/** True for a mouse or trackpad (hover-capable, precise): pointer-driven effects are skipped on touch. */
export const finePointer = () => window.matchMedia?.("(hover: hover) and (pointer: fine)").matches === true;

/** Calm motion is a standing choice, so the page reloads to start every effect from a clean state. */
export function setCalm(on) {
  try { localStorage.setItem("end-motion", on ? "calm" : "full"); } catch { /* private mode: lasts until reload only */ }
  location.reload();
}

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
