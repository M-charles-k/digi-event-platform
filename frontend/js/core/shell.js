/* Behaviour shared by every page: signed-in state in the header, mobile menu, appearance switcher,
   footer year and scroll reveals. Each page script imports this once. */

import { getUser, setUser, signOut } from "./session.js";
import { THEMES, currentTheme, nextTheme, setTheme } from "./theme.js";
import { reveal, toast } from "./ui.js";
import { initMotion } from "../motion/index.js";
import { scramble } from "../motion/scramble.js";
import { deviceWantsLess, isCalm, setCalm } from "../motion/env.js";
import { mountPageAtmosphere } from "../fx/atmosphere.js";
import { startBell } from "../features/bell.js";

function markCurrentPage() {
  const path = location.pathname.replace(/\/+$/, "") || "/";
  const first = path.split("/")[1] || "";
  const key = first === "" || first === "events" ? "home" : first; // /organize/events/… still belongs to "organize"
  for (const link of document.querySelectorAll("[data-nav]")) {
    if (link.dataset.nav === key) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  for (const link of document.querySelectorAll("[data-mobile-nav]")) {
    const mobileKey = link.dataset.mobileNav;
    const active = mobileKey === key || (mobileKey === "home" && key === "events");
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const staffPage = ["organize", "organize-event", "organize-form", "organize-profile", "admin", "door", "door-event", "staff-accept"].includes(key);
  document.documentElement.dataset.mobileWorkspace = staffPage ? "staff" : "customer";
}


function wireNavigationProgress() {
  const bar = document.querySelector("[data-route-progress]");
  if (!bar) return;
  const start = () => {
    bar.classList.remove("is-complete");
    bar.classList.add("is-active");
    bar.setAttribute("aria-hidden", "true");
  };
  document.addEventListener("click", (event) => {
    const link = event.target.closest("a[href]");
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (link.target || link.hasAttribute("download")) return;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || url.pathname === location.pathname && url.search === location.search && url.hash) return;
    if (url.pathname === location.pathname && url.search === location.search) return;
    start();
  }, { passive: true });
  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (form instanceof HTMLFormElement && form.method.toLowerCase() === "get") start();
  }, true);
  window.addEventListener("pageshow", () => {
    bar.classList.remove("is-active", "is-complete");
  });
}

function wireMenu() {
  const toggle = document.querySelector(".menu-toggle");
  const nav = document.getElementById("site-nav");
  if (!toggle || !nav) return;
  const setOpen = (open) => {
    nav.classList.toggle("is-open", open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
  };
  toggle.addEventListener("click", () => setOpen(!nav.classList.contains("is-open")));
  nav.addEventListener("click", (e) => { if (e.target.closest("a")) setOpen(false); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && nav.classList.contains("is-open")) { setOpen(false); toggle.focus(); }
  });
}

function wireTheme() {
  const button = document.querySelector("[data-theme-btn]");
  const label = () => {
    if (!button) return;
    const now = currentTheme(), next = nextTheme();
    button.querySelector("[data-theme-name]").textContent = now.name;
    button.setAttribute("aria-label", `Appearance: ${now.name}. Switch to ${next.name}`);
  };
  label();
  button?.addEventListener("click", () => {
    const theme = setTheme(nextTheme().id);
    const name = button.querySelector("[data-theme-name]");
    scramble(name, theme.name);
    button.setAttribute("aria-label", `Appearance: ${theme.name}. Switch to ${nextTheme().name}`);
    toast(`Appearance: ${theme.name}`);
  });
}

function wireCalm() {
  const button = document.querySelector("[data-calm-btn]");
  if (!button) return;
  const label = button.querySelector("[data-calm-label]");
  button.hidden = false;
  if (deviceWantsLess()) {
    // The device already asks for less motion; there is nothing to switch.
    button.disabled = true;
    button.setAttribute("aria-pressed", "true");
    label.textContent = "Calm motion (set by your device)";
    return;
  }
  const on = isCalm();
  button.setAttribute("aria-pressed", String(on));
  label.textContent = on ? "Calm motion: on" : "Calm motion: off";
  button.addEventListener("click", () => setCalm(!on));
}

export async function initShell() {
  mountPageAtmosphere(); // the living backdrop (see fx/atmosphere.js); only pages that ask for it get one
  document.querySelectorAll("[data-year]").forEach((el) => { el.textContent = new Date().getFullYear(); });
  markCurrentPage();
  wireMenu();
  wireNavigationProgress();
  wireTheme();
  wireCalm();
  initMotion();
  document.querySelector("[data-signout]")?.addEventListener("click", () => void signOut());
  reveal();
  const user = await getUser();
  setUser(user);
  document.querySelectorAll("[data-user-name]").forEach((el) => { el.textContent = user?.first_name || user?.email || ""; });
  if (user) startBell();
  return user;
}

export { THEMES };
