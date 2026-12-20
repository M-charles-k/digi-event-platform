/* The "how it works" steps fill in as the section scrolls through the screen. Without GSAP or with motion
   off, the HTML as written already shows every step as done and the line as full. */

import { $$ } from "../core/dom.js";
import { loadGsap } from "./gsap.js";

export async function mountHow(section) {
  if (!section) return;
  const gsap = await loadGsap("ScrollTrigger");
  if (!gsap) return;
  const steps = $$(".how__step", section);
  const rail = $$(".how__rail", section)[0];
  if (!rail || !steps.length) return;
  const paint = (p) => {
    rail.style.setProperty("--p", p.toFixed(3));
    steps.forEach((step, i) => step.classList.toggle("is-on", p >= i / (steps.length - 1) - 0.04));
  };
  paint(0);
  window.ScrollTrigger.create({
    trigger: section.querySelector(".how__steps"),
    start: "top 72%", end: "bottom 62%", scrub: 0.4,
    onUpdate: (self) => paint(self.progress),
  });
}
