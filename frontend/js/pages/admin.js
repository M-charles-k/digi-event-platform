/* The admin area. The server only answers admins; a visitor who is not one sees a plain explanation, not a broken page. */

import { initShell } from "../core/shell.js";
import { api, ApiError } from "../core/api.js";
import { requireUser } from "../core/session.js";
import { h, icon, $, clear } from "../core/dom.js";
import { confirmDialog, setBusy, toast } from "../core/ui.js";
import { digiLoader, statePanel } from "../ui/components.js";
import { kpiTile } from "../features/organizer-shared.js";
import { fmtDate } from "../core/format.js";

const app = $("#app");
const TABS = [["overview", "Overview"], ["requests", "Requests"], ["finance", "Payouts"], ["people", "People"], ["featured", "Featured"], ["activity", "Activity"]];
let overview = null;
let current = "overview";
let panels = {};
let tabButtons = {};
let requestsBadge = null;

(async function init() {
  initShell();
  const user = await requireUser();
  if (!user) return;
  app.append(digiLoader("Opening the admin area…", { block: true }));
  try {
    overview = (await api.get("/api/admin/overview")).overview;
  } catch (err) {
    clear(app).append(statePanel({
      iconName: "shield",
      title: err.status === 403 ? "This area is for digi admins" : "We could not open the admin area",
      text: err.status === 403 ? "Your account does not have admin access. Admins are chosen by the people who run the site." : err.message,
      action: h("a", { class: "btn btn--ghost", href: "/" }, "Back to events"),
    }));
    return;
  }
  const wanted = location.hash.slice(1); // read before select() rewrites the address
  build();
  select(TABS.some(([key]) => key === wanted) ? wanted : "overview");
  // A link such as /admin#people while this page is open (or the back button) moves to that tab.
  window.addEventListener("hashchange", () => {
    const key = location.hash.slice(1);
    if (TABS.some(([k]) => k === key) && key !== current) select(key);
  });
})();

/* ---------- Tabs ---------- */
function build() {
  clear(app);
  const list = h("div", { class: "tabs", role: "tablist", "aria-label": "Admin sections" });
  for (const [key, label] of TABS) {
    const badge = key === "requests" ? (requestsBadge = h("span", { class: "tab__count" }, String(overview.pending_applications))) : null;
    const btn = h("button", { class: "tab", type: "button", role: "tab", id: `tab-${key}`, "aria-controls": `panel-${key}`, "aria-selected": "false", tabindex: "-1" }, label, badge);
    btn.addEventListener("click", () => select(key));
    tabButtons[key] = btn;
    list.append(btn);
  }
  list.addEventListener("keydown", (e) => {
    const i = TABS.findIndex(([k]) => k === current);
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : null;
    if (to == null) return;
    e.preventDefault();
    const [key] = TABS[(to + TABS.length) % TABS.length];
    select(key); tabButtons[key].focus();
  });
  app.append(list);
  for (const [key] of TABS) {
    panels[key] = h("section", { class: "tabpanel", id: `panel-${key}`, role: "tabpanel", "aria-labelledby": `tab-${key}`, hidden: true });
    app.append(panels[key]);
  }
}

const loaded = new Set();
function select(key) {
  current = key;
  for (const [k] of TABS) {
    const on = k === key;
    tabButtons[k].setAttribute("aria-selected", String(on));
    tabButtons[k].tabIndex = on ? 0 : -1;
    panels[k].hidden = !on;
  }
  history.replaceState(null, "", key === "overview" ? location.pathname : `#${key}`);
  if (!loaded.has(key)) { loaded.add(key); ({ overview: showOverview, requests: showRequests, finance: showPayouts, people: showPeople, featured: showFeatured, activity: showActivity })[key](); }
}

const when = (iso) => fmtDate(iso, { hour: "2-digit", minute: "2-digit" });
const person = (p) => [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email;

function failure(panel, err, retry) {
  clear(panel).append(statePanel({
    iconName: "info", title: "That did not load", text: err.message,
    action: h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: retry }, "Try again"),
  }));
}

