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
  const commissionRaw = String(env.PLATFORM_COMMISSION_BPS ?? '0').trim();
  const platformCommissionBps = /^\d{1,4}$/.test(commissionRaw) ? Number(commissionRaw) : -1;
  if (platformCommissionBps < 0 || platformCommissionBps > 5000) throw new Error('PLATFORM_COMMISSION_BPS must be a whole number from 0 to 5000 (basis points).');
  const finance = {
    commissionBps: platformCommissionBps,
    payoutsEnabled: flag(env.PAYOUTS_ENABLED, false),
    secret: (env.FINANCE_DB_SECRET || '').trim(),
  };

  // Notifications (v10). In-app notifications always work. Browser push needs a VAPID key pair; WhatsApp is OFF unless WHATSAPP=on
  // and its credentials are all set. The subject is how push services can reach the site's owner (an email address or the site address).
  const publicUrl = (env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const supportEmail = (env.SUPPORT_EMAIL || '').trim();
  const notify = {
    vapid: {
      publicKey: (env.VAPID_PUBLIC_KEY || '').trim(),
      privateKey: (env.VAPID_PRIVATE_KEY || '').trim(),
      subject: (env.VAPID_SUBJECT || '').trim() || (supportEmail ? `mailto:${supportEmail}` : /^https:\/\//.test(publicUrl) ? publicUrl : ''),
    },
    whatsapp: {
      mode: (env.WHATSAPP || 'off').trim().toLowerCase(),
      token: (env.WHATSAPP_TOKEN || '').trim(),
      phoneNumberId: (env.WHATSAPP_PHONE_NUMBER_ID || '').trim(),
      template: (env.WHATSAPP_TEMPLATE || '').trim(),
      templateLang: (env.WHATSAPP_TEMPLATE_LANG || 'en').trim(),
      apiVersion: (env.WHATSAPP_API_VERSION || 'v21.0').trim(),
    },
  };

  return {
    port: Number(env.PORT) || 3000,
    isProd,
    // "supabase" when both values are present, otherwise the in-memory demo store.
    store: storeKind,
    supabase: { url, key },
    publicUrl,
    // Other sites event photos may come from (a comma-separated list such as "images.unsplash.com,*.example.com").
    imageHosts: (env.IMAGE_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter((h) => /^(\*\.)?[a-z0-9.-]+\.[a-z]{2,}$/.test(h)),
    // Shown on the Help page when it is set. Left empty, the page does not pretend there is an inbox.
    supportEmail,
    trustProxy: trust ? (Number.isNaN(Number(trust)) ? trust : Number(trust)) : false,
    cookieSecure: flag(env.COOKIE_SECURE, isProd),
    // Demo mode (no Supabase): sample events plus a demo host with a known password. Off in production unless DEMO_MODE=1.
    demo,
    payments,
    finance,
    notify,
    // "Continue with Google": null means "show it when the Supabase project has the Google provider turned on".
    googleSignin: env.GOOGLE_SIGNIN === undefined || env.GOOGLE_SIGNIN === '' ? null : flag(env.GOOGLE_SIGNIN, false),
    // Passkeys remain off until both this flag and Supabase Auth's Dashboard setting are enabled.
    passkeys: { enabled: flag(env.PASSKEYS_ENABLED, false) },
    backendRoot: path.resolve(here, '..'),
    frontendDir: path.resolve(here, '..', '..', 'frontend'),
    limits: {
      api: { windowMs: 60_000, limit: 300 },
      auth: { windowMs: 15 * 60_000, limit: 30 },
    },
    ...overrides,
  };
}
