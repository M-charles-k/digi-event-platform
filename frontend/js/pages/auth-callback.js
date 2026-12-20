import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { setUser, safeRedirect } from "../core/session.js";
import { $, h } from "../core/dom.js";
import { statePanel } from "../ui/components.js";
import { authBackdrop } from "../features/auth-form.js";
import { takeAfterLogin } from "../features/oauth.js";

authBackdrop();

// Google (through Supabase) sends people back here with the session tokens after "#", or with an error in the address.
const hash = new URLSearchParams(location.hash.slice(1));
const query = new URLSearchParams(location.search);
const accessToken = hash.get("access_token");
const refreshToken = hash.get("refresh_token");
const expiresIn = Number(hash.get("expires_in"));
const problem = hash.get("error_description") || query.get("error_description") || hash.get("error") || query.get("error");
history.replaceState(null, "", location.pathname);

await initShell();

const box = $("#callback-state");
const fail = (text) => {
  $("#auth-title").textContent = "We couldn’t sign you in.";
  box.replaceChildren(statePanel({
    iconName: "shield", title: "Google sign-in didn’t finish",
    text,
    action: h("a", { class: "btn btn--primary btn--sm", href: "/login" }, "Back to sign in"),
  }));
};

if (problem || !accessToken) {
  fail(problem && /access_denied/i.test(problem) ? "You cancelled the sign-in. You can try again whenever you like." : "Something went wrong on the way back from Google. Please try again.");
} else {
  try {
    const { user } = await api.post("/api/auth/session", {
      access_token: accessToken,
      refresh_token: refreshToken || null,
      expires_in: Number.isFinite(expiresIn) && expiresIn >= 60 ? expiresIn : null,
    });
    setUser(user);
    location.replace(safeRedirect(takeAfterLogin()));
  } catch (err) {
    fail(err.message || "Please try again.");
  }
}
