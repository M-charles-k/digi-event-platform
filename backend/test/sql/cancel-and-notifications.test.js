// Cancelling events, change tracking, notifications, browser-push subscriptions and the delivery queue (v10), checked against a
// real Postgres (PGlite): only the host cancels, guests are cancelled and told, paid guests land on the refund list, nobody can read
// or collect someone else's messages.  Run with:  npm run test:sql
import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

let PGlite;
try {
  ({ PGlite } = await import('@electric-sql/pglite'));
} catch {
  /* dev dependency not installed: the file is skipped */
}

const SQL = await readFile(fileURLToPath(new URL('../../sql/supabase-setup.sql', import.meta.url)), 'utf8');

const PLATFORM = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email varchar(255), raw_user_meta_data jsonb not null default '{}');
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language plpgsql as $$
    declare p text[]; begin p := string_to_array(name, '/'); return p[1:array_length(p, 1) - 1]; end $$;
  grant usage on schema public, auth, storage to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  grant select, insert, update, delete on storage.objects to authenticated; grant select on storage.objects to anon;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`;

// The tables a Lovable project already has, with its permissive "own bookings" policy.
const LOVABLE_SCHEMA = `
  create table public.profiles (id uuid primary key references auth.users (id) on delete cascade, first_name text, last_name text, phone_number text, bio text, profile_picture_url text, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
  create table public.events (id uuid primary key default gen_random_uuid(), organizer_id uuid not null, title text not null, description text, category text, start_date timestamptz not null, end_date timestamptz not null, location text, latitude double precision, longitude double precision, image_url text, max_attendees integer, price double precision not null default 0, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
  create table public.bookings (id uuid primary key default gen_random_uuid(), event_id uuid not null, user_id uuid not null, number_of_attendees integer not null default 1, total_price double precision not null default 0, booking_status text not null default 'confirmed' check (booking_status in ('confirmed', 'cancelled')), booking_date timestamptz not null default now(), created_at timestamptz not null default now(), updated_at timestamptz not null default now(), constraint bookings_event_id_fkey foreign key (event_id) references public.events (id));
  alter table public.bookings enable row level security;
  create policy "own bookings" on public.bookings for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
`;

const ids = {
  host: '11111111-1111-4111-8111-111111111111',
  alice: '22222222-2222-4222-8222-222222222222',
  bob: '33333333-3333-4333-8333-333333333333',
  carol: '44444444-4444-4444-8444-444444444444',
  admin: '55555555-5555-4555-8555-555555555555',
};

async function as(db, who, fn) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${who === 'anon' ? '' : ids[who]}', false); set role ${who === 'anon' ? 'anon' : 'authenticated'};`);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
  }
}
const rejects = (promise, pattern) => assert.rejects(promise, (e) => (pattern.test(`${e.message} ${e.code ?? ''}`) ? true : assert.fail(`wrong error: ${e.message}`)));
const suite = PGlite ? describe : (name) => test(name, { skip: 'install dev dependencies (npm install) to run the SQL tests' }, () => {});




const SECRET = 'a-long-test-secret-for-payments-01';
const PUSH = (n) => ({ endpoint: `https://push.example.com/send/${n}`, p256dh: 'BP' + 'x'.repeat(40) + n, auth: 'auth-key-' + n });