/* ---------- Overview ---------- */
function showOverview() {
  const tiles = [
    ["users", "Accounts", overview.users, "People who signed up", true],
    ["briefcase", "Hosts", overview.organizers, "Can create events"],
    ["shield", "Admins", overview.admins, "Can open this area"],
    ["pencil", "Waiting requests", overview.pending_applications, "People asking to host"],
    ["calendar", "Events", overview.events, "All time"],
    ["clock", "Upcoming events", overview.upcoming_events, "Not finished yet"],
    ["ticket", "Confirmed bookings", overview.confirmed_bookings, "Paid or free"],
    ["door", "Tickets", overview.tickets, "Across all bookings"],
  ];
  const dl = h("dl", { class: "kpis" });
  for (const [iconName, label, value, note, lead] of tiles) {
    const tile = kpiTile({ iconName, label, note, lead });
    tile.value.textContent = Number(value).toLocaleString("en-KE");
    dl.append(tile.el);
  }
  const waiting = overview.pending_applications;
  clear(panels.overview).append(dl,
    waiting
      ? h("div", { class: "account__todo" },
          h("p", null, `${waiting} ${waiting === 1 ? "person is" : "people are"} waiting for an answer.`),
          h("button", { class: "btn btn--primary btn--sm", type: "button", onclick: () => { select("requests"); tabButtons.requests.focus(); } }, "Review requests"))
      : h("p", { class: "account__lead" }, "No one is waiting for a review."));
}

/* ---------- Payout requests ---------- */
async function showPayouts() {
  const panel = panels.finance;
  const status = h("select", { class: "input input--inline", "aria-label": "Filter payout requests" },
    ...[["pending","Waiting"],["approved","Approved"],["paid","Paid"],["rejected","Rejected"],["all","All"]].map(([v,l]) => h("option", { value:v, selected:v==="pending" }, l)));
  const list = h("div", { class:"reqlist" });
  clear(panel).append(h("div", { class:"tools" }, h("label", { class:"field__label" }, "Show"), status), list);
  async function fill() {
    clear(list).append(digiLoader("Loading payout requests…"));
    try {
      const { payouts } = await api.get(`/api/admin/payouts?status=${encodeURIComponent(status.value)}`);
      clear(list);
      if (!payouts.length) { list.append(statePanel({ iconName:"cash", title:"No payout requests", text:"Organizer payout requests will appear here." })); return; }
      for (const p of payouts) {
        const card = h("article", { class:"reqcard" },
          h("header", { class:"reqcard__head" }, h("div", null, h("h3", null, p.organizer_name || p.email), h("p", { class:"reqcard__who" }, p.email || "Organizer")),
            h("span", { class:`pill pill--${p.status === "paid" ? "done" : p.status === "rejected" ? "pending" : "in"}` }, p.status)),
          h("dl", { class:"account__details" }, h("dt",null,"Amount"),h("dd",null,fmtKsh(p.amount_subunits)),h("dt",null,"Method"),h("dd",null,"M-Pesa"),h("dt",null,"Destination"),h("dd",null,p.destination_masked),h("dt",null,"Requested"),h("dd",null,when(p.requested_at)),p.admin_note ? [h("dt",null,"Admin note"),h("dd",null,p.admin_note)] : null));
        const actions = h("div", { class:"reqcard__actions" });
        if (p.status === "pending") {
          const approve = h("button", { class:"btn btn--primary btn--sm", type:"button" }, "Approve");
          const reject = h("button", { class:"btn btn--danger btn--sm", type:"button" }, "Reject");
          approve.addEventListener("click", async () => { if (!(await confirmDialog({title:"Approve payout?",body:`Approve ${fmtKsh(p.amount_subunits)} to ${p.destination_masked}? This does not send money.`,confirmLabel:"Approve"}))) return; try { await api.post(`/api/admin/payouts/${encodeURIComponent(p.id)}/review`,{decision:"approved"}); toast("Payout approved for manual settlement."); await fill(); } catch(e) { toast(e.message,"error"); } });
          reject.addEventListener("click", async () => { const note=window.prompt("Reason for rejecting this payout request:"); if (!note?.trim()) return; try { await api.post(`/api/admin/payouts/${encodeURIComponent(p.id)}/review`,{decision:"rejected",note:note.trim()}); toast("Payout request rejected."); await fill(); } catch(e) { toast(e.message,"error"); } });
          actions.append(approve,reject);
        } else if (p.status === "approved") {
          const paid = h("button", { class:"btn btn--primary btn--sm", type:"button" }, "Record manual payment");
          paid.addEventListener("click", async () => { const ref=window.prompt("Enter the M-Pesa transaction reference after you have actually sent the money:"); if (!ref?.trim()) return; if (!(await confirmDialog({title:"Record payout as paid?",body:"Only continue after the M-Pesa transfer has succeeded.",confirmLabel:"Record paid"}))) return; try { await api.post(`/api/admin/payouts/${encodeURIComponent(p.id)}/paid`,{external_reference:ref.trim()}); toast("Payout marked as paid."); await fill(); } catch(e) { toast(e.message,"error"); } });
          actions.append(paid);
        }
        card.append(actions); list.append(card);
      }
    } catch(e) { failure(list,e,fill); }
  }
  status.addEventListener("change", fill); await fill();
}
const fmtKsh = (subunits) => `KSh ${(Number(subunits || 0) / 100).toLocaleString("en-KE",{minimumFractionDigits:2,maximumFractionDigits:2})}`;

