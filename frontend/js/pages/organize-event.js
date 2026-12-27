/* One event, from the host's side: numbers, the guest list (with CSV), check-in at the door and the door team. */
import { createDoor } from "../features/door.js";
import { mountStaffTeam } from "../features/staff-team.js";
import { initShell } from "../core/shell.js";
import { api, ApiError } from "../core/api.js";
import { requireHost } from "../core/session.js";
import { h, icon, $ } from "../core/dom.js";
import { fmtDay, fmtTime, fmtMoney, fmtDate } from "../core/format.js";
import { statePanel } from "../ui/components.js";
import { confirmDialog, setBusy, toast } from "../core/ui.js";
import { rollNumber } from "../motion/numroll.js";
import { copyText, kpiTile, plural, soldMeter, statusOf, statusPill } from "../features/organizer-shared.js";
import { celebrate, slideTabs } from "../motion/extras.js";
import { motionOK } from "../motion/env.js";
import { shareControl } from "../features/share.js";
import { askToCancel } from "../features/cancel-event.js";
import { mountPromotionKit } from "../features/promotion-kit.js";

const id = decodeURIComponent((location.pathname.match(/^\/organize\/events\/([^/]+)\/?$/) || [])[1] || "");
const base = `/api/organizer/events/${encodeURIComponent(id)}`;
const num = (n) => Number(n || 0).toLocaleString("en-KE");

const tiles = {
  tickets: kpiTile({ iconName: "ticket", label: "Tickets sold", note: "" }),
  income: kpiTile({ iconName: "cash", label: "Income (KSh)", note: "from confirmed bookings", lead: true }),
  inside: kpiTile({ iconName: "door", label: "People checked in", note: "" }),
  orders: kpiTile({ iconName: "list", label: "Bookings", note: "one per guest who booked" }),
};
for (const t of Object.values(tiles)) $("#kpis").append(t.el);

let event = null;
let guests = [];
let refunds = []; // paid guests who are owed their money back
let refundHistory = []; // refunds already sent and reconciled
let query = "";
let staffTeam = null;
let timer = 0;
let entered = false; // the guest rows play their entrance once, not on every refresh
let flashId = null;  // the booking that was just checked in

(async function init() {
  initShell();
  if (!(await requireHost())) return;
  wireTabs();
  $("#find").addEventListener("input", (e) => { query = e.target.value.trim().toLowerCase(); renderGuests(); });
  $("#panel-door").append(door.el);
  staffTeam = mountStaffTeam($("#panel-staff"), { id, getEvent: () => event });
  $("#csv").href = `${base}/attendees.csv`;
  await load();
  const q = new URLSearchParams(location.search);
  if (q.has("created")) toast("Your event is live.");
  else if (q.has("saved")) toast("Changes saved.");
  if (q.has("created") || q.has("saved")) history.replaceState(null, "", location.pathname + location.hash);
})();

/* ---------- Loading ---------- */
async function load() {
  try {
    const [{ event: ev }, { attendees }] = await Promise.all([api.get(base), api.get(`${base}/attendees`)]);
    event = ev;
    guests = attendees;
    await loadRefunds();
    showHeader();
    mountPromotionKit($("#promotion-kit"), event);
    $("#manage").hidden = false;
    renderAll(true);
    selectTab(fromHash(), false);
  } catch (err) {
    const missing = err.status === 404 || err.status === 403;
    $("#title").textContent = missing ? "We can't find that event" : "We couldn't load this event";
    $("#meta").textContent = "";
    $("#kpis").replaceWith(statePanel({
      iconName: "x",
      title: missing ? "It may have been deleted, or it belongs to someone else" : "Something went wrong",
      text: missing ? "Only the person who created an event can manage its guests." : err.message,
      action: missing
        ? h("a", { class: "btn btn--primary btn--sm", href: "/organize" }, "Back to your events")
        : h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: () => location.reload() }, "Try again"),
    }));
  }
}

/** Fetch the guest list again (new bookings, other door staff) without disturbing what's on screen. */
async function refresh() {
  if (door.busy || document.hidden) return;
  try {
    const [{ event: ev }, { attendees }] = await Promise.all([api.get(base), api.get(`${base}/attendees`)]);
    event = ev;
    guests = attendees;
    await loadRefunds();
    renderAll(false);
  } catch { /* the next tick tries again */ }
}

