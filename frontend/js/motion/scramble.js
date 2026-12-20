/* Swaps a label's text letter by letter with a short burst of random characters (the label's final text is
   set immediately for assistive tech by the caller's aria-label). */

import { motionOK } from "./env.js";

const GLYPHS = "!<>-_\\/[]{}=+*^?#";

export function scramble(el, to, ms = 520, glyphs = GLYPHS) {
  if (!el) return;
  if (!motionOK()) { el.textContent = to; return; }
  const from = el.textContent;
  const len = Math.max(from.length, to.length);
  const start = performance.now();
  cancelAnimationFrame(el._scr);
  const tick = (now) => {
    const t = Math.min(1, (now - start) / ms);
    let out = "";
    for (let i = 0; i < len; i++) {
      const settle = (i + 1) / len;
      out += t >= settle ? (to[i] ?? "") : glyphs[Math.floor(Math.random() * glyphs.length)];
    }
    el.textContent = t >= 1 ? to : out;
    if (t < 1) el._scr = requestAnimationFrame(tick);
  };
  el._scr = requestAnimationFrame(tick);
}
