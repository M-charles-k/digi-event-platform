// Following hosts, the Featured list, the host directory, Trending and the approved-host badge (v9), checked against a real
// Postgres (PGlite): people can only change their own follows, only admins can feature events, and the counts are right.  Run with:  npm run test:sql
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



for (const lovable of [true, false]) {
  suite(lovable ? 'follows, featured and trending on an existing Lovable project' : 'follows, featured and trending on an empty project', () => {
    let db;
    const q = (who, sql, params) => as(db, who, async () => (await db.query(sql, params)).rows);
    const eid = {};

    before(async () => {
      db = new PGlite();
      await db.exec(PLATFORM);
      if (lovable) await db.exec(LOVABLE_SCHEMA);
      for (const [name, id] of Object.entries(ids)) await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [id, `${name}@example.com`, JSON.stringify({ first_name: name })]);
      await db.exec(SQL);
      await db.query(`select public.ent_grant_admin('admin@example.com')`);
      // host and carol are hosts with a public page. host was hosting before roles existed (no badge); carol is approved by the admin.
      await db.query(`insert into public.user_roles (user_id, role) values ($1, 'organizer')`, [ids.host]);
      await as(db, 'admin', () => db.query(`select public.admin_set_role($1, 'organizer')`, [ids.carol]));
      await db.query(`insert into public.organizer_profiles (user_id, display_name) values ($1, 'Amani Events'), ($2, 'Carol Collective')`, [ids.host, ids.carol]);
      const add = async (key, organizer, title, start, end) => {
        eid[key] = (await db.query(`insert into public.events (organizer_id, title, price, start_date, end_date) values ($1, $2, 0, now() + $3::interval, now() + $4::interval) returning id`, [organizer, title, start, end])).rows[0].id;
      };
      await add('a', ids.host, 'Upcoming A', '2 days', '2 days 3 hours');
      await add('b', ids.host, 'Upcoming B', '5 days', '5 days 3 hours');
      await add('c', ids.carol, 'Upcoming C', '3 days', '3 days 3 hours');
      await add('old', ids.host, 'Finished', '-10 days', '-10 days 3 hours');
      // bob has only a finished event, so he is not in the directory even with a page.
      await db.query(`insert into public.organizer_profiles (user_id, display_name) values ($1, 'Bob Past Events')`, [ids.bob]);
      await db.query(`insert into public.events (organizer_id, title, price, start_date, end_date) values ($1, 'Bob old', 0, now() - interval '9 days', now() - interval '9 days' + interval '2 hours')`, [ids.bob]);
    });

    test('running the setup again changes nothing and does not fail', async () => {
      await db.exec(SQL);
      assert.equal((await db.query(`select count(*)::int as n from public.user_roles`)).rows[0].n >= 3, true);
    });

    test('the two new tables are closed to the public and to direct writes', async () => {
      await rejects(q('anon', `select * from public.host_follows`), /permission denied/);
      await rejects(q('anon', `insert into public.host_follows (user_id, host_id) values ($1, $2)`, [ids.alice, ids.host]), /permission denied/);
      assert.deepEqual(await q('anon', `select * from public.featured_events`), []);
      for (const who of ['anon', 'alice', 'host']) {
        await rejects(q(who, `insert into public.featured_events (event_id) values ($1)`, [eid.a]), /permission denied/);
        await rejects(q(who, `delete from public.featured_events`), /permission denied/);
      }
    });

    test('a signed-in person follows a host, and following again is harmless', async () => {
      await q('alice', `insert into public.host_follows (host_id) values ($1)`, [ids.host]);
      await q('alice', `insert into public.host_follows (host_id) values ($1) on conflict do nothing`, [ids.host]);
      assert.equal((await q('alice', `select host_id from public.host_follows`)).length, 1);
    });

    test('you cannot follow as someone else, follow yourself, or follow a person with no host page', async () => {
      await rejects(q('alice', `insert into public.host_follows (user_id, host_id) values ($1, $2)`, [ids.bob, ids.host]), /row-level security/);
      await rejects(q('host', `insert into public.host_follows (host_id) values ($1)`, [ids.host]), /host_follows_not_self|violates check/);
      await rejects(q('alice', `insert into public.host_follows (host_id) values ($1)`, [ids.bob === ids.alice ? ids.host : ids.admin]), /row-level security/);
    });

    test('each person sees and removes only their own follows', async () => {
      await q('bob', `insert into public.host_follows (host_id) values ($1)`, [ids.carol]);
      assert.deepEqual((await q('bob', `select host_id from public.host_follows`)).map((r) => r.host_id), [ids.carol]);
      assert.deepEqual((await q('alice', `select host_id from public.host_follows`)).map((r) => r.host_id), [ids.host]);
      await q('bob', `delete from public.host_follows where host_id = $1`, [ids.host]); // not bob's: removes nothing
      assert.equal((await q('alice', `select host_id from public.host_follows`)).length, 1);
      await q('bob', `delete from public.host_follows where host_id = $1`, [ids.carol]);
      assert.equal((await q('bob', `select host_id from public.host_follows`)).length, 0);
      await rejects(q('anon', `delete from public.host_follows`), /permission denied/);
    });

    test('anyone can see how many follow a host, but not who', async () => {
      assert.equal((await q('anon', `select public.host_follower_count($1) as n`, [ids.host]))[0].n, 1);
      assert.equal((await q('anon', `select public.host_follower_count($1) as n`, [ids.carol]))[0].n, 0);
      assert.equal((await q('anon', `select public.host_follower_count(gen_random_uuid()) as n`))[0].n, 0);
    });

    test('a person can follow up to 200 hosts and no more', async () => {
      await db.exec(`
        insert into auth.users (id, email) select gen_random_uuid(), 'many' || g || '@example.com' from generate_series(1, 201) g;
        insert into public.organizer_profiles (user_id, display_name) select id, 'Many ' || email from auth.users where email like 'many%';
        insert into public.host_follows (user_id, host_id) select '${ids.carol}', id from auth.users where email like 'many%' limit 200;`);
      const left = (await db.query(`select id from auth.users where email like 'many%' and id not in (select host_id from public.host_follows where user_id = $1) limit 1`, [ids.carol])).rows[0];
      await rejects(q('carol', `insert into public.host_follows (host_id) values ($1)`, [left.id]), /TOO_MANY_FOLLOWS/);
      // Following someone already followed is still fine at the limit (nothing new is added).
      const already = (await db.query(`select host_id from public.host_follows where user_id = $1 limit 1`, [ids.carol])).rows[0];
      await q('carol', `insert into public.host_follows (host_id) values ($1) on conflict do nothing`, [already.host_id]);
      assert.equal((await q('carol', `select count(*)::int as n from public.host_follows`))[0].n, 200);
      await db.exec(`delete from public.organizer_profiles where display_name like 'Many %'; delete from auth.users where email like 'many%';`);
    });

    test('the approved badge: admins and approved hosts have it; hosts from before roles existed do not until approved', async () => {
      const badge = async (id) => (await q('anon', `select public.host_is_approved($1) as a`, [id]))[0].a;
      assert.equal(await badge(ids.carol), true);
      assert.equal(await badge(ids.admin), true);
      assert.equal(await badge(ids.host), false);
      assert.equal(await badge(ids.alice), false);
      await as(db, 'admin', () => db.query(`select public.admin_set_role($1, 'organizer')`, [ids.host]));
      assert.equal(await badge(ids.host), true);
    });

    test('the admin’s people list says who is approved', async () => {
      const rows = await q('admin', `select id, approved from public.admin_list_users()`);
      const by = Object.fromEntries(rows.map((r) => [r.id, r.approved]));
      assert.equal(by[ids.carol], true);
      assert.equal(by[ids.alice], false);
    });

    test('the host directory lists hosts with a page and something coming up, and nobody else', async () => {
      const rows = await q('anon', `select * from public.host_directory(12)`);
      assert.deepEqual(rows.map((r) => r.display_name), ['Amani Events', 'Carol Collective']);
      assert.equal(rows[0].upcoming, 2);
      assert.equal(rows[0].followers, 1);
      assert.equal(rows[0].approved, true);
      assert.ok(!rows.some((r) => r.display_name === 'Bob Past Events'));
      assert.equal((await q('anon', `select * from public.host_directory(1)`)).length, 1);
    });

    test('trending counts confirmed tickets this week for events that have not finished', async () => {
      const book = (event, user, n, status = 'confirmed', ago = '0 days') => db.query(`insert into public.bookings (event_id, user_id, number_of_attendees, total_price, booking_status, booking_date) values ($1, $2, $3, 0, $4, now() - $5::interval)`, [eid[event], ids[user], n, status, ago]);
      await book('a', 'alice', 2);
      await book('a', 'bob', 1);
      await book('c', 'alice', 5);
      await book('b', 'alice', 9, 'cancelled');
      await book('b', 'bob', 4, 'confirmed', '20 days');
      await book('old', 'alice', 7);
      const rows = await q('anon', `select * from public.trending_events(7, 12)`);
      assert.deepEqual(rows.map((r) => [r.event_id, Number(r.tickets)]), [[eid.c, 5], [eid.a, 3]]);
      assert.equal((await q('anon', `select * from public.trending_events(30, 12)`)).find((r) => r.event_id === eid.b).tickets, 4);
    });

    test('only an admin can feature events, and the answers say why when it cannot be done', async () => {
      for (const who of ['alice', 'host', 'carol']) await rejects(q(who, `select public.admin_set_featured($1, true)`, [eid.a]), /NOT_ADMIN/);
      await rejects(q('anon', `select public.admin_set_featured($1, true)`, [eid.a]), /permission denied/);
      await rejects(q('admin', `select public.admin_set_featured(gen_random_uuid(), true)`), /EVENT_NOT_FOUND/);
      await rejects(q('admin', `select public.admin_set_featured($1, true)`, [eid.old]), /EVENT_ENDED/);
      assert.equal((await q('admin', `select public.admin_set_featured($1, true) as on`, [eid.a]))[0].on, true);
      await q('admin', `select public.admin_set_featured($1, true)`, [eid.a]); // again is fine
      assert.deepEqual((await q('anon', `select event_id from public.featured_events`)).map((r) => r.event_id), [eid.a]);
    });

    test('at most six upcoming events are featured at once, and taking one off makes room', async () => {
      const more = [];
      for (let i = 0; i < 6; i += 1) more.push((await db.query(`insert into public.events (organizer_id, title, price, start_date, end_date) values ($1, $2, 0, now() + interval '4 days', now() + interval '4 days 2 hours') returning id`, [ids.host, `Extra ${i}`])).rows[0].id);
      for (let i = 0; i < 5; i += 1) await q('admin', `select public.admin_set_featured($1, true)`, [more[i]]);
      await rejects(q('admin', `select public.admin_set_featured($1, true)`, [more[5]]), /TOO_MANY_FEATURED/);
      assert.equal((await q('admin', `select public.admin_set_featured($1, false) as on`, [more[0]]))[0].on, false);
      await q('admin', `select public.admin_set_featured($1, true)`, [more[5]]);
      assert.equal((await q('anon', `select count(*)::int as n from public.featured_events`))[0].n, 6);
    });

    test('featuring and un-featuring are written to the admin activity log', async () => {
      const log = await q('admin', `select action, detail from public.admin_activity(100)`);
      const featured = log.filter((r) => r.action === 'event_featured');
      assert.ok(featured.length >= 6);
      assert.ok(featured.some((r) => r.detail.title === 'Upcoming A'));
      assert.ok(log.some((r) => r.action === 'event_unfeatured'));
    });

    test('deleting an event takes it off the Featured list', async () => {
      await db.query(`delete from public.events where id = $1`, [eid.a]);
      assert.ok(!(await q('anon', `select event_id from public.featured_events`)).some((r) => r.event_id === eid.a));
    });
  });
}
