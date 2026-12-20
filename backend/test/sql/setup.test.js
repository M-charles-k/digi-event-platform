// Runs sql/supabase-setup.sql against a real Postgres (PGlite, in-process) with Supabase-style roles,
// then checks the behaviour that matters: seat-safe booking, door codes, check-in, host-only data,
// tamper protection and storage rules.  Run with:  npm run test:sql
import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

let PGlite;
try {
  ({ PGlite } = await import('@electric-sql/pglite'));
} catch {
  /* dev dependency not installed: the whole file is skipped */
}

const SQL = await readFile(fileURLToPath(new URL('../../sql/supabase-setup.sql', import.meta.url)), 'utf8');

// What a Supabase project has before our script runs: roles, auth.uid(), storage, default grants.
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

// What the Lovable app's project looks like: tables from types.ts and permissive policies that let people write their own bookings.
const LOVABLE_SCHEMA = `
  create table public.profiles (id uuid primary key references auth.users (id) on delete cascade, first_name text, last_name text, phone_number text, bio text, profile_picture_url text, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
  create table public.events (id uuid primary key default gen_random_uuid(), organizer_id uuid not null, title text not null, description text, category text, start_date timestamptz not null, end_date timestamptz not null, location text, latitude double precision, longitude double precision, image_url text, max_attendees integer, price double precision not null default 0, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
  create table public.bookings (id uuid primary key default gen_random_uuid(), event_id uuid not null, user_id uuid not null, number_of_attendees integer not null default 1, total_price double precision not null default 0, booking_status text not null default 'confirmed', booking_date timestamptz not null default now(), created_at timestamptz not null default now(), updated_at timestamptz not null default now(), constraint bookings_event_id_fkey foreign key (event_id) references public.events (id));
  alter table public.bookings enable row level security;
  create policy "own bookings" on public.bookings for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
`;

const ids = {
  host: '11111111-1111-4111-8111-111111111111',
  alice: '22222222-2222-4222-8222-222222222222',
  bob: '33333333-3333-4333-8333-333333333333',
  carol: '44444444-4444-4444-8444-444444444444',
};

async function freshDb({ lovable }) {
  const db = new PGlite();
  await db.exec(PLATFORM);
  if (lovable) await db.exec(LOVABLE_SCHEMA);
  return db;
}

async function as(db, who, fn) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${who === 'anon' ? '' : ids[who]}', false); set role ${who === 'anon' ? 'anon' : 'authenticated'};`);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
  }
}

const rejects = (promise, pattern) => assert.rejects(promise, (e) => (pattern.test(`${e.message} ${e.code ?? ''}`) ? true : assert.fail(`wrong error: ${e.message}`)));

const suite = PGlite ? describe : (name, fn) => test(name, { skip: 'install dev dependencies (npm install) to run the SQL tests' }, () => {});