/* ---------- Refunds (only appears when someone is owed money) ---------- */
async function loadRefunds() {
  try {
    const [due, history] = await Promise.all([api.get(`${base}/refunds`), api.get(`${base}/refund-history`)]);
    refunds = due.refunds ?? [];
    refundHistory = history.refunds ?? [];
  } catch (err) {
    // Stage 09 databases still load the due list; Stage 10 adds the immutable settlement history.
    try { refunds = (await api.get(`${base}/refunds`)).refunds ?? []; } catch { refunds = []; }
    refundHistory = [];
  }
  renderRefunds();
}

function renderRefunds() {
  const box = $("#refunds");
  box.hidden = refunds.length === 0 && refundHistory.length === 0;
  if (box.hidden) { box.replaceChildren(); return; }
  const owed = refunds.reduce((n, r) => n + r.amount, 0);
  const children = [
    h("h2", { id: "refunds-h" }, refunds.length ? `${plural(refunds.length, "refund")} to send · KSh ${num(owed)}` : "Refunds"),
  ];
  if (refunds.length) {
    children.push(
      h("p", { class: "refunds__help" }, "These guests paid but no longer have a seat. Send each refund through the original payment provider or your agreed payment channel first. Then record the settlement reference here. Digi does not transfer the money."),
      h("ul", { class: "refunds__list" }, refunds.map(refundRow)));
  }
  if (refundHistory.length) {
    children.push(
      h("h3", { class: "refunds__history-title" }, "Recently recorded refunds"),
      h("p", { class: "refunds__help" }, "These refunds were marked complete with an external settlement reference. Keep the matching provider or bank receipt for your records."),
      h("ul", { class: "refunds__list refunds__list--history" }, refundHistory.map(refundHistoryRow)));
  }
  box.replaceChildren(...children);
}

function refundRow(r) {
  const name = `${r.first_name} ${r.last_name}`.trim() || r.email;
  const done = h("button", { class: "btn btn--ghost btn--sm", type: "button", "aria-label": `Mark ${name} as refunded` }, icon("check"), "Mark refunded");
  done.addEventListener("click", async () => {
    const ok = await confirmDialog({ title: "Record a completed refund?", body: `Only continue after you have actually sent KSh ${num(r.amount)} back to ${name}. You will need the provider or bank settlement reference.`, confirmLabel: "Continue" });
    if (!ok) return;
    const method = (window.prompt("How was the refund sent? Enter paystack, mpesa, bank, or other.", "paystack") || "").trim().toLowerCase();
    if (!["paystack", "mpesa", "bank", "other"].includes(method)) { toast("Choose paystack, mpesa, bank, or other.", "error"); return; }
    const external_reference = (window.prompt("Enter the refund, M-Pesa, or bank transaction reference:") || "").trim();
    if (external_reference.length < 3 || external_reference.length > 120) { toast("Enter a valid settlement reference (3–120 characters).", "error"); return; }
    setBusy(done, true, "Saving…");
    try {
      await api.post(`${base}/refunds/${encodeURIComponent(r.reference)}/refunded`, { method, external_reference });
      toast("Refund settlement recorded.");
      await loadRefunds();
    } catch (err) {
      setBusy(done, false);
      toast(err.message, "error");
    }
  });
  return h("li", { class: "refunds__row" },
    h("div", null, h("strong", null, name), h("small", null, `${r.email} · paid ${fmtDate(r.paid_at)}`)),
    h("div", { class: "refunds__ref" }, h("span", { class: "code" }, r.reference),
      h("button", { class: "btn btn--ghost btn--sm", type: "button", "aria-label": `Copy payment reference for ${name}`, onclick: () => copyText(r.reference, toast, "Reference copied.") }, icon("copy"))),
    h("strong", { class: "refunds__amt" }, `KSh ${num(r.amount)}`),
    done);
}


function refundHistoryRow(r) {
  return h("li", { class: "refunds__row refunds__row--history" },
    h("div", null, h("strong", null, `KSh ${num(r.amount)}`), h("small", null, `Recorded ${fmtDate(r.recorded_at)}`)),
    h("div", { class: "refunds__ref" }, h("span", { class: "code" }, r.reference)),
    h("div", null, h("strong", null, r.method.toUpperCase()), h("small", null, r.external_reference)),
    r.note ? h("small", null, r.note) : h("span", { class: "refunds__settled" }, "Recorded"));
}

