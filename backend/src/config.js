import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// Load backend/.env if it exists (Node 20.12+), then the project's own .env one folder up (the file Lovable creates,
// which already holds VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY). Values already set are never replaced,
// so backend/.env wins. No file is fine: demo mode needs none.
for (const file of [path.join(here, '..', '.env'), path.join(here, '..', '..', '.env')]) {
  try {
    process.loadEnvFile(file);
  } catch {
    /* no such file */
  }
}

function flag(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return value === '1' || value.toLowerCase() === 'true';
}

export function loadConfig(overrides = {}) {
  const env = process.env;
  const url = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = (env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || '').trim();
  const isProd = env.NODE_ENV === 'production';
  const trust = env.TRUST_PROXY;
  const storeKind = env.STORE || (url && key ? 'supabase' : 'memory');
  const demo = flag(env.DEMO_MODE, !isProd);

  // Payments: "paystack" (real M-Pesa and cards), "demo" (a pretend checkout page, for trying the flow) or "off"
  // (paid events are booked without taking money, as in earlier versions). With nothing set: a Paystack key turns
  // Paystack on, demo mode with no database uses the pretend checkout, anything else stays off.
  const paystackKey = (env.PAYSTACK_SECRET_KEY || '').trim();
  const asked = (env.PAYMENTS || '').trim().toLowerCase();
  const payments = {
    mode: asked || (paystackKey ? 'paystack' : storeKind === 'memory' && demo ? 'demo' : 'off'),
    paystackKey,
    dbSecret: (env.PAYMENTS_DB_SECRET || '').trim(),
    holdMinutes: 15, // mirrors the 15 minutes in the setup SQL
  };

  return {
    port: Number(env.PORT) || 3000,
    isProd,
    // "supabase" when both values are present, otherwise the in-memory demo store.
    store: storeKind,
    supabase: { url, key },
    publicUrl: (env.PUBLIC_URL || '').trim().replace(/\/+$/, ''),
    // Other sites event photos may come from (a comma-separated list such as "images.unsplash.com,*.example.com").
    imageHosts: (env.IMAGE_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter((h) => /^(\*\.)?[a-z0-9.-]+\.[a-z]{2,}$/.test(h)),
    // Shown on the Help page when it is set. Left empty, the page does not pretend there is an inbox.
    supportEmail: (env.SUPPORT_EMAIL || '').trim(),
    trustProxy: trust ? (Number.isNaN(Number(trust)) ? trust : Number(trust)) : false,
    cookieSecure: flag(env.COOKIE_SECURE, isProd),
    // Demo mode (no Supabase): sample events plus a demo host with a known password. Off in production unless DEMO_MODE=1.
    demo,
    payments,
    // "Continue with Google": null means "show it when the Supabase project has the Google provider turned on".
    googleSignin: env.GOOGLE_SIGNIN === undefined || env.GOOGLE_SIGNIN === '' ? null : flag(env.GOOGLE_SIGNIN, false),
    backendRoot: path.resolve(here, '..'),
    frontendDir: path.resolve(here, '..', '..', 'frontend'),
    limits: {
      api: { windowMs: 60_000, limit: 300 },
      auth: { windowMs: 15 * 60_000, limit: 30 },
    },
    ...overrides,
  };
}
