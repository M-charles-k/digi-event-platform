/* CircularCarousel: cards laid out on a 3D cylinder. Drag, arrow keys or buttons turn it; it
   can step on its own, and pauses whenever someone is interacting.

   Written in plain JavaScript (DOM + CSS 3D transforms, no libraries) to the prop names of the
   supplied <CircularCarousel /> usage. It is a re-implementation from that prop list, not the
   original component's source. Two readings to confirm against the original:
     - aspectRatio is width / height (0.5625 = 9:16 portrait posters; a 312px card is about 555px tall,
       which is why the supplied usage sits in a 560px-tall container)
     - presets: "panorama" (curved row) and "flat" are implemented; other names use panorama.

   mountCarousel(container, { items, label, ...props }) -> { destroy(), next(), prev() }
   items: [{ src, alt?, title, subtitle?, href? }]
   Reduced motion: no autoplay, no intro, instant moves. */

import { h, icon } from "../core/dom.js";

export const CAROUSEL_DEFAULTS = {
  preset: "panorama",
  intro: "rise", // "rise" | "fade" | "none"
  cardWidth: 312,
  aspectRatio: 0.5625,
  speed: 1,
  captions: true,
  gap: 30,
  tilt: -2,
  curve: 1,
  perspective: 1800,
  autoplay: "step", // "step" | "continuous" | "off"
  interval: 3,
  direction: "left",
  momentum: 1,
  snap: true,
  pauseOnHover: true,
  focusOnClick: true,
  draggable: true,
  parallax: 0.3,
  stretch: 0.5,
  fadeColor: "#000000",
  depthFade: 0.12,
  innerShade: 1,
  cornerRadius: 12,
  label: "Featured events",
};

const STEP_ANGLE = 0.31; // radians between neighbouring cards at curve = 1 (about 18 degrees)
const MAX_VISIBLE = 3.6; // cards further than this many slots from the centre are hidden
const reducedMotion = () => !document.documentElement.classList.contains("motion"); // device asked for less, or Calm motion is on
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const easeOut = (t) => 1 - Math.pow(1 - t, 3);

