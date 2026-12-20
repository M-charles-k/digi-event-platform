/* The home page's Featured / Trending / For you / Near you tabs. The lists come from GET /api/home, which works them
   out from real bookings, saves, follows and the town in the person's profile (see backend/src/home.js). Featured and
   Trending only appear when they have something in them; For you and Near you always do, so people can find them, and
   explain what to do when they are empty. If the lists can't load, the section is simply left out. */

import { api } from "../core/api.js";
import { h, clear } from "../core/dom.js";
import { eventCard, statePanel } from "../ui/components.js";
import { reveal } from "../core/ui.js";
import { motionOK } from "../motion/env.js";

const SHOWN = 3;
const here = () => encodeURIComponent(location.pathname + location.search);

export async function mountSpotlight({ section, tabs, panel, gsap = () => null }) {
  let home;
  try { home = await api.get("/api/home"); } catch { section.hidden = true; return; }

  const signedIn = home.for_you.signed_in;
  const location_ = home.near_you.location;
  const all = [
    { key: "featured", label: "Featured", items: home.featured.map((x) => ({ event: x.event })), show: home.featured.length > 0, sub: "Chosen by the digi team." },
    { key: "trending", label: "Trending", items: home.trending.map((x) => ({ event: x.event, note: `${x.booked_this_week} booked this week` })), show: home.trending.length > 0, sub: "Most tickets booked in the last 7 days." },
    { key: "for-you", label: "For you", items: home.for_you.items.map((x) => ({ event: x.event, note: x.reason })), show: true, sub: "From hosts you follow, and more of what you book or save.", empty: forYouEmpty },
    { key: "near-you", label: "Near you", items: home.near_you.items.map((x) => ({ event: x.event })), show: true, sub: location_ ? `Events whose place matches “${location_}”.` : "Events whose place matches the town in your profile.", empty: nearEmpty },
  ].filter((t) => t.show);

  section.hidden = false;
  let current = (all.find((t) => t.items.length) ?? all[0]).key;
  const expanded = new Set();

  function forYouEmpty() {
    if (!signedIn) return statePanel({ iconName: "heart", title: "Sign in to see events picked for you", text: "Follow hosts, and book or save events, and the ones you are likely to enjoy show up here.", action: h("a", { class: "btn btn--primary btn--sm", href: `/login?redirect=${here()}` }, "Sign in") });
    return statePanel({ iconName: "heart", title: "Nothing picked for you yet", text: "Follow a host, or book or save an event, and the ones you are likely to enjoy show up here." });
  }

  function nearEmpty() {
    if (!signedIn) return statePanel({ iconName: "map-pin", title: "Sign in to see events near you", text: "Add your town or area to your profile and we show events held there.", action: h("a", { class: "btn btn--primary btn--sm", href: `/login?redirect=${here()}` }, "Sign in") });
    if (!location_) return statePanel({ iconName: "map-pin", title: "Add your town to see events near you", text: "Your town or area is only visible to you. We use it to match events held in the same place.", action: h("a", { class: "btn btn--primary btn--sm", href: "/profile" }, "Add your town") });
    return statePanel({ iconName: "map-pin", title: `Nothing in ${location_} right now`, text: "Check back soon, or browse everything coming up below." });
  }

  function drawTabs() {
    const bar = clear(tabs);
    all.forEach((t) => {
      const on = t.key === current;
      bar.append(h("button", {
        class: "chip", type: "button", role: "tab", id: `spot-tab-${t.key}`, "aria-selected": String(on), "aria-controls": "spot-grid", tabindex: on ? "0" : "-1",
        onclick: () => choose(t.key), onkeydown: keys,
      }, t.label, t.items.length ? h("span", { class: "chip__n" }, String(t.items.length)) : null));
    });
  }

  function keys(e) {
    const order = all.map((t) => t.key);
    const i = order.indexOf(current);
    const next = { ArrowRight: (i + 1) % order.length, ArrowLeft: (i - 1 + order.length) % order.length, Home: 0, End: order.length - 1 }[e.key];
    if (next == null) return;
    e.preventDefault();
    choose(order[next]);
  }

  /** Switch tabs. The tab bar is redrawn, so keyboard focus is put back on the chosen tab. */
  function choose(key) {
    if (key === current) return;
    const hadFocus = tabs.contains(document.activeElement);
    current = key;
    drawTabs();
    drawPanel(true);
    if (hadFocus) document.getElementById(`spot-tab-${key}`)?.focus();
  }

  function drawPanel(animate = false) {
    const tab = all.find((t) => t.key === current);
    const grid = clear(panel);
    grid.setAttribute("aria-labelledby", `spot-tab-${tab.key}`);
    document.getElementById("spotlight-sub").textContent = tab.sub;
    if (!tab.items.length) { grid.className = ""; grid.append(tab.empty ? tab.empty() : statePanel({ iconName: "sparkle", title: "Nothing here yet" })); return; }
    grid.className = "grid-events";
    const shown = expanded.has(tab.key) ? tab.items : tab.items.slice(0, SHOWN);
    const cards = shown.map(({ event, note }) => {
      const card = eventCard(event);
      if (note) card.querySelector(".event-card__body")?.prepend(h("p", { class: "event-card__why" }, note));
      return card;
    });
    grid.append(...cards);
    if (tab.items.length > shown.length) {
      grid.append(h("div", { class: "picks__more" }, h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: () => { expanded.add(tab.key); drawPanel(); } }, `Show all ${tab.items.length}`)));
    }
    reveal(grid);
    const g = gsap();
    if (animate && g && motionOK()) g.from(cards, { opacity: 0, y: 14, duration: 0.45, ease: "power2.out", stagger: 0.06, clearProps: "opacity,transform" });
  }

  drawTabs();
  drawPanel();
  reveal(section);
}