function showHeader() {
  document.title = `${event.title}: guests and door | digi`;
  $("#title").textContent = event.title;
  $("#meta").textContent = `${fmtDay(event.start_date)}, ${fmtTime(event.start_date)}${event.location ? ` · ${event.location}` : ""}`;
  $("#head-top").replaceChildren(statusPill(event));
  const open = statusOf(event).key !== "done" && !event.cancelled;
  $("#head-actions").replaceChildren(...[
    event.cancelled ? null : h("a", { class: "btn btn--ghost btn--sm", href: `/organize/events/${encodeURIComponent(id)}/edit` }, icon("pencil"), "Edit event"),
    h("a", { class: "btn btn--ghost btn--sm", href: `/events/${encodeURIComponent(id)}` }, icon("external"), "View page"),
    event.cancelled ? null : shareControl(event), // copy the link or send it on WhatsApp or email, to get the first guests
    open ? h("button", { class: "btn btn--danger btn--sm", type: "button", onclick: (e) => void cancelEvent(e.currentTarget) }, icon("x"), "Cancel event") : null,
  ].filter(Boolean));
  $("#cancel-banner").replaceChildren(...(event.cancelled
    ? [h("div", { class: "alert alert--error", role: "status" }, h("strong", null, "This event was cancelled."), event.cancel_reason ? ` Reason given to guests: ${event.cancel_reason}` : "")]
    : []));
}

async function cancelEvent(button) {
  const reason = await askToCancel({ event, guests });
  if (reason == null) return;
  setBusy(button, true, "Cancelling…");
  try {
    const { cancelled_bookings: bookings, refunds_due: refundsDue } = await api.post(`${base}/cancel`, { reason });
    toast(`Event cancelled. ${plural(bookings, "booking")} cancelled${refundsDue ? `, ${plural(refundsDue, "refund")} to send` : ""}.`);
    await load();
  } catch (err) {
    setBusy(button, false);
    $("#alert").className = "alert alert--error";
    $("#alert").textContent = err.message;
    $("#alert").focus();
  }
}

/* ---------- Numbers (from the guest list, so they always agree with the table and the door) ---------- */
function counts() {
  const people = guests.reduce((n, g) => n + g.number_of_attendees, 0);
  const inside = guests.reduce((n, g) => n + (g.checked_in_at ? g.number_of_attendees : 0), 0);
  const revenue = guests.reduce((n, g) => n + Number(g.total_price || 0), 0);
  return { people, inside, revenue };
}

function renderAll(first) {
  const { people, inside, revenue } = counts();
  const ms = first ? undefined : 250;
  rollNumber(tiles.tickets.value, people, num, ms ?? 700);
  rollNumber(tiles.income.value, revenue, num, ms ?? 900);
  rollNumber(tiles.inside.value, inside, num, ms ?? 600);
  rollNumber(tiles.orders.value, guests.length, num, ms ?? 500);
  tiles.tickets.note.textContent = event.max_attendees ? `of ${num(event.max_attendees)} available` : "no ticket limit";
  tiles.inside.note.textContent = people ? `${Math.round((inside / people) * 100)}% of ticket holders` : "no one has booked yet";
  $("#meter-slot").replaceChildren(soldMeter({ ...event, tickets_booked: people, spots_left: event.max_attendees ? Math.max(0, event.max_attendees - people) : null }));
  $("#guest-count").textContent = String(guests.length);
  renderGuests();
  door.update();
}

/* ---------- Guests ---------- */
function matches(g) {
  if (!query) return true;
  return `${g.first_name} ${g.last_name} ${g.email} ${g.code}`.toLowerCase().includes(query);
}

function renderGuests() {
  const box = $("#guests");
  const list = guests.filter(matches);
  $("#csv").hidden = guests.length === 0;
  $(".tools .search").hidden = guests.length === 0;
  if (!guests.length) {
    box.replaceChildren(statePanel(event?.cancelled
      ? { iconName: "users", title: "No guests left", text: "Everyone’s booking was cancelled along with the event, and each guest was told. Any money that was paid is listed under refunds." }
      : {
        iconName: "users", title: "No bookings yet",
        text: "Guests appear here the moment they book. Share your event page to get the first one.",
        action: h("button", { class: "btn btn--primary btn--sm", type: "button", onclick: () => copyText(`${location.origin}/events/${encodeURIComponent(id)}`, toast, "Event link copied.") }, icon("copy"), "Copy event link"),
      }));
    return;
  }
  $("#find-status").textContent = query ? `${plural(list.length, "guest")} match “${$("#find").value.trim()}”.` : "";
  if (!list.length) {
    box.replaceChildren(statePanel({ iconName: "search", title: "No guest matches that", text: "Try a first name, an email address or part of a code." }));
    return;
  }
  const table = h("table", { class: "people" },
    h("caption", { class: "sr-only" }, `Guests booked for ${event.title}`),
    h("thead", null, h("tr", null,
      h("th", { scope: "col" }, "Guest"), h("th", { scope: "col" }, "Code"), h("th", { scope: "col", class: "num" }, "Tickets"),
      h("th", { scope: "col", class: "num" }, "Paid"), h("th", { scope: "col" }, "Booked"), h("th", { scope: "col", class: "people__act" }, "Door"))),
    h("tbody", null, list.map(row)));
  if (!entered) { table.classList.add("people--enter"); entered = true; }
  box.replaceChildren(table);
}

