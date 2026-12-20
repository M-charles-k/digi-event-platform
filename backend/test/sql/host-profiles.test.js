// Host profiles, checked against a real Postgres (PGlite): everyone can read a profile, only its owner can write it,
// the length limits hold, and deleting the account removes the profile.  Run with:  npm run test:sql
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
  suite(lovable ? 'host profiles on an existing Lovable project' : 'host profiles on an empty project', () => {
    let db;
    const q = (who, sql, params) => as(db, who, async () => (await db.query(sql, params)).rows);

    before(async () => {
      db = new PGlite();
      await db.exec(PLATFORM);
      if (lovable) await db.exec(LOVABLE_SCHEMA);
      await db.exec(SQL);
      await db.exec(SQL); // running the setup again changes nothing and does not fail
      for (const [name, id] of Object.entries(ids)) {
        await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${name}@example.com`]);
      }
      // Host pages belong to approved organizers; bob stays an ordinary attendee.
      for (const who of ['host', 'alice', 'carol']) await db.query(`insert into public.user_roles (user_id, role) values ($1, 'organizer') on conflict do nothing`, [ids[who]]);
    });

    test('a signed-in person creates their own profile, and the user id cannot be someone else’s', async () => {
      await q('host', `insert into public.organizer_profiles (user_id, display_name, bio) values ($1, 'Amani Events', 'Small events.')`, [ids.host]);
      await rejects(q('bob', `insert into public.organizer_profiles (user_id, display_name) values ($1, 'Fake Amani')`, [ids.host]), /row-level security|23505|duplicate/);
      await rejects(q('bob', `insert into public.organizer_profiles (user_id, display_name) values ($1, 'Impersonator')`, [ids.alice]), /row-level security/);
    });

    test('anyone, signed in or not, can read a profile', async () => {
      for (const who of ['anon', 'alice']) {
        const rows = await q(who, `select display_name, bio from public.organizer_profiles where user_id = $1`, [ids.host]);
        assert.deepEqual(rows, [{ display_name: 'Amani Events', bio: 'Small events.' }], who);
      }
    });

    test('only the owner can change or remove it; a signed-out visitor cannot write', async () => {
      await q('host', `update public.organizer_profiles set bio = 'Updated.' where user_id = $1`, [ids.host]);
      assert.equal((await q('anon', `select bio from public.organizer_profiles where user_id = $1`, [ids.host]))[0].bio, 'Updated.');

      await q('bob', `update public.organizer_profiles set bio = 'Defaced.' where user_id = $1`, [ids.host]); // matches no row for bob
      await q('bob', `delete from public.organizer_profiles where user_id = $1`, [ids.host]); // removes nothing
      assert.equal((await q('anon', `select bio from public.organizer_profiles where user_id = $1`, [ids.host]))[0].bio, 'Updated.');
      await rejects(q('host', `update public.organizer_profiles set user_id = $1 where user_id = $2`, [ids.bob, ids.host]), /row-level security/);

      await rejects(q('anon', `update public.organizer_profiles set bio = 'x'`), /permission denied/);
      await rejects(q('anon', `insert into public.organizer_profiles (user_id, display_name) values ($1, 'Anon')`, [ids.alice]), /permission denied/);
      await rejects(q('anon', `delete from public.organizer_profiles`), /permission denied/);
    });

    test('an upsert, as the API saves it, inserts once and then replaces', async () => {
      const sql = `insert into public.organizer_profiles (user_id, display_name, bio) values ($1, $2, $3)
                   on conflict (user_id) do update set display_name = excluded.display_name, bio = excluded.bio returning display_name`;
      assert.equal((await q('alice', sql, [ids.alice, 'Alice Hosts', 'One.']))[0].display_name, 'Alice Hosts');
      assert.equal((await q('alice', sql, [ids.alice, 'Alice Hosts Ltd', null]))[0].display_name, 'Alice Hosts Ltd');
      assert.equal((await q('alice', `select count(*)::int as n from public.organizer_profiles where user_id = $1`, [ids.alice]))[0].n, 1);
    });

    test('updated_at moves when a profile changes', async () => {
      const read = () => db.query(`select updated_at from public.organizer_profiles where user_id = $1`, [ids.alice]).then((r) => r.rows[0].updated_at.getTime());
      const before = await read();
      await new Promise((r) => setTimeout(r, 15));
      await q('alice', `update public.organizer_profiles set bio = 'Two.' where user_id = $1`, [ids.alice]);
      assert.ok((await read()) > before);
    });

    test('the length limits and the name are enforced by the database too', async () => {
      const add = (cols, vals) => q('carol', `insert into public.organizer_profiles (user_id, ${cols}) values ($1, ${vals})`, [ids.carol]);
      await rejects(add('display_name', `'A'`), /check constraint|23514/);
      await rejects(add('display_name', `repeat('a', 81)`), /check constraint|23514/);
      await rejects(add('display_name, bio', `'Carol', repeat('a', 1001)`), /check constraint|23514/);
      await rejects(add('display_name, website_url', `'Carol', repeat('a', 301)`), /check constraint|23514/);
      await rejects(add('display_name, contact_phone', `'Carol', repeat('1', 31)`), /check constraint|23514/);
      await add('display_name, bio', `'Carol', repeat('a', 1000)`); // the limit itself is fine
    });

    test('deleting the account removes the profile, and a profile does not stop an event from being deleted', async () => {
      await db.query(`delete from auth.users where id = $1`, [ids.carol]);
      assert.equal((await db.query(`select count(*)::int as n from public.organizer_profiles where user_id = $1`, [ids.carol])).rows[0].n, 0);
      const event = (await db.query(`insert into public.events (organizer_id, title, price, start_date, end_date) values ($1, 'Gone', 0, now() + interval '2 days', now() + interval '3 days') returning id`, [ids.host])).rows[0].id;
      await db.query(`delete from public.events where id = $1`, [event]);
      assert.equal((await db.query(`select count(*)::int as n from public.organizer_profiles where user_id = $1`, [ids.host])).rows[0].n, 1);
    });
  });
}
