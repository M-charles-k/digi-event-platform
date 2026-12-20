/* Splits a heading into words so each can rise through its own mask. Real text stays readable to assistive
   tech: the heading gets an aria-label and the visual pieces are hidden from it. Inline markup (like <em>)
   is kept. Delays are set as a --i custom property, which the CSS turns into a stagger. */

export function splitWords(el) {
  if (!el || el.dataset.splitDone) return 0;
  el.setAttribute("aria-label", el.textContent.replace(/\s+/g, " ").trim());
  let index = 0;
  const walk = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) {
        const frag = document.createDocumentFragment();
        for (const part of child.textContent.split(/(\s+)/)) {
          if (!part) continue;
          if (/^\s+$/.test(part)) { frag.append(" "); continue; }
          const outer = document.createElement("span");
          outer.className = "w";
          outer.setAttribute("aria-hidden", "true");
          const inner = document.createElement("span");
          inner.className = "w__i";
          inner.style.setProperty("--i", String(index++));
          inner.textContent = part;
          outer.append(inner);
          frag.append(outer);
        }
        child.replaceWith(frag);
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        walk(child);
      }
    }
  };
  walk(el);
  el.dataset.splitDone = "1";
  el.classList.add("is-split");
  return index;
}
