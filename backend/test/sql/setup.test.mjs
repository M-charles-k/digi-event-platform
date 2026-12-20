// Runs sql/supabase-setup.sql against a real Postgres (PGlite, in-process) with a small stand-in for the
// Supabase pieces the script relies on (auth.users, auth.uid(), the three API roles, storage tables).
// It checks the rules a database must enforce on its own: seat limits, who can see what, door check-in.
//
//   npm run test:sql
import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const SETUP_SQL = await readFile(new URL('../../sql/supabase-setup.sql', import.meta.url), 'utf8');

const ALICE = '00000000-0000-4000-8000-00000000000a'; // organizer
const BOB = '00000000-0000-4000-8000-00000000000b'; // attendee
const CAROL = '00000000-0000-4000-8000-00000000000c'; // attendee

const SUPABASE_STANDIN = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email varchar(255), raw_user_meta_data jsonb default '{}'::jsonb);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  create function storage.foldername(name text) returns text[] language sql immutable as
    $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated;
  grant select, insert, update, delete on storage.objects to authenticated;
  grant usage on schema public to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
  insert into auth.users (id, email, raw_user_meta_data) values
    ('${ALICE}', 'alice@example.com', '{"first_name":"Alice","last_name":"Host"}'),
    ('${BOB}',   'bob@example.com',   '{"first_name":"Bob","last_name":"Guest"}'),
    ('${CAROL}', 'carol@example.com', '{"first_name":"Carol"}');
`;

// What a Lovable-generated project looks like: tables exist, people may write their own bookings directly.
const EXISTING_PROJECT = `
  create table public.profiles (id uuid primary key references auth.users(id), first_name text, last_name text, phone_number text,
    bio text, profile_picture_url text, created_at timestamptz default now(), updated_at timestamptz default now());
  create table public.events (id uuid primary key default gen_random_uuid(), organizer_id uuid not null, title text not null, description text,
    category text, start_date timestamptz not null, end_date timestamptz not null, location text, latitude float8, longitude float8,
    image_url text, max_attendees integer, price numeric not null default 0, created_at timestamptz default now(), updated_at timestamptz default now());
  create table public.bookings (id uuid primary key default gen_random_uuid(), event_id uuid not null,
    user_id uuid not null, number_of_attendees integer not null default 1, total_price numeric not null default 0,
    booking_status text not null default 'confirmed', booking_date timestamptz not null default now(),
    created_at timestamptz default now(), updated_at timestamptz default now(),
    constraint bookings_event_id_fkey foreign key (event_id) references public.events(id));
  alter table public.bookings enable row level security;
  create policy "own bookings" on public.bookings for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
  grant select, insert, update, delete on public.bookings to authenticated;
  alter table public.events enable row level security;
  grant select, insert, update, delete on public.events to authenticated;
  grant select on public.events to anon;
  insert into public.profiles (id, first_name, last_name) values ('${BOB}', 'Bob', 'Guest');
`;

async function freshDb(existing) {
  const db = new PGlite();
  await db.exec(SUPABASE_STANDIN);
  if (existing) await db.exec(EXISTING_PROJECT);
  await db.exec(SETUP_SQL);
  return db;
}

/** Run a query as an API caller. role is anon or authenticated; uid becomes auth.uid(). Returns { rows } or { error }. */
async function as(db, who, sql, params = []) {
  const role = who ? 'authenticated' : 'anon';
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub', '${who ?? ''}', false);`);
  try {
    const res = await db.query(sql, params);
    return { rows: res.rows };
  } catch (error) {
    return { error: { message: String(error.message), code: error.code } };
  } finally {
    await db.exec('reset role;');
  }
}
const ok = (res) => {
  assert.equal(res.error, undefined, `unexpected error: ${res.error?.message}`);
  return res.rows;
};
const fails = (res, text) => {
  assert.ok(res.error, `expected an error containing "${text}" but the call succeeded`);
  assert.match(res.error.message, new RegExp(text), `wrong error: ${res.error.message}`);
};

const future = (days, hours = 0) => new Date(Date.now() + days * 86400000 + hours * 3600000).toISOString();

