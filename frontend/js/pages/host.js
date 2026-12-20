import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { h, icon, $, clear } from "../core/dom.js";
import { eventCard, statePanel } from "../ui/components.js";
import { avatar, hostLinks } from "../features/hostprofile.js";
import { reveal } from "../core/ui.js";
import { initSaved } from "../features/saved.js";
import { followButton, initFollows } from "../features/follow.js";
import { mountHostsStrip } from "../features/hostsstrip.js";
import { splitWords } from "../motion/split.js";
import { motionOK } from "../motion/env.js";
import { pageAtmosphere } from "../fx/atmosphere.js";

const hostId = location.pathname.split("/")[2];
const root = $("#host-root");

(async function init() {
  const user = await initShell();
  let found;
  try {
    [found] = await Promise.all([api.get(`/api/hosts/${encodeURIComponent(hostId)}`), initSaved(), initFollows()]);
  } catch (err) {
    clear(root).append(statePanel({
      iconName: "x", title: err.status === 404 ? "We couldn't find that host" : "This page didn't load",
      text: err.message,
      action: h("a", { class: "btn btn--primary btn--sm", href: "/" }, "Back to discover"),
    }));
    return;
  }
  render(found.host, found.events, found.past_events ?? [], user);
  void mountHostsStrip();
})();

function render(host, events, past, user) {
  const mine = Boolean(user) && user.id === host.id;
  document.title = `${host.display_name} | digi`;
  const links = hostLinks(host);
  const cover = host.cover_url
    ? h("div", { class: "host__cover" }, h("img", { src: host.cover_url, alt: "", width: 1200, height: 360 }))
    : h("div", { class: "host__cover host__cover--plain", "aria-hidden": "true" });

  const name = h("h1", null, host.display_name);
  if (motionOK()) splitWords(name);
  const grid = h("div", { class: "grid-events" }, events.map((e) => eventCard(e)));
  const followers = followerLine(host);
  const button = mine ? null : followButton(host, { initial: host.following });
  const meta = [host.approved ? approvedBadge() : null, followers.el, button].filter(Boolean);
  clear(root).append(
    h("article", { class: "host" },
      cover,
      h("header", { class: "host__head" },
        avatar(host.display_name, host.logo_url, { size: "lg" }),
        h("div", { class: "host__id" },
          name,
          meta.length ? h("div", { class: "host__meta" }, meta) : null,
          mine ? h("p", { class: "host__mine" }, "This is how guests see you. ", h("a", { href: "/organize/profile" }, "Edit your host page")) : null)),
      host.bio ? h("section", { class: "prose host__bio", "aria-labelledby": "host-about", "data-reveal": true },
        h("h2", { class: "sr-only", id: "host-about" }, `About ${host.display_name}`),
        h("p", null, host.bio)) : null,
      links),
    h("section", { class: "host__events", "aria-labelledby": "host-events-h" },
      h("h2", { id: "host-events-h" }, events.length ? `Coming up (${events.length})` : "Coming up"),
      events.length ? grid : statePanel({ iconName: "calendar", title: "Nothing coming up right now", text: `${host.display_name} hasn't got an upcoming event listed. Check back soon.` })),
    past.length ? h("section", { class: "host__events host__past", "aria-labelledby": "host-past-h" },
      h("h2", { id: "host-past-h" }, `Past events (${past.length})`),
      h("p", { class: "host__past-note" }, "What this host has run before. These have finished, so they can't be booked."),
      h("div", { class: "grid-events" }, past.map((e) => pastCard(e)))) : null);
  reveal(root);
  // The cover photo (when there is one) blooms behind the page; without it the particles still ripple around the host.
  pageAtmosphere()?.setEvent(host.cover_url || null, root.querySelector(".host__cover img") ? root.querySelector(".host__cover") : root.querySelector(".host__head"));
}

/** The badge an admin's approval earns. Hosts from before approvals existed don't have it until an admin approves them. */
function approvedBadge() {
  return h("span", { class: "approved", title: "A member of the digi team approved this host." }, icon("check"), "Approved host");
}

/** "12 followers", kept up to date as the visitor follows or unfollows. Nothing is shown for a host with no followers yet. */
function followerLine(host) {
  let count = host.follower_count ?? 0;
  const base = host.following ? count - 1 : count; // followers other than this visitor
  const el = h("p", { class: "host__followers" });
  const paint = (following) => {
    const n = base + (following ? 1 : 0);
    el.textContent = `${n} follower${n === 1 ? "" : "s"}`;
    el.hidden = n === 0;
  };
  paint(Boolean(host.following));
  document.addEventListener("follows:change", (e) => { if (e.detail.id === host.id) paint(e.detail.following); });
  return { el };
}

/** A card for an event that has finished: same look, muted, marked "Finished". */
function pastCard(event) {
  const card = eventCard(event);
  card.classList.add("is-past");
  card.querySelector(".event-card__media")?.append(h("span", { class: "status status--out" }, "Finished"));
  return card;
}
