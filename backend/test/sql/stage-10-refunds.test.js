// Stage 10 refund settlement security and integrity tests.
// Runs the real base, Stage 09 and Stage 10 migrations against PGlite.
import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

let PGlite;
try {
  ({ PGlite } = await import('@electric-sql/pglite'));
} catch {
  /* dev dependency not installed: the suite is skipped */
}

const readSql = (name) =>
  readFile(fileURLToPath(new URL(`../../sql/${name}`, import.meta.url)), 'utf8');

const [BASE_SQL, STAGE_09_SQL, STAGE_10_SQL] = await Promise.all([
  readSql('supabase-setup.sql'),
  readSql('stage-09-financials.sql'),
  readSql('stage-10-refunds.sql'),
]);

const PLATFORM = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;
  create schema auth;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email varchar(255),
    raw_user_meta_data jsonb not null default '{}'
  );
  create function auth.uid() returns uuid
    language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create schema storage;
  create table storage.buckets (
    id text primary key, name text, public boolean default false,
    file_size_limit bigint, allowed_mime_types text[]
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text, name text, owner uuid
  );
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[]
    language plpgsql as $$
      declare p text[];
      begin
        p := string_to_array(name, '/');
        return p[1:array_length(p, 1) - 1];
      end
    $$;
  grant usage on schema public, auth, storage to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  grant select, insert, update, delete on storage.objects to authenticated;
  grant select on storage.objects to anon;
  alter default privileges in schema public
    grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public
    grant execute on functions to anon, authenticated, service_role;
