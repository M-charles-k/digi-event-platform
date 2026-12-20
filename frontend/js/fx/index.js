/* Mounts the three animations with the active theme's colours and remounts them when the
   appearance changes. The values passed here are the ones from the supplied usage; theme-driven
   values (colours, light mode, fade colour) come from CSS custom properties in tokens.css. */

import { fxConfig } from "../core/theme.js";
import { mountAntigravity } from "./antigravity.js";
import { mountCarousel } from "./circular-carousel.js";

/** Calls mount(config) now and again on every theme change, destroying the previous instance. */
function live(mount) {
  let instance = null;
  let environment = null;
  const run = () => { instance?.destroy(); instance = mount(fxConfig()); if (environment) instance?.setEnvironment?.(environment); };
  run();
  document.addEventListener("themechange", run);
  return { setEnvironment(value) { environment = value; instance?.setEnvironment?.(value); }, destroy() { document.removeEventListener("themechange", run); instance?.destroy(); instance = null; } };
}

const isNarrow = () => window.innerWidth < 640;

/** Particle field behind a section. `container` must be a positioned element with a height. */
export function antigravityField(container, overrides = {}) {
  return live((c) => mountAntigravity(container, {
    colors: c.agColors,
    lightMode: c.agLight,
    count: isNarrow() ? 420 : 700,
    magnetRadius: 16, ringRadius: 4, particleSize: 1.7, autoAnimate: true, colorMode: "random",
    colorSpeed: 0.05, particleShape: "sphere", particleVariance: 1, fieldStrength: 10, waveAmplitude: 1,
    waveCount: 8, waveSpeed: 0.4, rotationSpeed: 0, pulseSpeed: 6.7, depthFactor: 1, ambient: 0.88,
    lerpSpeed: 0.17, interactive: true, clickBurst: true, intro: true,
    ...overrides,
  }));
}

/** The ring of event cards. */
export function carousel(container, items, overrides = {}) {
  return live((c) => mountCarousel(container, {
    items,
    preset: "panorama", intro: "rise", cardWidth: isNarrow() ? 232 : 312, aspectRatio: 0.5625, speed: 1,
    captions: true, gap: 30, tilt: -2, curve: 1, perspective: 1800, autoplay: "step", interval: 3,
    direction: "left", momentum: 1, snap: true, pauseOnHover: true, focusOnClick: true, draggable: true,
    parallax: 0.3, stretch: 0.5, depthFade: 0.12, innerShade: 1, cornerRadius: 12,
    fadeColor: c.bg,
    ...overrides,
  }));
}
