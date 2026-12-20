/* The living backdrop. Every page opens on it, so the site feels like one place.

   Back to front: the portal (the page's photo, blooming around its main card), the drifting particle field,
   and on the landing hero a scrim that keeps the headline readable (that one lives in index.html).

   A page opts in with data-atmos on <main>:
     band  a field behind the top of the page            (content pages)
     soft  the same, thinner and not interactive           (work screens: admin, door, organise)
     fill  a field behind the whole screen                 (sign-in style pages)
   The landing page mounts its hero with variant "hero". Pages that have a main card or a photo then call
   pageAtmosphere().setAnchor(card) or .setEvent(photoUrl, card). Reduced motion and Calm motion get one still frame. */

import { h } from "../core/dom.js";
import { antigravityField } from "./index.js";
import { mountEventEnvironment } from "./event-environment.js";

const narrow = () => window.innerWidth < 640;

const FIELD = {
  hero: () => ({}),
  fill: () => ({ count: narrow() ? 260 : 420, ambient: 0.75 }),
  band: () => ({ count: narrow() ? 120 : 240, ambient: 0.6 }),
  soft: () => ({ count: narrow() ? 70 : 130, ambient: 0.45, interactive: false, clickBurst: false }),
};

let current = null;

/** The backdrop mounted on this page, if any. */
export const pageAtmosphere = () => current;

export function mountAtmosphere(host, { variant = "band" } = {}) {
  if (!host) return null;
  const kind = FIELD[variant] ? variant : "band";
  const portal = h("div", { class: "atmos__portal" });
  const field = h("div", { class: "atmos__field" });
  const layer = h("div", { class: `atmos atmos--${kind}`, "aria-hidden": "true" }, portal, field);
  host.classList.add("has-atmos");
  host.prepend(layer);

  const fx = antigravityField(field, FIELD[kind]());
  const environment = mountEventEnvironment(layer, portal, (region) => fx.setEnvironment(region));
  const atmosphere = {
    setEvent: environment.setEvent,
    setAnchor: environment.setAnchor,
    destroy() {
      environment.destroy();
      fx.destroy();
      layer.remove();
      host.classList.remove("has-atmos");
      if (current === atmosphere) current = null;
    },
  };
  current ??= atmosphere;
  return atmosphere;
}

/** Mounts the backdrop on <main data-atmos="…"> once. Safe to call from several places. */
export function mountPageAtmosphere() {
  if (current) return current;
  const host = document.querySelector("[data-atmos]");
  return host ? mountAtmosphere(host, { variant: host.dataset.atmos || "band" }) : null;
}
