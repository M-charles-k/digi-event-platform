// Checks that the backend can talk to YOUR Supabase project. Run it once after filling in .env:
//
//   npm run smoke
//
// Optional: SMOKE_EMAIL and SMOKE_PASSWORD (an existing test account) also checks sign-in and bookings.
// It only reads. It never creates, changes or deletes anything.
import { loadConfig } from '../src/config.js';
import { createSupabaseStore } from '../src/store/supabase.js';

const config = loadConfig();
if (!config.supabase.url || !config.supabase.key) {
  console.error('Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in backend/.env first.');
  process.exit(1);
}
const store = createSupabaseStore({ ...config.supabase, paymentsSecret: config.payments.mode === 'off' ? '' : config.payments.dbSecret });
let failed = 0;
const check = async (name, fn) => {
  try {
    const note = await fn();
    console.log(`ok    ${name}${note ? `  (${note})` : ''}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}  ${error.message}`);
  }
};

await check('reach the database and find every function from supabase-setup.sql', async () => {
  const setup = await store.checkSetup();
  if (!setup.reachable) throw new Error(`could not reach your project: ${setup.error}`);
  if (!setup.ok) throw new Error(`missing ${setup.missing.join(', ')}. Run backend/sql/supabase-setup.sql in the Supabase SQL editor.`);
  return 'complete';
});

await check('payments', async () => {
  const setup = await store.checkSetup();
  if (config.payments.mode === 'off') return 'off (paid events are booked without taking money)';
  if (setup.paymentsEnforced === false) {
    throw new Error('payments are on, but the database does not enforce them yet. Run:  select public.ent_set_payment_secret(\'your PAYMENTS_DB_SECRET\');');
  }
  return `${config.payments.mode}, enforced by the database`;
});

let first;
await check('list upcoming events', async () => {
  const events = await store.events.list({});
  first = events[0];
  return `${events.length} found`;
});
await check('read one event', async () => {
  if (!first) return 'skipped, no upcoming events';
  const event = await store.events.get(first.id);
  if (!event) throw new Error('event came back empty');
  return event.title;
});
await check('seat counts (event_seats_taken)', async () => {
  if (!first) return 'skipped';
  if (first.max_attendees !== null && first.spots_left === null) throw new Error('not installed, so "spots left" is hidden. Run backend/sql/supabase-setup.sql');
  return 'working';
});

if (process.env.SMOKE_EMAIL && process.env.SMOKE_PASSWORD) {
  let ctx;
  await check('sign in', async () => {
    const { user, session } = await store.auth.signIn({ email: process.env.SMOKE_EMAIL, password: process.env.SMOKE_PASSWORD });
    ctx = { user, token: session.accessToken };
    return user.email;
  });
  await check('list my bookings', async () => `${(await store.bookings.listMine(ctx)).length} found`);
  await check('list events I host', async () => `${(await store.organizer.summary(ctx)).events.length} found`);
} else {
  console.log('skip  sign-in checks (set SMOKE_EMAIL and SMOKE_PASSWORD to include them)');
}

process.exit(failed ? 1 : 0);
