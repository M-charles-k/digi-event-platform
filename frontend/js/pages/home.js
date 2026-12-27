import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { h, icon, $, clear } from "../core/dom.js";
import { fmtDay, fmtTime, countdown } from "../core/format.js";
import { eventImage } from "../ui/art.js";
import { eventCard, skeletons, statePanel } from "../ui/components.js";
import { reveal } from "../core/ui.js";
import { carousel } from "../fx/index.js";
import { mountAtmosphere } from "../fx/atmosphere.js";
import { addGlow } from "../ui/glow.js";
import { splitWords } from "../motion/split.js";
import { loadGsap } from "../motion/gsap.js";
import { mountHow } from "../motion/how.js";
import { motionOK } from "../motion/env.js";
import { rollNumber } from "../motion/numroll.js";
import { categoryIcon, categoryOrder } from "../ui/categories.js";
import { buildPicks, freeEvents, surpriseDeck } from "../features/collections.js";
import { openSurprise } from "../features/surprise.js";
import { initSaved, savedIds } from "../features/saved.js";
import { mountSpotlight } from "../features/spotlight.js";
import { mountHostsStrip } from "../features/hostsstrip.js";

const ALL = "All events";
const PICKS_SHOWN = 3;

const params = new URLSearchParams(location.search);
const state = {
  events: [],
  category: params.get("category") || ALL,
  query: params.get("q") || "",
  when: ["any", "today", "weekend", "week"].includes(params.get("when")) ? params.get("when") : "any",
  price: ["all", "free", "paid"].includes(params.get("price")) ? params.get("price") : "all",
  sort: ["soonest", "price-low", "price-high"].includes(params.get("sort")) ? params.get("sort") : "soonest",
  pick: null, picks: [], pickExpanded: new Set(),
};
const cardEls = new Map(); // event id -> its card, built once so filtering can glide them around
let ringFx = null;
let firstRender = true;
let gsapLib = null; // set once GSAP (with Flip) has loaded; filtering falls back to an instant change without it

splitWords($(".hero h1[data-split]"));
const atmosphere = mountAtmosphere($(".hero"), { variant: "hero" });
initShell();
loadEvents();
mountHow($("#how"));
void mountHostsStrip();
loadGsap("Flip").then((g) => { gsapLib = g; });
document.addEventListener("saved:change", onSavedChange);

async function loadEvents() {
  const grid = $("#grid");
  clear(grid).append(...skeletons(6));
  clear($("#grid-state"));
  $("#results-note").textContent = "";
  try {
    // The saved list (if this visitor has one) loads alongside, so the hearts are right the first time they are drawn.
    [{ events: state.events }] = await Promise.all([api.get("/api/events"), initSaved()]);
  } catch (err) {
    clear(grid).append(statePanel({
      iconName: "x", title: "We couldn't load events",
      text: err.message,
      action: h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: loadEvents }, "Try again"),
    }));
    return;
  }
  if (state.category !== ALL && !state.events.some((e) => e.category === state.category)) state.category = ALL; // a stale link
  $("#q").value = state.query;
  $("#q-clear").hidden = !state.query;
  buildSearch();
  renderFacts();
  renderCategories();
  renderPicks();
  if (state.events.length) void mountSpotlight({ section: $("#spotlight"), tabs: $("#spotlight-tabs"), panel: $("#spot-grid"), gsap: () => gsapLib });
  renderNextUp();
  renderRing();
  renderGrid();
  wireSurprise();
}

/* ---------- Surprise me: a shuffled deck of what is coming up that the visitor has not saved ---------- */
function wireSurprise() {
  const button = $("#surprise");
  button.hidden = surpriseDeck(state.events, { saved: savedIds() }).length < 2;
  button.onclick = () => openSurprise(surpriseDeck(state.events, { saved: savedIds() }));
}

/* ---------- What is on right now (the line under the hero buttons) ---------- */

function renderFacts() {
  const list = $("#hero-facts");
  clear(list);
  const total = state.events.length;
  const kinds = new Set(state.events.map((e) => e.category).filter(Boolean)).size;
  const free = freeEvents(state.events).length;
  const facts = [
    [total, total === 1 ? "upcoming event" : "upcoming events"],
    kinds >= 2 ? [kinds, "categories"] : null,
    free >= 1 ? [free, "free to attend"] : null,
  ].filter(Boolean);
  list.hidden = total === 0;
  for (const [n, label] of facts) {
    const num = h("strong", null, String(n));
    list.append(h("li", null, num, label));
    if (motionOK()) { num._value = 0; num.textContent = "0"; rollNumber(num, n, String, 1100); }
  }
}

/* ---------- Categories ---------- */

