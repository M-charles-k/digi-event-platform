/* Your own details: picture, name, phone, town or area, password and (where the site can send mail) email. */

import { initShell } from "../core/shell.js";
import { api, ApiError } from "../core/api.js";
import { getUser, requireUser, setUser } from "../core/session.js";
import { h, icon, $, clear } from "../core/dom.js";
import { setBusy, showFieldErrors, toast } from "../core/ui.js";
import { digiLoader, statePanel } from "../ui/components.js";
import { avatar } from "../features/hostprofile.js";

const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ["image/jpeg", "image/png", "image/webp"];
const app = $("#app");

let profile = null;
let capabilities = { email_change: false };
let user = null;

(async function init() {
  initShell();
  user = await requireUser();
  if (!user) return;
  app.append(digiLoader("Loading your profile…", { block: true }));
  try {
    ({ profile, capabilities } = await api.get("/api/profile"));
    render();
  } catch (err) {
    clear(app).append(statePanel({
      iconName: "info",
      title: err.code === "setup_required" ? "Profiles are not switched on yet" : "We could not load your profile",
      text: err.code === "setup_required" ? "Ask whoever set this site up to run the latest database setup." : err.message,
    }));
  }
})();

const ROLE_TEXT = {
  attendee: ["Guest", "You can book tickets and keep a week plan."],
  organizer: ["Host", "You can create events and sell tickets."],
  admin: ["Admin", "You can review host requests and manage roles."],
};

const fullName = () => [profile.first_name, profile.last_name].filter(Boolean).join(" ") || profile.email;

function alertBoxFor() { return h("div", { role: "alert", tabindex: "-1" }); }
function say(box, message, ok = false) {
  box.className = message ? `alert alert--${ok ? "success" : "error"}` : "";
  box.textContent = message || "";
  if (message) box.focus();
}

function render() {
  clear(app);
  const [roleName, roleText] = ROLE_TEXT[user.role] || ROLE_TEXT.attendee;
  const roles = $("#roles");
  clear(roles);
  roles.append(h("span", { class: `pill pill--${user.role === "attendee" ? "soon" : "in"}`, title: roleText }, roleName));
  app.append(
    h("div", { class: "account__grid" },
      h("div", { class: "account__stack" }, pictureAndDetails(), security()),
      h("aside", { class: "account__side", "aria-label": "Your account" }, summary(roleName, roleText))));
}

/* ---------- Picture and details ---------- */
function pictureAndDetails() {
  const status = h("p", { class: "photo__status", role: "status" });
  const holder = h("div", { class: "account__avatar" });
  const choose = h("input", { class: "sr-only", type: "file", accept: TYPES.join(","), id: "picture-file" });
  const remove = h("button", { class: "btn btn--ghost btn--sm", type: "button" }, icon("trash"), "Remove picture");
  const bar = h("div", { class: "photo__bar" },
    h("label", { class: "btn btn--ghost btn--sm", for: "picture-file" }, icon("image"), "Choose a picture", choose), remove);

  const paint = () => {
    clear(holder).append(avatar(fullName(), profile.profile_picture_url, { size: "xl" }));
    remove.hidden = !profile.profile_picture_url;
  };
  const say2 = (m, bad = false) => { status.textContent = m || ""; status.classList.toggle("photo__status--bad", bad); };

  choose.addEventListener("change", async () => {
    const file = choose.files[0]; choose.value = "";
    if (!file) return;
    if (!TYPES.includes(file.type)) { say2("That file is not a JPG, PNG or WebP picture.", true); return; }
    if (file.size > MAX_BYTES) { say2(`That picture is ${(file.size / 1048576).toFixed(1)} MB. The limit is 5 MB.`, true); return; }
    say2("Uploading…");
    try {
      ({ profile } = await api.upload("/api/profile/picture", file));
      paint(); say2("Picture saved.");
    } catch (err) { say2(err instanceof ApiError ? err.message : "The upload did not work. Please try again.", true); }
  });
  remove.addEventListener("click", async () => {
    try {
      await api.del("/api/profile/picture");
      profile = { ...profile, profile_picture_url: null };
      paint(); say2("Picture removed.");
    } catch (err) { say2(err.message, true); }
  });

  const box = alertBoxFor();
  const save = h("button", { class: "btn btn--primary", type: "submit" }, "Save details");
  const input = (name, label, props = {}, hint) => h("div", { class: "field" },
    h("label", { class: "field__label", for: name }, label, props.required ? null : h("span", { class: "field__opt" }, " Optional")),
    h("input", { class: "input", id: name, name, type: "text", value: profile[name] ?? "", ...props, "aria-describedby": hint ? `${name}-hint` : null }),
    hint ? h("span", { class: "field__hint", id: `${name}-hint` }, hint) : null);

  const f = h("form", { class: "organizer-form account__form", novalidate: true, "aria-labelledby": "details-h" },
    h("h2", { id: "details-h" }, "About you"),
    h("div", { class: "account__picture" }, holder, h("div", null, bar, status, h("p", { class: "field__hint" }, "JPG, PNG or WebP, up to 5 MB."))),
    box,
    h("div", { class: "form-grid" },
      input("first_name", "First name", { required: true, maxlength: 60, autocomplete: "given-name" }),
      input("last_name", "Last name", { maxlength: 60, autocomplete: "family-name" }),
      input("phone_number", "Phone", { type: "tel", maxlength: 30, autocomplete: "tel" }, "Used for your tickets and, only if you ask for them, reminders."),
      input("location", "Town or area", { maxlength: 80, autocomplete: "address-level2", placeholder: "For example Westlands, Nairobi" }, "Powers the Near you list on the home page. Only you see it.")),
    h("div", { class: "form-actions" }, save));
  paint();

  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    say(box, ""); showFieldErrors(f, {});
    const body = {
      first_name: f.elements.first_name.value.trim(),
      last_name: f.elements.last_name.value.trim() || null,
      phone_number: f.elements.phone_number.value.trim() || null,
      location: f.elements.location.value.trim() || null,
    };
    setBusy(save, true, "Saving…");
    try {
      ({ profile } = await api.put("/api/profile", body));
      user = { ...user, first_name: profile.first_name, last_name: profile.last_name };
      setUser(user);
      document.querySelectorAll("[data-user-name]").forEach((el) => { el.textContent = profile.first_name || profile.email; });
      setBusy(save, false);
      say(box, "Your details are saved.", true);
      paint();
    } catch (err) {
      setBusy(save, false);
      if (err instanceof ApiError && Object.keys(err.fields).length) showFieldErrors(f, err.fields);
      else say(box, err.message);
    }
  });
  return f;
}

