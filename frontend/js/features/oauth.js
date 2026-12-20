/* "Continue with Google": the button stays hidden unless the server says the provider is switched on. */

import { api } from "../core/api.js";

const KEY = "ent_after_login";

/** Where to send people once Google has sent them back (kept for the round trip through Google). */
export function takeAfterLogin() {
  try {
    const value = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return value;
  } catch {
    return null;
  }
}

export async function initGoogleButton(destination) {
  const box = document.getElementById("oauth");
  const button = document.getElementById("google-btn");
  if (!box || !button) return;
  try {
    const { google } = await api.get("/api/auth/providers");
    if (!google) return;
  } catch {
    return; // no button is better than a broken one
  }
  button.addEventListener("click", () => {
    try { sessionStorage.setItem(KEY, destination); } catch { /* the default destination is used instead */ }
  });
  box.hidden = false;
}
