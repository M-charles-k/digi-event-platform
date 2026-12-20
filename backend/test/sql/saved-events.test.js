// Saved events, checked against a real Postgres (PGlite): each person sees and changes only their own list, signed-out
// visitors see nothing, the 200 limit holds, and deleting an event or an account tidies the list.  Run with:  npm run test:sql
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
  suite(lovable ? 'saved events on an existing Lovable project' : 'saved events on an empty project', () => {
    let db;
    const q = (who, sql, params) => as(db, who, async () => (await db.query(sql, params)).rows);
    const hours = (h) => new Date(Date.now() + h * 3_600_000).toISOString();
    let one;
    let two;

    const mk = async (title) =>
      (await db.query(`insert into public.events (organizer_id, title, price, max_attendees, start_date, end_date) values ($1, $2, 0, null, $3, $4) returning id`, [ids.host, title, hours(48), hours(52)])).rows[0].id;
    const save = (who, event) => q(who, `insert into public.saved_events (event_id) values ($1)`, [event]);
    const mine = (who) => q(who, `select event_id from public.saved_events order by created_at`).then((r) => r.map((x) => x.event_id));

    before(async () => {
      db = new PGlite();
      await db.exec(PLATFORM);
      if (lovable) await db.exec(LOVABLE_SCHEMA);
      await db.exec(SQL);
      await db.exec(SQL); // running the setup again changes nothing and does not fail
      for (const [name, id] of Object.entries(ids)) {
        await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${name}@example.com`]);
      }
      await db.query(`insert into public.user_roles (user_id, role) values ($1, 'organizer') on conflict do nothing`, [ids.host]); // only approved organizers host
      one = await mk('One');
      two = await mk('Two');
    });

    test('events have a created_at, so "Newly added" can be worked out', async () => {
      const rows = (await db.query(`select created_at from public.events where id = $1`, [one])).rows;
      assert.ok(rows[0].created_at instanceof Date);
    });

    test('a person saves an event under their own name, and sees only their own list', async () => {
      await save('alice', one);
      await save('alice', two);
      await save('bob', one);
      assert.deepEqual(await mine('alice'), [one, two]);
      assert.deepEqual(await mine('bob'), [one]);
      assert.deepEqual(await mine('carol'), []);
      const [{ user_id }] = await q('alice', `select user_id from public.saved_events where event_id = $1`, [two]);
      assert.equal(user_id, ids.alice); // filled in from the signed-in person, never sent by the page
    });

    test('saving the same event twice is a conflict, and the API’s upsert-ignore leaves one row', async () => {
      await rejects(save('alice', one), /23505|duplicate key/);
      await q('alice', `insert into public.saved_events (event_id) values ($1) on conflict (user_id, event_id) do nothing`, [one]);
      assert.equal((await mine('alice')).length, 2);
    });

    test('nobody can save in someone else’s name, change a row, or remove someone else’s save', async () => {
      await rejects(q('bob', `insert into public.saved_events (user_id, event_id) values ($1, $2)`, [ids.alice, two]), /row-level security|permission denied/);
      await rejects(q('alice', `update public.saved_events set created_at = now()`), /permission denied/);
      await q('bob', `delete from public.saved_events where user_id = $1`, [ids.alice]); // sees no rows of alice's, so removes nothing
      assert.deepEqual(await mine('alice'), [one, two]);
      await q('bob', `delete from public.saved_events where event_id = $1`, [one]);
      assert.deepEqual(await mine('bob'), []);
      assert.deepEqual(await mine('alice'), [one, two]);
    });

    test('a signed-out visitor can do nothing with saved events', async () => {
      await rejects(q('anon', `select * from public.saved_events`), /permission denied/);
      await rejects(q('anon', `insert into public.saved_events (user_id, event_id) values ($1, $2)`, [ids.alice, one]), /permission denied/);
    });

    test('the limit is 200 saved events per person', async () => {
      await db.query(`insert into public.events (organizer_id, title, price, start_date, end_date) select $1, 'Bulk ' || n, 0, $2, $3 from generate_series(1, 210) n`, [ids.host, hours(48), hours(52)]);
      const bulk = (await db.query(`select id from public.events where title like 'Bulk %' order by title`)).rows.map((r) => r.id);
      for (const id of bulk.slice(0, 198)) await save('carol', id); // 198 now; two more fill the list to 200
      await save('carol', bulk[198]);
      await save('carol', bulk[199]);
      assert.equal((await mine('carol')).length, 200);
      await rejects(save('carol', bulk[200]), /TOO_MANY_SAVED/);
      assert.equal((await mine('carol')).length, 200);
      await q('carol', `delete from public.saved_events where event_id = $1`, [bulk[0]]);
      await save('carol', bulk[200]); // room again
      assert.equal((await mine('carol')).length, 200);
    });

    test('deleting an event removes it from everyone’s list, and deleting an account removes that person’s list', async () => {
      const gone = await mk('Going away');
      await save('alice', gone);
      await save('bob', gone);
      await db.query(`delete from public.events where id = $1`, [gone]);
      assert.ok(!(await mine('alice')).includes(gone));
      assert.deepEqual(await mine('bob'), []);
      await db.query(`delete from auth.users where id = $1`, [ids.carol]);
      assert.equal((await db.query(`select count(*)::int as n from public.saved_events where user_id = $1`, [ids.carol])).rows[0].n, 0);
    });
  });
}