function row(g, i) {
  const name = `${g.first_name} ${g.last_name}`.trim();
  const inside = Boolean(g.checked_in_at);
  const fresh = flashId === g.booking_id;
  if (fresh) flashId = null;
  return h("tr", { class: `${inside ? "is-in" : ""}${fresh ? " just-in" : ""}`.trim(), style: { "--i": String(Math.min(i, 12)) } },
    h("td", { class: "people__who" }, name, h("small", null, g.email)),
    h("td", { "data-label": "Code" }, h("span", { class: "code" }, g.code)),
    h("td", { class: "num", "data-label": "Tickets" }, String(g.number_of_attendees)),
    h("td", { class: "num", "data-label": "Paid" }, fmtMoney(g.total_price)),
    h("td", { "data-label": "Booked" }, fmtDate(g.booking_date)),
    h("td", { class: "people__act" },
      inside
        ? [h("span", { class: "pill pill--in" }, `In at ${fmtTime(g.checked_in_at)}`), " ",
           h("button", { class: "btn btn--ghost btn--sm", type: "button", "aria-label": `Undo check-in for ${name}`, onclick: () => void door.undo(g) }, icon("undo"), "Undo")]
        : h("button", { class: "btn btn--ghost btn--sm", type: "button", "aria-label": `Check in ${name}`, onclick: () => void door.checkIn({ booking_id: g.booking_id }) }, icon("check"), "Check in")));
}

/* ---------- Door (shared with the staff screen) ---------- */
const door = createDoor({
  base: `/api/door/events/${encodeURIComponent(id)}`,
  getGuests: () => guests,
  onChange: ({ booking_id: bookingId, fresh }) => { if (fresh) flashId = bookingId; renderAll(false); },
  onUnknown: () => void refresh(),
});

/* ---------- Tabs (arrow keys move between them; #door and #staff open those tabs) ---------- */
const TABS = ["guests", "door", "staff"];
const fromHash = () => (TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "guests");

function wireTabs() {
  const tabs = TABS.map((name) => $(`#tab-${name}`));
  for (const tab of tabs) {
    tab.addEventListener("click", () => selectTab(tab.id.slice(4), true));
    tab.addEventListener("keydown", (e) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const i = tabs.indexOf(tab);
      const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      tabs[next].focus();
      tabs[next].click();
    });
  }
  addEventListener("hashchange", () => selectTab(fromHash(), false));
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !$("#panel-door").hidden) void refresh(); });
}

function selectTab(which, focusInput) {
  for (const name of TABS) {
    const on = name === which;
    $(`#tab-${name}`).setAttribute("aria-selected", String(on));
    $(`#tab-${name}`).tabIndex = on ? 0 : -1;
    $(`#panel-${name}`).hidden = !on;
  }
  if (which !== "door") door.stop();
  const wanted = which === "guests" ? "" : `#${which}`;
  if (history.replaceState && location.hash !== wanted) history.replaceState(null, "", location.pathname + location.search + wanted);
  slideTabs($(".tabs"));
  clearTimeout(timer);
  if (which === "door") {
    const tick = () => { timer = setTimeout(async () => { await refresh(); tick(); }, event && statusOf(event).key === "live" ? 8000 : 20000); }; // quicker while the doors are open: other staff, late bookings
    tick();
    void refresh();
    if (focusInput) {
      $(".tabs").scrollIntoView({ block: "start", behavior: motionOK() ? "smooth" : "auto" }); // bring the form and its answer up the screen
      door.focusCode();
    }
  }
  if (which === "staff") void staffTeam?.load();
}
