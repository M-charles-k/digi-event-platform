import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { $, h } from "../core/dom.js";
import { statePanel } from "../ui/components.js";
import { setBusy, showFieldErrors } from "../core/ui.js";
import { authBackdrop, showFormError } from "../features/auth-form.js";

authBackdrop();
await initShell();

const form = $("#auth-form");
const alertBox = $("#form-alert");
const submit = form.querySelector('[type="submit"]');

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  alertBox.textContent = "";
  alertBox.className = "";
  showFieldErrors(form, {});
  setBusy(submit, true, "Sending…");
  const email = form.elements.email.value.trim();
  try {
    const { demo } = await api.post("/api/auth/reset", { email });
    const panel = statePanel({
      iconName: "check",
      title: "Check your email.",
      text: `If there’s an account for ${email}, a link to choose a new password is on its way. It works for one hour.`,
      action: h("a", { class: "btn btn--primary btn--sm", href: "/login" }, "Back to sign in"),
    });
    if (demo) panel.append(h("p", { class: "auth__demo" }, "Demo mode sends no real email. The link was printed in the terminal where the server is running."));
    form.replaceWith(panel);
    panel.setAttribute("tabindex", "-1");
    panel.focus();
  } catch (err) {
    setBusy(submit, false);
    if (err.fields && showFieldErrors(form, err.fields)) {
      alertBox.className = "alert alert--error";
      alertBox.textContent = err.message;
      return;
    }
    showFormError(alertBox, err);
  }
});
