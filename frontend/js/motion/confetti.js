/* A one-off burst of small squares and circles in the digi colours, for the moment a booking
   is saved. Draws on a throwaway canvas that removes itself; does nothing when motion is off. */

import { motionOK } from "./env.js";

/** The digi palette: violet, orchid, pink, sun yellow and the warm white of the dot. */
const BRAND_COLOURS = ["#2563eb", "#7c3aed", "#ec4899", "#ff5722", "#ffd23f"];

export function confetti(origin = { x: 0.5, y: 0.4 }, count = 110) {
  if (!motionOK()) return;
  const colors = BRAND_COLOURS;
  const canvas = document.createElement("canvas");
  canvas.className = "confetti";
  canvas.setAttribute("aria-hidden", "true");
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = innerWidth, H = innerHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  document.body.append(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) { canvas.remove(); return; }
  ctx.scale(dpr, dpr);

  const ox = origin.x * W, oy = origin.y * H;
  const pieces = Array.from({ length: count }, () => {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
    const v = 6 + Math.random() * 9;
    return {
      x: ox, y: oy, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
      s: 4 + Math.random() * 6, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4,
      c: colors[Math.floor(Math.random() * colors.length)] || "#fde047", round: Math.random() < 0.3,
    };
  });
  const start = performance.now();
  const life = 1900;
  (function tick(now) {
    const t = now - start;
    ctx.clearRect(0, 0, W, H);
    const fade = Math.max(0, 1 - Math.max(0, t - life * 0.6) / (life * 0.4));
    for (const p of pieces) {
      p.vy += 0.32; p.vx *= 0.985; p.vy *= 0.985;
      p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save();
      ctx.globalAlpha = fade;
      ctx.translate(p.x, p.y); ctx.rotate(p.r);
      ctx.fillStyle = p.c;
      if (p.round) { ctx.beginPath(); ctx.arc(0, 0, p.s / 2, 0, Math.PI * 2); ctx.fill(); }
      else ctx.fillRect(-p.s / 2, -p.s / 3, p.s, p.s * 0.66);
      ctx.restore();
    }
    if (t < life) requestAnimationFrame(tick); else canvas.remove();
  })(start);
}
