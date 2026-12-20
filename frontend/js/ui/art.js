/* Generated cover art for events.
   The original project's four event photos were stored on Lovable's asset host and are not in the
   zip, so every event gets a distinct piece of artwork drawn from its category and title instead.
   The same event always produces the same picture. If an event has its own https image_url, that wins. */

const PALETTES = {
  "Music": { bg: ["#1b0f44", "#5227ff"], a: "#ff9ffc", b: "#b497cf", c: "#fde047" },
  "Art & culture": { bg: ["#3a1a5e", "#ff7ab6"], a: "#fde047", b: "#ff9ffc", c: "#ffffff" },
  "Outdoors": { bg: ["#06283d", "#2563eb"], a: "#fde047", b: "#7dd3fc", c: "#ffffff" },
  "Community": { bg: ["#2b1055", "#7c3aed"], a: "#fde047", b: "#b497cf", c: "#ff9ffc" },
  "Business & Networking": { bg: ["#06222e", "#0f766e"], a: "#fde047", b: "#5eead4", c: "#ffffff" },
  "Workshops & Education": { bg: ["#1d2a5e", "#4f46e5"], a: "#fde047", b: "#a5b4fc", c: "#ffffff" },
  "Food & Lifestyle": { bg: ["#4a1d0a", "#ea580c"], a: "#fde047", b: "#fdba74", c: "#fff7ed" },
  "Nightlife": { bg: ["#12082e", "#be185d"], a: "#fde047", b: "#f9a8d4", c: "#e0e7ff" },
  "Other": { bg: ["#151515", "#3f3a2a"], a: "#fde047", b: "#eab308", c: "#f5f5f0" },
};

