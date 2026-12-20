/**
 * Work out what an uploaded file really is from its first bytes, never from its name or the Content-Type the
 * browser claimed. Only JPEG, PNG and WebP are accepted: no SVG (it can carry script) and no GIF.
 */
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Returns { type, ext } for a real JPEG, PNG or WebP, otherwise null. */
export function sniffImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg' };
  if (buffer.subarray(0, 8).equals(PNG_HEAD)) return { type: 'image/png', ext: 'png' };
  if (buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') return { type: 'image/webp', ext: 'webp' };
  return null;
}

/**
 * Images may only come from this site's own storage (an upload, or this Supabase project's public storage), or from
 * a host listed in IMAGE_HOSTS. Any other link could be used to track visitors, so it is refused when saved.
 * `config.imageHosts` holds names like "images.example.com" or "*.example.com".
 */
export function imageAllowed(url, config) {
  if (url == null || url === '') return true;
  if (/^\/uploads\/[A-Za-z0-9._-]+$/.test(url)) return true;
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const own = config.supabase?.url ? new URL(config.supabase.url) : null;
  if (own && u.host === own.host && u.pathname.startsWith('/storage/v1/object/public/')) return true;
  const host = u.hostname.toLowerCase();
  return (config.imageHosts ?? []).some((h) => (h.startsWith('*.') ? host.endsWith(h.slice(1)) && host.length > h.length - 1 : host === h));
}

/** The origins the page's Content-Security-Policy lets images load from. */
export function imageSources(config) {
  const out = ["'self'", 'data:'];
  if (config.supabase?.url) out.push(new URL(config.supabase.url).origin);
  for (const h of config.imageHosts ?? []) out.push(`https://${h}`);
  return out;
}
