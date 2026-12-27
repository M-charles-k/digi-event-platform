/* Create or edit an event (same form for both), with photo upload and a live preview. */

import { initShell } from "../core/shell.js";
import { api, ApiError } from "../core/api.js";
import { requireHost } from "../core/session.js";
import { h, icon, $, $$, clear } from "../core/dom.js";
import { toLocalInput } from "../core/format.js";
import { eventCard, statePanel } from "../ui/components.js";
import { confirmDialog, setBusy, showFieldErrors, toast } from "../core/ui.js";
import { plural } from "../features/organizer-shared.js";

const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ["image/jpeg", "image/png", "image/webp"];

const form = $("#event-form");
const alertBox = $("#form-alert");
const saveBtn = $("#save");
const editId = decodeURIComponent((location.pathname.match(/^\/organize\/events\/([^/]+)\/edit\/?$/) || [])[1] || "") || null;
let imageUrl = null;
let booked = 0;
let lastCategory = null;
let previewTimer = 0;

(async function init() {
  initShell();
  if (!(await requireHost())) return;
  form.addEventListener("submit", save);
  form.addEventListener("input", refresh);
  form.addEventListener("change", refresh);
  wirePhoto();
  if (editId) await startEditing();
  else {
    form.elements.start_date.min = toLocalInput(new Date().toISOString());
    refresh();
  }
})();

/* ---------- Edit mode ---------- */
async function startEditing() {
  try {
    const { event } = await api.get(`/api/organizer/events/${encodeURIComponent(editId)}`);
    if (event.cancelled) {
      form.replaceWith(statePanel({
        iconName: "x", title: "This event was cancelled", text: "A cancelled event can’t be edited. Guests can still open its page to see why.",
        action: h("a", { class: "btn btn--primary btn--sm", href: `/organize/events/${encodeURIComponent(editId)}` }, "Back to this event"),
      }));
      return;
    }
    const f = form.elements;
    document.title = `Edit ${event.title} | digi`;
    $("#page-title").textContent = "Edit your event.";
    $("#page-sub").textContent = "Changes show on the event page as soon as you save. If you move the date, time or place, the people holding tickets are told.";
    $("#form-title").textContent = event.title;
    saveBtn.textContent = "Save changes";
    $("#back").lastChild.textContent = " Back to this event";
    $("#back").href = `/organize/events/${encodeURIComponent(editId)}`;
    $("#cancel").href = `/organize/events/${encodeURIComponent(editId)}`;
    f.title.value = event.title;
    f.category.value = event.category || "Other";
    f.description.value = event.description || "";
    f.start_date.value = toLocalInput(event.start_date);
    f.end_date.value = toLocalInput(event.end_date);
    f.location.value = event.location || "";
    f.price.value = event.price;
    f.max_attendees.value = event.max_attendees ?? "";
    booked = event.tickets_booked || 0;
    if (booked) {
      f.max_attendees.min = String(booked);
      $("#limit-hint").textContent = `${plural(booked, "ticket")} already booked, so the limit can't go below that.`;
    }
    setImage(event.image_url);
    $("#danger").hidden = false;
    $("#delete").addEventListener("click", () => remove(event));
    refresh();
  } catch (err) {
    form.replaceWith(statePanel({
      iconName: "x", title: err.status === 404 || err.status === 403 ? "We can't find that event" : "We couldn't load this event",
      text: err.status === 404 || err.status === 403 ? "It may have been deleted, or it belongs to another organizer." : err.message,
      action: h("a", { class: "btn btn--primary btn--sm", href: "/organize" }, "Back to your events"),
    }));
    $(".preview")?.remove();
  }
}

/* ---------- Photo ---------- */
function wirePhoto() {
  const drop = $("#drop");
  for (const input of [$("#photo-file"), $("#photo-file2")]) {
    input.addEventListener("change", () => { const file = input.files[0]; input.value = ""; if (file) void upload(file); });
  }
  for (const type of ["dragenter", "dragover"]) drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.add("is-over"); });
  for (const type of ["dragleave", "drop"]) drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.remove("is-over"); });
  drop.addEventListener("drop", (e) => { const file = e.dataTransfer?.files?.[0]; if (file) void upload(file); });
  $("#photo-remove").addEventListener("click", () => { setImage(null); photoSay("Photo removed. We will draw one from your event name instead."); refresh(); });
}

function photoSay(message, bad = false) {
  const el = $("#photo-status");
  el.textContent = message || "";
  el.classList.toggle("photo__status--bad", bad);
}

function setImage(url) {
  imageUrl = url || null;
  const img = $("#photo-img");
  if (imageUrl) img.src = imageUrl;
  else img.removeAttribute("src");
  $("#photo-shown").hidden = !imageUrl;
  $("#photo-bar").hidden = !imageUrl;
  $("#drop").hidden = Boolean(imageUrl);
}

