/* Loads GSAP (self-hosted in js/vendor/gsap, because the Content-Security-Policy only allows our own origin)
   on demand. Resolves to window.gsap, or null when motion is off or the files fail to load, so every caller
   has one fallback path: do the same thing without animation. */

import { motionOK } from "./env.js";

const FILES = {
  core: "/js/vendor/gsap/gsap.min.js",
  ScrollTrigger: "/js/vendor/gsap/ScrollTrigger.min.js",
  Flip: "/js/vendor/gsap/Flip.min.js",
};
const pending = new Map();

function load(src) {
  if (!pending.has(src)) {
    pending.set(src, new Promise((resolve, reject) => {
      const el = document.createElement("script");
      el.src = src;
      el.async = true;
      el.onload = resolve;
      el.onerror = () => reject(new Error(`Could not load ${src}`));
      document.head.append(el);
    }));
  }
  return pending.get(src);
}

/** loadGsap("ScrollTrigger", "Flip") -> window.gsap with those plugins registered, or null. */
export async function loadGsap(...plugins) {
  if (!motionOK()) return null;
  try {
    await load(FILES.core);
    await Promise.all(plugins.map((name) => load(FILES[name])));
    window.gsap.registerPlugin(...plugins.map((name) => window[name]));
    return window.gsap;
  } catch {
    return null;
  }
}