/* ---------- Requests ---------- */
let statusFilter = "pending";
async function showRequests() {
  const panel = panels.requests;
  const status = h("select", { class: "input input--inline", id: "status-filter", "aria-label": "Show requests that are" },
    ...[["pending", "Waiting"], ["approved", "Approved"], ["rejected", "Not approved"], ["all", "All"]].map(([v, l]) => h("option", { value: v, selected: v === statusFilter }, l)));
  const list = h("div", { class: "reqlist" });
  status.addEventListener("change", () => { statusFilter = status.value; void fill(); });
  clear(panel).append(h("div", { class: "tools" }, h("label", { class: "field__label", for: "status-filter" }, "Show"), status), list);

  async function fill() {
    clear(list).append(digiLoader("Loading requests…"));
    try {
      const { applications } = await api.get(`/api/admin/applications?status=${encodeURIComponent(statusFilter)}`);
      clear(list);
      if (!applications.length) {
        list.append(statePanel({ iconName: "check", title: statusFilter === "pending" ? "Nothing is waiting" : "No requests here", text: statusFilter === "pending" ? "New requests show up here as people send them." : "Try another filter." }));
        return;
      }
      for (const a of applications) list.append(requestCard(a, fill));
    } catch (err) { failure(list, err, fill); }
  }
  await fill();
}

const STATUS_PILL = { pending: ["pending", "Waiting"], approved: ["in", "Approved"], rejected: ["done", "Not approved"] };

