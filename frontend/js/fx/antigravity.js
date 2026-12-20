/* Antigravity: a canvas particle field that drifts on slow waves, gathers into a ring around the
   pointer and bursts apart on click.

   Written in plain JavaScript (canvas 2D, no libraries) to the prop names of the supplied
   <Antigravity /> usage. It is a re-implementation from that prop list, not the original
   component's source, so motion will be close but not frame-identical.

   mountAntigravity(container, props) -> { destroy() }
   `container` must be position:relative (or absolute) with a size; the canvas fills it.
   Reduced motion: one settled still frame, no animation loop, no pointer handling. */

export const ANTIGRAVITY_DEFAULTS = {
  colors: ["#5227FF", "#FF9FFC", "#B497CF"],
  count: 700,
  magnetRadius: 16,
  ringRadius: 4,
  particleSize: 1.7,
  autoAnimate: true,
  colorMode: "random", // "random": each particle gets its own colour from the palette. "single": all use the first.
  colorSpeed: 0.05,
  particleShape: "sphere", // "sphere" | "dot" (flat disc)
  particleVariance: 1,
  fieldStrength: 10,
  waveAmplitude: 1,
  waveCount: 8,
  waveSpeed: 0.4,
  rotationSpeed: 0,
  pulseSpeed: 6.7,
  depthFactor: 1,
  ambient: 0.88,
  lerpSpeed: 0.17,
  interactive: true,
  clickBurst: true,
  intro: true,
  lightMode: false,
};

const SPRITES = 24; // palette steps pre-rendered; colorSpeed cycles through them
const reducedMotion = () => !document.documentElement.classList.contains("motion"); // device asked for less, or Calm motion is on

