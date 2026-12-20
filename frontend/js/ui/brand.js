/* The digi logo as DOM elements, for the places that are built by script (the loader, the opened ticket).
   The static pages carry the same drawing in partials/header.html and partials/footer.html. The colours of the d come
   from the hidden gradient (id dg-grad) at the top of every page. Drawing from the digi brand kit: see README, Brand.md. */
const NS = "http://www.w3.org/2000/svg";

function el(tag, attrs) {
  const node = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

const D = "M74 16 C82 16 86 22 86 30 L86 68 C86 86 71 98 53 98 C35 98 22 84 22 66 C22 48 36 34 54 34 C61 34 68 37 72 41 L72 28 C72 20 70 16 74 16 Z";
const SPARK = "M54 40 L59 57 L76 51 L64 64 L79 75 L60 72 L54 90 L48 72 L29 75 L44 64 L32 51 L49 57 Z";
const DOTS = [[20, 36, 3, "#FF5722"], [34, 24, 2.5, "#EC4899"], [14, 54, 2.5, "#7C3AED"]];

/** The mark: the d with its spark and the three little sparks flying off it. */
export function digiMark(extraClass = "") {
  const svg = el("svg", { class: `digi-mark${extraClass ? " " + extraClass : ""}`, viewBox: "10 14 78 86", focusable: "false", "aria-hidden": "true" });
  svg.append(el("path", { class: "dg-d", fill: "url(#dg-grad)", d: D }), el("path", { class: "dg-spark", d: SPARK }));
  DOTS.forEach(([cx, cy, r, fill], i) => svg.append(el("circle", { class: `dg-dot dg-dot--${i + 1}`, cx, cy, r, fill })));
  return svg;
}
