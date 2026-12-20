import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { setUser } from "../core/session.js";
import { $, h } from "../core/dom.js";
import { statePanel } from "../ui/components.js";
import { setBusy, showFieldErrors, toast } from "../core/ui.js";
import { authBackdrop, showFormError, wirePasswordToggles } from "../features/auth-form.js";

authBackdrop();

// The email link brings the tokens in the part of the address after "#", which never reaches the server.
// Read them, then remove them from the address bar so they don't linger in history.
const hash = new URLSearchParams(location.hash.slice(1));
const accessToken = hash.get("access_token");
const refreshToken = hash.get("refresh_token");
const linkProblem = hash.get("error_description") || hash.get("error");
history.replaceState(null, "", location.pathname);

await initShell();

const form = $("#auth-form");
const alertBox = $("#form-alert");
const state = $("#reset-state");

function badLink() {
  $("#auth-title").textContent = "That link didn’t work.";
  $(".auth__intro").textContent = linkProblem
    ? "It has expired or was already used. Reset links only work once, for one hour."
    : "Open the link from your email again, or ask for a new one.";
  state.replaceChildren(statePanel({
    iconName: "shield", title: "Get a new link",
    text: "We’ll email you a fresh link to choose a new password.",
    action: h("a", { class: "btn btn--primary btn--sm", href: "/forgot" }, "Send a new link"),
  }));
}

if (!accessToken || !refreshToken || linkProblem) {
  badLink();
} else {
  form.hidden = false;
  wirePasswordToggles(form);
  const submit = form.querySelector('[type="submit"]');
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    alertBox.textContent = "";
    alertBox.className = "";
    showFieldErrors(form, {});
    if (form.elements.password.value !== form.elements.confirm.value) {
      showFieldErrors(form, { confirm: "The two passwords don’t match." });
      return;
    }
    setBusy(submit, true, "Saving…");
    try {
      const { user } = await api.post("/api/auth/reset/confirm", {
        access_token: accessToken, refresh_token: refreshToken, password: form.elements.password.value,
      });
      setUser(user);
      toast("Password changed. You’re signed in.");
      setTimeout(() => location.assign("/"), 900);
    } catch (err) {
      setBusy(submit, false);
      if (err.code === "invalid_reset_link") { form.hidden = true; alertBox.className = ""; badLink(); return; }
      if (err.fields && showFieldErrors(form, err.fields)) return;
      showFormError(alertBox, err);
    }
  });
}
