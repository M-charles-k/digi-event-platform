import { addGlow } from "./glow.js";
import { digiMark } from "./brand.js";
import { h, icon } from "../core/dom.js";
import { fmtDay, fmtTime, fmtPrice, spotsText } from "../core/format.js";
import { eventImage } from "./art.js";
import { saveButton } from "../features/saved.js";

/** One event in the browse grid. `preview` renders a non-interactive copy (the host form's live preview). */
export function eventCard(event, { preview = false } = {}) {
  const spots = spotsText(event);
  const low = !event.sold_out && event.spots_left != null && spots.startsWith("Only");
  const status = event.sold_out ? "Sold out" : low ? spots : "";
  const free = Number(event.price) <= 0;
  const photo = eventImage(event);
  return addGlow(h("article", { class: `event-card${event.sold_out ? " is-sold-out" : ""}`, "data-reveal": preview ? null : true, "data-tilt": preview ? null : true },
    h("div", { class: "event-card__media" },
      h("img", { src: photo, alt: "", width: 640, height: 400, loading: "lazy", decoding: "async" }),
      h("span", { class: "badge" }, event.category || "Experience"),
      preview ? null : saveButton(event),
      status ? h("span", { class: `status${event.sold_out ? " status--out" : ""}` }, status) : null),
    h("div", { class: "event-card__body" },
      h("p", { class: "event-card__date" }, `${fmtDay(event.start_date)} · ${fmtTime(event.start_date)}`),
      h("h3", { class: "event-card__title" }, preview ? event.title : h("a", { href: `/events/${event.id}` }, event.title)),
      h("p", { class: "event-card__meta" }, icon("map-pin"), event.location || "Location to be announced"),
      h("div", { class: "event-card__foot" },
        h("span", { class: `price${free ? " price--free" : ""}` }, fmtPrice(event.price)),
        h("span", { class: "event-card__go", "aria-hidden": "true" }, "Details", icon("arrow-right"))))), photo, event.category);
}

/** The digi mark with its spark spinning, for places where we are waiting on something. */
export function digiLoader(text, { block = false } = {}) {
  return h("div", { class: `digi-loader${block ? " digi-loader--block" : ""}`, role: "status" },
    digiMark(), h("span", null, text));
}

export function skeletons(count) {
  // Match the real event-card silhouette so the grid does not jump when API data arrives.
  return Array.from({ length: count }, () => h("article", { class: "skeleton-card", "aria-hidden": "true" },
    h("div", { class: "skeleton-card__media" }),
    h("div", { class: "skeleton-card__body" },
      h("span", { class: "skeleton-card__line skeleton-card__line--short" }),
      h("span", { class: "skeleton-card__line skeleton-card__line--title" }),
      h("span", { class: "skeleton-card__line skeleton-card__line--meta" }),
      h("span", { class: "skeleton-card__line skeleton-card__line--foot" }))));
}

/** Friendly empty / error panel with an optional action. */
export function statePanel({ iconName = "sparkle", title, text, action }) {
  return h("div", { class: "state", role: "status" },
    h("span", { class: "state__icon" }, icon(iconName)),
    h("h2", null, title),
    text ? h("p", null, text) : null,
    action || null);
}