export function mountCarousel(container, userProps = {}) {
  const P = { ...CAROUSEL_DEFAULTS, ...userProps };
  const items = (P.items || []).filter((it) => it && it.src);
  const n = items.length;
  if (!n) return { destroy() {}, next() {}, prev() {} };

  const still = reducedMotion();
  const moves = n > 1;
  const dirSign = P.direction === "right" ? -1 : 1; // "left": cards travel left, so the next item arrives
  const autoplay = still || !moves ? "off" : P.autoplay === true ? "step" : P.autoplay || "off";

  // Fewer than ~7 items would leave gaps in the ring, so they repeat (copies are hidden from assistive tech).
  const reps = Math.max(1, Math.ceil(7 / n));
  const total = n * reps;

  const root = h("div", {
    class: "cc",
    role: "region",
    "aria-roledescription": "carousel",
    "aria-label": P.label,
  });
  root.style.setProperty("--cc-fade", P.fadeColor);
  const stage = h("div", { class: "cc__stage" });
  const ring = h("div", { class: "cc__ring" });
  stage.append(ring);
  root.append(stage);

  const cards = [];
  for (let i = 0; i < total; i++) {
    const item = items[i % n];
    const clone = i >= n;
    const img = h("img", { class: "cc__img", src: item.src, alt: "", draggable: "false", loading: "lazy", decoding: "async" });
    const link = item.href
      ? h("a", { class: "cc__link", href: item.href, "aria-label": [item.title, item.subtitle].filter(Boolean).join(", "), tabindex: clone ? "-1" : null }, img)
      : h("div", { class: "cc__link" }, img);
    const shade = h("div", { class: "cc__shade" });
    const el = h("figure", clone
      ? { class: "cc__card", "aria-hidden": "true" }
      : { class: "cc__card", role: "group", "aria-roledescription": "slide", "aria-label": `${i + 1} of ${n}` }, link, shade);
    ring.append(el);
    cards.push({ i, el, img, shade, link, off: false });
  }

  let captionTitle, captionSub, caption;
  if (P.captions) {
    captionTitle = h("p", { class: "cc__title" });
    captionSub = h("p", { class: "cc__sub" });
    caption = h("div", { class: "cc__caption", "aria-live": "off", "aria-atomic": "true" }, captionTitle, captionSub);
    root.append(caption);
  }

  let btnPrev, btnNext, btnPlay;
  if (moves) {
    btnPrev = h("button", { class: "icon-btn", type: "button", "aria-label": "Previous" }, icon("chevron-left"));
    btnNext = h("button", { class: "icon-btn", type: "button", "aria-label": "Next" }, icon("chevron-right"));
    const controls = h("div", { class: "cc__controls" }, btnPrev);
    if (autoplay !== "off") {
      btnPlay = h("button", { class: "icon-btn", type: "button", "aria-pressed": "false", "aria-label": "Pause automatic rotation" }, icon("pause"));
      controls.append(btnPlay);
    }
    controls.append(btnNext);
    root.append(controls);
  }
  container.append(root);

  // ---- geometry (recomputed on resize) ----
  let cardW = P.cardWidth, cardH = cardW / P.aspectRatio, step = cardW + P.gap;
  function measure() {
    const w = container.clientWidth || root.clientWidth || 800;
    cardW = Math.min(P.cardWidth, w * 0.7);
    cardH = cardW / P.aspectRatio;
    step = cardW + P.gap * (cardW / P.cardWidth);
    stage.style.setProperty("--cc-stage-h", `${Math.round(cardH + 8)}px`);
    stage.style.perspective = `${P.perspective}px`;
    ring.style.transform = `rotateZ(${P.tilt}deg)`;
    for (const c of cards) {
      c.el.style.width = `${cardW}px`;
      c.el.style.height = `${cardH}px`;
      c.el.style.borderRadius = `${P.cornerRadius}px`;
    }
    render();
  }

  // ---- state ----
  let pos = 0; // fractional index of the card at the centre
  let target = 0;
  let raf = 0, last = 0, introStart = null, introDone = P.intro === "none" || still;
  let dragging = false, userPaused = false, hovering = false, focused = false, visible = true;
  let timer = 0, suppressClick = false;
  let shownIndex = -1;

  const wrap = (d) => { d = ((d % total) + total) % total; return d > total / 2 ? d - total : d; };

  function render() {
    const flat = P.preset === "flat" || P.curve <= 0.001;
    const R = flat ? 0 : step / (STEP_ANGLE * P.curve);
    for (const c of cards) {
      const d = wrap(c.i - pos);
      const ad = Math.abs(d);
      if (ad > MAX_VISIBLE) {
        if (!c.off) { c.el.classList.add("is-off"); c.off = true; }
        continue;
      }
      if (c.off) { c.el.classList.remove("is-off"); c.off = false; }
      const theta = flat ? 0 : clamp(d * STEP_ANGLE * P.curve, -1.35, 1.35);
      const x = flat ? d * step : R * Math.sin(theta);
      const z = flat ? -ad * 60 : R * (Math.cos(theta) - 1);
      const scale = 1 + 0.16 * P.stretch * Math.max(0, 1 - ad);
      let opacity = 1 - clamp((ad - 2.6) / (MAX_VISIBLE - 2.6), 0, 1);
      let rise = 0;
      if (!introDone) {
        const t = introStart == null ? 0 : clamp(((performance.now() - introStart) / 1000 - ad * 0.09) / 0.75, 0, 1);
        const e = easeOut(t);
        opacity *= e;
        rise = P.intro === "rise" ? (1 - e) * 90 : 0;
      }
      c.el.style.transform = `translate3d(${x - cardW / 2}px, ${-cardH / 2 + rise}px, ${z}px) rotateY(${theta}rad) scale(${scale})`;
      c.el.style.opacity = String(opacity);
      c.el.style.zIndex = String(Math.round(100 - ad * 10));
      c.shade.style.opacity = String(Math.min(0.9, Math.pow(ad, 1.2) * P.depthFade * 1.6 * P.innerShade));
      c.img.style.transform = `translateX(${(-d * P.parallax * 8).toFixed(2)}%)`;
    }
    const index = ((Math.round(pos) % n) + n) % n;
    if (P.captions && index !== shownIndex) {
      shownIndex = index;
      captionTitle.textContent = items[index].title || "";
      captionSub.textContent = items[index].subtitle || "";
    }
  }

  function frame(now) {
    raf = 0;
    const dt = Math.min(0.05, (now - (last || now)) / 1000);
    last = now;
    let busy = false;
    if (!introDone) {
      if (introStart != null) {
        if ((now - introStart) / 1000 > 0.75 + MAX_VISIBLE * 0.09 + 0.05) introDone = true; else busy = true;
      }
    }
    if (!dragging) {
      if (autoplay === "continuous" && isPlaying() && introDone) {
        pos += dirSign * dt * 0.28 * P.speed;
        target = pos;
        busy = true;
      } else if (pos !== target) {
        pos += (target - pos) * (1 - Math.exp(-dt * 6.5 * P.speed));
        if (Math.abs(target - pos) < 0.0008) pos = target;
        busy = true;
      }
    } else busy = true;
    render();
    if (busy) raf = requestAnimationFrame(frame); else last = 0;
  }
  const wake = () => { if (!raf) { last = 0; raf = requestAnimationFrame(frame); } };

  function goTo(value) {
    target = value;
    if (still) { pos = target; render(); } else wake();
    queueNext();
  }
  const move = (by) => goTo(Math.round(target) + by);
  const isPlaying = () => autoplay !== "off" && !userPaused && !dragging && visible && !document.hidden
    && !(P.pauseOnHover && hovering) && !focused;

  function updateLive() {
    if (caption) caption.setAttribute("aria-live", isPlaying() ? "off" : "polite");
  }
  function queueNext() {
    clearTimeout(timer);
    updateLive();
    if (autoplay !== "step" || !isPlaying() || !introDone) return;
    timer = setTimeout(() => { if (isPlaying()) move(dirSign); else queueNext(); }, Math.max(1, P.interval) * 1000);
  }

  // ---- input ----
  let dragStartX = 0, dragStartPos = 0, lastX = 0, lastT = 0, velocity = 0, moved = 0;
  if (P.draggable && moves) {
    stage.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      dragging = true; moved = 0; velocity = 0;
      dragStartX = lastX = e.clientX; dragStartPos = pos; lastT = performance.now();
      stage.classList.add("is-dragging");
      stage.setPointerCapture?.(e.pointerId);
      clearTimeout(timer);
      wake();
    });
    stage.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - dragStartX;
      moved = Math.max(moved, Math.abs(dx));
      pos = dragStartPos - dx / step;
      target = pos;
      const now = performance.now();
      const dt = Math.max(1, now - lastT) / 1000;
      velocity = 0.8 * velocity + 0.2 * (-(e.clientX - lastX) / step / dt);
      lastX = e.clientX; lastT = now;
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      stage.classList.remove("is-dragging");
      if (moved > 6) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); }
      const carry = clamp(velocity, -8, 8) * 0.25 * P.momentum;
      const dest = pos + carry;
      goTo(P.snap ? Math.round(dest) : dest);
    };
    stage.addEventListener("pointerup", end);
    stage.addEventListener("pointercancel", end);
  }

  ring.addEventListener("click", (e) => {
    if (suppressClick) { e.preventDefault(); return; }
    const card = cards.find((c) => c.el.contains(e.target));
    if (!card || !P.focusOnClick || !moves) return;
    const d = wrap(card.i - pos);
    if (Math.abs(d) > 0.5) { e.preventDefault(); goTo(Math.round(pos + d)); }
  });
  ring.addEventListener("focusin", (e) => {
    const card = cards.find((c) => c.el.contains(e.target));
    if (!card || !moves) return;
    const d = wrap(card.i - pos);
    if (Math.abs(d) > 0.5) goTo(Math.round(pos + d));
  });

  root.addEventListener("keydown", (e) => {
    if (!moves || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "ArrowRight") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); move(-1); }
  });
  btnPrev?.addEventListener("click", () => move(-1));
  btnNext?.addEventListener("click", () => move(1));
  btnPlay?.addEventListener("click", () => {
    userPaused = !userPaused;
    btnPlay.setAttribute("aria-pressed", String(userPaused));
    btnPlay.setAttribute("aria-label", userPaused ? "Resume automatic rotation" : "Pause automatic rotation");
    btnPlay.replaceChildren(icon(userPaused ? "play" : "pause"));
    queueNext();
    if (autoplay === "continuous") wake();
  });
  if (P.pauseOnHover) {
    root.addEventListener("pointerenter", (e) => { if (e.pointerType !== "touch") { hovering = true; queueNext(); } });
    root.addEventListener("pointerleave", () => { hovering = false; queueNext(); if (autoplay === "continuous") wake(); });
  }
  root.addEventListener("focusin", () => { focused = true; queueNext(); });
  root.addEventListener("focusout", (e) => { if (!root.contains(e.relatedTarget)) { focused = false; queueNext(); if (autoplay === "continuous") wake(); } });
  const onVisibility = () => { queueNext(); if (autoplay === "continuous") wake(); };
  document.addEventListener("visibilitychange", onVisibility);

  const ro = window.ResizeObserver ? new ResizeObserver(measure) : null;
  ro?.observe(container);
  measure();

  // Start the intro (and autoplay) once the carousel is actually on screen.
  const io = window.IntersectionObserver
    ? new IntersectionObserver((entries) => {
        visible = entries[0].isIntersecting;
        if (visible && introStart == null && !introDone) { introStart = performance.now(); wake(); }
        queueNext();
        if (visible && autoplay === "continuous") wake();
      }, { threshold: 0.25 })
    : null;
  if (io) io.observe(root); else { introDone = true; queueNext(); }
  if (!introDone && introStart == null) render(); // hold cards in their pre-intro pose until visible
  if (introDone) queueNext();
  // Autoplay waits for the intro to finish, so check back until it has.
  const introWatch = introDone ? 0 : setInterval(() => { if (introDone) { clearInterval(introWatch); queueNext(); } }, 300);

  return {
    next: () => move(1),
    prev: () => move(-1),
    destroy() {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      clearInterval(introWatch);
      ro?.disconnect();
      io?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      root.remove();
    },
  };
}
