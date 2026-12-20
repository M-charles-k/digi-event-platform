/* Counts a number from where it is to where it should be, so a changing total reads as one movement. */

import { motionOK } from "./env.js";

export function rollNumber(el, to, format, ms = 380) {
  const from = el._value ?? to;
  el._value = to;
  cancelAnimationFrame(el._roll);
  if (!motionOK() || from === to) { el.textContent = format(to); return; }
  const start = performance.now();
  const tick = (now) => {
    const t = Math.min(1, (now - start) / ms);
    const e = 1 - Math.pow(1 - t, 3);
    el.textContent = format(Math.round(from + (to - from) * e));
    if (t < 1) el._roll = requestAnimationFrame(tick);
  };
  el._roll = requestAnimationFrame(tick);
}
