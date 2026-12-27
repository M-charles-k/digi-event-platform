/* The notification centre: what has changed for the person, and how they want to hear about it. */
import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { requireUser } from "../core/session.js";
import { h, icon, $, clear } from "../core/dom.js";
import { fmtDate, fmtTime } from "../core/format.js";
import { setBusy, showFieldErrors, toast } from "../core/ui.js";
import { digiLoader, statePanel } from "../ui/components.js";
import { disablePush, enablePush, pushState } from "../features/push.js";

const app = $("#app");
const alertBox = $("#alert");
const ICONS = { event_cancelled: "x", event_changed: "calendar", refund_sent: "cash", request_decided: "shield", host_new_event: "sparkle" };

let items = [];
let unread = 0;
let prefs = null;
let channels = { push: { enabled: false, public_key: null }, whatsapp: { enabled: false } };

(async function init() {
  initShell();
  if (!(await requireUser())) return;
  clear(app).append(digiLoader("Loading your notifications…", { block: true }));
  try {
    const [list, settings] = await Promise.all([api.get("/api/notifications?limit=50"), api.get("/api/notifications/preferences")]);
    ({ notifications: items, unread } = list);
    ({ preferences: prefs, channels } = settings);
    await render();
  } catch (err) {
    clear(app).append(statePanel({ iconName: "x", title: "We couldn’t load your notifications", text: err.message,
      action: h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: () => location.reload() }, "Try again") }));
  }
})();

const when = (iso) => `${fmtDate(iso)}, ${fmtTime(iso)}`;
const say = (message, kind = "error") => { alertBox.className = message ? `alert alert--${kind}` : ""; alertBox.textContent = message || ""; };

async function markRead(body) {
  const { marked } = await api.post("/api/notifications/read", body);
  return marked;
}

function announce() {
  document.dispatchEvent(new CustomEvent("end:notifications-read", { detail: { unread } }));
}

/* ---------- The list ---------- */
function item(n) {
  const body = h("span", { class: "notice__text" },
    h("strong", { class: "notice__title" }, n.title),
    n.body ? h("span", { class: "notice__body" }, n.body) : null,
    h("small", { class: "notice__when" }, when(n.created_at)));
  const lead = h("span", { class: `notice__icon notice__icon--${n.kind}` }, icon(ICONS[n.kind] ?? "bell"));
  const classes = `notice${n.read ? "" : " is-unread"}`;
  const open = async (e) => {
    if (!n.read) {
      e?.preventDefault();
      try { await markRead({ ids: [n.id] }); n.read = true; unread = Math.max(0, unread - 1); announce(); } catch { /* still open it */ }
    }
    if (n.url) location.assign(n.url);
    else { renderList(); }
  };
  return n.url
    ? h("li", null, h("a", { class: classes, href: n.url, onclick: open }, lead, body, n.read ? null : h("span", { class: "notice__dot", title: "Unread" }, h("span", { class: "sr-only" }, "Unread"))))
    : h("li", null, h("button", { class: classes, type: "button", onclick: open }, lead, body, n.read ? null : h("span", { class: "notice__dot" }, h("span", { class: "sr-only" }, "Unread"))));
}

const listBox = h("div", { class: "notify__list" });
function renderList() {
  clear(listBox);
  const actions = $("#head-actions");
  clear(actions);
  if (unread > 0) {
    const all = h("button", { class: "btn btn--ghost btn--sm", type: "button" }, icon("check"), "Mark all as read");
    all.addEventListener("click", async () => {
      setBusy(all, true, "Marking…");
      try {
        await markRead({ all: true });
        for (const n of items) n.read = true;
        unread = 0;
        announce();
        renderList();
      } catch (err) { setBusy(all, false); say(err.message); }
    });
    actions.append(all);
  }
  if (!items.length) {
    listBox.append(statePanel({
      iconName: "bell", title: "Nothing yet.",
      text: "You’ll see it here if an event you booked is cancelled or moved, when a refund is sent, and when a host you follow posts a new event.",
      action: h("a", { class: "btn btn--primary btn--sm", href: "/" }, "Find events"),
    }));
    return;
  }
  listBox.append(h("ul", { class: "notify__items" }, items.map(item)));
}

/* ---------- How you want to hear ---------- */
function check(name, label, hint) {
  const box = h("input", { type: "checkbox", id: `p-${name}`, name, checked: Boolean(prefs[name]) });
  box.addEventListener("change", async () => {
    box.disabled = true;
    try {
      ({ preferences: prefs, channels } = await api.put("/api/notifications/preferences", { [name]: box.checked }));
      toast("Saved.");
    } catch (err) { box.checked = !box.checked; say(err.message); }
    box.disabled = false;
  });
  return h("label", { class: "optrow", for: `p-${name}` }, box,
    h("span", null, h("strong", null, label), hint ? h("small", null, hint) : null));
}

