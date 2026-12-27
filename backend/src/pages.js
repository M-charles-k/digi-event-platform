import path from 'node:path';
import { readFile } from 'node:fs/promises';

// The pages in frontend/ are plain HTML files. Two small markers are filled in here, so the header and
// footer live in one place and search engines see real content without running any JavaScript:
//   <!--PARTIAL:header-->   replaced by frontend/partials/header.html (also head, footer)
//   <!--SEO:HEAD-->         replaced by the page's title, description, social tags and schema.org data

export const SITE_NAME = 'digi';
export const DEFAULT_DESCRIPTION = 'Discover live music, creative markets, outdoor adventures and community events across Kenya.';

const PARTIAL = /<!--PARTIAL:([a-z0-9-]+)-->/g;
const SLOT = /<!--SEO:([A-Z]+)-->/g;

export const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function clip(text, limit = 200) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1).trimEnd()}…` : flat;
}

const absolute = (origin, url) => (!url ? null : /^https?:\/\//i.test(url) ? url : origin + url);

export function createPages({ frontendDir, cache = false }) {
  const cached = new Map();

  async function read(name) {
    if (cache && cached.has(name)) return cached.get(name);
    let html = await readFile(path.join(frontendDir, name), 'utf8');
    const names = [...new Set([...html.matchAll(PARTIAL)].map((m) => m[1]))];
    const parts = new Map();
    for (const part of names) {
      parts.set(part, await readFile(path.join(frontendDir, 'partials', `${part}.html`), 'utf8').catch(() => ''));
    }
    html = html.replace(PARTIAL, (_, part) => parts.get(part) ?? '');
    if (cache) cached.set(name, html);
    return html;
  }

  /** A page with its partials in place and any SEO slots filled from `slots` (empty when not given). */
  async function render(name, slots = {}) {
    return (await read(name)).replace(SLOT, (_, key) => slots[key] ?? '');
  }

  return { read, render };
}

export const SHARE_FALLBACK_IMAGE = '/assets/brand/app-icon-512.png';

/** `image` is the page's own picture; without one, links still show the brand mark when shared (WhatsApp, X, Facebook). */
export function headTags({ title, description, url, image, jsonLd, fallbackImage }) {
  const shown = image || fallbackImage;
  const tags = [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(description)}">`,
    `<link rel="canonical" href="${esc(url)}">`,
    `<meta property="og:site_name" content="${SITE_NAME}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:url" content="${esc(url)}">`,
    '<meta property="og:type" content="website">',
    shown ? `<meta property="og:image" content="${esc(shown)}">` : '',
    `<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">`,
    // "<" is escaped so event text can never close the script tag.
    jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : '',
  ];
  return tags.filter(Boolean).join('\n    ');
}

export function eventSlots(event, origin) {
  const url = `${origin}/events/${encodeURIComponent(event.id)}`;
  const description = clip(event.description) || `${event.title}${event.location ? ` in ${event.location}` : ''} on ${SITE_NAME}.`;
  const image = absolute(origin, event.image_url);
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: event.title,
    description,
    startDate: event.start_date,
    endDate: event.end_date,
    eventStatus: event.cancelled ? 'https://schema.org/EventCancelled' : 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: event.location ? { '@type': 'Place', name: event.location, address: event.location } : undefined,
    image: image ? [image] : undefined,
    offers: {
      '@type': 'Offer',
      url,
      price: String(event.price),
      priceCurrency: 'KES',
      availability: event.sold_out ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
    },
    url,
  };
  const title = event.cancelled ? `Cancelled: ${event.title} | ${SITE_NAME}` : `${event.title} | ${SITE_NAME}`;
  return { HEAD: headTags({ title, description, url, image, jsonLd, fallbackImage: origin + SHARE_FALLBACK_IMAGE }) };
}

/** A host's public page: their name, description and picture, for search results and shared links. */
export function hostSlots(host, origin) {
  const url = `${origin}/hosts/${encodeURIComponent(host.id)}`;
  const description = clip(host.bio) || `Events hosted by ${host.display_name} on ${SITE_NAME}.`;
  const image = absolute(origin, host.cover_url || host.logo_url);
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: host.display_name,
    description,
    url,
    logo: absolute(origin, host.logo_url) ?? undefined,
    image: image ?? undefined,
    sameAs: [host.website_url, host.instagram_url, host.facebook_url, host.x_url].filter(Boolean),
  };
  return { HEAD: headTags({ title: `${host.display_name} | ${SITE_NAME}`, description, url, image, jsonLd, fallbackImage: origin + SHARE_FALLBACK_IMAGE }) };
}

export function homeSlots(events, origin) {
  const items = events
    .slice(0, 50)
    .map((e) => `<li><a href="/events/${esc(encodeURIComponent(e.id))}">${esc(e.title)}</a>${e.location ? ` · ${esc(e.location)}` : ''}</li>`)
    .join('');
  return {
    HEAD: headTags({ title: `${SITE_NAME} | Find your next experience`, description: DEFAULT_DESCRIPTION, url: `${origin}/`, fallbackImage: origin + SHARE_FALLBACK_IMAGE }),
    NOSCRIPT: items ? `<noscript><ul>${items}</ul></noscript>` : '',
  };
}

/** About and Help: a title and description for search and sharing, and the support email line only when one is configured. */
export function infoSlots({ title, description, path: route, origin, supportEmail }) {
  const email = String(supportEmail ?? '').trim();
  const support = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? `<a class="chip-link" href="mailto:${esc(email)}">${esc(email)}</a>` : '';
  return {
    HEAD: headTags({ title: `${title} | ${SITE_NAME}`, description, url: `${origin}${route}`, fallbackImage: origin + SHARE_FALLBACK_IMAGE }),
    SUPPORT: support,
  };
}

export function renderSitemap(origin, events, hosts = []) {
  const urls = [
    `${origin}/`,
    `${origin}/about`,
    `${origin}/help`,
    ...events.map((e) => `${origin}/events/${encodeURIComponent(e.id)}`),
    ...hosts.map((h) => `${origin}/hosts/${encodeURIComponent(h.id)}`),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `  <url><loc>${esc(u)}</loc></url>`)
    .join('\n')}\n</urlset>\n`;
}
