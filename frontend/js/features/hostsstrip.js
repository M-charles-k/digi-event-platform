/* "Hosts on digi": a row of round host pictures above the footer, each a link to that host's page. It only lists hosts
   who have a public page and something coming up, so it never shows a host with nothing to book. Nothing is drawn when
   there are none (or when the list can't load). The slow floating motion only runs when motion is on. */

import { api } from "../core/api.js";
import { h, icon } from "../core/dom.js";
import { avatar } from "./hostprofile.js";
import { reveal } from "../core/ui.js";

export async function mountHostsStrip(slot = document.getElementById("hosts-strip")) {
  if (!slot) return;
  let hosts;
  try { ({ hosts } = await api.get("/api/hosts")); } catch { return; }
  if (!hosts.length) return;
  const items = hosts.map((host, i) => {
    const mark = host.approved ? h("span", { class: "host-bubble__check" }, icon("check"), h("span", { class: "sr-only" }, "Approved host. ")) : null;
    const link = h("a", { class: "host-bubble", href: `/hosts/${encodeURIComponent(host.id)}` },
      h("span", { class: "host-bubble__pic" }, avatar(host.display_name, host.logo_url, { size: "md" }), mark),
      h("span", { class: "host-bubble__name" }, host.display_name),
      h("span", { class: "host-bubble__meta" }, `${host.upcoming} coming up`));
    link.style.setProperty("--i", String(i % 6));
    return h("li", null, link);
  });
  slot.replaceChildren(h("section", { class: "hosts-strip", "aria-labelledby": "hosts-strip-h", "data-reveal": true },
    h("div", { class: "container" },
      h("div", { class: "hosts-strip__head" },
        h("h2", { id: "hosts-strip-h" }, "Hosts on digi"),
        h("p", null, "The people putting events on right now. Open a host to see what is coming up.")),
      h("ul", { class: "hosts-strip__list" }, items))));
  reveal(slot);
}