/* ---------- Sign-in details ---------- */
function security() {
  return h("div", { class: "account__stack" }, passwordForm(), emailSection(), passkeySection());
}

function decodeBase64Url(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0)).buffer;
}

function encodeBase64Url(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function creationOptionsFromJSON(options) {
  if (window.PublicKeyCredential?.parseCreationOptionsFromJSON) {
    return PublicKeyCredential.parseCreationOptionsFromJSON(options);
  }
  return {
    ...options,
    challenge: decodeBase64Url(options.challenge),
    user: { ...options.user, id: decodeBase64Url(options.user.id) },
    excludeCredentials: (options.excludeCredentials || []).map((credential) => ({
      ...credential,
      id: decodeBase64Url(credential.id),
      type: credential.type || "public-key",
    })),
  };
}

function serializeRegistrationCredential(credential) {
  if (typeof credential.toJSON === "function") return credential.toJSON();
  return {
    id: credential.id,
    rawId: credential.id,
    response: {
      attestationObject: encodeBase64Url(credential.response.attestationObject),
      clientDataJSON: encodeBase64Url(credential.response.clientDataJSON),
    },
    type: "public-key",
    clientExtensionResults: credential.getClientExtensionResults(),
    ...(credential.authenticatorAttachment ? { authenticatorAttachment: credential.authenticatorAttachment } : {}),
  };
}

function passkeySection() {
  const section = h("section", { class: "organizer-form account__form", "aria-labelledby": "passkey-h" },
    h("h2", { id: "passkey-h" }, "Passkeys"),
    h("p", { class: "account__lead" }, "Sign in securely with your device's fingerprint, face recognition, PIN or a security key."),
    h("p", { class: "field__hint", role: "status" }, "Checking passkey availability…"));
  const status = section.querySelector('[role="status"]');
  api.get("/api/auth/passkey-config").then((config) => {
    if (!config?.enabled || !window.isSecureContext || !window.PublicKeyCredential) {
      section.remove();
      return;
    }
    const action = h("button", { class: "btn btn--ghost", type: "button" }, icon("shield"), " Add a passkey");
    status.textContent = "A passkey is stored by your device or password manager. Digi never receives your fingerprint or face data.";
    section.append(h("div", { class: "form-actions" }, action));
    action.addEventListener("click", async () => {
      if (action.disabled) return;
      action.disabled = true;
      action.textContent = "Setting up…";
      status.textContent = "Follow the prompt from your device to create a passkey.";
      try {
        const started = await api.post("/api/auth/passkeys/registration/options");
        if (!started?.challenge_id || !started?.options) throw new Error("The passkey challenge was incomplete.");
        const credential = await navigator.credentials.create({ publicKey: creationOptionsFromJSON(started.options) });
        if (!credential) throw new Error("No passkey was created.");
        await api.post("/api/auth/passkeys/registration/verify", {
          challenge_id: started.challenge_id,
          credential: serializeRegistrationCredential(credential),
        });
        status.textContent = "Your passkey has been added. You can now use it on the Digi login page.";
        status.classList.add("alert", "alert--success");
        action.remove();
      } catch (error) {
        status.textContent = error?.name === "NotAllowedError"
          ? "Passkey setup was cancelled. You can try again whenever you're ready."
          : (error?.message || "We couldn't add that passkey. Please try again.");
        action.disabled = false;
        action.textContent = "Add a passkey";
      }
    });
  }).catch(() => section.remove());
  return section;
}

function passwordForm() {
  const box = alertBoxFor();
  const save = h("button", { class: "btn btn--primary", type: "submit" }, "Change password");
  const f = h("form", { class: "organizer-form account__form", novalidate: true, "aria-labelledby": "pw-h" },
    h("h2", { id: "pw-h" }, "Password"),
    box,
    h("div", { class: "form-grid" },
      h("div", { class: "field" },
        h("label", { class: "field__label", for: "current_password" }, "Current password"),
        h("input", { class: "input", id: "current_password", name: "current_password", type: "password", autocomplete: "current-password", required: true, maxlength: 128 })),
      h("div", { class: "field" },
        h("label", { class: "field__label", for: "new_password" }, "New password"),
        h("input", { class: "input", id: "new_password", name: "new_password", type: "password", autocomplete: "new-password", required: true, minlength: 8, maxlength: 128, "aria-describedby": "pw-hint" }),
        h("span", { class: "field__hint", id: "pw-hint" }, "At least 8 characters."))),
    h("div", { class: "form-actions" }, save));
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    say(box, ""); showFieldErrors(f, {});
    setBusy(save, true, "Changing…");
    try {
      await api.post("/api/profile/password", { current_password: f.elements.current_password.value, new_password: f.elements.new_password.value });
      f.reset(); setBusy(save, false);
      say(box, "Your password was changed.", true);
    } catch (err) {
      setBusy(save, false);
      if (err instanceof ApiError && Object.keys(err.fields).length) showFieldErrors(f, err.fields);
      else say(box, err.message);
    }
  });
  return f;
}