async function upload(file) {
  if (!TYPES.includes(file.type)) { photoSay("That file is not a JPG, PNG or WebP photo.", true); return; }
  if (file.size > MAX_BYTES) { photoSay(`That photo is ${(file.size / 1048576).toFixed(1)} MB. The limit is 5 MB.`, true); return; }
  photoSay("Uploading…");
  saveBtn.disabled = true;
  try {
    const { image_url } = await api.upload("/api/organizer/images", file);
    setImage(image_url);
    photoSay("Photo added.");
    refresh();
  } catch (err) {
    photoSay(err instanceof ApiError ? err.message : "The upload did not work. Please try again.", true);
  } finally {
    saveBtn.disabled = false;
  }
}

/* ---------- Progress and preview ---------- */
function refresh() {
  updateMeter();
  clearTimeout(previewTimer);
  previewTimer = setTimeout(updatePreview, 120);
}

function updateMeter() {
  const f = form.elements;
  const start = f.start_date.value, end = f.end_date.value;
  const done = [
    f.title.value.trim().length > 0,
    Boolean(start && end && new Date(end) > new Date(start)),
    f.price.value !== "" && Number(f.price.value) >= 0,
  ];
  $$("fieldset[data-step]", form).forEach((fs) => fs.classList.toggle("is-done", done[Number(fs.dataset.step)]));
  $$(".meter span", form).forEach((bar, i) => bar.classList.toggle("is-done", done[i]));
  const text = `${done.filter(Boolean).length} of 3 sections ready`;
  const label = $("#meter-text");
  if (label.textContent !== text) label.textContent = text;
}

const validIso = (value, fallback) => {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : fallback;
};

function updatePreview() {
  const f = form.elements;
  const soon = new Date(Date.now() + 7 * 86400000);
  soon.setHours(18, 0, 0, 0);
  const limit = f.max_attendees.value === "" ? null : Number(f.max_attendees.value);
  const category = f.category.value || "Other";
  const card = eventCard({
    id: "preview",
    title: f.title.value.trim() || "Your event name",
    category,
    start_date: validIso(f.start_date.value, soon.toISOString()),
    end_date: validIso(f.end_date.value, new Date(soon.getTime() + 3 * 3600000).toISOString()),
    location: f.location.value.trim() || "Where it’s happening",
    price: Number(f.price.value) || 0,
    max_attendees: limit,
    spots_left: limit == null ? null : Math.max(0, limit - booked),
    sold_out: limit != null && limit - booked <= 0,
    image_url: imageUrl,
  }, { preview: true });
  if (lastCategory !== null && category !== lastCategory) card.classList.add("is-fresh"); // only a new category earns a flourish
  lastCategory = category;
  $("#preview").replaceChildren(card);
}

/* ---------- Save and delete ---------- */
function say(message) {
  alertBox.className = message ? "alert alert--error" : "";
  alertBox.textContent = message || "";
}

async function save(e) {
  e.preventDefault();
  say("");
  showFieldErrors(form, {});
  const f = form.elements;
  if (!f.start_date.value || !f.end_date.value) {
    const message = "Choose a start and an end time.";
    say(message);
    showFieldErrors(form, { [f.start_date.value ? "end_date" : "start_date"]: message });
    return;
  }
  const body = {
    title: f.title.value,
    category: f.category.value,
    description: f.description.value,
    start_date: new Date(f.start_date.value).toISOString(),
    end_date: new Date(f.end_date.value).toISOString(),
    location: f.location.value,
    price: f.price.value === "" ? 0 : Number(f.price.value),
    max_attendees: f.max_attendees.value === "" ? null : Number(f.max_attendees.value),
    image_url: imageUrl,
  };
  setBusy(saveBtn, true, "Saving…");
  try {
    const { event } = editId
      ? await api.put(`/api/organizer/events/${encodeURIComponent(editId)}`, body)
      : await api.post("/api/organizer/events", body);
    location.assign(`/organize/events/${encodeURIComponent(event.id)}?${editId ? "saved" : "created"}=1`);
  } catch (err) {
    setBusy(saveBtn, false);
    say(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
    if (err.fields?.image_url) photoSay(err.fields.image_url, true);
    if (err.fields && showFieldErrors(form, err.fields)) return;
    alertBox.focus();
  }
}

async function remove(event) {
  const ok = await confirmDialog({
    title: "Delete this event?",
    body: `“${event.title}” and all of its bookings will be removed. This can't be undone.`,
    confirmLabel: "Delete event",
    danger: true,
  });
  if (!ok) return;
  try {
    await api.del(`/api/organizer/events/${encodeURIComponent(event.id)}`);
    location.assign("/organize?deleted=1");
  } catch (err) {
    say(err.message);
    alertBox.focus();
  }
}
