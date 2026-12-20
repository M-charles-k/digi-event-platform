/* Saved events: the heart on an event card. The list lives on the server (GET/PUT/DELETE /api/saved), so it
   follows the person to any device. Signed-out visitors still see the heart; pressing it points them to sign in.
   If the server can't offer saving (the database hasn't been upgraded yet), no hearts are drawn at all. */

import { api } from "../core/api.js";
import { getUser } from "../core/session.js";
import { h, icon } from "../core/dom.js";
import { toast } from "../core/ui.js";

const ids = new Set();
const buttons = new Map(); // event id -> the hearts currently on the page for it
let mode = "unknown"; // "in" (signed in, list loaded) | "out" (signed out) | "off" (not available)
let loading = null;

/** Finds out whether this visitor can save, and loads their list. Safe to call from every page, any number of times. */
export function initSaved() {
  loading ??= (async () => {
    const user = await getUser();
    if (!user) { mode = "out"; return; }
    try {
      const { event_ids: list } = await api.get("/api/saved");
      for (const id of list) ids.add(id);
      mode = "in";
    } catch {
      mode = "off";
    }
  })();
  return loading;
}

export const canSave = () => mode === "in" || mode === "out";
/** True only when this visitor is signed in and saving works (so a swipe can really save). */
export const canSaveNow = () => mode === "in";
export const savedIds = () => [...ids];

function paint(id) {
  for (const btn of buttons.get(id) ?? []) {
    if (!btn.isConnected) { buttons.get(id).delete(btn); continue; }
    btn.setAttribute("aria-pressed", String(ids.has(id)));
  }
}

async function toggle(event) {
  const id = event.id;
  if (mode === "out") {
    const here = encodeURIComponent(location.pathname + location.search);
    toast(["Sign in to save events. ", h("a", { href: `/login?redirect=${here}` }, "Sign in")]);
    return;
  }
  const wasSaved = ids.has(id);
  if (wasSaved) ids.delete(id); else ids.add(id);
  paint(id);
  document.dispatchEvent(new CustomEvent("saved:change", { detail: { id, saved: !wasSaved } }));
  try {
    if (wasSaved) await api.del(`/api/saved/${encodeURIComponent(id)}`);
    else await api.put(`/api/saved/${encodeURIComponent(id)}`);
  } catch (err) {
    // The server said no: put the heart back the way it was, and say why.
    if (wasSaved) ids.add(id); else ids.delete(id);
    paint(id);
    document.dispatchEvent(new CustomEvent("saved:change", { detail: { id, saved: wasSaved } }));
    toast(err.message, "error");
  }
}

/** Make sure this event is saved. Returns whether it is saved afterwards (false if signed out or the server said no). */
export async function ensureSaved(event) {
  if (mode === "out") { await toggle(event); return false; } // shows the "sign in to save" message
  if (mode !== "in") return false;
  if (!ids.has(event.id)) await toggle(event);
  return ids.has(event.id);
}

/** A heart button for one event, or null when saving isn't available. Call initSaved() first. */
export function saveButton(event, { className = "save-btn" } = {}) {
  if (!canSave()) return null;
  const btn = h("button", {
    class: className, type: "button", "aria-pressed": String(ids.has(event.id)), "aria-label": `Save ${event.title}`,
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); toggle(event); },
  }, icon("heart"));
  if (!buttons.has(event.id)) buttons.set(event.id, new Set());
  buttons.get(event.id).add(btn);
  return btn;
}
