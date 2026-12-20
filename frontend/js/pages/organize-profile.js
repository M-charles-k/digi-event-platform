/* Your host page: the name, picture, description and links guests see on your events and on /hosts/:id. */

import { initShell } from "../core/shell.js";
import { api, ApiError } from "../core/api.js";
import { requireHost } from "../core/session.js";
import { h, icon, $, clear } from "../core/dom.js";
import { confirmDialog, setBusy, showFieldErrors, toast } from "../core/ui.js";
import { avatar, hostLinks } from "../features/hostprofile.js";

const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ["image/jpeg", "image/png", "image/webp"];
const FIELDS = ["display_name", "bio", "website_url", "instagram_url", "facebook_url", "x_url", "contact_email", "contact_phone"];

const form = $("#profile-form");
const alertBox = $("#form-alert");
const saveBtn = $("#save");
const images = { logo_url: null, cover_url: null };
let profileId = null; // set once a profile exists
const pickers = {};

(async function init() {
  initShell();
  if (!(await requireHost())) return;
  buildPicker("logo_url", "Logo or picture", "Shown as a round picture. Square works best.", "logo");
  buildPicker("cover_url", "Cover picture", "A wide banner on your host page. Landscape photos work best.", "cover");
  form.addEventListener("submit", save);
  form.addEventListener("input", refresh);
  $("#remove").addEventListener("click", remove);
  try {
    const { profile } = await api.get("/api/organizer/profile");
    if (profile) fill(profile);
  } catch (err) {
    say(err.code === "setup_required" ? "Host pages are not switched on for this site yet. Ask whoever set it up to run the latest database setup." : err.message);
    saveBtn.disabled = true;
  }
  refresh();
})();

/* ---------- Pictures ---------- */
function buildPicker(key, title, hint, kind) {
  const status = h("p", { class: "photo__status", role: "status" });
  const img = h("img", { alt: "", width: kind === "logo" ? 160 : 480, height: kind === "logo" ? 160 : 135 });
  const shown = h("div", { class: `photo__shown photo__shown--${kind}`, hidden: true }, img);
  const input = h("input", { type: "file", accept: TYPES.join(","), "aria-label": title });
  const drop = h("label", { class: "drop" },
    h("span", { class: "drop__icon" }, icon("upload")),
    h("strong", null, `Choose a ${title.toLowerCase()} or drop it here`),
    h("span", null, "JPG, PNG or WebP, up to 5 MB"),
    input);
  const again = h("input", { class: "sr-only", type: "file", accept: TYPES.join(","), id: `${key}-again` });
  const bar = h("div", { class: "photo__bar", hidden: true },
    h("label", { class: "btn btn--ghost btn--sm", for: `${key}-again` }, icon("image"), "Choose another", again),
    h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: () => { set(null); say("Removed. Save to keep the change."); } }, icon("trash"), "Remove"));
  const say = (message, bad = false) => { status.textContent = message || ""; status.classList.toggle("photo__status--bad", bad); };

  function set(url) {
    images[key] = url || null;
    if (url) img.src = url; else img.removeAttribute("src");
    shown.hidden = !url; bar.hidden = !url; drop.hidden = Boolean(url);
    refresh();
  }
  async function upload(file) {
    if (!TYPES.includes(file.type)) { say("That file is not a JPG, PNG or WebP picture.", true); return; }
    if (file.size > MAX_BYTES) { say(`That picture is ${(file.size / 1048576).toFixed(1)} MB. The limit is 5 MB.`, true); return; }
    say("Uploading…"); saveBtn.disabled = true;
    try {
      const { image_url } = await api.upload("/api/organizer/images", file);
      set(image_url); say("Added. Save to keep it.");
    } catch (err) {
      say(err instanceof ApiError ? err.message : "The upload did not work. Please try again.", true);
    } finally { saveBtn.disabled = false; }
  }
  for (const el of [input, again]) el.addEventListener("change", () => { const file = el.files[0]; el.value = ""; if (file) void upload(file); });
  for (const type of ["dragenter", "dragover"]) drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.add("is-over"); });
  for (const type of ["dragleave", "drop"]) drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.remove("is-over"); });
  drop.addEventListener("drop", (e) => { const file = e.dataTransfer?.files?.[0]; if (file) void upload(file); });

  pickers[key] = { set, say };
  $("#pics").append(h("div", { class: "photo pic" }, h("p", { class: "pic__title" }, title), drop, shown, bar, status, h("p", { class: "field__hint" }, hint)));
}

