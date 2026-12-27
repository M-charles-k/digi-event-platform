import path from 'node:path';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createPayments } from '../src/payments.js';
import { createNotifier } from '../src/notify/index.js';
import { createMemoryStore } from '../src/store/memory.js';

export async function startServer({ store, storeMode = 'memory', demo = false, paymentsFetch, notifier: makeNotifier, ...overrides } = {}) {
  // The tests must give the same answers on any machine, so every setting that could come from a real .env or the
  // shell (PUBLIC_URL, DEMO_MODE, GOOGLE_SIGNIN, SUPABASE_URL ...) is pinned to what a clean machine would have.
  const config = loadConfig({
    store: storeMode,
    publicUrl: '',
    trustProxy: false,
    cookieSecure: false,
    isProd: false,
    demo: true,
    googleSignin: null,
    passkeys: { enabled: false },
    supabase: { url: '', key: '' },
    imageHosts: [],
    supportEmail: '',
    payments: { mode: 'off', paystackKey: '', dbSecret: '', holdMinutes: 15 },
    notify: { vapid: { publicKey: '', privateKey: '', subject: '' }, whatsapp: { mode: 'off', token: '', phoneNumberId: '', template: '', templateLang: 'en', apiVersion: 'v21.0' } },
    limits: { api: { windowMs: 60_000, limit: 100_000 }, auth: { windowMs: 60_000, limit: 100_000 } },
    ...overrides,
  });
  const theStore = store ?? createMemoryStore({ demo });
  await theStore.ready;
  // makeNotifier(config, store) lets a test plug in a pretend push service or WhatsApp.
  const notifier = makeNotifier ? makeNotifier(config, theStore) : createNotifier({ config, store: theStore });
  const app = createApp({ store: theStore, config, payments: createPayments({ config, store: theStore, fetchImpl: paymentsFetch }), notifier });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  stores.set(base, theStore);
  return { server, store: theStore, config, base, notifier };
}

// Which store sits behind which test server, so signUp() can give a new account a role.
const stores = new Map();

/** A tiny HTTP client that remembers cookies, like a browser tab. */
export function client(base) {
  const jar = new Map();
  async function call(method, url, body, headers = {}, raw = false) {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: {
        ...(body === undefined || raw ? {} : { 'content-type': 'application/json' }),
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...headers,
      },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const [name, ...rest] = pair.split('=');
      const value = rest.join('=');
      if (value === '' || /expires=Thu, 01 Jan 1970/i.test(line)) jar.delete(name);
      else jar.set(name, value);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    const text = buffer.toString('utf8');
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, json, text, buffer, headers: res.headers };
  }
  return {
    base,
    jar,
    get: (url, headers) => call('GET', url, undefined, headers),
    post: (url, body = {}, headers) => call('POST', url, body, headers),
    put: (url, body = {}, headers) => call('PUT', url, body, headers),
    del: (url, headers) => call('DELETE', url, undefined, headers),
    /** Send raw bytes, such as a photo. */
    upload: (url, bytes, type) => call('POST', url, bytes, { 'content-type': type }, true),
    /** Send a body exactly as given, with your own headers (a webhook, say). */
    postRaw: (url, body, headers) => call('POST', url, body, headers, true),
  };
}

let counter = 0;
/** Register and sign in. Pass role 'organizer' (or 'admin') to make the new account a host, as an admin's approval would. */
export async function signUp(c, name = 'Test', role = 'attendee') {
  counter += 1;
  const email = `${name.toLowerCase()}${counter}@example.com`;
  const res = await c.post('/api/auth/register', { email, password: 'correct horse battery', first_name: name, last_name: 'Person' });
  if (res.status !== 201) throw new Error(`signUp failed: ${res.status} ${res.text}`);
  if (role !== 'attendee') stores.get(c.base).testing.setRole(res.json.user.id, role);
  return { email, user: { ...res.json.user, role } };
}

export const inDays = (days, hours = 0) => new Date(Date.now() + days * 86_400_000 + hours * 3_600_000).toISOString();

export function eventBody(overrides = {}) {
  return { title: 'Test Gig', category: 'Music', description: 'A test event.', start_date: inDays(5), end_date: inDays(5, 3), location: 'Nairobi', price: 500, max_attendees: 5, ...overrides };
}

// Smallest valid-looking files for each photo type (only the first bytes matter to the check).
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
export const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(40)]);

export { path };