function emailSection() {
  if (!capabilities.email_change) {
    return h("section", { class: "organizer-form account__form", "aria-labelledby": "mail-h" },
      h("h2", { id: "mail-h" }, "Email"),
      h("p", { class: "account__lead" }, profile.email),
      h("p", { class: "field__hint" }, "This demo site cannot send email, so the address cannot be changed here."));
  }
  const box = alertBoxFor();
  const save = h("button", { class: "btn btn--primary", type: "submit" }, "Change email");
  const f = h("form", { class: "organizer-form account__form", novalidate: true, "aria-labelledby": "mail-h" },
    h("h2", { id: "mail-h" }, "Email"),
    h("p", { class: "account__lead" }, profile.email),
    box,
    h("div", { class: "form-grid" },
      h("div", { class: "field" },
        h("label", { class: "field__label", for: "email" }, "New email address"),
        h("input", { class: "input", id: "email", name: "email", type: "email", autocomplete: "email", required: true, maxlength: 254 })),
      h("div", { class: "field" },
        h("label", { class: "field__label", for: "email_password" }, "Your password"),
        h("input", { class: "input", id: "email_password", name: "password", type: "password", autocomplete: "current-password", required: true, maxlength: 128, "aria-describedby": "email-hint" }),
        h("span", { class: "field__hint", id: "email-hint" }, "We ask so nobody else can swap your address."))),
    h("div", { class: "form-actions" }, save));
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    say(box, ""); showFieldErrors(f, {});
    setBusy(save, true, "Sending…");
    try {
      const res = await api.post("/api/profile/email", { email: f.elements.email.value.trim(), password: f.elements.password.value });
      f.reset(); setBusy(save, false);
      say(box, res.message, true);
    } catch (err) {
      setBusy(save, false);
      if (err instanceof ApiError && Object.keys(err.fields).length) showFieldErrors(f, err.fields);
      else say(box, err.code === "reauthentication_needed" ? "For safety, sign out, sign back in, and try again." : err.message);
    }
  });
  return f;
}

/* ---------- Side card ---------- */
function summary(roleName, roleText) {
  const next = user.role === "attendee"
    ? h("a", { class: "btn btn--primary btn--sm", href: "/become-organizer" }, icon("sparkle"), "Become a host")
    : h("a", { class: "btn btn--ghost btn--sm", href: "/organize" }, icon("chart"), "Your events");
  return h("div", { class: "account__card" },
    h("p", { class: "account__label" }, "Account type"),
    h("p", { class: "account__role" }, roleName),
    h("p", { class: "account__lead" }, roleText),
    next,
    user.role === "admin" ? h("a", { class: "btn btn--ghost btn--sm", href: "/admin" }, icon("shield"), "Admin area") : null,
    h("p", { class: "account__label" }, "Signed in as"),
    h("p", { class: "account__email" }, profile.email));
}