function requestCard(a, refill) {
  const [cls, label] = STATUS_PILL[a.status];
  const row = (k, v) => (v ? [h("dt", null, k), h("dd", null, v)] : null);
  const actions = h("div", { class: "reqcard__actions" });
  const card = h("article", { class: "reqcard", "aria-labelledby": `req-${a.id}` },
    h("header", { class: "reqcard__head" },
      h("div", null,
        h("h3", { id: `req-${a.id}` }, a.brand_name),
        h("p", { class: "reqcard__who" }, `${person(a)} · `, h("a", { href: `mailto:${a.email}` }, a.email))),
      h("div", { class: "reqcard__side" }, h("span", { class: `pill pill--${cls}` }, label), h("span", { class: "account__when" }, when(a.created_at)))),
    h("p", { class: "reqcard__about" }, a.about),
    h("dl", { class: "account__details" }, row("Kinds of events", a.event_types), row("Website", a.website_url), row("Instagram", a.instagram_url), row("Phone", a.phone),
      a.status !== "pending" ? row("Reviewed", a.reviewed_at ? when(a.reviewed_at) : null) : null, row("Note to applicant", a.admin_note)),
    actions);

  if (a.status === "pending") {
    const approve = h("button", { class: "btn btn--primary btn--sm", type: "button" }, icon("check"), "Approve");
    const reject = h("button", { class: "btn btn--danger btn--sm", type: "button", "aria-expanded": "false" }, icon("x"), "Do not approve");
    actions.append(approve, reject);
    approve.addEventListener("click", async () => {
      const ok = await confirmDialog({ title: `Approve ${a.brand_name}?`, body: `${person(a)} will be able to create events and sell tickets.`, confirmLabel: "Approve" });
      if (!ok) return;
      await decide(a, { decision: "approved" }, approve, refill);
    });
    reject.addEventListener("click", () => {
      if (card.querySelector(".reqcard__reject")) return;
      reject.setAttribute("aria-expanded", "true");
      const note = h("textarea", { class: "input", id: `note-${a.id}`, rows: 3, maxlength: 500, required: true, "aria-describedby": `note-hint-${a.id}` });
      const hint = h("span", { class: "field__hint", id: `note-hint-${a.id}` }, "The person reads this. Say what they could change.");
      const send = h("button", { class: "btn btn--danger btn--sm", type: "submit" }, "Send answer");
      const cancel = h("button", { class: "btn btn--ghost btn--sm", type: "button" }, "Cancel");
      const form = h("form", { class: "reqcard__reject", novalidate: true },
        h("div", { class: "field" }, h("label", { class: "field__label", for: `note-${a.id}` }, "Why not?"), note, hint),
        h("div", { class: "form-actions" }, send, cancel));
      cancel.addEventListener("click", () => { form.remove(); reject.setAttribute("aria-expanded", "false"); reject.focus(); });
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!note.value.trim()) { note.setAttribute("aria-invalid", "true"); hint.textContent = "Tell the person why, so they know what to change."; note.focus(); return; }
        await decide(a, { decision: "rejected", note: note.value.trim() }, send, refill);
      });
      card.append(form); note.focus();
    });
  }
  return card;
}

async function decide(a, body, button, refill) {
  setBusy(button, true, "Saving…");
  try {
    await api.post(`/api/admin/applications/${encodeURIComponent(a.id)}/review`, body);
    toast(body.decision === "approved" ? `${a.brand_name} can now host events.` : "Answer saved.");
    overview.pending_applications = Math.max(0, overview.pending_applications - 1);
    requestsBadge.textContent = String(overview.pending_applications);
    for (const key of ["overview", "people", "activity"]) loaded.delete(key);
    if (body.decision === "approved") { overview.organizers += 1; }
    if (current !== "overview") clear(panels.overview);
    await refill();
  } catch (err) {
    setBusy(button, false);
    toast(err instanceof ApiError ? err.message : "That did not save. Please try again.", "error");
    if (err.code === "already_reviewed") await refill();
  }
}

/* ---------- People ---------- */
function showPeople() {
  const panel = panels.people;
  const input = h("input", { class: "input input--search", id: "people-q", type: "search", maxlength: 100, placeholder: "Search by name or email", autocomplete: "off" });
  const list = h("div", { class: "peoplelist", role: "list" });
  const status = h("p", { class: "photo__status", role: "status" });
  clear(panel).append(h("div", { class: "tools" }, h("label", { class: "sr-only", for: "people-q" }, "Search people"), input), status, list);
  let timer = 0, seq = 0;
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(fill, 250); });

  async function fill() {
    const mine = ++seq;
    try {
      const { users } = await api.get(`/api/admin/users?q=${encodeURIComponent(input.value.trim())}`);
      if (mine !== seq) return;
      clear(list);
      status.textContent = users.length ? `${users.length} ${users.length === 1 ? "person" : "people"} shown.` : "No one matches that.";
      for (const u of users) list.append(personRow(u, fill));
    } catch (err) { if (mine === seq) { status.textContent = err.message; status.classList.add("photo__status--bad"); } }
  }
  void fill();
}

