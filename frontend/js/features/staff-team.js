/* The host's "Door staff" tab: invite someone by email, share the link, see who is on the team, remove them.
   The invite link carries a secret that is shown once, right after it is created; the server keeps only a hash. */

import { api, ApiError } from "../core/api.js";
import { h, icon } from "../core/dom.js";
import { fmtDate, fmtDay, fmtTime } from "../core/format.js";
import { copyText } from "./organizer-shared.js";
import { setBusy, showFieldErrors, toast, confirmDialog } from "../core/ui.js";

const nameOf = (m) => `${m.first_name ?? ""} ${m.last_name ?? ""}`.trim() || m.email;

export function mountStaffTeam(root, { id, getEvent }) {
  const base = `/api/organizer/events/${encodeURIComponent(id)}/staff`;
  const alertBox = h("div", { id: "staff-alert", role: "alert", tabindex: "-1" });
  const email = h("input", { class: "input", id: "staff-email", name: "email", type: "email", autocomplete: "off", placeholder: "name@example.com", required: true });
  const label = h("input", { class: "input", id: "staff-label", name: "label", type: "text", autocomplete: "off", maxlength: "60", placeholder: "For example: Main gate" });
  const submit = h("button", { class: "btn btn--primary", type: "submit" }, "Create invite link");
  const form = h("form", { class: "staff__form", id: "staff-form", novalidate: true },
    h("h3", null, "Invite someone to work the door"),
    h("p", { class: "field__hint" }, "They’ll be able to check guests in and undo a check-in. They won’t see emails, payments or your other events."),
    h("div", { class: "staff__fields" },
      h("div", { class: "field" }, h("label", { class: "field__label", for: "staff-email" }, "Their email address"), email),
      h("div", { class: "field" }, h("label", { class: "field__label", for: "staff-label" }, "Note ", h("span", { class: "field__opt" }, "Optional")), label)),
    submit);
  const linkBox = h("div", { class: "staff__link", hidden: true });
  const list = h("div", { class: "staff__list", "aria-live": "polite" });
  root.append(h("div", { class: "staff" }, alertBox, form, linkBox, list));

  const problem = (err) => {
    alertBox.className = "alert alert--error";
    alertBox.textContent = err instanceof ApiError ? err.message : "Something went wrong. Please try again.";
  };
  const clearProblem = () => { alertBox.textContent = ""; alertBox.className = ""; };

  /* ---------- Creating an invite ---------- */
  async function invite(addr, note) {
    clearProblem();
    const { invite: made, token } = (await api.post(`${base}/invites`, { email: addr, label: note || null }));
    showLink(made, `${location.origin}/staff/accept#token=${token}`);
    await load();
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    showFieldErrors(form, {});
    setBusy(submit, true, "Creating…");
    try {
      await invite(email.value.trim(), label.value.trim());
      form.reset();
    } catch (err) {
      if (err.fields && showFieldErrors(form, err.fields)) return;
      problem(err);
      alertBox.focus();
    } finally {
      setBusy(submit, false);
    }
  });

  function showLink(made, link) {
    const event = getEvent();
    const subject = `Door team: ${event?.title ?? "our event"}`;
    const body = [
      "Hi,", "",
      `I’d like you to help check guests in at “${event?.title ?? "our event"}”${event ? ` on ${fmtDay(event.start_date)} at ${fmtTime(event.start_date)}` : ""}.`, "",
      `Open this link, sign in (or create an account) with ${made.email}, and accept:`, link, "",
      "The link works once and expires in 7 days.",
    ].join("\n");
    const field = h("input", { class: "input staff__url", type: "text", readonly: true, value: link, "aria-label": "Invite link", onfocus: (ev) => ev.target.select() });
    linkBox.hidden = false;
    linkBox.replaceChildren(
      h("p", { class: "staff__ready" }, icon("check"), `Invite ready for ${made.email}`),
      h("p", { class: "field__hint" }, `Send them this link. It only works for ${made.email}, once, until ${fmtDate(made.expires_at)}. We can’t show it again later, but you can make a new one.`),
      field,
      h("div", { class: "staff__buttons" },
        h("button", { class: "btn btn--primary btn--sm", type: "button", onclick: () => copyText(link, toast, "Invite link copied.") }, icon("copy"), "Copy link"),
        h("a", { class: "btn btn--ghost btn--sm", href: `mailto:${encodeURIComponent(made.email).replace("%40", "@")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}` }, icon("external"), "Email it"),
        h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: () => { linkBox.hidden = true; linkBox.replaceChildren(); } }, "Hide")));
    linkBox.scrollIntoView({ block: "nearest" });
  }

  /* ---------- The list ---------- */
  async function load() {
    try {
      const { staff, invites } = await api.get(base);
      render(staff, invites);
    } catch (err) {
      list.replaceChildren(h("p", { class: "alert alert--error", role: "alert" }, err instanceof ApiError ? err.message : "We couldn’t load your door team."));
    }
  }

  function render(staff, invites) {
    const parts = [];
    parts.push(h("h3", null, `On the door team (${staff.length})`));
    parts.push(staff.length
      ? h("ul", { class: "staff__rows" }, staff.map((m) => h("li", null,
          h("span", null, nameOf(m), h("small", null, [m.email !== nameOf(m) ? m.email : null, m.label].filter(Boolean).join(" · "))),
          h("button", { class: "btn btn--ghost btn--sm", type: "button", "aria-label": `Remove ${nameOf(m)} from the door team`, onclick: () => remove(m) }, icon("trash"), "Remove"))))
      : h("p", { class: "staff__empty" }, "No one yet. When someone accepts an invite, they appear here."));
    if (invites.length) {
      parts.push(h("h3", null, `Waiting to accept (${invites.length})`));
      parts.push(h("ul", { class: "staff__rows" }, invites.map((i) => h("li", null,
        h("span", null, i.email, h("small", null, [i.label, `expires ${fmtDate(i.expires_at)}`].filter(Boolean).join(" · "))),
        h("span", { class: "staff__row-actions" },
          h("button", { class: "btn btn--ghost btn--sm", type: "button", "aria-label": `Make a new invite link for ${i.email}`, onclick: () => again(i) }, icon("undo"), "New link"),
          h("button", { class: "btn btn--ghost btn--sm", type: "button", "aria-label": `Cancel the invite for ${i.email}`, onclick: () => revoke(i) }, icon("x"), "Cancel invite"))))));
    }
    list.replaceChildren(...parts);
  }

  async function again(i) {
    try { await invite(i.email, i.label); } catch (err) { problem(err); alertBox.focus(); }
  }

  async function revoke(i) {
    try {
      await api.del(`${base}/invites/${encodeURIComponent(i.id)}`);
      toast("Invite cancelled.");
      await load();
    } catch (err) { problem(err); alertBox.focus(); }
  }

  async function remove(m) {
    const yes = await confirmDialog({
      title: "Remove from the door team?",
      body: `${nameOf(m)} won’t be able to check guests in for this event any more. You can invite them again later.`,
      confirmLabel: "Remove", danger: true,
    });
    if (!yes) return;
    try {
      await api.del(`${base}/${encodeURIComponent(m.id)}`);
      toast(`${nameOf(m)} removed from the door team.`);
      await load();
    } catch (err) { problem(err); alertBox.focus(); }
  }

  return { load };
}