/* ---------- Form <-> profile ---------- */
function fill(profile) {
  profileId = profile.id;
  for (const name of FIELDS) form.elements[name].value = profile[name] ?? "";
  pickers.logo_url.set(profile.logo_url);
  pickers.cover_url.set(profile.cover_url);
  $("#view").href = `/hosts/${encodeURIComponent(profile.id)}`;
  $("#view").hidden = false;
  $("#danger").hidden = false;
  saveBtn.textContent = "Save changes";
}

const current = () => ({
  display_name: form.elements.display_name.value.trim(),
  bio: form.elements.bio.value.trim() || null,
  logo_url: images.logo_url,
  cover_url: images.cover_url,
  website_url: form.elements.website_url.value.trim() || null,
  instagram_url: form.elements.instagram_url.value.trim() || null,
  facebook_url: form.elements.facebook_url.value.trim() || null,
  x_url: form.elements.x_url.value.trim() || null,
  contact_email: form.elements.contact_email.value.trim() || null,
  contact_phone: form.elements.contact_phone.value.trim() || null,
});

function refresh() {
  const bio = form.elements.bio.value.length;
  $("#bio-count").textContent = `${bio} of 1000 characters`;
  const p = current();
  const name = p.display_name || "Your name";
  // The preview only shows links that already read as https links; typed handles are turned into links when you save.
  const looksLinked = Object.fromEntries(["website_url", "instagram_url", "facebook_url", "x_url"].map((k) => [k, /^https:\/\//i.test(p[k] || "") ? p[k] : null]));
  const chips = hostLinks({ ...p, ...looksLinked });
  const inert = chips && chips.cloneNode(true);
  inert?.querySelectorAll("a").forEach((a) => { const span = h("span", { class: a.className }); span.append(...a.childNodes); a.replaceWith(span); });
  clear($("#preview")).append(
    h("div", { class: "hostedby hostedby--preview" },
      avatar(name, p.logo_url),
      h("span", { class: "hostedby__text" }, h("span", { class: "hostedby__label" }, "Hosted by"), h("span", { class: "hostedby__name" }, name)),
      h("span", { class: "hostedby__go" }, "View host", icon("arrow-right"))),
    p.bio ? h("p", { class: "preview__bio" }, p.bio.length > 180 ? `${p.bio.slice(0, 177)}…` : p.bio) : null,
    inert);
}

/* ---------- Save and remove ---------- */
function say(message) {
  alertBox.className = message ? "alert alert--error" : "";
  alertBox.textContent = message || "";
}

async function save(e) {
  e.preventDefault();
  say("");
  showFieldErrors(form, {});
  setBusy(saveBtn, true, "Saving…");
  try {
    const { profile } = await api.put("/api/organizer/profile", current());
    fill(profile); // shows what was really saved: handles are now links
    setBusy(saveBtn, false);
    saveBtn.textContent = "Save changes";
    refresh();
    toast("Host page saved.");
  } catch (err) {
    setBusy(saveBtn, false);
    say(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
    for (const key of ["logo_url", "cover_url"]) if (err.fields?.[key]) pickers[key].say(err.fields[key], true);
    if (err.fields && showFieldErrors(form, err.fields)) return;
    alertBox.focus();
  }
}

async function remove() {
  const ok = await confirmDialog({
    title: "Remove your host page?",
    body: "Your events stay as they are, but they stop showing a host card and your page goes away. This can't be undone.",
    confirmLabel: "Remove host page",
    danger: true,
  });
  if (!ok) return;
  try {
    await api.del("/api/organizer/profile");
    toast("Host page removed.");
    location.assign("/organize");
  } catch (err) {
    say(err.message);
    alertBox.focus();
  }
}