function seedFrom(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const f = (n) => Math.round(n * 10) / 10;

function music(p, r) {
  let s = "";
  const cx = 120 + r() * 400, cy = 250 + r() * 80;
  for (let i = 1; i <= 7; i++) s += `<circle cx="${f(cx)}" cy="${f(cy)}" r="${i * 46}" fill="none" stroke="${i % 2 ? p.a : p.b}" stroke-opacity="${f(0.55 - i * 0.055)}" stroke-width="${i % 3 === 0 ? 3 : 1.5}"/>`;
  for (let i = 0; i < 26; i++) {
    const hgt = 20 + r() * 150;
    s += `<rect x="${20 + i * 24}" y="${f(400 - hgt)}" width="12" height="${f(hgt)}" rx="6" fill="${p.c}" fill-opacity="${f(0.1 + r() * 0.3)}"/>`;
  }
  return s + `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(34 + r() * 16)}" fill="${p.a}"/>`;
}
function culture(p, r) {
  let s = "";
  for (let i = 0; i < 5; i++) {
    const x = 40 + i * 125 + r() * 30, w = 70 + r() * 50, h = 120 + r() * 170;
    const fill = [p.a, p.b, p.c][i % 3];
    s += `<path d="M${f(x)} 400V${f(400 - h + w / 2)}a${f(w / 2)} ${f(w / 2)} 0 0 1 ${f(w)} 0V400z" fill="${fill}" fill-opacity="${f(0.35 + r() * 0.4)}"/>`;
  }
  for (let i = 0; i < 4; i++) s += `<circle cx="${f(r() * 640)}" cy="${f(r() * 260)}" r="${f(14 + r() * 40)}" fill="${p.c}" fill-opacity="${f(0.12 + r() * 0.2)}"/>`;
  return s;
}
function outdoors(p, r) {
  let s = `<circle cx="${f(380 + r() * 180)}" cy="${f(100 + r() * 60)}" r="${f(48 + r() * 24)}" fill="${p.a}"/>`;
  for (let layer = 0; layer < 4; layer++) {
    const base = 210 + layer * 52, amp = 26 + r() * 30, shift = r() * 6;
    let d = `M0 400V${f(base)}`;
    for (let x = 0; x <= 640; x += 40) d += `L${x} ${f(base + Math.sin(x / 90 + shift) * amp)}`;
    s += `<path d="${d}V400z" fill="${layer % 2 ? p.b : p.c}" fill-opacity="${f(0.16 + layer * 0.12)}"/>`;
  }
  return s;
}
function community(p, r) {
  let s = "";
  const cols = [p.a, p.b, p.c];
  for (let j = 0; j < 7; j++) for (let i = 0; i < 11; i++) {
    const on = r() > 0.45;
    s += `<circle cx="${40 + i * 56}" cy="${36 + j * 56}" r="${on ? f(7 + r() * 13) : 3}" fill="${cols[Math.floor(r() * 3)]}" fill-opacity="${on ? f(0.4 + r() * 0.5) : 0.25}"/>`;
  }
  return s;
}
function other(p, r) {
  let s = "";
  for (let i = -6; i < 14; i++) s += `<path d="M${i * 60} 400L${i * 60 + 260} 0" stroke="${i % 3 ? p.b : p.a}" stroke-opacity="${f(0.1 + r() * 0.22)}" stroke-width="${f(6 + r() * 16)}"/>`;
  return s;
}
function network(p, r) {
  const pts = Array.from({ length: 11 }, () => [f(40 + r() * 560), f(40 + r() * 320)]);
  let s = "";
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
    const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
    if (d < 190) s += `<line x1="${pts[i][0]}" y1="${pts[i][1]}" x2="${pts[j][0]}" y2="${pts[j][1]}" stroke="${p.b}" stroke-opacity="${f(0.5 - d / 500)}" stroke-width="2"/>`;
  }
  pts.forEach(([x, y], i) => { s += `<circle cx="${x}" cy="${y}" r="${f(8 + r() * 14)}" fill="${[p.a, p.b, p.c][i % 3]}" fill-opacity="${f(0.55 + r() * 0.4)}"/>`; });
  return s;
}
function workshop(p, r) {
  let s = "";
  for (let i = 0; i < 5; i++) {
    const x = 70 + i * 100 + r() * 30, y = 60 + r() * 120, w = 150 + r() * 60, h = 190 + r() * 80, a = f(-14 + r() * 28);
    s += `<g transform="rotate(${a} ${f(x + w / 2)} ${f(y + h / 2)})"><rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="10" fill="${[p.c, p.b, p.a][i % 3]}" fill-opacity="${f(0.16 + r() * 0.22)}"/>`;
    for (let l = 0; l < 4; l++) s += `<rect x="${f(x + 18)}" y="${f(y + 28 + l * 30)}" width="${f(w - 36 - r() * 40)}" height="6" rx="3" fill="${p.c}" fill-opacity="0.4"/>`;
    s += "</g>";
  }
  return s + `<circle cx="${f(480 + r() * 80)}" cy="${f(90 + r() * 40)}" r="${f(30 + r() * 12)}" fill="${p.a}"/>`;
}
function food(p, r) {
  const cx = f(200 + r() * 240), cy = f(170 + r() * 60);
  let s = "";
  for (let i = 1; i <= 5; i++) s += `<circle cx="${cx}" cy="${cy}" r="${i * 42}" fill="none" stroke="${i % 2 ? p.a : p.b}" stroke-opacity="${f(0.6 - i * 0.08)}" stroke-width="${i === 3 ? 6 : 2}"/>`;
  for (let i = 0; i < 46; i++) {
    const ang = r() * Math.PI * 2, dist = 30 + r() * 230, x = cx + Math.cos(ang) * dist, y = cy + Math.sin(ang) * dist;
    s += `<rect x="${f(x)}" y="${f(y)}" width="${f(5 + r() * 8)}" height="${f(14 + r() * 14)}" rx="4" fill="${[p.a, p.b, p.c][i % 3]}" fill-opacity="${f(0.35 + r() * 0.5)}" transform="rotate(${Math.round(r() * 180)} ${f(x)} ${f(y)})"/>`;
  }
  return s + `<circle cx="${cx}" cy="${cy}" r="${f(26 + r() * 12)}" fill="${p.a}"/>`;
}
function nightlife(p, r) {
  let s = `<circle cx="${f(430 + r() * 140)}" cy="${f(90 + r() * 50)}" r="${f(44 + r() * 20)}" fill="${p.a}" fill-opacity="0.92"/>`;
  for (let i = 0; i < 5; i++) s += `<path d="M${f(r() * 640)} 0L${f(r() * 640)} 400" stroke="${i % 2 ? p.b : p.c}" stroke-opacity="${f(0.1 + r() * 0.14)}" stroke-width="${f(3 + r() * 8)}"/>`;
  let x = 0;
  while (x < 640) {
    const w = 36 + r() * 46, h = 80 + r() * 150;
    s += `<rect x="${f(x)}" y="${f(400 - h)}" width="${f(w)}" height="${f(h)}" fill="#0b0420" fill-opacity="0.78"/>`;
    for (let k = 0; k < 6; k++) if (r() > 0.55) s += `<rect x="${f(x + 6 + (k % 3) * 12)}" y="${f(400 - h + 10 + Math.floor(k / 3) * 22)}" width="6" height="9" fill="${p.a}" fill-opacity="0.85"/>`;
    x += w + 4;
  }
  return s;
}
// Each category's palette, picture and the name its picture was first seeded with. Events saved under the older names
// ("Art & culture", "Outdoors") keep exactly the artwork they always had.
const ART = {
  "Music": { draw: music, seed: "Music" },
  "Sports & Outdoors": { draw: outdoors, seed: "Outdoors", palette: "Outdoors" },
  "Business & Networking": { draw: network, seed: "Business & Networking" },
  "Workshops & Education": { draw: workshop, seed: "Workshops & Education" },
  "Food & Lifestyle": { draw: food, seed: "Food & Lifestyle" },
  "Arts & Culture": { draw: culture, seed: "Art & culture", palette: "Art & culture" },
  "Community": { draw: community, seed: "Community" },
  "Nightlife": { draw: nightlife, seed: "Nightlife" },
  "Other": { draw: other, seed: "Other" },
  "Art & culture": { draw: culture, seed: "Art & culture" },
  "Outdoors": { draw: outdoors, seed: "Outdoors" },
};

export function eventArt(event) {
  const art = ART[event.category] ?? ART.Other;
  const p = PALETTES[art.palette ?? art.seed] ?? PALETTES.Other;
  const r = rng(seedFrom(`${event.title}|${art.seed}`));
  const angle = Math.round(r() * 60 + 120);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" preserveAspectRatio="xMidYMid slice">`
    + `<defs><linearGradient id="g" gradientTransform="rotate(${angle} .5 .5)"><stop offset="0" stop-color="${p.bg[0]}"/><stop offset="1" stop-color="${p.bg[1]}"/></linearGradient></defs>`
    + `<rect width="640" height="400" fill="url(#g)"/>${art.draw(p, r)}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/** The picture to show for an event: its own photo (an https link, or one uploaded to this site) if it has one, otherwise the generated art. */
export function eventImage(event) {
  const url = event.image_url;
  if (typeof url === "string" && (/^https:\/\//i.test(url) || /^\/uploads\/[\w.-]+$/.test(url))) return url;
  return eventArt(event);
}