`;

const LOVABLE_SCHEMA = `
  create table public.profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    first_name text, last_name text, phone_number text, bio text,
    profile_picture_url text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create table public.events (
    id uuid primary key default gen_random_uuid(),
    organizer_id uuid not null,
    title text not null,
    description text,
    category text,
    start_date timestamptz not null,
    end_date timestamptz not null,
    location text,
    latitude double precision,
    longitude double precision,
    image_url text,
    max_attendees integer,
    price double precision not null default 0,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create table public.bookings (
    id uuid primary key default gen_random_uuid(),
    event_id uuid not null,
    user_id uuid not null,
    number_of_attendees integer not null default 1,
    total_price double precision not null default 0,
    booking_status text not null default 'confirmed'
      check (booking_status in ('confirmed', 'cancelled')),
    booking_date timestamptz not null default now(),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint bookings_event_id_fkey
      foreign key (event_id) references public.events(id)
  );
  alter table public.bookings enable row level security;
  create policy "own bookings" on public.bookings
    for all to authenticated
    using (user_id = auth.uid())
    with check (user_id = auth.uid());
`;

const ids = {
  host: '11111111-1111-4111-8111-111111111111',
  alice: '22222222-2222-4222-8222-222222222222',
  bob: '33333333-3333-4333-8333-333333333333',
  carol: '44444444-4444-4444-8444-444444444444',
  dave: '55555555-5555-4555-8555-555555555555',
  erin: '66666666-6666-4666-8666-666666666666',
  otherhost: '77777777-7777-4777-8777-777777777777',
};

async function as(db, who, fn) {
  await db.exec(`
    reset role;
    select set_config(
      'request.jwt.claim.sub',
      '${who === 'anon' ? '' : ids[who]}',
      false
    );
    set role ${who === 'anon' ? 'anon' : 'authenticated'};
  `);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
  }
}

const rejects = (promise, pattern) =>
  assert.rejects(promise, (error) =>
    pattern.test(`${error.message} ${error.code ?? ''}`)
      ? true
      : assert.fail(`Unexpected error: ${error.message}`)
  );

const suite = PGlite
  ? describe
  : (name) => test(name, {
      skip: 'Install backend dev dependencies (npm install) to run SQL tests',
    }, () => {});

suite('Stage 10 refund settlement migration', () => {
  let db;
  let eventId;
  let otherEventId;
  const refs = {};

  const q = (who, sql, params = []) =>
    as(db, who, async () => (await db.query(sql, params)).rows);

  const createEvent = async (organizerId, title) =>
    (await db.query(`
      insert into public.events
        (organizer_id, title, price, max_attendees, start_date, end_date)
      values ($1, $2, 1000, 100, now() + interval '2 days', now() + interval '3 days')
      returning id
    `, [organizerId, title])).rows[0].id;

  const createRefundDuePayment = async (user, event) => {
    const booking = (await q(user, `
      select * from public.hold_event($1, 1)
    `, [event]))[0];

    const payment = (await q(user, `
      select * from public.begin_payment($1)
    `, [booking.id]))[0];

    // Simulate a payment provider callback that has established a refund is owed.
    await db.query(`
      update public.ent_payments
         set status = 'refund_due', paid_at = now()
       where reference = $1
    `, [payment.reference]);

    return payment.reference;
  };

  before(async () => {
    db = new PGlite();

    await db.exec(PLATFORM);
    await db.exec(LOVABLE_SCHEMA);
    await db.exec(BASE_SQL);
    await db.exec(STAGE_09_SQL);
    await db.exec(STAGE_10_SQL);

    for (const [name, id] of Object.entries(ids)) {
      await db.query(`
        insert into auth.users (id, email, raw_user_meta_data)
        values ($1, $2, $3)
      `, [
        id,
        `${name}@example.com`,
        JSON.stringify({ first_name: name, last_name: 'Test' }),
      ]);

      await db.query(`
        insert into public.profiles (id, first_name, last_name)
        values ($1, $2, 'Test')
        on conflict do nothing
      `, [id, name]);
    }

    await db.query(`
      insert into public.user_roles (user_id, role)
      values ($1, 'organizer'), ($2, 'organizer')
    `, [ids.host, ids.otherhost]);

    eventId = await createEvent(ids.host, 'Stage 10 refund test event');
    otherEventId = await createEvent(ids.otherhost, 'Other organizer event');

    refs.success = await createRefundDuePayment('alice', eventId);
    refs.invalid = await createRefundDuePayment('bob', eventId);
    refs.duplicateOne = await createRefundDuePayment('carol', eventId);
    refs.duplicateTwo = await createRefundDuePayment('dave', eventId);
    refs.outsider = await createRefundDuePayment('erin', eventId);
    refs.otherEvent = await createRefundDuePayment('alice', otherEventId);
  });

  test('a valid settlement records the external reference and marks the payment refunded', async () => {
    await q('host', `
      select public.organizer_mark_refunded_v2($1, $2, $3, $4, $5)
    `, [eventId, refs.success, 'mpesa', 'MPESA-REF-001', 'Refund sent and confirmed']);

    const payment = (await db.query(`
      select status from public.ent_payments where reference = $1
    `, [refs.success])).rows[0];

    assert.equal(payment.status, 'refunded');

    const record = (await q('host', `
      select * from public.organizer_refund_history($1)
    `, [eventId])).find((row) => row.ref === refs.success);

    assert.ok(record, 'settlement should appear in organizer history');
    assert.equal(Number(record.amount), 1000);
    assert.equal(record.method, 'mpesa');
    assert.equal(record.external_reference, 'MPESA-REF-001');
    assert.equal(record.note, 'Refund sent and confirmed');

    const notification = (await db.query(`
      select kind from public.notifications
       where user_id = $1 and event_id = $2
       order by created_at desc limit 1
    `, [ids.alice, eventId])).rows[0];

    assert.equal(notification.kind, 'refund_sent');
  });

  test('an empty or whitespace-only external reference is rejected without changing payment status', async () => {
    await rejects(
      q('host', `
        select public.organizer_mark_refunded_v2($1, $2, 'mpesa', $3, null)
      `, [eventId, refs.invalid, '   ']),
      /REFUND_REFERENCE_INVALID/
    );

    const payment = (await db.query(`
      select status from public.ent_payments where reference = $1
    `, [refs.invalid])).rows[0];

    assert.equal(payment.status, 'refund_due');
  });

  test('an unsupported refund method is rejected', async () => {
    await rejects(
      q('host', `
        select public.organizer_mark_refunded_v2($1, $2, 'cash', $3, null)
      `, [eventId, refs.invalid, 'CASH-REF-001']),
      /REFUND_METHOD_INVALID/
    );

    const payment = (await db.query(`
      select status from public.ent_payments where reference = $1
    `, [refs.invalid])).rows[0];

    assert.equal(payment.status, 'refund_due');
  });

  test('external settlement references are unique without regard to letter case', async () => {
    await q('host', `
      select public.organizer_mark_refunded_v2($1, $2, 'bank', $3, null)
    `, [eventId, refs.duplicateOne, 'BANK-UNIQUE-001']);

    await rejects(
      q('host', `
        select public.organizer_mark_refunded_v2($1, $2, 'bank', $3, null)
      `, [eventId, refs.duplicateTwo, 'bank-unique-001']),
      /duplicate key|unique constraint|23505/i
    );

    const secondPayment = (await db.query(`
      select status from public.ent_payments where reference = $1
    `, [refs.duplicateTwo])).rows[0];

    assert.equal(secondPayment.status, 'refund_due');
  });

  test('only the event organizer can record its refund settlement', async () => {
    await rejects(
      q('otherhost', `
        select public.organizer_mark_refunded_v2($1, $2, 'mpesa', $3, null)
      `, [eventId, refs.outsider, 'OUTSIDER-REF-001']),
      /NOT_HOST|42501/
    );

    const payment = (await db.query(`
      select status from public.ent_payments where reference = $1
    `, [refs.outsider])).rows[0];

    assert.equal(payment.status, 'refund_due');
  });

  test('refund history is restricted to the event organizer', async () => {
    await rejects(
      q('otherhost', `
        select * from public.organizer_refund_history($1)
      `, [eventId]),
      /NOT_HOST|42501/
    );

    await rejects(
      q('alice', `
        select * from public.organizer_refund_history($1)
      `, [eventId]),
      /NOT_HOST|42501/
    );

    const ownHistory = await q('otherhost', `
      select * from public.organizer_refund_history($1)
    `, [otherEventId]);

    assert.deepEqual(ownHistory, []);
  });

  test('API roles cannot directly read or write the refund ledger', async () => {
    for (const who of ['host', 'alice', 'anon']) {
      await rejects(
        q(who, `select * from public.ent_refund_records`),
        /permission denied/
      );

      await rejects(
        q(who, `
          insert into public.ent_refund_records
            (payment_reference, event_id, amount_subunits, method, external_reference)
          values ('DIRECT-INSERT', $1, 10000, 'mpesa', 'DIRECT-REF-001')
        `, [eventId]),
        /permission denied/
      );
    }
  });

  test('the legacy refund function is no longer executable by API roles', async () => {
    await rejects(
      q('host', `
        select public.organizer_mark_refunded($1, $2)
      `, [eventId, refs.invalid]),
      /permission denied/
    );

    const payment = (await db.query(`
      select status from public.ent_payments where reference = $1
    `, [refs.invalid])).rows[0];

    assert.equal(payment.status, 'refund_due');
  });

  test('the same settlement cannot be recorded twice', async () => {
    await rejects(
      q('host', `
        select public.organizer_mark_refunded_v2($1, $2, 'mpesa', $3, null)
      `, [eventId, refs.success, 'MPESA-REF-SECOND']),
      /PAYMENT_NOT_FOUND/
    );

    const records = await q('host', `
      select * from public.organizer_refund_history($1)
      where ref = $2
    `, [eventId, refs.success]);

    assert.equal(records.length, 1);
  });
});