function categoryCounts() {
  const counts = new Map();
  for (const e of state.events) if (e.category) counts.set(e.category, (counts.get(e.category) ?? 0) + 1);
  return [...counts].sort((a, b) => categoryOrder(a[0]) - categoryOrder(b[0]) || a[0].localeCompare(b[0]));
}

function renderCategories() {
  const section = $("#categories");
  const counts = categoryCounts();
  section.hidden = counts.length < 2; // one category is not worth a menu
  const wrap = clear($("#cats"));
  if (section.hidden) return;
  const tile = (label, iconName, n) => h("button", {
    class: "cat", type: "button", "aria-pressed": String(label === state.category), "data-category": label,
    onclick: () => selectCategory(label, { scroll: true }),
  },
  h("span", { class: "cat__icon" }, icon(iconName)),
  h("span", { class: "cat__text" }, h("span", { class: "cat__name" }, label === ALL ? "All events" : label), h("span", { class: "cat__count" }, `${n} event${n === 1 ? "" : "s"}`)));
  wrap.append(tile(ALL, "compass", state.events.length));
  for (const [name, n] of counts) wrap.append(tile(name, categoryIcon(name), n));
  reveal(section);
}

function syncCategories() {
  for (const tileEl of $("#cats").children) tileEl.setAttribute("aria-pressed", String(tileEl.dataset.category === state.category));
}

function selectCategory(label, { scroll = false } = {}) {
  state.category = state.category === label && label !== ALL ? ALL : label; // pressing the chosen one again shows everything
  syncCategories();
  renderGrid();
  syncUrl();
  if (scroll) $("#discover").scrollIntoView({ behavior: motionOK() ? "smooth" : "auto", block: "start" });
}

function syncUrl() {
  const next = new URLSearchParams();
  if (state.category !== ALL) next.set("category", state.category);
  if (state.query.trim()) next.set("q", state.query.trim());
  if (state.when !== "any") next.set("when", state.when);
  if (state.price !== "all") next.set("price", state.price);
  if (state.sort !== "soonest") next.set("sort", state.sort);
  const qs = next.toString();
  history.replaceState(null, "", location.pathname + (qs ? `?${qs}` : ""));
}

/* ---------- Quick picks: this weekend, selling fast, free, just added, saved ---------- */

function renderPicks() {
  state.picks = buildPicks(state.events, { saved: savedIds() });
  const section = $("#picks");
  section.hidden = state.picks.length === 0;
  if (section.hidden) { state.pick = null; return; }
  if (!state.picks.some((p) => p.key === state.pick)) state.pick = defaultPick();
  drawPickTabs();
  drawPickPanel();
  reveal(section);
}

function drawPickTabs() {
  const tabs = clear($("#picks-tabs"));
  state.picks.forEach((p) => {
    const on = p.key === state.pick;
    tabs.append(h("button", {
      class: "chip", type: "button", role: "tab", id: `tab-${p.key}`, "aria-selected": String(on), "aria-controls": "picks-grid", tabindex: on ? "0" : "-1",
      "data-pick": p.key, onclick: () => choosePick(p.key),
      onkeydown: (e) => pickKeys(e),
    }, p.label, h("span", { class: "chip__n" }, String(p.events.length))));
  });
}

function pickKeys(e) {
  const keys = state.picks.map((p) => p.key);
  const i = keys.indexOf(state.pick);
  const next = { ArrowRight: (i + 1) % keys.length, ArrowLeft: (i - 1 + keys.length) % keys.length, Home: 0, End: keys.length - 1 }[e.key];
  if (next == null) return;
  e.preventDefault();
  choosePick(keys[next]);
  $(`#tab-${keys[next]}`)?.focus();
}

function choosePick(key) {
  if (key === state.pick) return;
  state.pick = key;
  state.picks = buildPicks(state.events, { saved: savedIds() }); // fresh, so "Saved" reflects what was just hearted
  drawPickTabs();
  drawPickPanel({ animate: true });
}

function drawPickPanel({ animate = false } = {}) {
  const panel = clear($("#picks-grid"));
  const pick = state.picks.find((p) => p.key === state.pick);
  if (!pick) return;
  panel.setAttribute("aria-labelledby", `tab-${pick.key}`);
  const expanded = state.pickExpanded.has(pick.key);
  const shown = expanded ? pick.events : pick.events.slice(0, PICKS_SHOWN);
  const els = shown.map((e) => eventCard(e));
  panel.append(...els);
  if (pick.events.length > shown.length) {
    panel.append(h("div", { class: "picks__more" }, h("button", {
      class: "btn btn--ghost btn--sm", type: "button",
      onclick: () => { state.pickExpanded.add(pick.key); drawPickPanel(); $("#picks-grid .event-card:nth-child(" + (PICKS_SHOWN + 1) + ") a")?.focus(); },
    }, `Show all ${pick.events.length}`)));
  }
  reveal(panel);
  if (animate && gsapLib && motionOK()) gsapLib.from(els, { opacity: 0, y: 14, duration: 0.45, ease: "power2.out", stagger: 0.06, clearProps: "opacity,transform" });
}