for (const lovable of [true, false]) {
  suite(lovable ? 'on an existing Lovable project' : 'on an empty project', () => {
    let db;
    let future;
    let ev; // { open, small, free, past }

    before(async () => {
      db = await freshDb({ lovable });
      if (!lovable) await db.exec(SQL); // an empty project needs the tables before there is anything to insert into
      for (const [name, id] of Object.entries(ids)) {
        await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [id, `${name}@example.com`, JSON.stringify({ first_name: name[0].toUpperCase() + name.slice(1), last_name: 'Test' })]);
        if (lovable) await db.query(`insert into public.profiles (id, first_name, last_name) values ($1, $2, 'Test')`, [id, name[0].toUpperCase() + name.slice(1)]);
      }
      if (!lovable) await db.query(`insert into public.user_roles (user_id, role) values ($1, 'organizer')`, [ids.host]); // existing projects are covered by the migration itself
      const day = 86_400_000;
      future = (d, h = 0) => new Date(Date.now() + d * day + h * 3_600_000).toISOString();
      const mk = async (title, price, cap, start, end) =>
        (await db.query(`insert into public.events (organizer_id, title, price, max_attendees, start_date, end_date) values ($1, $2, $3, $4, $5, $6) returning id`, [ids.host, title, price, cap, start, end])).rows[0].id;
      ev = {
        open: await mk('Open night', 1200, 300, future(5), future(5, 4)),
        small: await mk('Tiny gig', 500, 4, future(6), future(6, 3)),
        free: await mk('Free market', 0, null, future(7), future(7, 5)),
        past: await mk('Old party', 100, 50, future(-3), future(-2)),
      };
      if (lovable) {
        // A booking that exists before the setup script runs.
        await db.query(`insert into public.bookings (event_id, user_id, number_of_attendees, total_price) values ($1, $2, 2, 2400)`, [ev.open, ids.carol]);
      }
    });

    test('the script runs, and runs again without errors', async () => {
      await db.exec(SQL);
      await db.exec(SQL);
    });

    if (lovable) {
      test('a booking made before the script gets a door code', async () => {
        const { rows } = await db.query(`select code, number_of_attendees, total_price from public.bookings where user_id = $1`, [ids.carol]);
        assert.match(rows[0].code, /^ENT-[A-HJKMNP-Z2-9]{6}$/);
        assert.equal(rows[0].number_of_attendees, 2);
      });
    }

    test('book_event books, prices and codes the booking', async () => {
      const b = await as(db, 'alice', async () => (await db.query(`select * from public.book_event($1, 3)`, [ev.open])).rows[0]);
      assert.equal(b.booking_status, 'confirmed');
      assert.equal(b.number_of_attendees, 3);
      assert.equal(Number(b.total_price), 3600);
      assert.match(b.code, /^ENT-[A-HJKMNP-Z2-9]{6}$/);
      assert.equal(b.checked_in_at, null);
    });

    test('booking twice is refused', async () => {
      await rejects(as(db, 'alice', () => db.query(`select * from public.book_event($1, 1)`, [ev.open])), /ALREADY_BOOKED/);
    });

    test('quantity must be 1 to 10; signed-out callers cannot book', async () => {
      await rejects(as(db, 'bob', () => db.query(`select * from public.book_event($1, 0)`, [ev.open])), /BAD_QUANTITY/);
      await rejects(as(db, 'bob', () => db.query(`select * from public.book_event($1, 11)`, [ev.open])), /BAD_QUANTITY/);
      await rejects(as(db, 'anon', () => db.query(`select * from public.book_event($1, 1)`, [ev.open])), /permission denied/);
    });

    test('an event that has ended or does not exist cannot be booked', async () => {
      await rejects(as(db, 'bob', () => db.query(`select * from public.book_event($1, 1)`, [ev.past])), /EVENT_ENDED/);
      await rejects(as(db, 'bob', () => db.query(`select * from public.book_event(gen_random_uuid(), 1)`)), /EVENT_NOT_FOUND/);
    });

    test('nobody can book past the limit, and the error says how many seats are left', async () => {
      await as(db, 'alice', () => db.query(`select * from public.book_event($1, 3)`, [ev.small]));
      await rejects(as(db, 'bob', () => db.query(`select * from public.book_event($1, 2)`, [ev.small])), /SOLD_OUT:1/);
      await as(db, 'bob', () => db.query(`select * from public.book_event($1, 1)`, [ev.small]));
      await rejects(as(db, 'carol', () => db.query(`select * from public.book_event($1, 1)`, [ev.small])), /SOLD_OUT:0/);
    });

    test('seat counts are public and add up', async () => {
      const rows = await as(db, 'anon', async () => (await db.query(`select * from public.event_seats_taken()`)).rows);
      const small = rows.find((r) => r.event_id === ev.small);
      assert.equal(small.seats_taken, 4);
    });

    test('cancelling frees the seats; booking again keeps the same code', async () => {
      const first = await as(db, 'bob', async () => (await db.query(`select * from public.bookings where user_id = $1 and event_id = $2`, [ids.bob, ev.small])).rows[0]);
      const cancelled = await as(db, 'bob', async () => (await db.query(`select * from public.cancel_booking($1)`, [first.id])).rows[0]);
      assert.equal(cancelled.booking_status, 'cancelled');
      const again = await as(db, 'bob', async () => (await db.query(`select * from public.book_event($1, 1)`, [ev.small])).rows[0]);
      assert.equal(again.id, first.id);
      assert.equal(again.code, first.code);
      assert.equal(again.booking_status, 'confirmed');
    });

    test('you cannot cancel somebody else’s booking', async () => {
      const alice = (await db.query(`select id from public.bookings where user_id = $1 and event_id = $2`, [ids.alice, ev.open])).rows[0];
      await rejects(as(db, 'bob', () => db.query(`select * from public.cancel_booking($1)`, [alice.id])), /BOOKING_NOT_FOUND/);
    });

    test('people only see their own bookings', async () => {
      const mine = await as(db, 'alice', async () => (await db.query(`select user_id from public.bookings`)).rows);
      assert.ok(mine.length > 0 && mine.every((r) => r.user_id === ids.alice));
      const anon = await as(db, 'anon', async () => db.query(`select * from public.bookings`).catch((e) => e));
      assert.ok(anon instanceof Error || anon.rows.length === 0);
    });

    test('tampering: people cannot set their own price, seats or check-in through the API', async () => {
      if (!lovable) {
        // On a fresh project there are no direct-write policies at all: writes only go through the functions.
        await rejects(as(db, 'carol', () => db.query(`insert into public.bookings (event_id, user_id, number_of_attendees, total_price) values ($1, $2, 5, 0)`, [ev.free, ids.carol])), /row-level security/);
        const mine = await as(db, 'alice', async () => (await db.query(`select id from public.bookings limit 1`)).rows[0]);
        const res = await as(db, 'alice', () => db.query(`update public.bookings set total_price = 0 where id = $1`, [mine.id]));
        assert.equal(res.affectedRows, 0);
        const paid = await as(db, 'bob', async () => (await db.query(`select * from public.book_event($1, 2)`, [ev.open])).rows[0]);
        await as(db, 'bob', () => db.query(`select * from public.cancel_booking($1)`, [paid.id]));
        return;
      }

      // Existing project: the old policies let people write their own rows, so the guard has to hold.
      // Direct insert: price and status are overwritten, a code is issued, and the limit still applies.
      const row = await as(db, 'carol', async () =>
        (await db.query(`insert into public.bookings (event_id, user_id, number_of_attendees, total_price, booking_status, code, checked_in_at) values ($1, $2, 5, 0, 'confirmed', 'ENT-AAAAAA', now()) returning *`, [ev.free, ids.carol])).rows[0]);
      assert.equal(Number(row.total_price), 0); // free event: 0 x 5
      assert.notEqual(row.code, 'ENT-AAAAAA');
      assert.equal(row.checked_in_at, null);
      await rejects(as(db, 'bob', () => db.query(`insert into public.bookings (event_id, user_id, number_of_attendees, total_price) values ($1, $2, 99, 0)`, [ev.open, ids.bob])), /BAD_QUANTITY/);
      const paid = await as(db, 'bob', async () => (await db.query(`insert into public.bookings (event_id, user_id, number_of_attendees, total_price) values ($1, $2, 2, 1) returning *`, [ev.open, ids.bob])).rows[0]);
      assert.equal(Number(paid.total_price), 2400);

      // Direct updates: only "cancel" is allowed.
      for (const change of [`total_price = 0`, `number_of_attendees = 9`, `checked_in_at = now()`, `code = 'ENT-ZZZZZZ'`]) {
        await rejects(as(db, 'bob', () => db.query(`update public.bookings set ${change} where id = $1`, [paid.id])), /BOOKING_UPDATE_NOT_ALLOWED|42501/);
      }
      await as(db, 'bob', () => db.query(`update public.bookings set booking_status = 'cancelled' where id = $1`, [paid.id]));
      const after = (await db.query(`select booking_status from public.bookings where id = $1`, [paid.id])).rows[0];
      assert.equal(after.booking_status, 'cancelled');
      // ...and a cancelled booking cannot be quietly switched back on (that goes through book_event, which checks seats).
      await rejects(as(db, 'bob', () => db.query(`update public.bookings set booking_status = 'confirmed' where id = $1`, [paid.id])), /BOOKING_UPDATE_NOT_ALLOWED|42501/);
    });

    test('only the host can read attendees', async () => {
      const list = await as(db, 'host', async () => (await db.query(`select * from public.organizer_attendees($1)`, [ev.open])).rows);
      const names = list.map((r) => r.email).sort();
      assert.ok(names.includes('alice@example.com'));
      assert.ok(list.every((r) => r.booking_status === 'confirmed' && /^ENT-/.test(r.code)));
      assert.equal(list.find((r) => r.email === 'alice@example.com').first_name, 'Alice');
      await rejects(as(db, 'alice', () => db.query(`select * from public.organizer_attendees($1)`, [ev.open])), /NOT_HOST|42501/);
      await rejects(as(db, 'anon', () => db.query(`select * from public.organizer_attendees($1)`, [ev.open])), /permission denied/);
      await rejects(as(db, 'host', () => db.query(`select * from public.organizer_attendees(gen_random_uuid())`)), /EVENT_NOT_FOUND/);
    });

    test('door check-in: first scan lets them in, second says already in, wrong codes are refused', async () => {
      const code = (await db.query(`select code from public.bookings where user_id = $1 and event_id = $2`, [ids.alice, ev.open])).rows[0].code;
      const first = await as(db, 'host', async () => (await db.query(`select * from public.organizer_check_in($1, $2)`, [ev.open, `  ${code.toLowerCase()} `])).rows[0]);
      assert.equal(first.was_already_in, false);
      assert.equal(first.first_name, 'Alice');
      assert.equal(first.number_of_attendees, 3);
      assert.ok(first.checked_in_at);
      const second = await as(db, 'host', async () => (await db.query(`select * from public.organizer_check_in($1, $2)`, [ev.open, code])).rows[0]);
      assert.equal(second.was_already_in, true);
      assert.deepEqual(second.checked_in_at, first.checked_in_at);
      await rejects(as(db, 'host', () => db.query(`select * from public.organizer_check_in($1, 'ENT-NOPE22')`, [ev.open])), /BOOKING_NOT_FOUND/);
      // a code from another event does not work here
      const other = (await db.query(`select code from public.bookings where user_id = $1 and event_id = $2`, [ids.alice, ev.small])).rows[0].code;
      await rejects(as(db, 'host', () => db.query(`select * from public.organizer_check_in($1, $2)`, [ev.open, other])), /BOOKING_NOT_FOUND/);
      // not the host
      await rejects(as(db, 'bob', () => db.query(`select * from public.organizer_check_in($1, $2)`, [ev.open, code])), /NOT_DOOR_STAFF|42501/);
    });

    test('a cancelled booking cannot be checked in; a checked-in booking cannot be cancelled', async () => {
      const bob = (await db.query(`select id, code from public.bookings where user_id = $1 and event_id = $2`, [ids.bob, ev.open])).rows[0];
      await rejects(as(db, 'host', () => db.query(`select * from public.organizer_check_in($1, $2)`, [ev.open, bob.code])), /BOOKING_CANCELLED/);
      const alice = (await db.query(`select id from public.bookings where user_id = $1 and event_id = $2`, [ids.alice, ev.open])).rows[0];
      await rejects(as(db, 'alice', () => db.query(`select * from public.cancel_booking($1)`, [alice.id])), /ALREADY_CHECKED_IN/);
    });

    test('undoing a check-in works for the host only', async () => {
      const alice = (await db.query(`select id from public.bookings where user_id = $1 and event_id = $2`, [ids.alice, ev.open])).rows[0];
      await rejects(as(db, 'bob', () => db.query(`select public.organizer_undo_check_in($1, $2)`, [ev.open, alice.id])), /NOT_DOOR_STAFF|42501/);
      await as(db, 'host', () => db.query(`select public.organizer_undo_check_in($1, $2)`, [ev.open, alice.id]));
      const row = (await db.query(`select checked_in_at from public.bookings where id = $1`, [alice.id])).rows[0];
      assert.equal(row.checked_in_at, null);
      const code = (await db.query(`select code from public.bookings where id = $1`, [alice.id])).rows[0].code;
      await as(db, 'host', () => db.query(`select * from public.organizer_check_in($1, $2)`, [ev.open, code]));
    });

    test('sales numbers: tickets, income, checked-in people, per day', async () => {
      const stats = await as(db, 'host', async () => (await db.query(`select * from public.organizer_event_stats()`)).rows);
      const open = stats.find((s) => s.event_id === ev.open);
      // alice 3 (checked in) + carol (lovable only) 2 ; bob's booking was cancelled.
      const expectedTickets = lovable ? 5 : 3;
      assert.equal(open.tickets_sold, expectedTickets);
      assert.equal(Number(open.revenue), expectedTickets * 1200);
      assert.equal(open.checked_in, 3);
      assert.equal(stats.length, 4);
      const nobody = await as(db, 'alice', async () => (await db.query(`select * from public.organizer_event_stats()`)).rows);
      assert.equal(nobody.length, 0);
      const days = await as(db, 'host', async () => (await db.query(`select * from public.organizer_sales_by_day(14)`)).rows);
      assert.ok(days.length >= 1);
      assert.equal(days.reduce((n, d) => n + d.tickets, 0), stats.reduce((n, s) => n + s.tickets_sold, 0));
    });

    test('events: anyone can read; only the host can change or delete', async () => {
      const seen = await as(db, 'anon', async () => (await db.query(`select id from public.events`)).rows.length);
      assert.equal(seen, 4);
      const hijack = await as(db, 'bob', async () => db.query(`update public.events set title = 'hacked' where id = $1`, [ev.open]));
      assert.equal(hijack.affectedRows, 0);
      await rejects(as(db, 'bob', () => db.query(`insert into public.events (organizer_id, title, start_date, end_date) values ($1, 'x', now(), now() + interval '1 hour')`, [ids.host])), /row-level security/);
      // An attendee cannot create events, even for themselves, until they are approved as an organizer.
      await rejects(as(db, 'bob', () => db.query(`insert into public.events (organizer_id, title, start_date, end_date) values ($1, 'Bob''s gig', now() + interval '1 day', now() + interval '2 days')`, [ids.bob])), /row-level security/);
      await db.query(`insert into public.user_roles (user_id, role) values ($1, 'organizer')`, [ids.bob]);
      const own = await as(db, 'bob', async () => db.query(`insert into public.events (organizer_id, title, start_date, end_date) values ($1, 'Bob''s gig', now() + interval '1 day', now() + interval '2 days') returning id`, [ids.bob]));
      assert.equal(own.rows.length, 1);
      await as(db, 'bob', () => db.query(`delete from public.events where id = $1`, [own.rows[0].id]));
      await db.query(`delete from public.user_roles where user_id = $1`, [ids.bob]);
    });

    test('deleting an event removes its bookings', async () => {
      await as(db, 'host', () => db.query(`delete from public.events where id = $1`, [ev.small]));
      const left = (await db.query(`select count(*)::int as n from public.bookings where event_id = $1`, [ev.small])).rows[0].n;
      assert.equal(left, 0);
    });

    test('event photos: public bucket, and people can only write inside their own folder', async () => {
      const bucket = (await db.query(`select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'event-images'`)).rows[0];
      assert.equal(bucket.public, true);
      assert.equal(Number(bucket.file_size_limit), 5242880);
      assert.deepEqual(bucket.allowed_mime_types, ['image/jpeg', 'image/png', 'image/webp']);
      await as(db, 'alice', () => db.query(`insert into storage.objects (bucket_id, name) values ('event-images', $1)`, [`${ids.alice}/poster.png`]));
      await rejects(as(db, 'alice', () => db.query(`insert into storage.objects (bucket_id, name) values ('event-images', $1)`, [`${ids.bob}/poster.png`])), /row-level security/);
      await rejects(as(db, 'alice', () => db.query(`insert into storage.objects (bucket_id, name) values ('other', $1)`, [`${ids.alice}/poster.png`])), /row-level security/);
    });
  });
}

if (PGlite) {
  test('new accounts get a profile on an empty project', async () => {
    const db = await freshDb({ lovable: false });
    await db.exec(SQL);
    const id = '55555555-5555-4555-8555-555555555555';
    await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'dana@example.com', $2)`, [id, JSON.stringify({ first_name: 'Dana', last_name: 'Mwangi', phone_number: '0700 000 000' })]);
    const p = (await db.query(`select first_name, last_name, phone_number from public.profiles where id = $1`, [id])).rows[0];
    assert.deepEqual(p, { first_name: 'Dana', last_name: 'Mwangi', phone_number: '0700 000 000' });
  });
}
