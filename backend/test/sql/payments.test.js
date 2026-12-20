// Payments, checked against a real Postgres (PGlite): seat holds, who may confirm a payment, refunds owed, and that
// the payment tables cannot be touched from the API.  Run with:  npm run test:sql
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

const SECRET = 'test-payment-secret-0123456789abcd';
const ids = {
  host: '11111111-1111-4111-8111-111111111111',
  alice: '22222222-2222-4222-8222-222222222222',
  bob: '33333333-3333-4333-8333-333333333333',
  carol: '44444444-4444-4444-8444-444444444444',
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

for (const lovable of [true, false]) {
  suite(lovable ? 'payments on an existing Lovable project' : 'payments on an empty project', () => {
    let db;
    const q = (who, sql, params) => as(db, who, async () => (await db.query(sql, params)).rows);
    const hours = (h) => new Date(Date.now() + h * 3_600_000).toISOString();
    let paid; // 1000 KSh, 5 seats
    let free;
    let big;

    const mk = async (title, price, cap) =>
      (await db.query(`insert into public.events (organizer_id, title, price, max_attendees, start_date, end_date) values ($1, $2, $3, $4, $5, $6) returning id`, [ids.host, title, price, cap, hours(48), hours(52)])).rows[0].id;
    const confirm = (ref, amount = null, secret = SECRET, who = 'anon', currency = 'KES') => q(who, `select * from public.confirm_booking_payment($1, $2, $3, $4)`, [ref, amount, currency, secret]);
    const hold = async (who, event, qty = 1) => (await q(who, `select * from public.hold_event($1, $2)`, [event, qty]))[0];
    const begin = async (who, booking) => (await q(who, `select * from public.begin_payment($1)`, [booking]))[0];

    before(async () => {
      db = new PGlite();
      await db.exec(PLATFORM);
      if (lovable) await db.exec(LOVABLE_SCHEMA);
      await db.exec(SQL);
      for (const [name, id] of Object.entries(ids)) {
        await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [id, `${name}@example.com`, JSON.stringify({ first_name: name[0].toUpperCase() + name.slice(1), last_name: 'Test' })]);
        await db.query(`insert into public.profiles (id, first_name, last_name) values ($1, $2, 'Test') on conflict do nothing`, [id, name[0].toUpperCase() + name.slice(1)]);
      }
      await db.query(`insert into public.user_roles (user_id, role) values ($1, 'organizer') on conflict do nothing`, [ids.host]); // only approved organizers host
      paid = await mk('Paid night', 1000, 5);
      free = await mk('Free market', 0, null);
      big = await mk('Big paid night', 500, 100);
    });

    test('until a payment secret is stored, paid events book exactly as before and nothing can be confirmed', async () => {
      assert.equal((await q('alice', `select public.ent_payments_enabled() as on`))[0].on, false);
      const b = (await q('alice', `select * from public.book_event($1, 1)`, [big]))[0];
      assert.equal(b.booking_status, 'confirmed');
      await q('alice', `select * from public.cancel_booking($1)`, [b.id]);
      await rejects(confirm('ENTnothing', 100), /PAYMENT_SECRET_INVALID/);
    });

    test('only you, in the SQL editor, can switch payments on; the secret is stored as a hash', async () => {
      await rejects(q('host', `select public.ent_set_payment_secret($1)`, [SECRET]), /permission denied/);
      await rejects(q('anon', `select public.ent_clear_payment_secret()`), /permission denied/);
      await rejects(db.query(`select public.ent_set_payment_secret('too short')`), /at least 24/);
      await db.query(`select public.ent_set_payment_secret($1)`, [SECRET]);
      const [{ secret_hash }] = (await db.query(`select secret_hash from public.ent_payment_secret`)).rows;
      assert.notEqual(secret_hash, SECRET);
      assert.match(secret_hash, /^[0-9a-f]{64}$/);
      assert.equal((await q('anon', `select public.ent_payments_enabled() as on`))[0].on, true);
    });

    test('the payment tables cannot be read or written from the API', async () => {
      for (const who of ['host', 'alice', 'anon']) {
        await rejects(q(who, `select * from public.ent_payments`), /permission denied/);
        await rejects(q(who, `select * from public.ent_payment_secret`), /permission denied/);
        await rejects(q(who, `insert into public.ent_payments (reference, booking_id, amount_subunits) values ('x', gen_random_uuid(), 1)`), /permission denied/);
      }
    });

    test('with payments on, a paid event cannot be booked without paying, but a free one can', async () => {
      await rejects(q('alice', `select * from public.book_event($1, 1)`, [paid]), /PAYMENT_REQUIRED/);
      assert.equal((await q('alice', `select * from public.book_event($1, 2)`, [free]))[0].booking_status, 'confirmed');
      await rejects(q('alice', `select * from public.hold_event($1, 1)`, [free]), /PAYMENT_NOT_NEEDED/);
    });

    if (lovable) {
      test('a direct insert into bookings cannot skip payment either', async () => {
        await rejects(q('carol', `insert into public.bookings (event_id, user_id, number_of_attendees) values ($1, $2, 1)`, [paid, ids.carol]), /PAYMENT_REQUIRED/);
        assert.equal((await q('carol', `insert into public.bookings (event_id, user_id, number_of_attendees) values ($1, $2, 1) returning booking_status`, [free, ids.carol]))[0].booking_status, 'confirmed');
      });
    }

    test('a hold reserves seats for 15 minutes, prices them and keeps a door code', async () => {
      const b = await hold('alice', paid, 2);
      assert.equal(b.booking_status, 'pending');
      assert.equal(Number(b.total_price), 2000);
      assert.match(b.code, /^ENT-[A-HJKMNP-Z2-9]{6}$/);
      const minutes = (new Date(b.hold_expires_at) - Date.now()) / 60_000;
      assert.ok(minutes > 14 && minutes <= 15, `hold is ${minutes} minutes`);
      assert.equal((await q('anon', `select public.seats_taken($1) as n`, [paid]))[0].n, 2);
      const seats = await q('anon', `select * from public.event_seats_taken()`);
      assert.equal(seats.find((r) => r.event_id === paid).seats_taken, 2);
    });

    test('holds count against the seats, can be changed by their owner, and run out', async () => {
      assert.equal(Number((await hold('alice', paid, 3)).total_price), 3000, 'holding again changes the hold');
      assert.equal((await q('anon', `select public.seats_taken($1) as n`, [paid]))[0].n, 3, 'not counted twice');
      await rejects(q('bob', `select * from public.hold_event($1, 3)`, [paid]), /SOLD_OUT:2/);
      assert.equal((await hold('bob', paid, 2)).number_of_attendees, 2);
      await rejects(q('carol', `select * from public.hold_event($1, 1)`, [paid]), /SOLD_OUT:0/);
      // Bob walks away: his hold expires and the seats come back.
      await db.query(`update public.bookings set hold_expires_at = now() - interval '1 minute' where user_id = $1 and event_id = $2`, [ids.bob, paid]);
      assert.equal((await q('anon', `select public.seats_taken($1) as n`, [paid]))[0].n, 3);
      assert.equal((await hold('carol', paid, 2)).booking_status, 'pending');
      await db.query(`update public.bookings set booking_status = 'cancelled', hold_expires_at = null where user_id = $1 and event_id = $2`, [ids.carol, paid]);
    });

    test('begin_payment is for my own unpaid hold, gives a fresh reference each time and the amount in cents', async () => {
      const mine = (await q('alice', `select id from public.bookings where user_id = $1 and event_id = $2`, [ids.alice, paid]))[0];
      const one = await begin('alice', mine.id);
      const two = await begin('alice', mine.id);
      assert.notEqual(one.reference, two.reference);
      assert.match(one.reference, /^ENT[0-9a-f]{32}$/);
      assert.equal(Number(one.amount_subunits), 300_000);
      assert.equal(one.currency, 'KES');
      assert.equal(one.event_title, 'Paid night');
      await rejects(q('bob', `select * from public.begin_payment($1)`, [mine.id]), /BOOKING_NOT_FOUND/);
      await rejects(q('anon', `select * from public.begin_payment($1)`, [mine.id]), /permission denied/);
      const bob = (await q('bob', `select id from public.bookings where user_id = $1 and event_id = $2`, [ids.bob, paid]))[0];
      await rejects(q('bob', `select * from public.begin_payment($1)`, [bob.id]), /HOLD_EXPIRED/);
    });

    test('a payment is only confirmed with the server’s secret, the exact amount and currency', async () => {
      const mine = (await q('alice', `select id from public.bookings where user_id = $1 and event_id = $2`, [ids.alice, paid]))[0];
      const { reference } = await begin('alice', mine.id);
      await rejects(confirm(reference, 300_000, 'a-guess-that-is-long-enough-123'), /PAYMENT_SECRET_INVALID/);
      await rejects(confirm(reference, 300_000, ''), /PAYMENT_SECRET_INVALID/);
      await rejects(confirm(reference, 300_000, null), /PAYMENT_SECRET_INVALID/);
      await rejects(confirm(reference, 100_000), /AMOUNT_MISMATCH/);
      await rejects(confirm(reference, 300_000, SECRET, 'anon', 'USD'), /AMOUNT_MISMATCH/);
      await rejects(confirm('ENTunknown', 300_000), /PAYMENT_NOT_FOUND/);
      assert.equal((await q('alice', `select booking_status from public.bookings where id = $1`, [mine.id]))[0].booking_status, 'pending', 'nothing changed');
    });

    test('a good confirmation books the seats, clears the hold, and is safe to repeat', async () => {
      const mine = (await q('alice', `select id from public.bookings where user_id = $1 and event_id = $2`, [ids.alice, paid]))[0];
      const { reference } = await begin('alice', mine.id);
      const done = (await confirm(reference, 300_000))[0];
      assert.deepEqual([done.out_booking_status, done.out_payment_status], ['confirmed', 'paid']);
      const row = (await q('alice', `select booking_status, hold_expires_at from public.bookings where id = $1`, [mine.id]))[0];
      assert.equal(row.booking_status, 'confirmed');
      assert.equal(row.hold_expires_at, null);
      const again = (await confirm(reference, 300_000))[0];
      assert.deepEqual([again.out_booking_status, again.out_payment_status], ['confirmed', 'paid']);
      await rejects(q('alice', `select * from public.begin_payment($1)`, [mine.id]), /ALREADY_PAID/);
      assert.equal((await q('alice', `select * from public.my_payment($1)`, [reference]))[0].status, 'paid');
      assert.equal((await q('bob', `select * from public.my_payment($1)`, [reference])).length, 0, 'only my own payments');
      await rejects(q('anon', `select * from public.my_payment($1)`, [reference]), /permission denied/);
    });

    test('a second payment for a booking that is already paid is owed back, not double-booked', async () => {
      const mine = (await q('alice', `select id from public.bookings where user_id = $1 and event_id = $2`, [ids.alice, paid]))[0];
      const extra = 'ENTduplicate0000000000000000000000';
      await db.query(`insert into public.ent_payments (reference, booking_id, amount_subunits) values ($1, $2, 300000)`, [extra, mine.id]);
      const r = (await confirm(extra, 300_000))[0];
      assert.deepEqual([r.out_booking_status, r.out_payment_status], ['confirmed', 'refund_due']);
      const owed = await q('host', `select * from public.organizer_refunds($1)`, [paid]);
      assert.equal(owed.length, 1);
      assert.equal(owed[0].ref, extra);
      assert.equal(Number(owed[0].amount), 3000);
      assert.equal(owed[0].email, 'alice@example.com');
      await rejects(q('alice', `select * from public.organizer_refunds($1)`, [paid]), /NOT_HOST|42501/);
      await q('host', `select public.organizer_mark_refunded($1, $2)`, [paid, extra]);
      assert.equal((await q('host', `select * from public.organizer_refunds($1)`, [paid])).length, 0);
      await rejects(q('host', `select public.organizer_mark_refunded($1, $2)`, [paid, extra]), /PAYMENT_NOT_FOUND/);
      await rejects(q('bob', `select public.organizer_mark_refunded($1, $2)`, [paid, extra]), /NOT_HOST|42501/);
    });

    test('paying after the hold ran out still works if the seats are free, and is owed back if they are not', async () => {
      const ev = await mk('Tiny paid gig', 200, 2);
      const a = await hold('bob', ev, 1);
      const { reference: lateOk } = await begin('bob', a.id);
      await db.query(`update public.bookings set hold_expires_at = now() - interval '5 minutes' where id = $1`, [a.id]);
      const ok = (await confirm(lateOk, 20_000))[0];
      assert.deepEqual([ok.out_booking_status, ok.out_payment_status], ['confirmed', 'paid'], 'seats were still free');

      const c = await hold('carol', ev, 1);
      const { reference: lateFull } = await begin('carol', c.id);
      await db.query(`update public.bookings set hold_expires_at = now() - interval '5 minutes' where id = $1`, [c.id]);
      await q('alice', `select * from public.hold_event($1, 1)`, [ev]); // someone else takes the last seat
      const gone = (await confirm(lateFull, 20_000))[0];
      assert.deepEqual([gone.out_booking_status, gone.out_payment_status], ['cancelled', 'refund_due']);
      assert.ok((await q('host', `select * from public.organizer_refunds($1)`, [ev])).some((r) => r.ref === lateFull));
    });

    test('cancelling a paid booking puts the money on the refunds list; cancelling an unpaid hold does not', async () => {
      const ev = await mk('Cancellable', 300, 50);
      const b = await hold('bob', ev, 2);
      const { reference } = await begin('bob', b.id);
      await confirm(reference, 60_000);
      await rejects(q('bob', `select * from public.cancel_booking($1)`, ['99999999-9999-4999-8999-999999999999']), /BOOKING_NOT_FOUND/);
      await q('bob', `select * from public.cancel_booking($1)`, [b.id]);
      const owed = await q('host', `select * from public.organizer_refunds($1)`, [ev]);
      assert.deepEqual(owed.map((r) => [r.ref, Number(r.amount)]), [[reference, 600]]);

      const h2 = await hold('carol', ev, 1);
      await q('carol', `select * from public.cancel_booking($1)`, [h2.id]);
      assert.equal((await q('host', `select * from public.organizer_refunds($1)`, [ev])).length, 1);
    });

    if (lovable) {
      test('cancelling straight through the API still records the refund', async () => {
        const ev = await mk('Cancel via API', 100, 50);
        const b = await hold('carol', ev, 1);
        const { reference } = await begin('carol', b.id);
        await confirm(reference, 10_000);
        await q('carol', `update public.bookings set booking_status = 'cancelled' where id = $1`, [b.id]);
        assert.deepEqual((await q('host', `select ref from public.organizer_refunds($1)`, [ev])).map((r) => r.ref), [reference]);
        await rejects(q('carol', `update public.bookings set hold_expires_at = now() + interval '1 day' where id = $1`, [b.id]), /BOOKING_UPDATE_NOT_ALLOWED|42501/);
      });
    }

    test('an event with money attached cannot be deleted; one with only free bookings can', async () => {
      await rejects(db.query(`delete from public.events where id = $1`, [paid]), /HAS_PAYMENTS/);
      const ev = await mk('Throwaway', 100, 10);
      await hold('bob', ev, 1);
      await db.query(`delete from public.events where id = $1`, [ev]);
      await db.query(`delete from public.events where id = $1`, [free]);
    });

    test('the script runs again without errors and keeps the payments', async () => {
      const before = (await db.query(`select count(*)::int as n from public.ent_payments`)).rows[0].n;
      await db.exec(SQL);
      assert.equal((await db.query(`select count(*)::int as n from public.ent_payments`)).rows[0].n, before);
      assert.equal((await q('anon', `select public.ent_payments_enabled() as on`))[0].on, true);
    });

    test('payments can be switched off again', async () => {
      await db.query(`select public.ent_clear_payment_secret()`);
      assert.equal((await q('anon', `select public.ent_payments_enabled() as on`))[0].on, false);
      await rejects(confirm('ENTnothing', 100), /PAYMENT_SECRET_INVALID/);
    });
  });
}
