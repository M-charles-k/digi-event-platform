/* Ask to become a host. The server decides who can host; this page shows where the request stands. */

import { initShell } from "../core/shell.js";
import { api, ApiError } from "../core/api.js";
import { requireUser } from "../core/session.js";
import { h, icon, $, clear } from "../core/dom.js";
import { setBusy, showFieldErrors } from "../core/ui.js";
import { digiLoader, statePanel } from "../ui/components.js";
import { fmtDate } from "../core/format.js";

const app = $("#app");
let role = "attendee";

(async function init() {
  initShell();
  if (!(await requireUser())) return;
  app.append(digiLoader("Checking your request…", { block: true }));
  await load();
})();

async function load() {
  try {
    const data = await api.get("/api/application");
    role = data.role;
    render(data.application);
  } catch (err) {
    clear(app).append(statePanel({
      iconName: "info",
      title: err.code === "setup_required" ? "Hosting is not switched on yet" : "We could not load this page",
      text: err.code === "setup_required" ? "Ask whoever set this site up to run the latest database setup." : err.message,
    }));
  }
}

function render(application) {
  clear(app);
  if (role === "organizer" || role === "admin") {
    app.append(statePanel({
      iconName: "check",
      title: "You can host events",
      text: "Your account is approved. Create an event, or set up the page guests see when they open your events.",
      action: h("div", { class: "state__actions" },
        h("a", { class: "btn btn--primary", href: "/organize/new" }, icon("plus"), "Create an event"),
        h("a", { class: "btn btn--ghost", href: "/organize" }, "Your events"),
        h("a", { class: "btn btn--ghost", href: "/organize/profile" }, "Your host page")),
    }));
    return;
  }
  if (application?.status === "pending") { app.append(pending(application)); return; }
  app.append(form(application?.status === "rejected" ? application : null));
}

const detail = (label, value) => (value ? [h("dt", null, label), h("dd", null, value)] : null);

function pending(a) {
  return h("section", { class: "account__card", "aria-labelledby": "pending-h" },
    h("div", { class: "account__status" },
      h("span", { class: "pill pill--pending" }, "Waiting for review"),
      h("span", { class: "account__when" }, `Sent ${fmtDate(a.created_at)}`)),
    h("h2", { id: "pending-h" }, "Your request is with our team."),
    h("p", { class: "account__lead" }, "Nothing more to do right now. When it is approved, an Organize link appears in the menu. Check back here any time to see where it stands."),
    h("dl", { class: "account__details" },
      detail("Hosting as", a.brand_name),
      detail("About", a.about),
      detail("Kinds of events", a.event_types),
      detail("Website", a.website_url),
      detail("Instagram", a.instagram_url),
      detail("Phone", a.phone)));
}

function field({ name, label, hint, optional = false, type = "text", rows, max, value = "", autocomplete, placeholder, inputmode }) {
  const id = name;
  const control = rows
    ? h("textarea", { class: "input", id, name, rows, maxlength: max, required: !optional, "aria-describedby": `${id}-hint` })
    : h("input", { class: "input", id, name, type, maxlength: max, required: !optional, autocomplete, placeholder, inputmode, "aria-describedby": hint ? `${id}-hint` : null });
  control.value = value ?? "";
  return h("div", { class: "field" },
    h("label", { class: "field__label", for: id }, label, optional ? h("span", { class: "field__opt" }, " Optional") : null),
    control,
    hint || rows ? h("span", { class: "field__hint", id: `${id}-hint` }, hint || "") : null);
}

function form(previous) {
  const alertBox = h("div", { id: "form-alert", role: "alert", tabindex: "-1" });
  const save = h("button", { class: "btn btn--primary", type: "submit" }, previous ? "Send a new request" : "Send request");
  const f = h("form", { class: "organizer-form account__form", novalidate: true, "aria-labelledby": "form-h" },
    h("h2", { id: "form-h" }, previous ? "Ask again" : "Tell us about your events"),
    previous ? h("div", { class: "alert alert--error account__note", role: "note" },
      h("strong", null, "Your last request was not approved. "), previous.admin_note || "No reason was given.") : null,
    alertBox,
    h("div", { class: "form-grid" },
      h("div", { class: "span-2" }, field({ name: "brand_name", label: "Name you host under", max: 80, autocomplete: "organization", placeholder: "Your name, group or business", value: previous?.brand_name })),
      h("div", { class: "span-2" }, field({ name: "about", label: "What will you host?", rows: 5, max: 1000, value: previous?.about, hint: "At least 20 characters. Say what kind of events, who they are for and roughly how often." })),
      h("div", { class: "span-2" }, field({ name: "event_types", label: "Kinds of events", optional: true, max: 200, placeholder: "Concerts, workshops, markets…", value: previous?.event_types })),
      field({ name: "website_url", label: "Website", optional: true, max: 300, inputmode: "url", autocomplete: "url", placeholder: "https://", value: previous?.website_url }),
      field({ name: "instagram_url", label: "Instagram", optional: true, max: 300, placeholder: "@yourhandle", value: previous?.instagram_url }),
      field({ name: "phone", label: "Phone", optional: true, type: "tel", max: 30, autocomplete: "tel", value: previous?.phone, hint: "Only our team sees this." })),
    h("div", { class: "form-actions" }, save));

  const count = f.elements.about;
  const hint = $("#about-hint", f);
  const tally = () => { hint.textContent = `${count.value.length} of 1000 characters. At least 20 are needed.`; };
  count.addEventListener("input", tally); tally();

  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    alertBox.className = ""; alertBox.textContent = "";
    showFieldErrors(f, {});
    const body = Object.fromEntries(["brand_name", "about", "event_types", "website_url", "instagram_url", "phone"]
      .map((k) => [k, f.elements[k].value.trim() || null]));
    setBusy(save, true, "Sending…");
    try {
      const { application } = await api.post("/api/application", body);
      role = "attendee";
      render(application);
      $("#pending-h")?.scrollIntoView({ block: "start" });
    } catch (err) {
      setBusy(save, false);
      if (err instanceof ApiError && (err.code === "already_organizer" || err.code === "application_pending")) { await load(); return; }
      if (err instanceof ApiError && Object.keys(err.fields).length) { showFieldErrors(f, err.fields); return; }
      alertBox.className = "alert alert--error";
      alertBox.textContent = err.message;
      alertBox.focus();
    }
  });
  return f;
}