/** The shelf to open first: the person’s own saved events if they have any, otherwise whichever shelf has the most to look at. */
function defaultPick() {
  if (state.picks[0].key === "saved") return "saved";
  return state.picks.reduce((best, p) => (p.events.length > best.events.length ? p : best)).key;
}

/** A heart was pressed somewhere. The shelf tabs follow along, but the cards you are looking at stay put. */
function onSavedChange() {
  if (!state.events.length) return;
  state.picks = buildPicks(state.events, { saved: savedIds() });
  const section = $("#picks");
  section.hidden = state.picks.length === 0;
  if (section.hidden) return;
  const stillThere = state.picks.some((p) => p.key === state.pick);
  if (!stillThere) state.pick = defaultPick();
  drawPickTabs();
  if (!stillThere) drawPickPanel(); // otherwise the cards you are looking at stay put; their hearts already follow along
}

/* ---------- Search ---------- */

function buildSearch() {
  const input = $("#q"), clearBtn = $("#q-clear");
  input.value = state.query;
  clearBtn.hidden = !state.query;
  $("#filter-when").value = state.when;
  $("#filter-price").value = state.price;
  $("#filter-sort").value = state.sort;
  input.addEventListener("input", () => {
    state.query = input.value;
    clearBtn.hidden = !state.query;
    renderGrid();
    syncUrl();
  });
  clearBtn.addEventListener("click", () => { input.value = ""; state.query = ""; clearBtn.hidden = true; renderGrid(); syncUrl(); input.focus(); });
  for (const [id, key] of [["#filter-when", "when"], ["#filter-price", "price"], ["#filter-sort", "sort"]]) {
    $(id).addEventListener("change", (event) => {
      state[key] = event.currentTarget.value;
      renderGrid();
      syncUrl();
    });
  }
}

function localDayStart(value = new Date()) {
  const day = new Date(value);
  day.setHours(0, 0, 0, 0);
  return day;
}

function dateMatches(iso, filter, now = new Date()) {
  if (filter === "any") return true;
  const start = new Date(iso);
  if (Number.isNaN(start.getTime())) return false;
  const today = localDayStart(now);
  if (filter === "today") {
    const tomorrow = new Date(today); tomorrow.setDate(tomorrow.getDate() + 1);
    return start >= today && start < tomorrow;
  }
  if (filter === "week") return start >= now && start <= new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  if (filter === "weekend") {
    const day = today.getDay(); // Sunday = 0, Saturday = 6
    const daysToSaturday = (6 - day + 7) % 7;
    const weekendStart = new Date(today);
    if (day !== 0) weekendStart.setDate(weekendStart.getDate() + daysToSaturday);
    const weekendEnd = new Date(weekendStart);
    weekendEnd.setDate(weekendEnd.getDate() + (day === 0 ? 1 : 2));
    return start >= weekendStart && start < weekendEnd;
  }
  return true;
}

function filtered() {
  const q = state.query.trim().toLowerCase();
  const list = state.events.filter((e) => {
    const inCategory = state.category === ALL || (e.category || "").toLowerCase() === state.category.toLowerCase();
    const matches = !q || [e.title, e.description, e.location, e.category].some((v) => String(v || "").toLowerCase().includes(q));
    const price = Number(e.price) || 0;
    const priceMatches = state.price === "all" || (state.price === "free" ? price <= 0 : price > 0);
    return inCategory && matches && priceMatches && dateMatches(e.start_date, state.when);
  });
  if (state.sort === "price-low") list.sort((a, b) => (Number(a.price) || 0) - (Number(b.price) || 0) || a.start_date.localeCompare(b.start_date));
  else if (state.sort === "price-high") list.sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0) || a.start_date.localeCompare(b.start_date));
  else list.sort((a, b) => a.start_date.localeCompare(b.start_date));
  return list;
}

