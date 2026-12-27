/* Organizer dashboard: totals, a 14-day sales chart and every event you host. */

import { initShell } from "../core/shell.js";
import { api } from "../core/api.js";
import { requireHost } from "../core/session.js";
import { h, icon, $, append, clear } from "../core/dom.js";
import { fmtDay, fmtTime, fmtChartDay, fmtMoney } from "../core/format.js";
import { statePanel } from "../ui/components.js";
import { eventImage } from "../ui/art.js";
import { toast } from "../core/ui.js";
import { rollNumber } from "../motion/numroll.js";
import { kpiTile, plural, soldMeter, statusPill } from "../features/organizer-shared.js";
import { avatar } from "../features/hostprofile.js";

const kpis = $("#kpis");
const chartBox = $("#chart");
const hosted = $("#hosted");

const tiles = {
  tickets: kpiTile({ iconName: "ticket", label: "Tickets sold", note: "across all events" }),
  income: kpiTile({ iconName: "cash", label: "Income (KSh)", note: "from confirmed bookings", lead: true }),
  live: kpiTile({ iconName: "calendar", label: "Upcoming events", note: "on sale or happening now" }),
  inside: kpiTile({ iconName: "door", label: "People checked in", note: "at the door so far" }),
};
for (const t of Object.values(tiles)) kpis.append(t.el);

(async function init() {
  initShell();
  if (!(await requireHost())) return;
  const q = new URLSearchParams(location.search);
  if (q.has("deleted")) { toast("Event deleted."); history.replaceState(null, "", location.pathname); }
  void showHostPage();
  await load();
})();

/** Your host page: a prompt to make one, or a short line about the one you have. Left out if the database can't hold profiles yet. */
async function showHostPage() {
  const slot = $("#host-page");
  let profile;
  try { ({ profile } = await api.get("/api/organizer/profile")); } catch { return; }
  clear(slot);
  if (!profile) {
    slot.append(h("section", { class: "hostpage hostpage--cta", "aria-labelledby": "hostpage-h" },
      h("div", { class: "hostpage__text" },
        h("h2", { id: "hostpage-h" }, "Set up your host page"),
        h("p", null, "Guests see who is behind an event. Add your name, a picture, a short description and your links, and they show on every event you run.")),
      h("div", { class: "hostpage__actions" }, h("a", { class: "btn btn--primary btn--sm", href: "/organize/profile" }, "Set up host page"))));
    return;
  }
  slot.append(h("section", { class: "hostpage", "aria-labelledby": "hostpage-h" },
    avatar(profile.display_name, profile.logo_url),
    h("div", { class: "hostpage__text" },
      h("h2", { id: "hostpage-h" }, profile.display_name),
      h("p", null, "This is your host page. Guests see it on your events.")),
    h("div", { class: "hostpage__actions" },
      h("a", { class: "btn btn--ghost btn--sm", href: `/hosts/${encodeURIComponent(profile.id)}` }, "View page"),
      h("a", { class: "btn btn--ghost btn--sm", href: "/organize/profile" }, icon("pencil"), "Edit"))));
}

async function load() {
  try {
    const summary = await api.get("/api/organizer/summary");
    showTotals(summary.totals);
    showChart(summary.sales_by_day);
    showEvents(summary.events);
    void loadFinance();
  } catch (err) {
    for (const box of [chartBox, hosted]) clear(box);
    hosted.append(statePanel({
      iconName: "x", title: "We couldn't load your dashboard", text: err.message,
      action: h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: load }, "Try again"),
    }));
  }
}

function showTotals(t) {
  rollNumber(tiles.tickets.value, t.tickets_sold, (n) => n.toLocaleString("en-KE"), 700);
  rollNumber(tiles.income.value, t.revenue, (n) => n.toLocaleString("en-KE"), 900);
  rollNumber(tiles.live.value, t.upcoming, (n) => n.toLocaleString("en-KE"), 500);
  rollNumber(tiles.inside.value, t.checked_in, (n) => n.toLocaleString("en-KE"), 600);
  tiles.live.note.textContent = t.events === t.upcoming ? "on sale or happening now" : `of ${t.events} you have created`;
}

