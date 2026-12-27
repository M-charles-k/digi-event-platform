import { loadConfig } from './config.js';
import { createStore } from './store/index.js';
import { createApp } from './app.js';
import { demoHost } from './store/seed.js';
import { paymentProblems } from './payments.js';
import { createNotifier, notifyProblems } from './notify/index.js';

const config = loadConfig();
const payProblems = paymentProblems(config);
if (payProblems.length) {
  console.error(`\nPayments are not set up correctly:\n  - ${payProblems.join('\n  - ')}\n`);
  process.exit(1);
}
const notifyIssues = notifyProblems(config);
if (notifyIssues.length) {
  console.error(`\nNotifications are not set up correctly:\n  - ${notifyIssues.join('\n  - ')}\n`);
  process.exit(1);
}
const store = createStore(config);
await store.ready;
const notifier = createNotifier({ config, store });
const app = createApp({ store, config, notifier });

const server = app.listen(config.port, () => {
  console.log(`digi is running at http://localhost:${config.port}`);
  console.log(`Notifications: in-app on; browser push ${notifier.pushEnabled ? 'on' : 'off (set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY to turn it on)'}; WhatsApp ${notifier.whatsappEnabled ? 'on' : 'off'}.`);
  if (store.kind === 'memory') {
    console.log('\nDemo mode: sample events, accounts and bookings live in memory and reset on restart.');
    console.log(`Try the organizer area: sign in as ${demoHost.email} with password ${demoHost.password}`);
    console.log('To use your database, set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in backend/.env.');
    if (config.payments.mode === 'demo') console.log('Paid events use a practice checkout (no real money moves). Set PAYSTACK_SECRET_KEY to take real payments.');
  } else {
    console.log(`Using Supabase at ${config.supabase.url}`);
    console.log(`Payments: ${{ paystack: 'Paystack (M-Pesa and cards)', demo: 'practice checkout (no real money)', off: 'off, so paid events are booked without taking money' }[config.payments.mode]}`);
  console.log(`Organizer commission: ${(config.finance.commissionBps / 100).toFixed(2)}%; payout requests ${config.finance.payoutsEnabled && config.finance.secret.length >= 32 ? 'configured (requires Supabase migration)' : 'disabled'}.`);
    store.checkSetup().then((s) => {
      if (!s.reachable) console.warn(`\nCould not reach your Supabase project: ${s.error}`);
      else if (!s.ok) console.warn(`\nYour database is missing: ${s.missing.join(', ')}.\nRun backend/sql/supabase-setup.sql in the Supabase SQL editor (see README).`);
      else console.log('Database setup looks complete.');
      if (s.reachable && config.payments.mode !== 'off' && s.paymentsEnforced === false) {
        console.warn('\nPayments are on, but the database does not enforce them yet, so a paid ticket could be booked without paying.\nRun this once in the Supabase SQL editor, using the same value as PAYMENTS_DB_SECRET:  select public.ent_set_payment_secret(\'your-secret\');');
      }
    }).catch((error) => console.warn('Could not check the database setup:', error.message));
  }
});

function shutdown(signal) {
  console.log(`${signal} received, shutting down.`);
  server.close(() => notifier.idle().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