function renderGrid() {
  const grid = $("#grid");
  const slot = clear($("#grid-state"));
  const list = filtered();
  const note = $("#results-note");
  if (!state.events.length) {
    note.textContent = "";
    clear(grid);
    cardEls.clear();
    slot.append(statePanel({
      iconName: "calendar", title: "No upcoming events yet",
      text: "Be the first to put something on the calendar.",
      action: h("a", { class: "btn btn--primary btn--sm", href: "/organize" }, "Host an event"),
    }));
    return;
  }
  if (firstRender) {
    // Every card is built once and kept; filtering only shows or hides them.
    clear(grid);
    for (const event of state.events) {
      const el = eventCard(event);
      cardEls.set(event.id, el);
      grid.append(el);
    }
    reveal(grid);
  }
  const show = new Set(list.map((e) => e.id));
  const apply = () => {
    for (const [id, el] of cardEls) el.style.display = show.has(id) ? "" : "none";
    // Re-append visible cards in the selected order without rebuilding their controls or saved state.
    for (const event of list) {
      const card = cardEls.get(event.id);
      if (card) grid.append(card);
    }
  };
  if (firstRender || !gsapLib) apply();
  else glide(apply);
  firstRender = false;

  const filters = state.category !== ALL || state.query.trim() || state.when !== "any" || state.price !== "all";
  const descriptions = [];
  if (state.category !== ALL) descriptions.push(state.category);
  if (state.when === "today") descriptions.push("today");
  if (state.when === "weekend") descriptions.push("this weekend");
  if (state.when === "week") descriptions.push("in the next 7 days");
  if (state.price === "free") descriptions.push("free entry");
  if (state.price === "paid") descriptions.push("paid entry");
  const orderLabel = state.sort === "price-low" ? "lowest price first" : state.sort === "price-high" ? "highest price first" : "soonest first";
  $("#discover-sub").textContent = `${descriptions.length ? descriptions.join(" · ") + " · " : "Everything on the calendar · "}${orderLabel}.`;
  if (!list.length) {
    note.textContent = "No events match.";
    slot.append(statePanel({
      iconName: "search", title: "No events found just yet.",
      text: "Try a different search or choose another category.",
      action: h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: resetFilters }, "Clear filters"),
    }));
    return;
  }
  note.textContent = `${list.length} event${list.length === 1 ? "" : "s"}${filters ? " match" : ""}`;
}

/** Cards that stay move smoothly to their new place; new ones fade in, removed ones fade out (GSAP Flip). */
function glide(apply) {
  const { gsap, Flip } = window;
  const els = [...cardEls.values()];
  Flip.killFlipsOf(els);
  const before = Flip.getState(els);
  apply();
  Flip.from(before, {
    duration: 0.6, ease: "power3.inOut", absolute: true, stagger: 0.03,
    onEnter: (entering) => gsap.fromTo(entering, { opacity: 0, scale: 0.92 }, { opacity: 1, scale: 1, duration: 0.45, delay: 0.15 }),
    onLeave: (leaving) => gsap.to(leaving, { opacity: 0, scale: 0.92, duration: 0.3 }),
  });
}

function resetFilters() {
  state.category = ALL; state.query = ""; state.when = "any"; state.price = "all"; state.sort = "soonest";
  $("#q").value = ""; $("#q-clear").hidden = true;
  $("#filter-when").value = state.when;
  $("#filter-price").value = state.price;
  $("#filter-sort").value = state.sort;
  syncCategories(); renderGrid(); syncUrl();
}

/* ---------- Hero card, the ring, the organiser band ---------- */

function renderNextUp() {
  const slot = clear($("#nextup"));
  const event = state.events[0];
  if (!event) return;
  const photo = eventImage(event);
  const card = addGlow(h("article", { class: "nextup", "data-tilt": true },
    h("div", { class: "nextup__media" }, h("img", { src: photo, alt: "", width: 640, height: 360, decoding: "async" })),
    h("div", { class: "nextup__body" },
      h("p", { class: "nextup__label" }, "Next up"),
      h("h2", { class: "nextup__title" }, h("a", { href: `/events/${event.id}` }, event.title)),
      h("p", { class: "nextup__meta" }, `${fmtDay(event.start_date)} · ${fmtTime(event.start_date)}${event.location ? " · " + event.location : ""}`),
      h("p", { class: "nextup__count" }, countdown(event.start_date, event.end_date)))), photo, event.category);
  slot.append(card);
  atmosphere?.setEvent(photo, card);
  const count = card.querySelector(".nextup__count");
  setInterval(() => { count.textContent = countdown(event.start_date, event.end_date); }, 30000);
}

function renderRing() {
  const section = $("#ahead");
  ringFx?.destroy();
  ringFx = null;
  const upcoming = state.events.slice(0, 8);
  if (upcoming.length < 3) { section.hidden = true; return; }
  section.hidden = false;
  const items = upcoming.map((e) => ({
    src: eventImage(e),
    title: e.title,
    subtitle: `${fmtDay(e.start_date)}${e.location ? " · " + e.location : ""}`,
    href: `/events/${e.id}`,
  }));
  ringFx = carousel($("#ring"), items, { label: "Upcoming events" });
}
