/* Stage 12: ready-to-edit promotional copy for an organizer's event. */
import { h, icon } from "../core/dom.js";
import { toast } from "../core/ui.js";
import { copyText } from "./organizer-shared.js";

const dateLine = (value) => {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Date to be announced";
  return new Intl.DateTimeFormat("en-KE", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Nairobi" }).format(date);
};
const timeLine = (value) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("en-KE", { hour: "numeric", minute: "2-digit", timeZone: "Africa/Nairobi" }).format(date) : "Time to be announced";
};

export function mountPromotionKit(root, event) {
  if (!root || !event) return;
  const url = `${location.origin}/events/${encodeURIComponent(event.id)}`;
  const title = String(event.title || "Our event").trim();
  const when = `${dateLine(event.start_date)} at ${timeLine(event.start_date)}`;
  const where = String(event.location || "Location details on the event page").trim();
  const description = String(event.description || "Join us for a memorable experience.").trim().replace(/\s+/g, " ").slice(0, 500);
  const packs = [
    { name: "Instagram / Facebook", text: `${title} is happening! 🎉\n\n${description}\n\n📅 ${when}\n📍 ${where}\n\nGet your ticket here: ${url}\n\nShare this with someone you'd love to see there!\n\n#DigiEvents #KenyaEvents` },
    { name: "WhatsApp invite", text: `Hey! I'd love to see you at ${title}.\n\n${description}\n\n📅 ${when}\n📍 ${where}\n\nTickets and details: ${url}\n\nHope you can make it!` },
    { name: "Professional / LinkedIn", text: `You're invited to ${title}.\n\n${description}\n\nDate: ${when}\nVenue: ${where}\n\nEvent details and tickets: ${url}\n\nFeel free to share with your network.` },
  ];
  const cards = packs.map((pack) => {
    const area = h("textarea", { class: "input promotion-kit__copy", rows: 6, readonly: true, "aria-label": `${pack.name} promotional text` });
    area.value = pack.text;
    const copy = h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: () => copyText(area.value, toast, `${pack.name} text copied.`) }, icon("copy"), "Copy text");
    return h("article", { class: "promotion-kit__card" }, h("div", { class: "promotion-kit__cardhead" }, h("h3", null, pack.name), copy), area);
  });
  const download = h("button", { class: "btn btn--primary btn--sm", type: "button", onclick: () => {
    const body = `DIGI EVENT PROMOTION KIT\n${title}\n${url}\n\n${packs.map((p) => `${p.name.toUpperCase()}\n${p.text}`).join("\n\n--------------------\n\n")}`;
    const blob = new Blob([body], { type: "text/plain;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const a = h("a", { href: objectUrl, download: `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "event"}-promotion-kit.txt` });
    document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(objectUrl);
    toast("Promotion kit downloaded.");
  } }, icon("download"), "Download all copy");
  const whatsapp = h("a", { class: "btn btn--ghost btn--sm", href: `https://wa.me/?text=${encodeURIComponent(packs[1].text)}`, target: "_blank", rel: "noopener noreferrer" }, icon("external"), "Open WhatsApp");
  root.hidden = false;
  root.replaceChildren(
    h("div", { class: "promotion-kit__intro" }, h("div", null, h("h2", null, "Promote your event"), h("p", null, "Ready-to-edit captions for your social channels. Check the details, personalise the wording, then copy or download.")),
      h("div", { class: "promotion-kit__actions" }, download, whatsapp)),
    h("div", { class: "promotion-kit__grid" }, cards),
    h("p", { class: "promotion-kit__note" }, "These are suggested captions, not scheduled posts. Digi does not publish to your social accounts. Always confirm event details before sharing.")
  );
}