function hexToRgb(hex) {
  let h = String(hex).trim().replace("#", "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const n = parseInt(h, 16);
  return Number.isNaN(n) ? [255, 255, 255] : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function makeSprite(rgb, light, shape) {
  const S = 48;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d");
  const [r, gr, b] = rgb.map(Math.round);
  const col = `${r},${gr},${b}`;
  if (light) {
    // Shaded sphere that reads on a pale background.
    const dark = `${Math.round(r * 0.55)},${Math.round(gr * 0.55)},${Math.round(b * 0.55)}`;
    const fill = g.createRadialGradient(S * 0.38, S * 0.34, S * 0.03, S / 2, S / 2, S * 0.48);
    if (shape === "dot") {
      fill.addColorStop(0, `rgba(${col},1)`);
      fill.addColorStop(1, `rgba(${col},1)`);
    } else {
      fill.addColorStop(0, "rgba(255,255,255,0.95)");
      fill.addColorStop(0.3, `rgba(${col},1)`);
      fill.addColorStop(1, `rgba(${dark},1)`);
    }
    g.fillStyle = fill;
    g.beginPath();
    g.arc(S / 2, S / 2, S * 0.48, 0, Math.PI * 2);
    g.fill();
  } else {
    // Glowing point for dark backgrounds (drawn additively).
    const glow = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    glow.addColorStop(0, shape === "dot" ? `rgba(${col},1)` : "rgba(255,255,255,0.95)");
    glow.addColorStop(0.16, `rgba(${col},0.95)`);
    glow.addColorStop(0.5, `rgba(${col},${shape === "dot" ? 0.5 : 0.32})`);
    glow.addColorStop(1, `rgba(${col},0)`);
    g.fillStyle = glow;
    g.fillRect(0, 0, S, S);
  }
  return c;
}

export function mountAntigravity(container, userProps = {}) {
  const P = { ...ANTIGRAVITY_DEFAULTS, ...userProps };
  const canvas = document.createElement("canvas");
  canvas.className = "fx-canvas";
  canvas.setAttribute("aria-hidden", "true");
  container.prepend(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) return { destroy() { canvas.remove(); } };

  const still = reducedMotion();
  const palette = (P.colors.length ? P.colors : ["#ffffff"]).map(hexToRgb);
  const single = P.colorMode === "single";
  const sprites = [];
  for (let i = 0; i < SPRITES; i++) {
    const at = single ? 0 : (i / SPRITES) * palette.length;
    const k = Math.floor(at);
    const f = at - k;
    const a = palette[k % palette.length];
    const b = palette[(k + 1) % palette.length];
    sprites.push(makeSprite([0, 1, 2].map((j) => a[j] + (b[j] - a[j]) * f), P.lightMode, P.particleShape));
  }

  let W = 0, H = 0, D = 1, unit = 10;
  let quality = 1; // lowered automatically if frames run slow
  let t = 0;
  let introDone = !P.intro || still;
  const particles = [];
  const pointer = { x: 0, y: 0, inside: false };
  let environment = null; // where the page's main card is, and (optionally) the photo behind it
  let environmentSprites = [];
  let environmentPalette = null;

  function seed() {
    particles.length = 0;
    const n = Math.max(30, Math.round(P.count * quality));
    for (let i = 0; i < n; i++) {
      const hx = Math.random(), hy = Math.random();
      particles.push({
        hx, hy, hz: Math.random() * 2 - 1,
        x: hx * W, y: hy * H, vx: 0, vy: 0,
        phase: Math.random() * Math.PI * 2,
        tint: single ? 0 : Math.floor(Math.random() * SPRITES),
        size: Math.max(0.35, 1 + (Math.random() * 2 - 1) * 0.45 * P.particleVariance),
        ringJitter: Math.random() * 2 - 1,
        delay: Math.random(),
      });
    }
  }

  function step(dt, frozen) {
    t += dt;
    ctx.setTransform(D, 0, 0, D, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = P.lightMode ? "source-over" : "lighter";

    // Where the field gathers: the pointer, or a slow wandering point when idle.
    let px = -1e5, py = -1e5, attract = false;
    if (P.interactive && pointer.inside && !frozen) { px = pointer.x; py = pointer.y; attract = true; }
    else if (P.autoAnimate && !frozen) {
      px = W * (0.5 + 0.3 * Math.sin(t * 0.42));
      py = H * (0.5 + 0.26 * Math.sin(t * 0.29 + 1.3));
      attract = true;
    }

    const reach = P.magnetRadius * unit;
    const ring = P.ringRadius * unit * (1 + 0.14 * Math.sin(t * P.pulseSpeed * 0.35));
    const ease = Math.min(1, P.lerpSpeed * dt * 60);
    const strength = Math.min(1, P.fieldStrength / 10);
    const cx = W / 2, cy = H / 2;
    const tintShift = Math.floor(t * P.colorSpeed * SPRITES);
    const sizeScale = 0.75 + (Math.min(W, 900) / 900) * 0.35;
    const spin = t * P.rotationSpeed * 0.2;
    if (t > 2.6) introDone = true;

    for (const p of particles) {
      // Home position: a point on the wave field.
      let tx = p.hx * W + Math.cos(p.hy * P.waveCount * 1.7 + t * P.waveSpeed * 0.8 + p.phase) * P.waveAmplitude * unit * 0.55;
      let ty = p.hy * H + Math.sin(p.hx * P.waveCount * 2.1 + t * P.waveSpeed + p.phase * 0.3) * P.waveAmplitude * unit * 0.8;
      if (P.rotationSpeed) {
        const rx = tx - cx, ry = ty - cy;
        tx = cx + rx * Math.cos(spin) - ry * Math.sin(spin);
        ty = cy + rx * Math.sin(spin) + ry * Math.cos(spin);
      }
      if (environment && Number.isFinite(environment.anchorX) && Number.isFinite(environment.anchorY)) {
        const dx = tx - environment.anchorX, dy = ty - environment.anchorY;
        const distance = Math.hypot(dx, dy) || 1;
        const ripple = Math.sin(t * 0.72 - distance / Math.max(unit * 5, 1) + p.phase) * unit * 0.22;
        tx += (dx / distance) * ripple;
        ty += (dy / distance) * ripple;
      }
      if (attract) {
        const dx = p.x - px, dy = p.y - py;
        const d = Math.hypot(dx, dy) || 1;
        if (d < reach) {
          const pull = Math.pow(1 - d / reach, 0.6) * strength;
          const r = ring * (1 + p.ringJitter * 0.22);
          tx += (px + (dx / d) * r - tx) * pull;
          ty += (py + (dy / d) * r - ty) * pull;
        }
      }
      p.vx *= 0.9; p.vy *= 0.9; // click-burst momentum fades out
      p.x += (tx - p.x) * ease + p.vx;
      p.y += (ty - p.y) * ease + p.vy;

      let sx = p.x, sy = p.y, grow = 1;
      if (!introDone) {
        // Intro: everything assembles outward from the centre.
        grow = Math.min(1, Math.max(0, (t - p.delay * 0.9) / 1.3));
        grow = 1 - Math.pow(1 - grow, 3);
        sx = cx + (sx - cx) * grow;
        sy = cy + (sy - cy) * grow;
        if (grow <= 0) continue;
      }
      const z = p.hz * P.depthFactor;
      const radius = P.particleSize * 1.45 * p.size * (1 + z * 0.45) * sizeScale * grow;
      const dia = radius * (P.lightMode ? 2 : 4.6);
      const alpha = Math.min(1, P.ambient * (0.5 + 0.25 * (z + 1)) * grow);
      let environmentMix = 0;
      let environmentIndex = 0;
      if (environment && environmentSprites.length && environment.width > 0 && environment.height > 0) {
        const localX = (sx - environment.x) / environment.width;
        const localY = (sy - environment.y) / environment.height;
        if (localX >= 0 && localX <= 1 && localY >= 0 && localY <= 1) {
          const distance = Math.hypot((localX - 0.5) / 0.58, (localY - 0.5) / 0.58);
          environmentMix = Math.max(0, Math.min(1, (1.08 - distance) / 0.28));
          const col = Math.min(4, Math.floor(localX * 5));
          const row = Math.min(4, Math.floor(localY * 5));
          environmentIndex = row * 5 + col;
        }
      }
      ctx.globalAlpha = alpha * (1 - environmentMix);
      if (environmentMix < 1) ctx.drawImage(sprites[(p.tint + tintShift) % SPRITES], sx - dia / 2, sy - dia / 2, dia, dia);
      if (environmentMix > 0) {
        ctx.globalAlpha = alpha * environmentMix;
        ctx.drawImage(environmentSprites[environmentIndex] || environmentSprites[0], sx - dia / 2, sy - dia / 2, dia, dia);
      }
    }
    ctx.globalAlpha = 1;
  }

  function fit() {
    const r = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    if (w === W && h === H) return;
    W = w; H = h;
    D = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(W * D);
    canvas.height = Math.round(H * D);
    unit = Math.max(W, H) / 60;
    seed();
    if (still) { t = 3; introDone = true; for (let i = 0; i < 40; i++) step(0.016, true); }
  }

  const onMove = (e) => {
    const r = canvas.getBoundingClientRect();
    pointer.x = e.clientX - r.left;
    pointer.y = e.clientY - r.top;
    pointer.inside = pointer.x >= 0 && pointer.y >= 0 && pointer.x <= r.width && pointer.y <= r.height;
  };
  const onDown = (e) => {
    if (!P.clickBurst || !P.interactive) return;
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (x < 0 || y < 0 || x > r.width || y > r.height) return;
    const radius = P.magnetRadius * unit * 1.3;
    for (const p of particles) {
      const dx = p.x - x, dy = p.y - y;
      const d = Math.hypot(dx, dy) || 1;
      if (d < radius) {
        const push = (1 - d / radius) * unit * 0.5;
        p.vx += (dx / d) * push;
        p.vy += (dy / d) * push;
      }
    }
  };
  const onLeave = () => { pointer.inside = false; };

  fit();
  let raf = 0, visible = true, last = performance.now();
  const ro = window.ResizeObserver ? new ResizeObserver(fit) : null;
  ro?.observe(canvas);
  const io = window.IntersectionObserver ? new IntersectionObserver((entries) => { visible = entries[0].isIntersecting; }, { threshold: 0 }) : null;
  io?.observe(canvas);

  if (!still) {
    // Listening on window (not the canvas) lets the field react even though page copy sits on top of it.
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { passive: true });
    document.documentElement.addEventListener("mouseleave", onLeave);
    const frames = [];
    const loop = (now) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!visible || document.hidden) return;
      step(dt, false);
      if (introDone && quality > 0.35) {
        // Adaptive quality: if the average frame is slow, thin the field instead of stuttering.
        frames.push(dt);
        if (frames.length >= 45) {
          const avg = frames.reduce((a, b) => a + b, 0) / frames.length;
          frames.length = 0;
          if (avg > 0.026) { quality *= 0.7; seed(); }
        }
      }
    };
    raf = requestAnimationFrame(loop);
  }

  return {
    /** Tell the field where the page's main card sits (ripple) and which colours its photo holds (tint). */
    setEnvironment(region) {
      if (!region || !Number.isFinite(region.anchorX) || !Number.isFinite(region.anchorY)) {
        environment = null;
        environmentSprites = [];
        environmentPalette = null;
      } else {
        environment = { x: region.x, y: region.y, width: region.width, height: region.height, anchorX: region.anchorX, anchorY: region.anchorY };
        // Layout changes arrive often; the sprites only depend on the palette, so build them once per palette.
        if (region.palette !== environmentPalette) {
          environmentPalette = region.palette;
          environmentSprites = (region.palette || []).slice(0, 25).map((rgb) => makeSprite(rgb, P.lightMode, P.particleShape));
        }
      }
      if (still && W) step(0.016, true); // no animation loop in calm mode, so repaint the one still frame
    },
    destroy() {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown);
      document.documentElement.removeEventListener("mouseleave", onLeave);
      ro?.disconnect();
      io?.disconnect();
      canvas.remove();
    },
  };
}
