/* The door screen, shared by the host (a tab on the event page) and by door staff (their own page).
   It checks guests in by typed code, by camera scan or by picking a name, shows the answer in big type,
   and keeps a running count of who is inside. The page that mounts it owns the guest list. */

import { api, ApiError } from "../core/api.js";
import { h, icon } from "../core/dom.js";
import { fmtTime } from "../core/format.js";
import { toast } from "../core/ui.js";
import { plural } from "./organizer-shared.js";
import { celebrate } from "../motion/extras.js";
import { createScanner, cameraProblem } from "./scanner.js";
import { bucketArrivals } from "./arrivals.js";

const num = (n) => Number(n || 0).toLocaleString("en-KE");
const nameOf = (g) => `${g.first_name} ${g.last_name}`.trim();

/**
 * base      - e.g. /api/door/events/<id>
 * getGuests - the current list: { booking_id, first_name, last_name, number_of_attendees, checked_in_at, code? }
 * onChange  - called after anything changes, with { booking_id, fresh }, so the page can redraw its own parts
 * onUnknown - called when someone checks in who is not in the list yet (a booking made a moment ago)
 */
export function createDoor({ base, getGuests, onChange = () => {}, onUnknown = () => {} }) {
  let busy = false;

  /* ---------- Parts ---------- */
  const input = h("input", {
    class: "input door__input", id: "door-code", name: "code", type: "text", inputmode: "text", autocomplete: "off",
    autocapitalize: "characters", spellcheck: "false", maxlength: "14", placeholder: "ENT-XXXXXX", "aria-describedby": "door-help",
  });
  const go = h("button", { class: "btn btn--primary", type: "submit", id: "door-go" }, "Check in");
  const form = h("form", { class: "door__form", id: "door-form", novalidate: true },
    h("div", { class: "field" },
      h("label", { class: "field__label", for: "door-code" }, "Booking code"),
      input,
      h("span", { class: "field__hint", id: "door-help" }, "Type the code on the guest’s ticket, or scan its QR code. You can leave out the ENT-.")),
    go);

  const scanLabel = h("span", null, "Scan with camera");
  const scanToggle = h("button", { class: "btn btn--ghost", type: "button", id: "scan-toggle", "aria-pressed": "false" }, icon("scan"), " ", scanLabel);
  const scanMessage = h("p", { class: "field__hint", id: "scan-msg", role: "status" });
  const scanner = createScanner({
    onCode: (code) => checkIn({ code }),
    onChange: (on) => {
      scanToggle.setAttribute("aria-pressed", String(on));
      scanLabel.textContent = on ? "Camera is on" : "Scan with camera";
    },
  });
  scanToggle.addEventListener("click", async () => {
    scanMessage.textContent = "";
    if (scanner.active) { scanner.stop(); return; }
    try {
      await scanner.start();
      scanner.el.scrollIntoView({ block: "nearest" });
    } catch (err) {
      scanMessage.textContent = cameraProblem(err);
    }
  });

  const result = h("div", { class: "door__result", id: "door-result", role: "status", "aria-live": "polite" },
    h("p", null, "Type or paste a code and press Enter, or scan a QR code. The guest’s name shows up here."));

  const findInput = h("input", { class: "input", id: "door-find", type: "search", placeholder: "Search by name", autocomplete: "off" });
  const matches = h("ul", { class: "door__matches" });
  const find = h("div", { class: "door__find" },
    h("label", { class: "field__label", for: "door-find" }, "Guest without their ticket?"),
    findInput, matches);
  findInput.addEventListener("input", renderMatches);

  const doorBar = h("span", { style: { "--p": "0%" } });
  const doorText = h("p", { class: "sold__text" });
  const doorMeter = h("div", { class: "sold__bar", role: "img" }, doorBar);
  const progress = h("div", { class: "door__progress", id: "door-progress" }, h("div", { class: "sold sold--door" }, doorMeter, doorText));
  const recent = h("ul", { class: "recent", id: "recent" });
  const bars = h("div", { class: "arrivals__bars", "aria-hidden": "true" });
  const axis = h("div", { class: "arrivals__axis", "aria-hidden": "true" });
  const arrivalsText = h("p", { class: "arrivals__text" });
  const arrivals = h("div", { class: "arrivals", hidden: true }, h("h3", null, "Arrivals"), bars, axis, arrivalsText);

  const el = h("div", { class: "door" },
    h("div", { class: "door__main" },
      form,
      h("div", { class: "door__scan" }, scanToggle, scanMessage, scanner.el),
      result, find, progress, arrivals),
    h("div", { class: "door__side" }, h("h3", null, "Checked in most recently"), recent));

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const code = input.value.trim();
    if (!code) {
      showResult("bad", [h("p", { class: "door__status" }, icon("x"), "No code entered"), h("p", null, "Type the code from the guest’s ticket first.")]);
      input.focus();
      return;
    }
    void checkIn({ code });
  });

  /* ---------- Drawing ---------- */
  function update() {
    const guests = getGuests();
    const people = guests.reduce((n, g) => n + g.number_of_attendees, 0);
    const inside = guests.reduce((n, g) => n + (g.checked_in_at ? g.number_of_attendees : 0), 0);
    const pct = people ? Math.round((inside / people) * 100) : 0;
    doorBar.style.setProperty("--p", `${pct}%`); // the bar's width transitions, so it slides to the new value
    doorMeter.setAttribute("aria-label", `${pct}% of people are in`);
    doorText.replaceChildren(h("strong", null, `${num(inside)} of ${num(people)}`), ` ${people === 1 ? "person is" : "people are"} in`);
    const latest = guests.filter((g) => g.checked_in_at).sort((a, b) => b.checked_in_at.localeCompare(a.checked_in_at)).slice(0, 8);
    recent.replaceChildren(...(latest.length
      ? latest.map((g) => h("li", null,
          h("span", null, nameOf(g), h("small", null, g.code ? `${plural(g.number_of_attendees, "ticket")} · ${g.code}` : plural(g.number_of_attendees, "ticket"))),
          h("span", null, fmtTime(g.checked_in_at))))
      : [h("li", null, h("span", null, "No one yet. Check-ins show up here."))]));
    find.hidden = guests.length === 0;
    renderMatches();
    drawArrivals(guests);
  }

  /** Bars for every 15 minutes since the first arrival, and the busiest block in words. */
  function drawArrivals(guests) {
    const { buckets, total, peak, minutes } = bucketArrivals(guests);
    arrivals.hidden = buckets.length === 0;
    if (!buckets.length) return;
    const top = Math.max(1, ...buckets.map((b) => b.count));
    bars.replaceChildren(...buckets.map((b, i) => h("span", {
      class: `arrivals__bar${b === peak ? " is-peak" : ""}${i === buckets.length - 1 ? " is-now" : ""}`,
      style: { "--h": `${Math.max(b.count ? 8 : 3, Math.round((b.count / top) * 100))}%` },
      title: `${fmtTime(b.start)}: ${plural(b.count, "person", "people")}`,
    })));
    axis.replaceChildren(h("span", null, fmtTime(buckets[0].start)), h("span", null, fmtTime(buckets[buckets.length - 1].end)));
    arrivalsText.replaceChildren(
      ...(peak ? [`Busiest ${minutes} minutes: `, h("strong", null, `${fmtTime(peak.start)} to ${fmtTime(peak.end)}`), `, ${plural(peak.count, "person", "people")}. `] : []),
      `${plural(total, "person", "people")} in so far.`);
  }

  function renderMatches() {
    const q = findInput.value.trim().toLowerCase();
    if (!q) { matches.replaceChildren(); return; }
    const found = getGuests().filter((g) => !g.checked_in_at && nameOf(g).toLowerCase().includes(q)).slice(0, 6);
    matches.replaceChildren(...(found.length
      ? found.map((g) => h("li", null,
          h("span", null, nameOf(g), h("small", null, plural(g.number_of_attendees, "ticket"))),
          h("button", { class: "btn btn--ghost btn--sm", type: "button", "aria-label": `Check in ${nameOf(g)}`, onclick: () => void checkIn({ booking_id: g.booking_id }) }, icon("check"), "Check in")))
      : [h("li", { class: "door__none" }, "No one waiting with that name.")]));
  }

  function showResult(kind, content) {
    result.className = `door__result door__result--${kind}`;
    result.replaceChildren(...content);
    result.classList.remove("is-new");
    void result.offsetWidth; // restart the little pop
    result.classList.add("is-new");
    result.scrollIntoView({ block: "nearest" }); // at the door the answer must be on screen without scrolling
  }

  /* ---------- Doing ---------- */
  async function checkIn(target) {
    if (busy) return;
    busy = true;
    go.disabled = true;
    try {
      const { check_in: c } = await api.post(`${base}/check-in`, target);
      const g = getGuests().find((x) => x.booking_id === c.booking_id);
      if (g) g.checked_in_at = c.checked_in_at;
      const name = nameOf(c);
      const facts = `${plural(c.number_of_attendees, "ticket")} · ${c.code}`;
      if (c.already_checked_in) {
        showResult("again", [h("p", { class: "door__status" }, icon("clock"), "Already checked in"), h("h3", null, name), h("p", null, `${facts}. They came in at ${fmtTime(c.checked_in_at)}.`)]);
      } else {
        showResult("ok", [
          h("p", { class: "door__status" }, icon("check"), "Checked in"), h("h3", null, name), h("p", null, facts),
          h("button", { class: "btn btn--ghost btn--sm door__undo", type: "button", onclick: () => void undo(c) }, icon("undo"), "Undo"),
        ]);
      }
      findInput.value = "";
      onChange({ booking_id: c.booking_id, fresh: !c.already_checked_in });
      update();
      if (!c.already_checked_in) celebrate(result);
      input.value = "";
      if (!g) onUnknown(); // a booking we had not seen yet
    } catch (err) {
      const text = err instanceof ApiError ? err.message : "Something went wrong. Try again.";
      showResult("bad", [h("p", { class: "door__status" }, icon("x"), err.status === 404 ? "Code not found" : "Not checked in"), h("p", null, text)]);
      input.select();
    } finally {
      busy = false;
      go.disabled = false;
      if (!scanner.active && el.offsetParent !== null) input.focus({ preventScroll: true });
    }
  }

  /** Undo a check-in. `g` needs booking_id, first_name and last_name. */
  async function undo(g) {
    if (busy) return;
    busy = true;
    try {
      await api.del(`${base}/check-in/${encodeURIComponent(g.booking_id)}`);
      const known = getGuests().find((x) => x.booking_id === g.booking_id);
      if (known) known.checked_in_at = null;
      onChange({ booking_id: g.booking_id, fresh: false });
      update();
      result.className = "door__result";
      result.replaceChildren(h("p", null, `Check-in undone for ${nameOf(g)}.`));
      toast("Check-in undone.");
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "That didn’t work. Try again.", "error");
    } finally {
      busy = false;
    }
  }

  return {
    el,
    update,
    undo,
    checkIn,
    stop: () => scanner.stop(),
    focusCode: () => input.focus({ preventScroll: true }),
    get busy() { return busy; },
  };
}
