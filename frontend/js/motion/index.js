/* Starts the pointer effects shared by every page. Each one is a no-op on touch screens and whenever
   motion is off (reduced motion on the device, or Calm motion chosen in the footer). */

import { initTilt } from "./tilt.js";
import { initMagnet } from "./magnet.js";
import { initDock } from "./dock.js";
import { initPosterTransition } from "./transitions.js";
import { initSpotlight, initScrollBar } from "./extras.js";

export function initMotion() {
  initTilt();
  initMagnet();
  initDock();
  initPosterTransition();
  initSpotlight();
  initScrollBar();
}