async function devicePanel() {
  const box = h("div", { class: "prefs__device" });
  const paint = async () => {
    clear(box);
    const state = await pushState();
    if (!channels.push.enabled) {
      box.append(h("p", { class: "field__hint" }, "Browser notifications aren’t switched on for this site yet, so messages only appear here and in the bell."));
      return;
    }
    if (state === "unsupported") { box.append(h("p", { class: "field__hint" }, "This browser can’t show notifications from digi. Messages still appear here and in the bell.")); return; }
    if (state === "blocked") { box.append(h("p", { class: "field__hint" }, "Notifications are blocked for digi in this browser. Allow them in the browser’s site settings, then come back.")); return; }
    const on = state === "on";
    const button = h("button", { class: `btn btn--sm ${on ? "btn--ghost" : "btn--primary"}`, type: "button" }, icon("bell"), on ? "Turn off on this device" : "Turn on for this device");
    button.addEventListener("click", async () => {
      setBusy(button, true, on ? "Turning off…" : "Turning on…");
      try {
        if (on) await disablePush(); else await enablePush(channels.push.public_key);
        ({ preferences: prefs } = await api.get("/api/notifications/preferences"));
        say("");
        toast(on ? "Notifications are off on this device." : "Notifications are on for this device.");
      } catch (err) { say(err.message); }
      await paint();
    });
    box.append(button, h("p", { class: "field__hint" }, on ? "This browser will show a message even when digi is closed." : "You’ll be asked for permission. It only works in this browser."));
  };
  await paint();
  return box;
}

function whatsappPanel() {
  if (!channels.whatsapp.enabled) {
    return h("div", { class: "prefs__group" },
      h("h3", null, "WhatsApp"),
      h("p", { class: "field__hint" }, "WhatsApp messages aren’t switched on for this site, so nothing is sent there."));
  }
  const number = h("input", { class: "input", id: "wa-number", name: "whatsapp_number", type: "tel", autocomplete: "tel", inputmode: "tel", placeholder: "+254712345678", value: prefs.whatsapp_number ?? "" });
  const consent = h("input", { type: "checkbox", id: "wa-consent", checked: Boolean(prefs.whatsapp_consent_at) });
  const on = h("input", { type: "checkbox", id: "wa-on", checked: prefs.tickets_whatsapp });
  const save = h("button", { class: "btn btn--primary btn--sm", type: "submit" }, "Save WhatsApp settings");
  const form = h("form", { class: "prefs__group", novalidate: true, "aria-labelledby": "wa-h" },
    h("h3", { id: "wa-h" }, "WhatsApp"),
    h("label", { class: "optrow", for: "wa-on" }, on, h("span", null, h("strong", null, "Send ticket updates to my WhatsApp"), h("small", null, "Cancelled or moved events and refunds. Never ads."))),
    h("div", { class: "field" }, h("label", { class: "field__label", for: "wa-number" }, "WhatsApp number"), number,
      h("span", { class: "field__hint" }, "With + and the country code, for example +254712345678.")),
    h("label", { class: "optrow", for: "wa-consent" }, consent, h("span", null, h("strong", null, "This is my number and I agree"), h("small", null, "I want WhatsApp messages about my tickets. I can switch this off here at any time, and the number is then deleted."))),
    save);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    setBusy(save, true, "Saving…");
    const body = on.checked
      ? { tickets_whatsapp: true, whatsapp_number: number.value.trim() || null, whatsapp_consent: consent.checked || undefined }
      : { tickets_whatsapp: false };
    try {
      ({ preferences: prefs, channels } = await api.put("/api/notifications/preferences", body));
      say("");
      toast(prefs.tickets_whatsapp ? "WhatsApp updates are on." : "WhatsApp updates are off.");
      if (!prefs.tickets_whatsapp) { number.value = ""; consent.checked = false; }
    } catch (err) {
      showFieldErrors(form, err.fields);
      say(err.fields?.whatsapp_number || err.fields?.whatsapp_consent || err.message);
    }
    setBusy(save, false);
  });
  return form;
}

async function render() {
  renderList();
  const side = h("aside", { class: "account__card prefs", "aria-labelledby": "prefs-h" },
    h("h2", { id: "prefs-h" }, "How you hear from us"),
    h("p", { class: "account__lead" }, "Everything always appears here and in the bell. These choices add a message on your phone or computer."),
    h("div", { class: "prefs__group" }, h("h3", null, "This device"), await devicePanel()),
    h("div", { class: "prefs__group" },
      h("h3", null, "Your tickets"),
      check("tickets_push", "Browser notifications for ticket updates", "A cancelled or moved event, or a refund. Needs this device turned on above.")),
    h("div", { class: "prefs__group" },
      h("h3", null, "Hosts you follow"),
      check("news_in_app", "Tell me here about new events", "Shows up in the list and the bell."),
      check("news_push", "Also send a browser notification", "Off unless you want it.")),
    whatsappPanel());
  clear(app).append(h("div", { class: "account__grid" }, h("section", { "aria-label": "Your notifications" }, listBox), side));
}
