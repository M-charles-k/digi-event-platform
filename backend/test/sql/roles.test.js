// Roles, host applications and the admin functions, checked against a real Postgres (PGlite): nobody can give themselves a role,
// existing hosts keep hosting, an approved applicant can host, and every admin function refuses everyone else.  Run with:  npm run test:sql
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


const app = (extra = '') => `select * from public.apply_organizer('Amani Events', 'We run small, friendly workshops and food walks around Nairobi.', 'Workshops', 'https://example.com', 'https://instagram.com/amani', '0700 000 000')${extra}`;

for (const lovable of [true, false]) {
  suite(lovable ? 'roles on an existing Lovable project' : 'roles on an empty project', () => {
    let db;
    const q = (who, sql, params) => as(db, who, async () => (await db.query(sql, params)).rows);
    const role = async (who) => (await q(who, 'select public.my_role() as r'))[0].r;

    before(async () => {
      db = new PGlite();
      await db.exec(PLATFORM);
      if (lovable) await db.exec(LOVABLE_SCHEMA);
      if (lovable) {
        // The project already has hosts: host owns an event, alice has a host page but no events yet.
        for (const [name, id] of Object.entries(ids)) await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [id, `${name}@example.com`, JSON.stringify({ first_name: name })]);
        await db.query(`insert into public.events (organizer_id, title, price, start_date, end_date) values ($1, 'Old event', 0, now() + interval '2 days', now() + interval '3 days')`, [ids.host]);
      }
      await db.exec(SQL);
      if (lovable) await db.query(`select 1`);
      if (!lovable) {
        for (const [name, id] of Object.entries(ids)) await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [id, `${name}@example.com`, JSON.stringify({ first_name: name })]);
      }
    });

    test('running the setup a second time changes nothing and does not fail', async () => {
      const before = (await db.query(`select user_id, role from public.user_roles order by user_id`)).rows;
      await db.exec(SQL);
      assert.deepEqual((await db.query(`select user_id, role from public.user_roles order by user_id`)).rows, before);
    });

    if (lovable) {
      test('people who already owned an event keep hosting; nobody else is promoted', async () => {
        assert.equal(await role('host'), 'organizer');
        for (const who of ['alice', 'bob', 'carol', 'admin']) assert.equal(await role(who), 'attendee', who);
        const e = await q('host', `insert into public.events (organizer_id, title, price, start_date, end_date) values ($1, 'New event', 0, now() + interval '2 days', now() + interval '3 days') returning id`, [ids.host]);
        assert.equal(e.length, 1);
      });
    } else {
      test('on an empty project everyone starts as an attendee', async () => {
        for (const who of Object.keys(ids)) assert.equal(await role(who), 'attendee', who);
      });
    }

    test('an attendee cannot create events or a host page, not even their own', async () => {
      await rejects(q('bob', `insert into public.events (organizer_id, title, price, start_date, end_date) values ($1, 'Mine', 0, now() + interval '2 days', now() + interval '3 days')`, [ids.bob]), /row-level security/);
      await rejects(q('bob', `insert into public.organizer_profiles (user_id, display_name) values ($1, 'Bob Events')`, [ids.bob]), /row-level security/);
    });

    test('nobody can read or write the role, application or audit tables directly, and nobody can give themselves a role', async () => {
      for (const who of ['anon', 'bob']) {
        await rejects(q(who, `select * from public.user_roles`), /permission denied/);
        await rejects(q(who, `insert into public.user_roles (user_id, role) values ('${ids[who] ?? ids.bob}', 'admin')`), /permission denied/);
        await rejects(q(who, `update public.user_roles set role = 'admin'`), /permission denied/);
        await rejects(q(who, `select * from public.organizer_applications`), /permission denied/);
        await rejects(q(who, `insert into public.organizer_applications (user_id, brand_name, about, status) values ('${ids.bob}', 'Sneaky', 'I approve myself, which should never work.', 'approved')`), /permission denied/);
        await rejects(q(who, `select * from public.admin_audit`), /permission denied/);
      }
      assert.equal(await role('bob'), 'attendee');
    });

    test('the functions meant for you alone cannot be called from the app', async () => {
      for (const who of ['anon', 'bob']) {
        await rejects(q(who, `select public.ent_grant_admin('bob@example.com')`), /permission denied/);
        await rejects(q(who, `select public.ent_revoke_admin('bob@example.com')`), /permission denied/);
        await rejects(q(who, `select public.ent_role_of($1)`, [ids.bob]), /permission denied/);
        await rejects(q(who, `select public.ent_assert_admin()`), /permission denied/);
      }
      await rejects(q('anon', `select public.my_role()`), /permission denied/);
      await rejects(q('anon', app()), /permission denied/);
    });

    test('applying: the details are checked, and one request can wait at a time', async () => {
      await rejects(q('bob', `select * from public.apply_organizer('A', 'We run small, friendly workshops around Nairobi.', null, null, null, null)`), /BAD_BRAND_NAME/);
      await rejects(q('bob', `select * from public.apply_organizer('Amani', 'Too short', null, null, null, null)`), /BAD_ABOUT/);
      await rejects(q('bob', `select * from public.apply_organizer(repeat('a', 81), 'We run small, friendly workshops around Nairobi.', null, null, null, null)`), /BAD_BRAND_NAME/);
      const [mine] = await q('bob', app());
      assert.equal(mine.status, 'pending');
      assert.equal(mine.user_id, ids.bob);
      assert.equal(mine.brand_name, 'Amani Events');
      await rejects(q('bob', app()), /APPLICATION_PENDING/);
      assert.equal(await role('bob'), 'attendee'); // still waiting
    });

    test('people see their own request only', async () => {
      assert.equal((await q('bob', `select * from public.my_application()`)).length, 1);
      assert.equal((await q('carol', `select * from public.my_application()`)).length, 0);
    });

    test('nobody but an admin can use the admin functions', async () => {
      for (const who of ['bob', 'host']) {
        await rejects(q(who, `select * from public.admin_list_applications()`), /NOT_ADMIN/);
        await rejects(q(who, `select * from public.admin_review_application(gen_random_uuid(), 'approved', null)`), /NOT_ADMIN/);
        await rejects(q(who, `select * from public.admin_list_users()`), /NOT_ADMIN/);
        await rejects(q(who, `select public.admin_set_role($1, 'organizer')`, [ids.carol]), /NOT_ADMIN/);
        await rejects(q(who, `select * from public.admin_overview()`), /NOT_ADMIN/);
        await rejects(q(who, `select * from public.admin_activity()`), /NOT_ADMIN/);
      }
      await rejects(q('anon', `select * from public.admin_overview()`), /permission denied/);
    });

    test('an admin is made in the SQL editor, by email, and only for an account that exists', async () => {
      await assert.rejects(db.query(`select public.ent_grant_admin('nobody@example.com')`), /no account for nobody@example.com/);
      const done = (await db.query(`select public.ent_grant_admin(' ADMIN@example.com ')`)).rows[0].ent_grant_admin;
      assert.match(done, /is now an admin/);
      assert.equal(await role('admin'), 'admin');
      await db.query(`select public.ent_grant_admin('admin@example.com')`); // again is fine
    });

    test('the admin sees waiting requests with the applicant’s email and name', async () => {
      const rows = await q('admin', `select * from public.admin_list_applications('pending')`);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].email, 'bob@example.com');
      assert.equal(rows[0].first_name, 'bob');
      assert.equal((await q('admin', `select * from public.admin_list_applications('approved')`)).length, 0);
    });

    test('rejecting needs a reason, which the applicant then sees; they may apply again', async () => {
      const [{ id }] = await q('admin', `select id from public.admin_list_applications('pending')`);
      await rejects(q('admin', `select * from public.admin_review_application($1, 'rejected', '  ')`, [id]), /NOTE_REQUIRED/);
      await rejects(q('admin', `select * from public.admin_review_application($1, 'maybe', 'x')`, [id]), /BAD_DECISION/);
      await rejects(q('admin', `select * from public.admin_review_application($1, 'rejected', repeat('x', 501))`, [id]), /NOTE_TOO_LONG/);
      const [done] = await q('admin', `select * from public.admin_review_application($1, 'rejected', 'Please add a link to past events.')`, [id]);
      assert.equal(done.status, 'rejected');
      assert.equal(done.reviewed_by, ids.admin);
      await rejects(q('admin', `select * from public.admin_review_application($1, 'approved', null)`, [id]), /ALREADY_REVIEWED/);
      const [mine] = await q('bob', `select * from public.my_application()`);
      assert.equal(mine.admin_note, 'Please add a link to past events.');
      assert.equal(await role('bob'), 'attendee');
      await q('bob', app()); // a new request is allowed after a rejection
    });

    test('approving makes the person an organizer with a host page, and they can create events', async () => {
      const [{ id }] = await q('admin', `select id from public.admin_list_applications('pending')`);
      const [done] = await q('admin', `select * from public.admin_review_application($1, 'approved', 'Welcome!')`, [id]);
      assert.equal(done.status, 'approved');
      assert.equal(await role('bob'), 'organizer');
      const page = (await db.query(`select display_name, bio, website_url, instagram_url, contact_phone from public.organizer_profiles where user_id = $1`, [ids.bob])).rows[0];
      assert.equal(page.display_name, 'Amani Events');
      assert.match(page.bio, /food walks/);
      assert.equal(page.website_url, 'https://example.com');
      const e = await q('bob', `insert into public.events (organizer_id, title, price, start_date, end_date) values ($1, 'Bob workshop', 0, now() + interval '2 days', now() + interval '3 days') returning id`, [ids.bob]);
      assert.equal(e.length, 1);
      await rejects(q('bob', app()), /ALREADY_ORGANIZER/);
    });

    test('an organizer cannot create events in someone else’s name', async () => {
      await rejects(q('bob', `insert into public.events (organizer_id, title, price, start_date, end_date) values ($1, 'Fake', 0, now() + interval '2 days', now() + interval '3 days')`, [ids.carol]), /row-level security/);
    });

    test('three requests in a day is the most one person can send', async () => {
      for (let i = 0; i < 3; i += 1) {
        const [{ id }] = await q('carol', app());
        await q('admin', `select * from public.admin_review_application($1, 'rejected', 'Not yet.')`, [id]);
      }
      await rejects(q('carol', app()), /TOO_MANY_APPLICATIONS/);
    });

    test('changing roles: never your own, never an admin, only organizer or attendee', async () => {
      await rejects(q('admin', `select public.admin_set_role($1, 'organizer')`, [ids.admin]), /CANNOT_CHANGE_SELF/);
      await rejects(q('admin', `select public.admin_set_role($1, 'admin')`, [ids.carol]), /BAD_ROLE/);
      await rejects(q('admin', `select public.admin_set_role(gen_random_uuid(), 'organizer')`), /USER_NOT_FOUND/);
      await db.query(`insert into public.user_roles (user_id, role) values ('${ids.alice}', 'admin') on conflict (user_id) do update set role = 'admin'`);
      await rejects(q('admin', `select public.admin_set_role($1, 'attendee')`, [ids.alice]), /CANNOT_CHANGE_ADMIN/);
      await db.query(`delete from public.user_roles where user_id = $1 and role = 'admin'`, [ids.alice]);
    });

    test('making someone an organizer, and taking it away, keeps their events and stops them managing new ones', async () => {
      assert.equal((await q('admin', `select public.admin_set_role($1, 'organizer')`, [ids.carol]))[0].admin_set_role, 'organizer');
      assert.equal(await role('carol'), 'organizer');
      const ev = (await q('carol', `insert into public.events (organizer_id, title, price, start_date, end_date) values ($1, 'Carol gig', 0, now() + interval '2 days', now() + interval '3 days') returning id`, [ids.carol]))[0].id;
      assert.equal((await q('carol', `select * from public.organizer_attendees($1)`, [ev])).length, 0);

      await q('admin', `select public.admin_set_role($1, 'attendee')`, [ids.carol]);
      assert.equal(await role('carol'), 'attendee');
      // The event is still there for everyone to see; she can no longer change it or read its guest list.
      assert.equal((await q('anon', `select id from public.events where id = $1`, [ev])).length, 1);
      await rejects(q('carol', `select * from public.organizer_attendees($1)`, [ev]), /NOT_HOST/);
      assert.equal((await q('carol', `update public.events set title = 'Changed' where id = $1 returning id`, [ev])).length, 0);
      assert.equal((await q('carol', `delete from public.events where id = $1 returning id`, [ev])).length, 0);
      assert.equal((await db.query(`select title from public.events where id = $1`, [ev])).rows[0].title, 'Carol gig');
    });

    test('the admin screens: people search, overview numbers and the activity log', async () => {
      const found = await q('admin', `select * from public.admin_list_users('BOB')`);
      assert.deepEqual(found.map((r) => [r.email, r.role]), [['bob@example.com', 'organizer']]);
      const all = await q('admin', `select * from public.admin_list_users(null, 100)`);
      assert.equal(all.length, Object.keys(ids).length);
      assert.equal(all[0].role === 'attendee', false); // role holders are listed first

      const [o] = await q('admin', `select * from public.admin_overview()`);
      assert.equal(Number(o.users), Object.keys(ids).length);
      assert.equal(Number(o.admins), 1);
      assert.ok(Number(o.organizers) >= 1);
      assert.equal(Number(o.pending_applications), 0);
      assert.ok(Number(o.events) >= 1);

      const log = await q('admin', `select * from public.admin_activity(100)`);
      const actions = log.map((r) => r.action);
      for (const a of ['admin_granted', 'application_rejected', 'application_approved', 'role_organizer', 'role_attendee']) assert.ok(actions.includes(a), a);
      const approved = log.find((r) => r.action === 'application_approved');
      assert.equal(approved.admin_email, 'admin@example.com');
      assert.equal(approved.target_email, 'bob@example.com');
    });

    test('taking admin away in the SQL editor makes them an attendee again', async () => {
      await db.query(`select public.ent_grant_admin('alice@example.com')`);
      assert.equal(await role('alice'), 'admin');
      await db.query(`select public.ent_revoke_admin('alice@example.com')`);
      assert.equal(await role('alice'), 'attendee');
      await rejects(q('alice', `select * from public.admin_overview()`), /NOT_ADMIN/);
    });

    test('an admin can host events too', async () => {
      const e = await q('admin', `insert into public.events (organizer_id, title, price, start_date, end_date) values ($1, 'Admin night', 0, now() + interval '2 days', now() + interval '3 days') returning id`, [ids.admin]);
      assert.equal(e.length, 1);
    });

    test('a person can set a town or area on their own profile, up to 80 characters', async () => {
      await db.query(`insert into public.profiles (id, first_name) values ($1, 'Carol') on conflict (id) do nothing`, [ids.carol]);
      await q('carol', `update public.profiles set location = 'Kilimani, Nairobi' where id = $1`, [ids.carol]);
      assert.equal((await q('carol', `select location from public.profiles where id = $1`, [ids.carol]))[0].location, 'Kilimani, Nairobi');
      await rejects(q('carol', `update public.profiles set location = repeat('x', 81) where id = $1`, [ids.carol]), /check constraint|23514/);
    });
  });
}
