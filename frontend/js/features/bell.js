/* The bell in the header: how many notifications are unread. It asks once the page is ready, again every minute while the page
   is visible, and when the person comes back to the tab. It is only a number: opening Notifications shows the messages. */

import { api } from "../core/api.js";

const EVERY = 60_000;
let timer = 0;

function show(unread) {
  const link = document.querySelector("[data-bell]");
  const badge = document.querySelector("[data-bell-count]");
  if (!link || !badge) return;
  badge.hidden = unread <= 0;
  badge.textContent = unread > 99 ? "99+" : String(unread);
  link.setAttribute("aria-label", unread > 0 ? `Notifications, ${unread} unread` : "Notifications");
}

async function ask() {
  try {
    show((await api.get("/api/notifications/unread")).unread ?? 0);
  } catch {
    /* signed out, offline or busy: keep what is shown and try again later */
  }
}

/** Start watching for unread notifications. Call once the person is known to be signed in. */
export function startBell() {
  if (!document.querySelector("[data-bell]")) return;
  void ask();
  const schedule = () => { clearTimeout(timer); timer = setTimeout(() => { if (!document.hidden) void ask(); schedule(); }, EVERY); };
  schedule();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void ask(); });
  document.addEventListener("end:notifications-read", (e) => show(e.detail?.unread ?? 0));
}
