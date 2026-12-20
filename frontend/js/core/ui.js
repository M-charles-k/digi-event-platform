import { h } from "./dom.js";

const reduced = () => !document.documentElement.classList.contains("motion");

/** A short message that fades in at the bottom of the screen and announces itself to screen readers. */
export function toast(message, type = "info") {
  const region = document.querySelector("[data-toasts]");
  if (!region) return;
  const el = h("div", { class: `toast${type === "error" ? " toast--error" : ""}` }, message);
  region.append(el);
  setTimeout(() => el.remove(), 4200);
}

/** Accessible confirmation (native <dialog>: focus is trapped, Escape cancels). Resolves true or false. */
export function confirmDialog({ title, body, confirmLabel = "Confirm", danger = false }) {
  return new Promise((resolve) => {
    const dlg = h("dialog", { class: "dlg", "aria-labelledby": "dlg-title" },
      h("h2", { id: "dlg-title" }, title),
      h("p", null, body),
      h("div", { class: "dlg__actions" },
        h("button", { class: "btn btn--ghost btn--sm", type: "button", "data-act": "no" }, "Keep it"),
        h("button", { class: `btn btn--sm ${danger ? "btn--danger" : "btn--primary"}`, type: "button", "data-act": "yes" }, confirmLabel)));
    const finish = (value) => { dlg.close(); dlg.remove(); resolve(value); };
    dlg.addEventListener("click", (e) => {
      const act = e.target.closest?.("[data-act]")?.dataset.act;
      if (act) finish(act === "yes");
      else if (e.target === dlg) finish(false);
    });
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); finish(false); });
    document.body.append(dlg);
    dlg.showModal();
    dlg.querySelector('[data-act="no"]').focus();
  });
}

/** Fade-and-rise elements marked data-reveal as they scroll into view. */
export function reveal(root = document) {
  const targets = [...root.querySelectorAll("[data-reveal]:not(.is-in)")];
  if (!targets.length) return;
  if (reduced() || !window.IntersectionObserver) { targets.forEach((el) => el.classList.add("is-in")); return; }
  const pending = new Set(targets);
  const show = (el) => { el.classList.add("is-in"); pending.delete(el); io.unobserve(el); };
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) if (entry.isIntersecting) show(entry.target);
  }, { threshold: 0.12, rootMargin: "0px 0px -40px 0px" });
  targets.forEach((el, i) => { el.style.setProperty("--reveal-delay", `${Math.min(i % 6, 5) * 70}ms`); io.observe(el); });

  // A fast jump (End key, a dragged scrollbar, a link to #booking) can carry a section past the viewport between two
  // frames, and the observer never sees it cross. Anything now wholly above the viewport is shown, so nothing is left
  // invisible behind the reader.
  let queued = false;
  const sweep = () => {
    queued = false;
    for (const el of pending) {
      if (!el.isConnected) { pending.delete(el); io.unobserve(el); } // replaced by a re-render (filters, saved list)
      else if (el.getBoundingClientRect().bottom < 0) show(el);
    }
    if (!pending.size) window.removeEventListener("scroll", onScroll);
  };
  const onScroll = () => { if (!queued) { queued = true; requestAnimationFrame(sweep); } };
  window.addEventListener("scroll", onScroll, { passive: true });
}

/** Disable a button and swap its label while a request is running. */
export function setBusy(button, busy, busyLabel = "Please wait…") {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.textContent;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = busyLabel;
  } else {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    if (button.dataset.label) button.textContent = button.dataset.label;
  }
}

/** Show per-field errors from the API next to their inputs and move focus to the first one. */
export function showFieldErrors(form, fields) {
  for (const el of form.querySelectorAll(".field__error")) el.remove();
  for (const input of form.querySelectorAll("[aria-invalid]")) { input.removeAttribute("aria-invalid"); }
  let first = null;
  for (const [name, message] of Object.entries(fields || {})) {
    const input = form.elements[name];
    if (!input || input instanceof RadioNodeList) continue;
    const id = `${input.id || name}-error`;
    input.setAttribute("aria-invalid", "true");
    input.setAttribute("aria-describedby", id);
    input.closest(".field")?.append(h("span", { class: "field__error", id }, message));
    first ??= input;
  }
  first?.focus();
  return Boolean(first);
}