const ROLE_LABEL = { attendee: "Guest", organizer: "Host", admin: "Admin" };

function personRow(u, refill) {
  const role = h("span", { class: `pill pill--${u.role === "attendee" ? "soon" : "in"}` }, ROLE_LABEL[u.role]);
  const approved = u.role === "organizer" && u.approved ? h("span", { class: "approved", title: "Shown as an Approved host on their page." }, icon("check"), "Approved") : null;

  const change = async (button, body, done, to) => {
    const ok = await confirmDialog(body);
    if (!ok) return;
    setBusy(button, true, "Saving…");
    try {
      await api.post(`/api/admin/users/${encodeURIComponent(u.id)}/role`, { role: to });
      toast(done);
      loaded.delete("activity"); loaded.delete("overview");
      await refill();
    } catch (err) { setBusy(button, false); toast(err.message, "error"); }
  };

  const actions = h("div", { class: "peoplerow__actions" });
  if (u.role === "admin") actions.append(h("span", { class: "peoplerow__fixed" }, "Set in the database"));
  else if (u.role === "attendee") {
    const b = h("button", { class: "btn btn--sm btn--ghost", type: "button" }, "Make a host");
    b.addEventListener("click", () => change(b, { title: `Make ${person(u)} a host?`, body: "They will be able to create events and sell tickets, and they get the Approved host badge.", confirmLabel: "Make a host" }, `${person(u)} is now a host.`, "organizer"));
    actions.append(b);
  } else {
    if (!u.approved) {
      // A host from before approvals existed: approving adds the badge and changes nothing else.
      const a = h("button", { class: "btn btn--sm btn--primary", type: "button" }, icon("check"), "Mark approved");
      a.addEventListener("click", () => change(a, { title: `Mark ${person(u)} as approved?`, body: "Their page and events will show the Approved host badge. Nothing else changes.", confirmLabel: "Mark approved" }, `${person(u)} is now an approved host.`, "organizer"));
      actions.append(a);
    }
    const b = h("button", { class: "btn btn--sm btn--danger", type: "button" }, "Remove host access");
    b.addEventListener("click", () => change(b, { title: `Remove host access for ${person(u)}?`, body: "Their events stay as they are. They just cannot create or change events until they are a host again.", confirmLabel: "Remove access", danger: true }, `${person(u)} is now a guest.`, "attendee"));
    actions.append(b);
  }
  return h("div", { class: "peoplerow", role: "listitem" },
    h("div", { class: "peoplerow__who" }, h("strong", null, person(u)), person(u) !== u.email ? h("span", null, u.email) : null),
    h("div", { class: "peoplerow__badges" }, role, approved), actions);
}

/* ---------- Featured: which events the home page's "Worth a look" shows first ---------- */
const MAX_FEATURED = 6;

async function showFeatured() {
  const panel = panels.featured;
  clear(panel).append(digiLoader("Loading events…"));
  let rows;
  try { ({ events: rows } = await api.get("/api/admin/featured")); } catch (err) { failure(panel, err, () => { loaded.delete("featured"); void showFeatured(); }); return; }
  const count = h("p", { class: "photo__status", role: "status" });
  const input = h("input", { class: "input input--search", id: "feat-q", type: "search", maxlength: 100, placeholder: "Filter by title or place", autocomplete: "off" });
  const list = h("div", { class: "peoplelist", role: "list" });
  clear(panel).append(
    h("p", { class: "account__note" }, `Featured events come first in “Worth a look” on the home page. You can feature up to ${MAX_FEATURED} upcoming events at a time.`),
    h("div", { class: "tools" }, h("label", { class: "sr-only", for: "feat-q" }, "Filter events"), input), count, list);

  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const featuredNow = rows.filter((r) => r.featured).length;
    count.textContent = `${featuredNow} of ${MAX_FEATURED} featured.`;
    clear(list);
    const shown = rows.filter((r) => !q || [r.event.title, r.event.location].some((v) => String(v || "").toLowerCase().includes(q)));
    if (!shown.length) { list.append(h("p", { class: "account__note" }, rows.length ? "No events match." : "There are no upcoming events to feature yet.")); return; }
    for (const row of shown) list.append(featuredRow(row, featuredNow, draw));
  };
  input.addEventListener("input", draw);
  draw();
}

