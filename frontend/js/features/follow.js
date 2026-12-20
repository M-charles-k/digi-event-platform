/* Following hosts: the "Follow" button on a host's page and on the event page's host card. The list lives on the
   server (GET/PUT/DELETE /api/follows), so it follows the person to any device. Signed-out visitors still see the
   button; pressing it points them to sign in. If the server can't offer following (the database hasn't been
   upgraded yet), no button is drawn. A host never sees who follows them, only how many. */

import { api } from "../core/api.js";
import { getUser } from "../core/session.js";
import { h, icon } from "../core/dom.js";
import { toast } from "../core/ui.js";

const ids = new Set();
let mode = "unknown"; // "in" (signed in, list loaded) | "out" (signed out) | "off" (not available)
let loading = null;

/** Finds out whether this visitor can follow hosts, and loads who they follow. Safe to call from any page, any number of times. */
export function initFollows() {
  loading ??= (async () => {
    const user = await getUser();
    if (!user) { mode = "out"; return; }
    try {
      const { host_ids: list } = await api.get("/api/follows");
      for (const id of list) ids.add(id);
      mode = "in";
    } catch {
      mode = "off";
    }
  })();
  return loading;
}

/** Tell the module what the server already said about one host (the host page gets it with the page). */
export function seedFollowing(id, following) {
  if (mode !== "in") return;
  if (following) ids.add(id); else ids.delete(id);
}

/**
 * A Follow / Following button for one host ({ id, display_name }), or null when following isn't available.
 * Call initFollows() first. Fires "follows:change" ({ id, following }) on the document when it changes.
 */
export function followButton(host, { initial } = {}) {
  if (mode === "off" || mode === "unknown") return null;
  const name = host.display_name || host.name || "this host";
  const button = h("button", { type: "button", class: "btn btn--sm follow-btn" });
  const paint = () => {
    const on = ids.has(host.id);
    button.className = `btn btn--sm follow-btn ${on ? "btn--ghost is-on" : "btn--primary"}`;
    button.replaceChildren(icon(on ? "check" : "plus"), on ? "Following" : "Follow", h("span", { class: "sr-only" }, ` ${name}`));
  };
  if (initial != null) seedFollowing(host.id, initial);
  paint();
  button.addEventListener("click", async () => {
    if (mode === "out") {
      const here = encodeURIComponent(location.pathname + location.search);
      toast(["Sign in to follow hosts. ", h("a", { href: `/login?redirect=${here}` }, "Sign in")]);
      return;
    }
    const was = ids.has(host.id);
    if (was) ids.delete(host.id); else ids.add(host.id);
    paint();
    button.disabled = true;
    document.dispatchEvent(new CustomEvent("follows:change", { detail: { id: host.id, following: !was } }));
    try {
      if (was) await api.del(`/api/follows/${encodeURIComponent(host.id)}`);
      else await api.put(`/api/follows/${encodeURIComponent(host.id)}`);
    } catch (err) {
      // The server said no: put the button back the way it was, and say why.
      if (was) ids.add(host.id); else ids.delete(host.id);
      paint();
      document.dispatchEvent(new CustomEvent("follows:change", { detail: { id: host.id, following: was } }));
      toast(err.message, "error");
    } finally {
      button.disabled = false;
    }
  });
  return button;
}