for (const [label, existing] of [['empty project', false], ['existing Lovable project', true]]) {
  describe(`supabase-setup.sql on an ${label}`, () => {
    let db;
    let eventId; // 10 seats, KSh 1,000
    let freeId; // no limit, free
    const codes = {};

    before(async () => {
      db = await freshDb(existing);
      await db.query("insert into public.user_roles (user_id, role) values ($1, 'organizer') on conflict do nothing", [ALICE]); // only approved organizers host
      const ev = ok(await as(db, ALICE,
        `insert into public.events (organizer_id, title, category, start_date, end_date, location, price, max_attendees)
         values ($1, 'Rooftop Jazz', 'Music', $2, $3, 'Westlands', 1000, 10) returning id`, [ALICE, future(5), future(5, 4)]));
      eventId = ev[0].id;
      freeId = ok(await as(db, ALICE,
        `insert into public.events (organizer_id, title, category, start_date, end_date, price) values ($1, 'Clean-up', 'Community', $2, $3, 0) returning id`,
        [ALICE, future(6), future(6, 3)]))[0].id;
    });

    test('running the script a second time changes nothing and does not fail', async () => {
      await db.exec(SETUP_SQL);
      await db.exec(SETUP_SQL);
    });

    test('only the host can create an event for themselves', async () => {
      fails(await as(db, BOB, `insert into public.events (organizer_id, title, start_date, end_date) values ($1, 'Fake', $2, $3)`, [ALICE, future(2), future(2, 2)]), 'row-level security');
      // An attendee cannot create events, even for themselves, until they are approved as an organizer.
      fails(await as(db, BOB, `insert into public.events (organizer_id, title, start_date, end_date) values ($1, 'Bob party', $2, $3)`, [BOB, future(2), future(2, 2)]), 'row-level security');
      await db.query("insert into public.user_roles (user_id, role) values ($1, 'organizer')", [BOB]);
      ok(await as(db, BOB, `insert into public.events (organizer_id, title, start_date, end_date) values ($1, 'Bob party', $2, $3) returning id`, [BOB, future(2), future(2, 2)]));
      await db.query('delete from public.user_roles where user_id = $1', [BOB]);
    });

    test('anyone can read events and seat counts, nobody signed out can book', async () => {
      assert.ok(ok(await as(db, null, 'select id from public.events')).length >= 2);
      ok(await as(db, null, 'select * from public.event_seats_taken()'));
      fails(await as(db, null, 'select * from public.book_event($1, 1)', [eventId]), 'permission denied');
    });

    test('booking: total is price x tickets, a door code is issued, and nobody can book past the limit', async () => {
      const bob = ok(await as(db, BOB, 'select * from public.book_event($1, 4)', [eventId]))[0];
      assert.equal(Number(bob.total_price), 4000);
      assert.equal(bob.number_of_attendees, 4);
      assert.equal(bob.booking_status, 'confirmed');
      assert.match(bob.code, /^ENT-[A-HJ-KM-NP-Z2-9]{6}$/);
      codes.bob = bob.code;
      codes.bobId = bob.id;

      fails(await as(db, BOB, 'select * from public.book_event($1, 1)', [eventId]), 'ALREADY_BOOKED');
      fails(await as(db, CAROL, 'select * from public.book_event($1, 7)', [eventId]), 'SOLD_OUT:6');
      fails(await as(db, CAROL, 'select * from public.book_event($1, 0)', [eventId]), 'BAD_QUANTITY');
      fails(await as(db, CAROL, 'select * from public.book_event($1, 11)', [eventId]), 'BAD_QUANTITY');
      fails(await as(db, CAROL, 'select * from public.book_event($1, 1)', ['00000000-0000-4000-8000-0000000000ff']), 'EVENT_NOT_FOUND');
      const carol = ok(await as(db, CAROL, 'select * from public.book_event($1, 6)', [eventId]))[0];
      codes.carol = carol.code;
      assert.notEqual(carol.code, bob.code);
      fails(await as(db, ALICE, 'select * from public.book_event($1, 1)', [eventId]), 'SOLD_OUT:0');
      const seats = ok(await as(db, null, 'select * from public.event_seats_taken()')).find((r) => r.event_id === eventId);
      assert.equal(seats.seats_taken, 10);
    });

    test('people see only their own bookings', async () => {
      assert.deepEqual(ok(await as(db, BOB, 'select code from public.bookings')).map((r) => r.code), [codes.bob]);
      fails(await as(db, null, 'select 1 from public.bookings'), 'permission denied');
      assert.equal(ok(await as(db, CAROL, 'select 1 from public.bookings where user_id = $1', [BOB])).length, 0);
    });

    test('people cannot change the price, ticket count, code or check-in of their own booking', async () => {
      for (const set of ['total_price = 0', 'number_of_attendees = 9', "code = 'ENT-AAAAAA'", 'checked_in_at = now()', "booking_status = 'confirmed', booking_date = now()"]) {
        const res = await as(db, BOB, `update public.bookings set ${set} where id = $1 returning id`, [codes.bobId]);
        // Empty project: the API roles have no write access to bookings at all. Existing project: the guard raises.
        if (res.error) assert.match(res.error.message, /BOOKING_UPDATE_NOT_ALLOWED|permission denied|row-level security/);
        else assert.equal(res.rows.length, 0, `"${set}" was allowed`);
      }
      const still = ok(await as(db, BOB, 'select total_price, number_of_attendees, code from public.bookings where id = $1', [codes.bobId]))[0];
      assert.equal(Number(still.total_price), 4000);
      assert.equal(still.number_of_attendees, 4);
      assert.equal(still.code, codes.bob);
    });

    if (existing) {
      test('a direct insert from an older front end is accepted but its numbers are corrected', async () => {
        const res = ok(await as(db, BOB,
          `insert into public.bookings (event_id, user_id, number_of_attendees, total_price, booking_status, code)
           values ($1, $2, 2, 0, 'confirmed', 'ENT-HACKED') returning total_price, code`, [freeId, BOB]))[0];
        assert.equal(Number(res.total_price), 0); // the event is free, so 0 is the right price
        assert.notEqual(res.code, 'ENT-HACKED');
        const paid = await as(db, CAROL,
          `insert into public.bookings (event_id, user_id, number_of_attendees, total_price) values ($1, $2, 1, 0)`, [eventId, CAROL]);
        fails(paid, 'SOLD_OUT:0|duplicate key|BOOKING');
        fails(await as(db, BOB, `insert into public.bookings (event_id, user_id, number_of_attendees, total_price) values ($1, $2, 99, 0)`, [freeId, BOB]), 'BAD_QUANTITY');
      });

      test('old bookings that had no code get one', async () => {
        const db2 = new PGlite();
        await db2.exec(SUPABASE_STANDIN);
        await db2.exec(EXISTING_PROJECT);
        await db2.exec(`insert into public.events (id, organizer_id, title, start_date, end_date) values ('00000000-0000-4000-8000-0000000000e1', '${ALICE}', 'Old', now() + interval '1 day', now() + interval '2 days');
          insert into public.bookings (event_id, user_id) values ('00000000-0000-4000-8000-0000000000e1', '${BOB}'), ('00000000-0000-4000-8000-0000000000e1', '${CAROL}');`);
        await db2.exec(SETUP_SQL);
        const rows = (await db2.query('select code from public.bookings')).rows;
        assert.equal(rows.length, 2);
        assert.ok(rows.every((r) => /^ENT-/.test(r.code)));
        assert.notEqual(rows[0].code, rows[1].code);
      });
    }

    test('only the host sees the attendee list', async () => {
      const list = ok(await as(db, ALICE, 'select * from public.organizer_attendees($1)', [eventId]));
      assert.equal(list.length, 2);
      const bob = list.find((r) => r.email === 'bob@example.com');
      assert.equal(bob.first_name, 'Bob');
      assert.equal(bob.code, codes.bob);
      assert.equal(bob.checked_in_at, null);
      assert.equal(list.find((r) => r.email === 'carol@example.com').first_name, 'Carol'); // from sign-up details, no profile row needed
      fails(await as(db, BOB, 'select * from public.organizer_attendees($1)', [eventId]), 'NOT_HOST');
      fails(await as(db, null, 'select * from public.organizer_attendees($1)', [eventId]), 'permission denied');
      fails(await as(db, ALICE, 'select * from public.organizer_attendees($1)', ['00000000-0000-4000-8000-0000000000ff']), 'EVENT_NOT_FOUND');
    });

    test('door check-in: works once, says so the second time, and only for the host and the right event', async () => {
      const first = ok(await as(db, ALICE, 'select * from public.organizer_check_in($1, $2)', [eventId, codes.bob]))[0];
      assert.equal(first.was_already_in, false);
      assert.equal(first.first_name, 'Bob');
      assert.equal(first.number_of_attendees, 4);
      assert.ok(first.checked_in_at);

      const again = ok(await as(db, ALICE, 'select * from public.organizer_check_in($1, $2)', [eventId, ` ${codes.bob.toLowerCase()} `]))[0];
      assert.equal(again.was_already_in, true);
      assert.equal(new Date(again.checked_in_at).getTime(), new Date(first.checked_in_at).getTime());

      fails(await as(db, ALICE, 'select * from public.organizer_check_in($1, $2)', [eventId, 'ENT-ZZZZZZ']), 'BOOKING_NOT_FOUND');
      fails(await as(db, ALICE, 'select * from public.organizer_check_in($1, $2)', [freeId, codes.carol]), 'BOOKING_NOT_FOUND'); // right code, wrong event
      fails(await as(db, BOB, 'select * from public.organizer_check_in($1, $2)', [eventId, codes.carol]), 'NOT_DOOR_STAFF');
    });

    test('cannot cancel after checking in; can undo a check-in', async () => {
      fails(await as(db, BOB, 'select * from public.cancel_booking($1)', [codes.bobId]), 'ALREADY_CHECKED_IN');
      ok(await as(db, ALICE, 'select public.organizer_undo_check_in($1, $2)', [eventId, codes.bobId]));
      const list = ok(await as(db, ALICE, 'select * from public.organizer_attendees($1)', [eventId]));
      assert.equal(list.find((r) => r.code === codes.bob).checked_in_at, null);
      fails(await as(db, BOB, 'select public.organizer_undo_check_in($1, $2)', [eventId, codes.bobId]), 'NOT_DOOR_STAFF');
    });

    test('sales numbers: tickets, income, people inside, and a daily series', async () => {
      ok(await as(db, ALICE, 'select * from public.organizer_check_in($1, $2)', [eventId, codes.carol]));
      const stats = ok(await as(db, ALICE, 'select * from public.organizer_event_stats()')).find((r) => r.event_id === eventId);
      assert.equal(stats.tickets_sold, 10);
      assert.equal(stats.bookings_count, 2);
      assert.equal(Number(stats.revenue), 10000);
      assert.equal(stats.checked_in, 6);
      assert.equal(ok(await as(db, BOB, 'select * from public.organizer_event_stats()')).find((r) => r.event_id === eventId), undefined); // not Bob's event
      const days = ok(await as(db, ALICE, 'select * from public.organizer_sales_by_day(14)'));
      // The existing-project run also has Bob's 2 free tickets for the clean-up from the older-front-end test.
      assert.equal(days.reduce((n, d) => n + d.tickets, 0), existing ? 12 : 10);
      assert.equal(days.reduce((n, d) => n + Number(d.revenue), 0), 10000);
    });

    test('cancelling frees the seats, drops the booking from sales, and booking again keeps the same code', async () => {
      ok(await as(db, ALICE, 'select public.organizer_undo_check_in($1, $2)', [eventId, codes.bobId]));
      const cancelled = ok(await as(db, BOB, 'select * from public.cancel_booking($1)', [codes.bobId]))[0];
      assert.equal(cancelled.booking_status, 'cancelled');
      const seats = ok(await as(db, null, 'select * from public.event_seats_taken()')).find((r) => r.event_id === eventId);
      assert.equal(seats.seats_taken, 6);
      fails(await as(db, ALICE, 'select * from public.organizer_check_in($1, $2)', [eventId, codes.bob]), 'BOOKING_CANCELLED');
      assert.equal(ok(await as(db, ALICE, 'select * from public.organizer_attendees($1)', [eventId])).length, 1);
      fails(await as(db, CAROL, 'select * from public.cancel_booking($1)', [codes.bobId]), 'BOOKING_NOT_FOUND'); // not hers

      const again = ok(await as(db, BOB, 'select * from public.book_event($1, 2)', [eventId]))[0];
      assert.equal(again.booking_status, 'confirmed');
      assert.equal(again.code, codes.bob);
      assert.equal(again.checked_in_at, null);
      assert.equal(Number(again.total_price), 2000);
    });

    test('event photos: people may only write inside their own folder of the event-images bucket', async () => {
      const bucket = (await db.query("select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'event-images'")).rows[0];
      assert.equal(bucket.public, true);
      assert.equal(Number(bucket.file_size_limit), 5242880);
      ok(await as(db, ALICE, "insert into storage.objects (bucket_id, name) values ('event-images', $1)", [`${ALICE}/poster.webp`]));
      fails(await as(db, BOB, "insert into storage.objects (bucket_id, name) values ('event-images', $1)", [`${ALICE}/evil.webp`]), 'row-level security');
      fails(await as(db, BOB, "insert into storage.objects (bucket_id, name) values ('other-bucket', $1)", [`${BOB}/x.webp`]), 'row-level security');
    });

    test('deleting an event removes its bookings with it, and only the host can delete', async () => {
      const gone = await as(db, BOB, 'delete from public.events where id = $1 returning id', [eventId]);
      assert.equal(ok(gone).length, 0);
      assert.equal(ok(await as(db, ALICE, 'delete from public.events where id = $1 returning id', [eventId])).length, 1);
      assert.equal((await db.query('select count(*)::int as n from public.bookings where event_id = $1', [eventId])).rows[0].n, 0);
    });
  });
}