function featuredRow(row, featuredNow, redraw) {
  const e = row.event;
  const button = h("button", { class: `btn btn--sm ${row.featured ? "btn--ghost" : "btn--primary"}`, type: "button" }, row.featured ? "Remove" : "Feature", h("span", { class: "sr-only" }, ` ${e.title}`));
  if (!row.featured && featuredNow >= MAX_FEATURED) { button.disabled = true; button.title = `Remove one first: ${MAX_FEATURED} events are already featured.`; }
  button.addEventListener("click", async () => {
    setBusy(button, true, "Saving…");
    try {
      await api.post(`/api/admin/events/${encodeURIComponent(e.id)}/featured`, { featured: !row.featured });
      row.featured = !row.featured;
      toast(row.featured ? `“${e.title}” is featured.` : `“${e.title}” is no longer featured.`);
      loaded.delete("activity");
      redraw();
    } catch (err) { setBusy(button, false); toast(err.message, "error"); if (err.code === "too_many_featured") { loaded.delete("featured"); void showFeatured(); } }
  });
  return h("div", { class: "peoplerow", role: "listitem" },
    h("div", { class: "peoplerow__who" }, h("strong", null, e.title), h("span", null, `${fmtDate(e.start_date)}${e.location ? ` · ${e.location}` : ""}`)),
    h("div", { class: "peoplerow__badges" }, row.featured ? h("span", { class: "pill pill--in" }, "Featured") : null),
    h("div", { class: "peoplerow__actions" }, button));
}

/* ---------- Activity ---------- */
const WHAT = {
  application_approved: (a) => `${a.admin_email || "An admin"} approved ${a.detail.brand_name ? `“${a.detail.brand_name}”` : "a host request"} from ${a.target_email || "someone"}`,
  application_rejected: (a) => `${a.admin_email || "An admin"} did not approve ${a.detail.brand_name ? `“${a.detail.brand_name}”` : "a host request"} from ${a.target_email || "someone"}`,
  role_organizer: (a) => `${a.admin_email || "An admin"} made ${a.target_email || "someone"} a host`,
  role_attendee: (a) => `${a.admin_email || "An admin"} removed host access for ${a.target_email || "someone"}`,
  admin_granted: (a) => `${a.target_email || "Someone"} was made an admin in the database`,
  admin_revoked: (a) => `${a.target_email || "Someone"} lost admin access in the database`,
  event_featured: (a) => `${a.admin_email || "An admin"} featured “${a.detail.title || "an event"}” on the home page`,
  event_unfeatured: (a) => `${a.admin_email || "An admin"} took “${a.detail.title || "an event"}” off the Featured list`,
};

async function showActivity() {
  const panel = panels.activity;
  clear(panel).append(digiLoader("Loading activity…"));
  try {
    const { activity } = await api.get("/api/admin/activity");
    clear(panel);
    if (!activity.length) { panel.append(statePanel({ iconName: "list", title: "No activity yet", text: "Approvals, role changes and featured events appear here." })); return; }
    panel.append(h("ol", { class: "activity" }, activity.map((a) =>
      h("li", null, h("span", null, (WHAT[a.action] || (() => a.action))(a)), h("time", { datetime: a.created_at }, when(a.created_at))))));
  } catch (err) { failure(panel, err, () => { loaded.delete("activity"); void showActivity(); }); }
}
