/* "Share" on an event page. On a phone it opens the phone's own share sheet (that is where WhatsApp, Messages and
   the rest live). Elsewhere it opens a small menu: copy the link, WhatsApp, or email. Nothing is sent from here;
   each choice just hands the link to the app the person picked. */

import { h, icon } from "../core/dom.js";
import { fmtLongDate, fmtTime } from "../core/format.js";
import { copyText } from "./organizer-shared.js";
import { toast } from "../core/ui.js";

const shareUrl = (event) => `${location.origin}/events/${encodeURIComponent(event.id)}`;
const shareLine = (event) => `${event.title}: ${fmtLongDate(event.start_date)}, ${fmtTime(event.start_date)}${event.location ? `, ${event.location}` : ""}`;
const coarse = () => window.matchMedia?.("(pointer: coarse)").matches === true;

export function shareLinks(event) {
  const url = shareUrl(event);
  const line = shareLine(event);
  return {
    url,
    whatsapp: `https://wa.me/?text=${encodeURIComponent(`${line}\n${url}`)}`,
    email: `mailto:?subject=${encodeURIComponent(event.title)}&body=${encodeURIComponent(`${line}\n\n${url}`)}`,
  };
}

let nextId = 0;

/** The Share button and, where the phone has no share sheet, its menu. */
export function shareControl(event) {
  const links = shareLinks(event);
  const id = `share-menu-${++nextId}`;
  const button = h("button", { class: "btn btn--ghost btn--sm", type: "button", "aria-expanded": "false", "aria-controls": id }, icon("share"), "Share");
  const item = (tag, attrs, ...kids) => h(tag, { class: "share__item", ...attrs }, ...kids);
  const menu = h("div", { class: "share__menu", id, hidden: true, role: "group", "aria-label": "Share this event" },
    item("button", { type: "button", onclick: async () => { await copyText(links.url, toast, "Link copied."); close(); } }, icon("link"), "Copy link"),
    item("a", { href: links.whatsapp, target: "_blank", rel: "noopener noreferrer", onclick: () => close(false) }, icon("external"), "WhatsApp"),
    item("a", { href: links.email, onclick: () => close(false) }, icon("mail"), "Email"));
  const wrap = h("div", { class: "share" }, button, menu);

  function open() {
    menu.hidden = false;
    menu.classList.remove("share__menu--end");
    if (menu.getBoundingClientRect().right > document.documentElement.clientWidth - 8) menu.classList.add("share__menu--end"); // near the right edge: open towards the left
    button.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key);
  }
  function close(refocus = true) {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", away, true);
    document.removeEventListener("keydown", key);
    if (refocus) button.focus();
  }
  const away = (e) => { if (!wrap.contains(e.target)) close(false); };
  const key = (e) => { if (e.key === "Escape") close(); };

  button.addEventListener("click", async () => {
    if (navigator.share && coarse()) {
      try { await navigator.share({ title: event.title, text: shareLine(event), url: links.url }); }
      catch (err) { if (err?.name !== "AbortError") toast("Couldn’t open sharing. Try Copy link instead.", "error"); }
      return;
    }
    if (menu.hidden) { open(); menu.querySelector(".share__item")?.focus(); } else close();
  });
  return wrap;
}
