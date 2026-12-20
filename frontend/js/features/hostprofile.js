/* Small pieces shared by the event page (the "Hosted by" card) and the host's own page: the round picture and the
   contact and social links. Every link comes from what the host typed, so each one is checked again here before it
   becomes a clickable link: web links must be https, phone numbers are cut down to digits. */

import { h, icon } from "../core/dom.js";

const safeHttps = (url) => (typeof url === "string" && /^https:\/\/\S+$/i.test(url) ? url : null);

/** The host's picture, or their first letter on a coloured disc when they have none. */
export function avatar(name, logoUrl, { size = "md" } = {}) {
  const letter = h("span", { class: `avatar__letter`, "aria-hidden": "true" }, (name || "?").trim().charAt(0).toUpperCase());
  const el = h("span", { class: `avatar avatar--${size}` }, letter);
  const src = safeHttps(logoUrl) || (typeof logoUrl === "string" && logoUrl.startsWith("/uploads/") ? logoUrl : null);
  if (src) {
    const img = h("img", { src, alt: "", width: 96, height: 96, loading: "lazy", decoding: "async" });
    img.addEventListener("error", () => img.remove()); // a picture that fails to load leaves the letter
    el.append(img);
  }
  return el;
}

/** Website and social links, then email and phone, as a list. Empty fields are left out; returns null when nothing is set. */
export function hostLinks(host) {
  const rows = [
    [safeHttps(host.website_url), "globe", "Website"],
    [safeHttps(host.instagram_url), "external", "Instagram"],
    [safeHttps(host.facebook_url), "external", "Facebook"],
    [safeHttps(host.x_url), "external", "X"],
  ].filter(([href]) => href).map(([href, iconName, label]) =>
    h("li", null, h("a", { class: "chip-link", href, target: "_blank", rel: "noopener noreferrer" }, icon(iconName), label, h("span", { class: "sr-only" }, " (opens in a new tab)"))));

  if (host.contact_email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(host.contact_email)) {
    rows.push(h("li", null, h("a", { class: "chip-link", href: `mailto:${host.contact_email}` }, icon("mail"), host.contact_email)));
  }
  const digits = (host.contact_phone || "").replace(/[^\d+]/g, "");
  if (digits.length >= 7) {
    rows.push(h("li", null, h("a", { class: "chip-link", href: `tel:${digits}` }, icon("phone"), host.contact_phone)));
  }
  return rows.length ? h("ul", { class: "chip-links" }, rows) : null;
}
