/* Ambient glow for event cards.
   The card's own photo stays sharp. Behind it sits an enlarged, blurred copy of the same photo, and the two colours that
   best describe that photo are worked out in the browser (the photo is shrunk to 16 by 16 pixels and its pixels are
   sorted by hue). The colours tint the card's edge and shadow, and stand in for the blurred copy when it cannot load
   (for example a photo host that does not allow pixel access, or a phone, where the blur is skipped to save battery).
   Nothing is sent anywhere and no library is used. */

const SIZE = 16;

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === r) h = ((g - b) / d) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}
function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  const hex = (v) => Math.round((v + m) * 255).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/**
 * Two glow colours from raw RGBA pixels (a Uint8ClampedArray or plain array, 4 numbers per pixel).
 * Colourful pixels count most; near-black, near-white and grey pixels barely count. Returns { a, b } as hex strings.
 * A photo with no colour at all (black and white) gives two soft greys so the glow stays calm.
 */
export function pickGlow(pixels) {
  const BINS = 12, bins = Array.from({ length: BINS }, () => ({ w: 0, h: 0, s: 0, l: 0 }));
  let grey = 0, greyCount = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const [h, s, l] = rgbToHsl(pixels[i], pixels[i + 1], pixels[i + 2]);
    grey += l; greyCount++;
    const weight = s * (1 - Math.abs(2 * l - 1)) ** 0.7; // vivid and mid-bright counts most
    if (weight < 0.02) continue;
    const bin = bins[Math.floor(h / (360 / BINS)) % BINS];
    // Hues wrap around, so add them as unit vectors by weighting an angle; with 12 bins the error is tiny.
    bin.w += weight; bin.h += h * weight; bin.s += s * weight; bin.l += l * weight;
  }
  const ranked = bins.filter((b) => b.w > 0).sort((x, y) => y.w - x.w);
  if (!ranked.length) {
    const l = greyCount ? grey / greyCount : 0.4;
    return { a: hslToHex(240, 0.06, Math.min(0.62, Math.max(0.38, l + 0.1))), b: hslToHex(240, 0.04, 0.3) };
  }
  const tune = (bin, minS, lo, hi) => hslToHex(bin.h / bin.w, Math.min(0.95, Math.max(minS, bin.s / bin.w)), Math.min(hi, Math.max(lo, bin.l / bin.w)));
  const first = ranked[0];
  // The second colour should be a different hue; if the photo is all one colour, use a shifted shade of it.
  const second = ranked.find((b) => {
    const d = Math.abs(b.h / b.w - first.h / first.w);
    return Math.min(d, 360 - d) >= 40;
  });
  const a = tune(first, 0.6, 0.5, 0.64);
  const b = second ? tune(second, 0.55, 0.45, 0.6) : hslToHex((first.h / first.w + 32) % 360, 0.7, 0.55);
  return { a, b };
}

const memo = new Map();
function sample(img) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, SIZE, SIZE);
  return pickGlow(ctx.getImageData(0, 0, SIZE, SIZE).data); // throws if the picture came from a host that blocks pixel access
}

/** A fixed pair of colours per category, used when a photo's pixels cannot be read. */
const FALLBACK = {
  "Music": ["#ff9ffc", "#7c5cff"], "Art & culture": ["#ff7ab6", "#fde047"], "Outdoors": ["#38bdf8", "#4ade80"],
  "Community": ["#a78bfa", "#fb7185"], "Business & Networking": ["#2dd4bf", "#60a5fa"], "Workshops & Education": ["#818cf8", "#38bdf8"],
  "Food & Lifestyle": ["#fb923c", "#facc15"], "Nightlife": ["#f472b6", "#818cf8"],
};
const fallbackFor = (category) => { const [a, b] = FALLBACK[category] || ["#a78bfa", "#fde047"]; return { a, b }; };

/**
 * Put the glow behind a card. `card` is any positioned element that sets up its own stacking context; `url` is the
 * photo the card shows; `category` picks the fallback colours. Safe to call for every card: it does nothing the
 * second time, and it never touches the card's own photo.
 */
export function addGlow(card, url, category) {
  if (!card || card.querySelector(":scope > .glow")) return card;
  const layer = document.createElement("span");
  layer.className = "glow";
  layer.setAttribute("aria-hidden", "true");
  const img = document.createElement("img");
  img.alt = ""; img.decoding = "async"; img.loading = "lazy";
  // Reading pixels needs the host's permission. If it is refused the blurred copy simply does not load, and the
  // colours come from the category instead; the visible photo is a separate element and is never affected.
  if (/^https?:/i.test(url)) img.crossOrigin = "anonymous";
  const paint = ({ a, b }) => { card.style.setProperty("--glow-a", a); card.style.setProperty("--glow-b", b); card.classList.add("has-glow"); };
  const failed = () => { layer.classList.add("glow--flat"); paint(memo.get(url) || fallbackFor(category)); };
  img.addEventListener("load", () => {
    try {
      const colours = memo.get(url) || sample(img);
      memo.set(url, colours);
      paint(colours);
      layer.classList.add("is-ready");
    } catch { failed(); }
  }, { once: true });
  img.addEventListener("error", failed, { once: true });
  layer.append(img);
  card.prepend(layer);
  img.src = url;
  return card;
}
