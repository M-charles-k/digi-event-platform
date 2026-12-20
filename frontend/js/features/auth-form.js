/* Shared behaviour of the sign-in and register forms. */

import { initShell } from "../core/shell.js";
import { api, ApiError } from "../core/api.js";
import { setUser, safeRedirect } from "../core/session.js";
import { $, h, icon } from "../core/dom.js";
import { statePanel } from "../ui/components.js";
import { setBusy, showFieldErrors } from "../core/ui.js";
import { mountPageAtmosphere } from "../fx/atmosphere.js";
import { initGoogleButton } from "./oauth.js";

/** The living backdrop behind every sign-in style card; the particles ripple around the card. */
export function authBackdrop() {
  mountPageAtmosphere()?.setAnchor($(".auth__card"));
}

/** Show/hide buttons next to password inputs (one or several per form). */
export function wirePasswordToggles(form) {
  for (const toggle of form.querySelectorAll(".pw-toggle")) {
    const input = toggle.closest(".pw-wrap")?.querySelector("input");
    toggle.addEventListener("click", () => {
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      toggle.setAttribute("aria-pressed", String(show));
      toggle.setAttribute("aria-label", show ? "Hide password" : "Show password");
      toggle.replaceChildren(icon(show ? "eye-off" : "eye"));
    });
  }
}

/** Put an error from the API into the alert box above a form and move focus to it. */
export function showFormError(alertBox, err) {
  alertBox.className = "alert alert--error";
  alertBox.textContent = err instanceof ApiError ? err.message : "Something went wrong. Please try again.";
  alertBox.focus();
}

export async function wireAuth({ endpoint, fields }) {
  authBackdrop();

  const params = new URLSearchParams(location.search);
  const destination = safeRedirect(params.get("redirect"));
  const switchLink = $(".auth__switch a");
  if (switchLink && params.get("redirect")) switchLink.href += `?redirect=${encodeURIComponent(destination)}`;

  const user = await initShell();
  if (user) { location.replace(destination); return; } // already signed in

  const form = $("#auth-form");
  const alertBox = $("#form-alert");
  const submit = form.querySelector('[type="submit"]');

  wirePasswordToggles(form);
  initGoogleButton(destination);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    alertBox.textContent = "";
    alertBox.className = "";
    showFieldErrors(form, {});
    setBusy(submit, true);
    try {
      const body = Object.fromEntries(fields.map((name) => [name, form.elements[name].value]));
      const { user: signedIn, needs_confirmation: confirmFirst } = await api.post(endpoint, body);
      if (confirmFirst || !signedIn) {
        // The project asks people to confirm their email before they can sign in.
        const panel = statePanel({
          iconName: "check", title: "Check your email.",
          text: `We sent a confirmation link to ${body.email}. Open it, then come back and sign in.`,
          action: h("a", { class: "btn btn--primary btn--sm", href: `/login${destination === "/" ? "" : `?redirect=${encodeURIComponent(destination)}`}` }, "Go to sign in"),
        });
        panel.setAttribute("role", "status");
        form.replaceWith(panel);
        return;
      }
      setUser(signedIn);
      location.assign(destination);
    } catch (err) {
      setBusy(submit, false);
      const message = err instanceof ApiError ? err.message : "Something went wrong. Please try again.";
      alertBox.className = "alert alert--error";
      alertBox.textContent = message;
      if (err.fields && showFieldErrors(form, err.fields)) return; // focus moved to the first bad field
      alertBox.focus();
    }
  });
}
