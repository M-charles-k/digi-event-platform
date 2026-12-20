/* Accepting an invite to work the door. The secret is in the address after "#" (it never reaches the server's logs);
   it is kept for this tab only, so signing in or creating an account in between does not lose it. */
import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { signOut } from "../core/session.js";
import { $, h, icon } from "../core/dom.js";
import { fmtDay, fmtTime } from "../core/format.js";
import { statePanel } from "../ui/components.js";
import { setBusy } from "../core/ui.js";
import { authBackdrop } from "../features/auth-form.js";

const KEY = "ent_staff_token";
const keep = (v) => { try { sessionStorage.setItem(KEY, v); } catch { /* stays in memory for this visit */ } };
const recall = () => { try { return sessionStorage.getItem(KEY); } catch { return null; } };
const forget = () => { try { sessionStorage.removeItem(KEY); } catch { /* nothing to clear */ } };

authBackdrop();

let token = new URLSearchParams(location.hash.slice(1)).get("token");
if (token) keep(token);
else token = recall();
history.replaceState(null, "", location.pathname);

const user = await initShell();
const box = $("#invite");
const title = $("#auth-title");

const invalid = (text) => {
  title.textContent = "This invite doesn’t work.";
  box.replaceChildren(statePanel({
    iconName: "shield", title: "Ask for a new link", text,
    action: h("a", { class: "btn btn--ghost btn--sm", href: "/" }, "Go to the home page"),
  }));
};

if (!token) {
  invalid("Open the link the host sent you. It looks like /staff/accept followed by a long code.");
} else {
  try {
    const { invite } = await api.post("/api/staff/preview", { token });
    title.textContent = "Join the door team.";
    const when = `${fmtDay(invite.event_start)}, ${fmtTime(invite.event_start)}${invite.event_location ? ` · ${invite.event_location}` : ""}`;
    box.replaceChildren(
      h("p", { class: "auth__intro" }, "You’ve been invited to check guests in at:"),
      h("div", { class: "invite__event" }, h("h2", null, invite.event_title), h("p", null, when)),
      h("p", { class: "field__hint" }, `The invite was sent to ${invite.email_hint}. Use that email address.`),
      user ? signedIn() : signedOut(),
    );
  } catch (err) {
    forget();
    invalid(err.message);
  }
}

function signedOut() {
  const back = encodeURIComponent("/staff/accept");
  return h("div", { class: "invite__actions" },
    h("a", { class: "btn btn--primary btn--block", href: `/login?redirect=${back}` }, "Sign in to accept"),
    h("a", { class: "btn btn--ghost btn--block", href: `/register?redirect=${back}` }, "Create an account"));
}

function signedIn() {
  const alertBox = h("div", { role: "alert", tabindex: "-1" });
  const accept = h("button", { class: "btn btn--primary btn--block", type: "button" }, icon("check"), "Accept and open the door screen");
  accept.addEventListener("click", async () => {
    alertBox.textContent = "";
    alertBox.className = "";
    setBusy(accept, true, "Joining…");
    try {
      const { event } = await api.post("/api/staff/accept", { token });
      forget();
      location.assign(`/door/events/${encodeURIComponent(event.id)}`);
    } catch (err) {
      setBusy(accept, false);
      alertBox.className = "alert alert--error";
      alertBox.textContent = err.message;
      if (err.status === 404) forget();
      alertBox.focus();
      if (err.status === 403) alertBox.after(h("button", { class: "btn btn--ghost btn--block", type: "button", onclick: () => void signOut(false) }, "Sign out and use another account"));
    }
  });
  return h("div", { class: "invite__actions" },
    h("p", { class: "field__hint" }, `You’re signed in as ${user.email}.`), alertBox, accept);
}