/* ---------- Sales chart: bars, with the same numbers as a table for screen readers and anyone who wants them ---------- */
function showChart(days) {
  const max = Math.max(1, ...days.map((d) => d.tickets));
  const total = days.reduce((n, d) => n + d.tickets, 0);
  const income = days.reduce((n, d) => n + d.revenue, 0);
  $("#sales-sum").textContent = total ? `${plural(total, "ticket")} · ${fmtMoney(income)}` : "";
  const summary = `Tickets sold per day over the last ${days.length} days: ${plural(total, "ticket")} in total, ${fmtMoney(income)}. The table below lists every day.`;

  const bars = h("ol", { class: "chart__bars", role: "img", "aria-label": summary },
    days.map((d, i) => h("li", { class: `bar${d.tickets ? "" : " bar--zero"}`, style: { "--i": i } },
      h("div", { class: "bar__plot" },
        d.tickets ? h("span", { class: "bar__val" }, String(d.tickets)) : null,
        h("span", { class: "bar__col" })),
      h("span", { class: "bar__day" }, String(new Date(`${d.day}T12:00:00Z`).getUTCDate())))));
  // Heights go on after the elements exist so the browser can animate them.
  bars.querySelectorAll(".bar").forEach((bar, i) => {
    const pct = days[i].tickets ? Math.max(6, Math.round((days[i].tickets / max) * 100)) : 0;
    bar.querySelector(".bar__plot").style.setProperty("--h", `${pct}%`);
  });

  const table = h("details", { class: "chart__table" },
    h("summary", null, "See the numbers as a table"),
    h("table", null,
      h("thead", null, h("tr", null, h("th", { scope: "col" }, "Day"), h("th", { scope: "col" }, "Tickets"), h("th", { scope: "col" }, "Income"))),
      h("tbody", null, days.map((d) => h("tr", null, h("th", { scope: "row" }, fmtChartDay(d.day)), h("td", null, String(d.tickets)), h("td", null, fmtMoney(d.revenue)))))));

  append(clear(chartBox), [bars, total ? null : h("p", { class: "chart__empty" }, "No tickets sold in the last 14 days. Sales will show up here as people book."), table]);
}

/* ---------- Event list ---------- */
function showEvents(events) {
  clear(hosted);
  if (!events.length) {
    hosted.append(statePanel({
      iconName: "calendar", title: "Nothing here yet.",
      text: "Create your first event and it appears on Discover straight away. Photo, price and ticket limit are up to you.",
      action: h("a", { class: "btn btn--primary", href: "/organize/new" }, icon("plus"), "Create an event"),
    }));
    return;
  }
  const now = Date.now();
  const upcoming = events.filter((e) => new Date(e.end_date).getTime() >= now);
  const past = events.filter((e) => new Date(e.end_date).getTime() < now).reverse();
  if (upcoming.length) hosted.append(group("Coming up", upcoming));
  if (past.length) hosted.append(group("Finished", past));
}

function group(title, events) {
  return h("section", { "aria-label": title },
    h("h2", { class: "group-title" }, title),
    h("div", { class: "hostlist" }, events.map(card)));
}

