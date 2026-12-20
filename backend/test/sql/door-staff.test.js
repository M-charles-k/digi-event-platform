// Door staff, checked against a real Postgres (PGlite): invites, who can see and do what, and that the two staff
// tables cannot be read directly.  Run with:  npm run test:sql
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

const ids = {
  host: '11111111-1111-4111-8111-111111111111',
  alice: '22222222-2222-4222-8222-222222222222',
  bob: '33333333-3333-4333-8333-333333333333',
  dana: '44444444-4444-4444-8444-444444444444',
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

suite('door staff', () => {
  let db;
  let evA; // the host's event
  let evB; // a second event with no staff
  const q = (who, sql, params) => as(db, who, async () => (await db.query(sql, params)).rows);

  before(async () => {
    db = new PGlite();
    await db.exec(PLATFORM);
    await db.exec(SQL);
    for (const [name, id] of Object.entries(ids)) {
      await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [id, `${name}@example.com`, JSON.stringify({ first_name: name[0].toUpperCase() + name.slice(1), last_name: 'Test' })]);
      await db.query(`insert into public.profiles (id, first_name, last_name) values ($1, $2, 'Test') on conflict do nothing`, [id, name[0].toUpperCase() + name.slice(1)]);
    }
    await db.query(`insert into public.user_roles (user_id, role) values ($1, 'organizer') on conflict do nothing`, [ids.host]); // only approved organizers host
    const day = 86_400_000;
    const at = (d, h = 0) => new Date(Date.now() + d * day + h * 3_600_000).toISOString();
    const mk = async (title) => (await db.query(`insert into public.events (organizer_id, title, price, max_attendees, start_date, end_date) values ($1, $2, 500, 100, $3, $4) returning id`, [ids.host, title, at(2), at(2, 4)])).rows[0].id;
    evA = await mk('Main event');
    evB = await mk('Other event');
    await q('alice', `select * from public.book_event($1, 2)`, [evA]);
    await q('bob', `select * from public.book_event($1, 1)`, [evA]);
  });

  const invite = async (email = 'dana@example.com', label = null, event = () => evA) => (await q('host', `select * from public.organizer_create_staff_invite($1, $2, $3)`, [event(), email, label]))[0];

  test('only the host can invite, list, revoke or remove', async () => {
    await rejects(q('alice', `select * from public.organizer_create_staff_invite($1, 'x@example.com', null)`, [evA]), /NOT_HOST|42501/);
    await rejects(q('alice', `select * from public.organizer_staff($1)`, [evA]), /NOT_HOST|42501/);
    await rejects(q('anon', `select * from public.organizer_create_staff_invite($1, 'x@example.com', null)`, [evA]), /permission denied|42501/);
    await rejects(q('alice', `select public.organizer_remove_staff($1, $2)`, [evA, ids.dana]), /NOT_HOST|42501/);
  });

  test('an invite returns its secret once and stores only a hash', async () => {
    const inv = await invite('dana@example.com', '  Main gate  ');
    assert.match(inv.invite_token, /^[0-9a-f]{64}$/);
    assert.equal(inv.invite_label, 'Main gate');
    assert.equal(inv.invite_email, 'dana@example.com');
    const [{ token_hash, email }] = (await db.query(`select token_hash, email from public.event_staff_invites where id = $1`, [inv.invite_id])).rows;
    assert.notEqual(token_hash, inv.invite_token);
    assert.match(token_hash, /^[0-9a-f]{64}$/);
    assert.equal(email, 'dana@example.com');
    const listed = await q('host', `select * from public.organizer_staff($1)`, [evA]);
    assert.ok(listed.every((r) => !('invite_token' in r) && !('token_hash' in r)));
    assert.equal(listed.filter((r) => r.kind === 'invite').length, 1);
  });

  test('the staff tables cannot be read or written directly, by anyone', async () => {
    for (const who of ['host', 'dana', 'anon']) {
      await rejects(q(who, `select * from public.event_staff_invites`), /permission denied/);
      await rejects(q(who, `select * from public.event_staff`), /permission denied/);
      await rejects(q(who, `insert into public.event_staff (event_id, user_id) values ($1, $2)`, [evA, ids.dana]), /permission denied/);
    }
  });

  test('a bad email is refused, and inviting the same address again replaces the old invite', async () => {
    await rejects(q('host', `select * from public.organizer_create_staff_invite($1, 'not an email', null)`, [evA]), /BAD_EMAIL/);
    await rejects(q('host', `select * from public.organizer_create_staff_invite($1, '', null)`, [evA]), /BAD_EMAIL/);
    const first = await invite('replace@example.com');
    const second = await invite('Replace@Example.com');
    assert.notEqual(first.invite_token, second.invite_token);
    const mine = (await q('host', `select * from public.organizer_staff($1)`, [evA])).filter((r) => r.email === 'replace@example.com');
    assert.equal(mine.length, 1);
    await rejects(q('anon', `select * from public.staff_invite_preview($1)`, [first.invite_token]), /INVITE_INVALID/);
  });

  test('anyone can preview an invite with the secret: the event and a hint of the address, nothing else', async () => {
    const inv = await invite('dana@example.com', 'Gate');
    const [p] = await q('anon', `select * from public.staff_invite_preview($1)`, [inv.invite_token]);
    assert.deepEqual(Object.keys(p).sort(), ['email_hint', 'event_location', 'event_start', 'event_title']);
    assert.equal(p.event_title, 'Main event');
    assert.equal(p.email_hint, 'd***@example.com');
    await rejects(q('anon', `select * from public.staff_invite_preview('nope')`), /INVITE_INVALID/);
    await rejects(q('anon', `select * from public.staff_invite_preview('')`), /INVITE_INVALID/);
  });

  test('only the person the invite was sent to can accept it, and only once', async () => {
    const inv = await invite('dana@example.com', 'Main gate');
    await rejects(q('bob', `select * from public.staff_accept_invite($1)`, [inv.invite_token]), /INVITE_EMAIL_MISMATCH/);
    await rejects(q('anon', `select * from public.staff_accept_invite($1)`, [inv.invite_token]), /permission denied|42501/);
    await rejects(q('dana', `select * from public.staff_accept_invite('wrong-secret')`), /INVITE_INVALID/);
    // the failed tries did not use the invite up
    const [done] = await q('dana', `select * from public.staff_accept_invite($1)`, [inv.invite_token]);
    assert.equal(done.ev_id, evA);
    assert.equal(done.ev_title, 'Main event');
    await rejects(q('dana', `select * from public.staff_accept_invite($1)`, [inv.invite_token]), /INVITE_INVALID/);
    const staff = (await q('host', `select * from public.organizer_staff($1)`, [evA])).filter((r) => r.kind === 'staff');
    assert.equal(staff.length, 1);
    assert.equal(staff[0].email, 'dana@example.com');
    assert.equal(staff[0].label, 'Main gate');
  });

  test('door staff can work the door of that event: list, check in by code or by name, undo', async () => {
    const mine = await q('dana', `select * from public.door_events()`);
    assert.deepEqual(mine.map((r) => [r.event_id, r.role]), [[evA, 'staff']]);
    const [info] = await q('dana', `select * from public.door_event($1)`, [evA]);
    assert.equal(info.role, 'staff');

    const guests = await q('dana', `select * from public.door_guests($1)`, [evA]);
    assert.equal(guests.length, 2);
    assert.deepEqual(Object.keys(guests[0]).sort(), ['booking_id', 'checked_in_at', 'first_name', 'last_name', 'number_of_attendees']);
    assert.ok(guests.every((g) => g.checked_in_at === null));

    const aliceCode = (await db.query(`select code, id from public.bookings where user_id = $1 and event_id = $2`, [ids.alice, evA])).rows[0];
    const [byCode] = await q('dana', `select * from public.organizer_check_in($1, $2)`, [evA, aliceCode.code]);
    assert.equal(byCode.was_already_in, false);
    assert.equal((await q('dana', `select * from public.organizer_check_in($1, $2)`, [evA, aliceCode.code]))[0].was_already_in, true);

    const bobBooking = (await db.query(`select id from public.bookings where user_id = $1 and event_id = $2`, [ids.bob, evA])).rows[0];
    const [byName] = await q('dana', `select * from public.door_check_in_booking($1, $2)`, [evA, bobBooking.id]);
    assert.equal(byName.booking_id, bobBooking.id);
    assert.equal(byName.was_already_in, false);
    await rejects(q('dana', `select * from public.door_check_in_booking($1, $2)`, [evA, '99999999-9999-4999-8999-999999999999']), /BOOKING_NOT_FOUND/);

    await q('dana', `select public.organizer_undo_check_in($1, $2)`, [evA, aliceCode.id]);
    const after = await q('dana', `select * from public.door_guests($1)`, [evA]);
    assert.equal(after.filter((g) => g.checked_in_at).length, 1);
  });

  test('staff cannot see the guest list with emails and prices, manage staff, or touch other events', async () => {
    await rejects(q('dana', `select * from public.organizer_attendees($1)`, [evA]), /NOT_HOST|42501/);
    await rejects(q('dana', `select * from public.organizer_staff($1)`, [evA]), /NOT_HOST|42501/);
    await rejects(q('dana', `select * from public.organizer_create_staff_invite($1, 'z@example.com', null)`, [evA]), /NOT_HOST|42501/);
    await rejects(q('dana', `select * from public.door_guests($1)`, [evB]), /NOT_DOOR_STAFF|42501/);
    await rejects(q('dana', `select * from public.door_event($1)`, [evB]), /NOT_DOOR_STAFF|42501/);
    await rejects(q('dana', `select * from public.organizer_check_in($1, 'ENT-AAAAAA')`, [evB]), /NOT_DOOR_STAFF|42501/);
    await rejects(q('alice', `select * from public.door_guests($1)`, [evA]), /NOT_DOOR_STAFF|42501/);
    await rejects(q('anon', `select * from public.door_guests($1)`, [evA]), /permission denied|42501/);
  });

  test('the host can use the same door functions, and sees both roles in door_events', async () => {
    const rows = await q('host', `select * from public.door_events()`);
    assert.ok(rows.every((r) => r.role === 'host'));
    assert.equal(rows.length, 2);
    assert.equal((await q('host', `select * from public.door_guests($1)`, [evA])).length, 2);
  });

  test('removing someone ends their access straight away', async () => {
    await q('host', `select public.organizer_remove_staff($1, $2)`, [evA, ids.dana]);
    await rejects(q('dana', `select * from public.door_guests($1)`, [evA]), /NOT_DOOR_STAFF|42501/);
    assert.equal((await q('dana', `select * from public.door_events()`)).length, 0);
    await rejects(q('host', `select public.organizer_remove_staff($1, $2)`, [evA, ids.dana]), /STAFF_NOT_FOUND/);
  });

  test('a host can revoke an invite, and an expired invite stops working', async () => {
    const revoked = await invite('revoked@example.com');
    await q('host', `select public.organizer_revoke_staff_invite($1, $2)`, [evA, revoked.invite_id]);
    await rejects(q('anon', `select * from public.staff_invite_preview($1)`, [revoked.invite_token]), /INVITE_INVALID/);
    await rejects(q('host', `select public.organizer_revoke_staff_invite($1, $2)`, [evA, revoked.invite_id]), /INVITE_NOT_FOUND/);

    const old = await invite('dana@example.com');
    await db.query(`update public.event_staff_invites set expires_at = now() - interval '1 minute' where id = $1`, [old.invite_id]);
    await rejects(q('dana', `select * from public.staff_accept_invite($1)`, [old.invite_token]), /INVITE_INVALID/);
    assert.equal((await q('host', `select * from public.organizer_staff($1)`, [evA])).filter((r) => r.member_id === old.invite_id).length, 0, 'expired invites are not listed');
  });

  test('an invite from one event cannot be revoked through another', async () => {
    const inv = await invite('cross@example.com');
    await rejects(q('host', `select public.organizer_revoke_staff_invite($1, $2)`, [evB, inv.invite_id]), /INVITE_NOT_FOUND/);
  });

  test('limits: at most 25 open invites per event', async () => {
    const day = 86_400_000;
    const fresh = (await db.query(`insert into public.events (organizer_id, title, price, max_attendees, start_date, end_date) values ($1, 'Busy', 0, 10, $2, $3) returning id`, [ids.host, new Date(Date.now() + day).toISOString(), new Date(Date.now() + day + 3_600_000).toISOString()])).rows[0].id;
    for (let i = 0; i < 25; i++) await q('host', `select * from public.organizer_create_staff_invite($1, $2, null)`, [fresh, `person${i}@example.com`]);
    await rejects(q('host', `select * from public.organizer_create_staff_invite($1, 'one-more@example.com', null)`, [fresh]), /TOO_MANY_INVITES/);
  });

  test('deleting an event removes its staff and invites; the script can run again', async () => {
    const inv = await invite('dana@example.com', null, () => evB);
    await q('dana', `select * from public.staff_accept_invite($1)`, [inv.invite_token]);
    assert.equal((await db.query(`select count(*)::int as n from public.event_staff where event_id = $1`, [evB])).rows[0].n, 1);
    await db.query(`delete from public.events where id = $1`, [evB]);
    assert.equal((await db.query(`select count(*)::int as n from public.event_staff where event_id = $1`, [evB])).rows[0].n, 0);
    await db.exec(SQL); // runs again without errors and keeps the data
    assert.equal((await db.query(`select count(*)::int as n from public.event_staff_invites`)).rows[0].n > 0, true);
  });
});