for (const lovable of [true, false]) {
  suite(lovable ? 'cancelling and notifications on an existing Lovable project' : 'cancelling and notifications on an empty project', () => {
    let db;
    const q = (who, sql, params) => as(db, who, async () => (await db.query(sql, params)).rows);
    const hours = (h) => new Date(Date.now() + h * 3_600_000).toISOString();
    const mk = async (organizer, title, price, cap, start = 48, end = 52) =>
      (await db.query(`insert into public.events (organizer_id, title, price, max_attendees, start_date, end_date) values ($1, $2, $3, $4, $5, $6) returning id`, [organizer, title, price, cap, hours(start), hours(end)])).rows[0].id;
    const inbox = (who) => q(who, `select kind, title, body, url, read_at from public.notifications order by id`);
    const hold = async (who, event, qty = 1) => (await q(who, `select * from public.hold_event($1, $2)`, [event, qty]))[0];
    const pay = async (who, booking, amount) => {
      const { reference } = (await q(who, `select * from public.begin_payment($1)`, [booking]))[0];
      return (await q('anon', `select * from public.confirm_booking_payment($1, $2, 'KES', $3)`, [reference, amount, SECRET]))[0];
    };
    let free;
    let paid;
    let other;

    before(async () => {
      db = new PGlite();
      await db.exec(PLATFORM);
      if (lovable) await db.exec(LOVABLE_SCHEMA);
      for (const [name, id] of Object.entries(ids)) await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [id, `${name}@example.com`, JSON.stringify({ first_name: name })]);
      await db.exec(SQL);
      await db.query(`select public.ent_grant_admin('admin@example.com')`);
      await db.query(`insert into public.user_roles (user_id, role) values ($1, 'organizer'), ($2, 'organizer')`, [ids.host, ids.carol]);
      await db.query(`insert into public.organizer_profiles (user_id, display_name) values ($1, 'Amani Events')`, [ids.host]);
      await db.query(`select public.ent_set_payment_secret($1)`, [SECRET]);
      free = await mk(ids.host, 'Free market', 0, null);
      paid = await mk(ids.host, 'Paid night', 1000, 10);
      other = await mk(ids.carol, 'Carol workshop', 0, null);
    });

    test('running the setup again changes nothing and does not fail', async () => {
      await db.exec(SQL);
      assert.equal((await db.query(`select count(*)::int as n from public.events`)).rows[0].n, 3);
    });

    test('the new tables cannot be written from the API, and notifications are private', async () => {
      await rejects(q('alice', `insert into public.notifications (user_id, kind, title) values ($1, 'event_changed', 'x')`, [ids.alice]), /permission denied/);
      await rejects(q('alice', `select * from public.notification_deliveries`), /permission denied/);
      await rejects(q('alice', `select * from public.push_subscriptions`), /permission denied/);
      await rejects(q('alice', `select * from public.notification_preferences`), /permission denied/);
      await rejects(q('anon', `select * from public.notifications`), /permission denied/);
      await rejects(q('alice', `insert into public.event_changes (event_id, kind) values ($1, 'updated')`, [free]), /permission denied/);
      await rejects(q('alice', `select public.ent_notify($1, 'event_changed', 't', 'b', null, null, null)`, [ids.bob]), /permission denied/);
      assert.deepEqual(await q('anon', `select * from public.event_changes`), []);
    });

    test('nobody can set the cancellation columns by editing the event directly', async () => {
      await rejects(q('host', `update public.events set cancelled_at = now(), cancel_reason = 'x' where id = $1`, [free]), /CANCEL_VIA_FUNCTION|permission denied/);
      await rejects(q('host', `update public.events set cancel_reason = 'x' where id = $1`, [free]), /CANCEL_VIA_FUNCTION|permission denied/);
    });

    test('only the host of the event can cancel it, and a reason is required', async () => {
      await rejects(q('anon', `select * from public.organizer_cancel_event($1, 'x')`, [free]), /permission denied/);
      await rejects(q('alice', `select * from public.organizer_cancel_event($1, 'Because')`, [free]), /NOT_HOST/);
      await rejects(q('carol', `select * from public.organizer_cancel_event($1, 'Because')`, [free]), /NOT_HOST/);
      await rejects(q('admin', `select * from public.organizer_cancel_event($1, 'Because')`, [free]), /NOT_HOST/);
      await rejects(q('host', `select * from public.organizer_cancel_event($1, '   ')`, [free]), /REASON_REQUIRED/);
      await rejects(q('host', `select * from public.organizer_cancel_event($1, $2)`, [free, 'x'.repeat(501)]), /REASON_TOO_LONG/);
      await rejects(q('host', `select * from public.organizer_cancel_event(gen_random_uuid(), 'Because')`), /EVENT_NOT_FOUND/);
      assert.equal((await db.query(`select cancelled_at from public.events where id = $1`, [free])).rows[0].cancelled_at, null);
    });

    test('changing the date, time or place is logged for everyone and tells the people holding a ticket', async () => {
      await q('alice', `select * from public.book_event($1, 1)`, [free]);
      await q('bob', `select * from public.book_event($1, 1)`, [free]);
      await q('host', `update public.events set title = 'Free market (new name)' where id = $1`, [free]);
      assert.deepEqual(await q('anon', `select * from public.event_changes where event_id = $1`, [free]), [], 'a new title is not a change guests need to be told about');
      await q('host', `update public.events set location = 'Karura Forest', start_date = $2, end_date = $3 where id = $1`, [free, hours(72), hours(76)]);
      const log = await q('anon', `select kind, changes from public.event_changes where event_id = $1`, [free]);
      assert.equal(log.length, 1);
      assert.equal(log[0].kind, 'updated');
      assert.deepEqual(Object.keys(log[0].changes).sort(), ['end_date', 'location', 'start_date']);
      for (const who of ['alice', 'bob']) {
        const mine = await inbox(who);
        assert.equal(mine.length, 1);
        assert.equal(mine[0].kind, 'event_changed');
        assert.match(mine[0].title, /has changed/);
        assert.match(mine[0].body, /Place: Karura Forest/);
        assert.equal(mine[0].url, `/events/${free}`);
      }
      assert.deepEqual(await inbox('carol'), [], 'people without a ticket are not told');
      assert.deepEqual(await inbox('host'), [], 'the host is not told about their own change');
    });

    test('each person sees only their own notifications and can mark them read', async () => {
      const [{ id }] = await q('alice', `select id from public.notifications`);
      assert.equal((await q('bob', `select * from public.notifications where id = $1`, [id])).length, 0);
      assert.equal((await q('bob', `select public.notifications_mark_read(array[$1::bigint], false) as n`, [id]))[0].n, 0, 'not bob’s');
      assert.equal((await q('alice', `select public.notifications_mark_read(array[$1::bigint], false) as n`, [id]))[0].n, 1);
      assert.notEqual((await q('alice', `select read_at from public.notifications`))[0].read_at, null);
      assert.equal((await q('bob', `select public.notifications_mark_read(null, true) as n`))[0].n, 1);
      assert.equal((await q('bob', `select public.notifications_mark_read(null, true) as n`))[0].n, 0);
      await rejects(q('anon', `select public.notifications_mark_read(null, true)`), /permission denied/);
    });

    test('preferences start with the defaults and WhatsApp needs a number and an explicit yes', async () => {
      const d = (await q('alice', `select * from public.notification_prefs_get()`))[0];
      assert.deepEqual([d.out_tickets_push, d.out_news_in_app, d.out_news_push, d.out_tickets_whatsapp, d.out_push_devices], [true, true, false, false, 0]);
      await rejects(q('alice', `select public.notification_prefs_set('{"tickets_whatsapp": true}')`), /WHATSAPP_NUMBER_INVALID/);
      await rejects(q('alice', `select public.notification_prefs_set('{"tickets_whatsapp": true, "whatsapp_number": "0712345678"}')`), /WHATSAPP_NUMBER_INVALID/);
      await rejects(q('alice', `select public.notification_prefs_set('{"tickets_whatsapp": true, "whatsapp_number": "+254712345678"}')`), /WHATSAPP_CONSENT_REQUIRED/);
      assert.equal((await q('alice', `select * from public.notification_prefs_get()`))[0].out_tickets_whatsapp, false, 'nothing was saved');
      await q('alice', `select public.notification_prefs_set('{"news_push": true, "news_in_app": false}')`);
      const n = (await q('alice', `select * from public.notification_prefs_get()`))[0];
      assert.deepEqual([n.out_news_in_app, n.out_news_push, n.out_tickets_push], [false, true, true]);
      await q('alice', `select public.notification_prefs_set('{"news_in_app": true, "news_push": false}')`);
      await rejects(q('anon', `select * from public.notification_prefs_get()`), /permission denied/);
    });

    test('browser push: subscribing is private, limited to five browsers and only https addresses', async () => {
      await rejects(q('alice', `select public.push_subscribe('http://push.example.com/x', $1, $2)`, [PUSH(0).p256dh, PUSH(0).auth]), /violates check|check constraint/);
      await rejects(q('anon', `select public.push_subscribe($1, $2, $3)`, [PUSH(1).endpoint, PUSH(1).p256dh, PUSH(1).auth]), /permission denied/);
      for (let i = 1; i <= 7; i++) {
        await q('alice', `select public.push_subscribe($1, $2, $3, 'Test browser')`, [PUSH(i).endpoint, PUSH(i).p256dh, PUSH(i).auth]);
      }
      assert.equal((await q('alice', `select * from public.notification_prefs_get()`))[0].out_push_devices, 5);
      const left = (await db.query(`select endpoint from public.push_subscriptions where user_id = $1`, [ids.alice])).rows.map((r) => r.endpoint);
      assert.equal(left.includes(PUSH(1).endpoint), false, 'the oldest browsers are dropped');
      assert.equal(left.includes(PUSH(7).endpoint), true);
      await q('bob', `select public.push_unsubscribe($1)`, [PUSH(7).endpoint]); // not bob's: removes nothing
      assert.equal((await db.query(`select count(*)::int as n from public.push_subscriptions where endpoint = $1`, [PUSH(7).endpoint])).rows[0].n, 1);
      await q('alice', `select public.push_unsubscribe($1)`, [PUSH(7).endpoint]);
      assert.equal((await q('alice', `select * from public.notification_prefs_get()`))[0].out_push_devices, 4);
    });

    test('cancelling an event cancels every ticket, lists the refunds, tells every guest and keeps the event', async () => {
      // paid event: alice pays, bob walks away with an unpaid hold; free event: alice and bob hold tickets, bob is already checked in.
      const a = await hold('alice', paid, 2);
      const done = await pay('alice', a.id, 200_000);
      assert.equal(done.out_booking_status, 'confirmed');
      const b = await hold('bob', paid, 1);
      assert.equal(b.booking_status, 'pending');
      await db.query(`update public.bookings set checked_in_at = now() where user_id = $1 and event_id = $2`, [ids.bob, free]);
      await q('carol', `select * from public.book_event($1, 1)`, [free]);
      await q('alice', `select public.notification_prefs_set('{"tickets_whatsapp": true, "whatsapp_number": "+254712345678", "whatsapp_consent": true}')`);
      await db.query(`insert into public.featured_events (event_id) values ($1)`, [paid]);

      const r = (await q('host', `select * from public.organizer_cancel_event($1, 'The venue flooded.')`, [paid]))[0];
      assert.deepEqual([r.out_cancelled_bookings, r.out_refunds_due], [2, 1]);

      const ev = (await db.query(`select cancelled_at, cancel_reason, title from public.events where id = $1`, [paid])).rows[0];
      assert.notEqual(ev.cancelled_at, null);
      assert.equal(ev.cancel_reason, 'The venue flooded.');
      assert.equal((await db.query(`select count(*)::int as n from public.events where id = $1`, [paid])).rows[0].n, 1, 'the event stays');
      assert.equal((await db.query(`select count(*)::int as n from public.featured_events where event_id = $1`, [paid])).rows[0].n, 0, 'a cancelled event is no longer featured');
      assert.deepEqual((await db.query(`select booking_status from public.bookings where event_id = $1 order by booking_status`, [paid])).rows.map((x) => x.booking_status), ['cancelled', 'cancelled']);
      assert.deepEqual((await db.query(`select status from public.ent_payments p join public.bookings b on b.id = p.booking_id where b.event_id = $1`, [paid])).rows.map((x) => x.status), ['refund_due']);

      const log = await q('anon', `select kind, reason from public.event_changes where event_id = $1`, [paid]);
      assert.deepEqual(log, [{ kind: 'cancelled', reason: 'The venue flooded.' }]);

      const alice = (await inbox('alice')).filter((n) => n.kind === 'event_cancelled');
      assert.equal(alice.length, 1);
      assert.match(alice[0].body, /Reason: The venue flooded\./);
      assert.match(alice[0].body, /KSh 2,000/);
      assert.match(alice[0].body, /refunded by the host/);
      const bob = (await inbox('bob')).filter((n) => n.kind === 'event_cancelled');
      assert.equal(bob.length, 1);
      assert.doesNotMatch(bob[0].body, /refunded/, 'an unpaid hold has nothing to refund');

      await rejects(q('host', `select * from public.organizer_cancel_event($1, 'Again')`, [paid]), /ALREADY_CANCELLED/);
    });

    test('a cancelled event cannot be booked, held or edited by its host, but can still be read', async () => {
      await rejects(q('carol', `select * from public.book_event($1, 1)`, [paid]), /EVENT_CANCELLED/);
      await rejects(q('carol', `select * from public.hold_event($1, 1)`, [paid]), /EVENT_CANCELLED/);
      if (lovable) await rejects(q('carol', `insert into public.bookings (event_id, user_id, number_of_attendees) values ($1, $2, 1)`, [paid, ids.carol]), /EVENT_CANCELLED/);
      await rejects(q('host', `update public.events set title = 'Back from the dead' where id = $1`, [paid]), /EVENT_CANCELLED/);
      await rejects(q('host', `update public.events set cancelled_at = null, cancel_reason = null where id = $1`, [paid]), /CANCEL_VIA_FUNCTION/);
      const seen = await q('anon', `select cancelled_at, cancel_reason from public.events where id = $1`, [paid]);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].cancel_reason, 'The venue flooded.');
    });

    test('a payment that arrives after the cancellation is owed back, never turned into a seat', async () => {
      const gone = await mk(ids.host, 'Cancelled before paying', 500, 5);
      const b = await hold('carol', gone, 1);
      const { reference } = (await q('carol', `select * from public.begin_payment($1)`, [b.id]))[0];
      await q('host', `select * from public.organizer_cancel_event($1, 'Not happening.')`, [gone]);
      const late = (await q('anon', `select * from public.confirm_booking_payment($1, 50000, 'KES', $2)`, [reference, SECRET]))[0];
      assert.equal(late.out_booking_status, 'cancelled');
      assert.equal(late.out_payment_status, 'refund_due');
    });

    test('guests who already checked in are left alone', async () => {
      const r = (await q('host', `select * from public.organizer_cancel_event($1, 'Rain stopped play.')`, [free]))[0];
      assert.deepEqual([r.out_cancelled_bookings, r.out_refunds_due], [2, 0], 'alice and carol; bob was already at the door');
      const rows = (await db.query(`select user_id, booking_status from public.bookings where event_id = $1`, [free])).rows;
      assert.equal(rows.find((x) => x.user_id === ids.bob).booking_status, 'confirmed');
      assert.equal(rows.find((x) => x.user_id === ids.alice).booking_status, 'cancelled');
    });

    test('guests can see where a refund stands, and are told when it is sent', async () => {
      assert.deepEqual((await q('alice', `select out_state from public.my_refund_states()`)).map((x) => x.out_state), ['due']);
      assert.deepEqual(await q('bob', `select * from public.my_refund_states()`), []);
      await rejects(q('anon', `select * from public.my_refund_states()`), /permission denied/);
      const [{ ref: reference }] = await q('host', `select ref from public.organizer_refunds($1)`, [paid]);
      await rejects(q('carol', `select public.organizer_mark_refunded($1, $2)`, [paid, reference]), /NOT_HOST/);
      await q('host', `select public.organizer_mark_refunded($1, $2)`, [paid, reference]);
      assert.deepEqual((await q('alice', `select out_state from public.my_refund_states()`)).map((x) => x.out_state), ['refunded']);
      const sent = (await inbox('alice')).filter((n) => n.kind === 'refund_sent');
      assert.equal(sent.length, 1);
      assert.match(sent[0].body, /refund of KSh 2,000/);
      await rejects(q('host', `select public.organizer_mark_refunded($1, $2)`, [paid, reference]), /PAYMENT_NOT_FOUND/);
    });

    test('an event with a refund waiting still cannot be deleted', async () => {
      const guarded = await mk(ids.host, 'Delete guard', 300, 5);
      const b = await hold('bob', guarded, 1);
      await pay('bob', b.id, 30_000);
      await q('host', `select * from public.organizer_cancel_event($1, 'Closing down.')`, [guarded]);
      await rejects(q('host', `delete from public.events where id = $1`, [guarded]), /EVENT_HAS_PAYMENTS|violates|payments/i);
    });

    test('people who follow a host are told about a new event, if they want to be', async () => {
      await q('alice', `insert into public.host_follows (host_id) values ($1)`, [ids.host]);
      await q('bob', `insert into public.host_follows (host_id) values ($1)`, [ids.host]);
      await q('bob', `select public.notification_prefs_set('{"news_in_app": false}')`);
      const fresh = await mk(ids.host, 'Sunset yoga', 0, null);
      const a = (await inbox('alice')).filter((n) => n.kind === 'host_new_event');
      assert.equal(a.length, 1);
      assert.equal(a[0].title, 'Amani Events posted a new event');
      assert.equal(a[0].body, 'Sunset yoga');
      assert.equal(a[0].url, `/events/${fresh}`);
      assert.equal((await inbox('bob')).filter((n) => n.kind === 'host_new_event').length, 0, 'bob turned news off');
      assert.equal((await inbox('carol')).filter((n) => n.kind === 'host_new_event').length, 0, 'carol follows nobody');
    });

    test('an approved host request tells the applicant', async () => {
      const app = (await q('bob', `select * from public.apply_organizer('Bob Bash', 'We run small, friendly workshops and food walks around Nairobi.', 'Workshops', null, null, null)`))[0];
      await q('admin', `select * from public.admin_review_application($1, 'approved', null)`, [app.id]);
      const n = (await inbox('bob')).filter((x) => x.kind === 'request_decided');
      assert.equal(n.length, 1);
      assert.equal(n[0].title, 'You are now a host on digi');
      assert.equal(n[0].url, '/organize');
    });

    test('the site collects only the messages the caller’s own action created, once, and reports back', async () => {
      // alice has 4 browsers and WhatsApp on; a new cancellation creates push + WhatsApp deliveries for her, made by the host.
      await q('host', `select * from public.claim_my_deliveries(500)`); // clear what the earlier cancellations queued
      const ev = await mk(ids.host, 'Collect test', 0, null);
      await q('alice', `select * from public.book_event($1, 1)`, [ev]);
      await q('host', `select * from public.organizer_cancel_event($1, 'Nope.')`, [ev]);
      await rejects(q('anon', `select * from public.claim_my_deliveries()`), /permission denied/);
      assert.deepEqual(await q('alice', `select * from public.claim_my_deliveries()`), [], 'alice did not cause these messages');
      const got = await q('host', `select * from public.claim_my_deliveries(50)`);
      const push = got.filter((x) => x.out_channel === 'push');
      const wa = got.filter((x) => x.out_channel === 'whatsapp');
      assert.equal(push.length, 4);
      assert.equal(wa.length, 1);
      assert.equal(wa[0].out_phone, '+254712345678');
      assert.ok(push.every((x) => /^https:\/\/push\.example\.com\//.test(x.out_endpoint)));
      assert.match(push[0].out_title, /Collect test was cancelled/);
      assert.deepEqual(await q('host', `select * from public.claim_my_deliveries(50)`), [], 'handed out once');

      await rejects(q('alice', `select public.finish_my_delivery($1, 'sent')`, [push[0].out_id]), /DELIVERY_NOT_FOUND/);
      await rejects(q('host', `select public.finish_my_delivery($1, 'nonsense')`, [push[0].out_id]), /BAD_STATUS/);
      await q('host', `select public.finish_my_delivery($1, 'sent')`, [push[0].out_id]);
      await rejects(q('host', `select public.finish_my_delivery($1, 'sent')`, [push[0].out_id]), /DELIVERY_NOT_FOUND/);
      await q('host', `select public.finish_my_delivery($1, 'skipped', 'WhatsApp is not switched on')`, [wa[0].out_id]);
      await q('host', `select public.finish_my_delivery($1, 'failed', 'HTTP 500')`, [push[1].out_id]);
      await q('host', `select public.finish_my_delivery($1, 'failed', 'HTTP 410', true)`, [push[2].out_id]);
      assert.equal((await q('alice', `select * from public.notification_prefs_get()`))[0].out_push_devices, 3, 'a browser that no longer exists is forgotten');
      const states = (await db.query(`select status, count(*)::int as n from public.notification_deliveries where id = any ($1) group by status order by status`, [got.map((x) => Number(x.out_id))])).rows;
      // the delivery for the forgotten browser goes with it, so four of the five rows remain
      assert.deepEqual(states, [{ status: 'failed', n: 1 }, { status: 'sending', n: 1 }, { status: 'sent', n: 1 }, { status: 'skipped', n: 1 }]);
    });

    test('turning WhatsApp off forgets the number and the agreement, and later messages are not queued for it', async () => {
      await q('alice', `select public.notification_prefs_set('{"tickets_whatsapp": false}')`);
      const p = (await q('alice', `select * from public.notification_prefs_get()`))[0];
      assert.deepEqual([p.out_tickets_whatsapp, p.out_whatsapp_number, p.out_whatsapp_consent_at], [false, null, null]);
      await q('host', `select * from public.claim_my_deliveries(500)`);
      const ev = await mk(ids.host, 'No WhatsApp now', 0, null);
      await q('alice', `select * from public.book_event($1, 1)`, [ev]);
      await q('host', `select * from public.organizer_cancel_event($1, 'Nope.')`, [ev]);
      const got = await q('host', `select * from public.claim_my_deliveries(50)`);
      assert.equal(got.filter((x) => x.out_channel === 'whatsapp').length, 0);
    });

    test('a guest who switched ticket push off gets the in-app message but no browser push', async () => {
      await q('carol', `select public.push_subscribe($1, $2, $3)`, [PUSH(20).endpoint, PUSH(20).p256dh, PUSH(20).auth]);
      await q('carol', `select public.notification_prefs_set('{"tickets_push": false}')`);
      const ev = await mk(ids.host, 'Quiet one', 0, null);
      await q('carol', `select * from public.book_event($1, 1)`, [ev]);
      await q('host', `select * from public.organizer_cancel_event($1, 'Nope.')`, [ev]);
      assert.equal((await inbox('carol')).filter((n) => /Quiet one/.test(n.title)).length, 1);
      const got = await q('host', `select * from public.claim_my_deliveries(50)`);
      assert.equal(got.filter((x) => x.out_endpoint === PUSH(20).endpoint).length, 0);
    });

    test('a finished event cannot be cancelled', async () => {
      const old = await mk(ids.host, 'Long gone', 0, null, -30, -27);
      await rejects(q('host', `select * from public.organizer_cancel_event($1, 'Too late')`, [old]), /EVENT_ENDED/);
    });
  });
}