function card(event) {
  const manage = `/organize/events/${encodeURIComponent(event.id)}`;
  return h("article", { class: "hostcard" },
    h("a", { class: "hostcard__media", href: manage, tabindex: "-1", "aria-hidden": "true" },
      h("img", { src: eventImage(event), alt: "", width: 380, height: 285, loading: "lazy", decoding: "async" })),
    h("div", null,
      h("div", { class: "hostcard__top" }, statusPill(event), h("p", { class: "hostcard__cat" }, event.category || "Experience")),
      h("h3", null, h("a", { href: manage }, event.title)),
      h("p", { class: "hostcard__meta" }, `${fmtDay(event.start_date)} · ${fmtTime(event.start_date)} · ${event.location || "Location to be announced"}`),
      soldMeter(event),
      h("p", { class: "hostcard__nums" },
        h("span", null, h("strong", null, fmtMoney(event.revenue)), " income"),
        h("span", null, h("strong", null, String(event.checked_in)), " checked in"))),
    h("div", { class: "hostcard__actions" },
      h("a", { class: "btn btn--primary btn--sm", href: manage }, icon("users"), "Guests and door"),
      h("a", { class: "btn btn--ghost btn--sm", href: `/api/organizer/events/${encodeURIComponent(event.id)}/analytics.csv` }, icon("download"), "Performance report"),
      event.cancelled ? null : h("a", { class: "btn btn--ghost btn--sm", href: `${manage}/edit` }, icon("pencil"), "Edit"),
      h("a", { class: "btn btn--ghost btn--sm", href: `/events/${encodeURIComponent(event.id)}` }, icon("external"), "View page")));
}


/* ---------- Financial summary and payout requests ---------- */
async function loadFinance() {
  const box = $("#finance"); if (!box) return;
  try {
    const { finance, payouts_enabled } = await api.get("/api/organizer/finance");
    const money = (n) => `KSh ${(Number(n || 0) / 100).toLocaleString("en-KE", {minimumFractionDigits:2,maximumFractionDigits:2})}`;
    const stats = h("dl", { class:"kpis kpis--finance" },
      financeTile("Gross paid", finance.gross_subunits), financeTile("Digi commission", finance.commission_subunits),
      financeTile("Net earnings", finance.net_earnings_subunits), financeTile("Available", finance.available_subunits));
    const note = h("p", { class:"account__lead" }, `Current commission rate: ${(Number(finance.commission_bps || 0)/100).toFixed(2)}%. Refund reserve: ${money(finance.refund_due_subunits)}. Payouts pending: ${money(finance.pending_subunits)} · approved: ${money(finance.approved_subunits)} · already paid: ${money(finance.paid_out_subunits)}. Only verified payments are included.`);
    const content = [stats,note];
    if (payouts_enabled) {
      const amount = h("input", { class:"input", type:"number", min:"100", step:"1", required:true, placeholder:"Amount in KSh" });
      const phone = h("input", { class:"input", type:"tel", inputmode:"tel", required:true, placeholder:"M-Pesa number e.g. 0712345678", autocomplete:"tel" });
      const submit = h("button", { class:"btn btn--primary btn--sm", type:"submit" }, "Request payout");
      const form = h("form", { class:"finance-request" }, h("h3",null,"Request a payout"),h("label",null,"Amount (KSh)",amount),h("label",null,"M-Pesa number",phone),submit);
      form.addEventListener("submit", async (event) => { event.preventDefault(); submit.disabled=true; try { await api.post("/api/organizer/payouts",{amount:Number(amount.value),method:"mpesa",destination:phone.value}); toast("Payout request submitted for review."); await loadFinance(); } catch(e) { toast(e.message,"error"); submit.disabled=false; } });
      content.push(form);
    } else content.push(h("p",{class:"account__lead"},"Payout requests will be enabled after Digi completes settlement configuration. Your financial summary is available now."));
    const history = h("div",{class:"finance-history"},h("h3",null,"Payout history"));
    if (!finance.payouts?.length) history.append(h("p",{class:"account__lead"},"No payout requests yet."));
    else for (const p of finance.payouts) history.append(h("div",{class:"finance-row"},h("strong",null,money(p.amount_subunits)),h("span",null,p.destination_masked || "M-Pesa"),h("span",{class:`pill pill--${p.status === "paid" ? "done" : p.status === "rejected" ? "pending" : "in"}`},p.status)));
    content.push(history); clear(box).append(...content);
  } catch(e) { clear(box).append(statePanel({iconName:"cash",title:"Financial summary unavailable",text:e.message})); }
}
function financeTile(label, subunits) { const el=h("div",{class:"kpi"},h("dt",null,label),h("dd",null,`KSh ${(Number(subunits||0)/100).toLocaleString("en-KE",{minimumFractionDigits:2,maximumFractionDigits:2})}`)); return el; }
