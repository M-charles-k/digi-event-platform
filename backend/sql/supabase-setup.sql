-- =====================================================================================
-- digi: Supabase setup
-- =====================================================================================
-- HOW TO RUN: Supabase dashboard -> SQL Editor -> New query -> paste this whole file -> Run.
-- It is safe to run more than once (every step checks before it changes anything).
--
-- Works on both:
--   * your existing project (tables events, bookings, profiles from the Lovable app): nothing is
--     dropped and no data is removed; it only ADDS columns, functions, policies and a storage bucket.
--   * an empty project: it creates the three tables first.
--
-- What it adds
--   1. bookings.code        a short door code per booking, like ENT-7K2M9Q (also filled in for old bookings)
--   2. bookings.checked_in_at   when the organizer let that booking in
--   3. book_event()         books seats atomically (locks the event, so nobody can book past the limit)
--   4. cancel_booking()     cancels your own booking
--   5. organizer_*()        attendee list, door check-in, sales numbers: each one checks that the caller
--                           really is the organizer of the event, inside the database
--   6. a guard on bookings  so people cannot edit their own price, ticket count or check-in through the API
--   7. row-level security   for events, bookings and profiles
--   8. a public storage bucket "event-images" for event photos (organizers can write only to their own folder)
--   9. roles: everyone is an attendee until an admin approves their request to host; admins are added by you
--      in the SQL editor (backend/sql/make-admin.sql). People who already host are approved automatically.
--
-- Nothing in this file touches your data except: it gives existing bookings a door code,
-- it makes deleting an event also delete that event's bookings (the site already warns about this),
-- and it marks everyone who already owns an event or a host page as an organizer, so they keep hosting.
-- Try it on a copy of the project first if you have real customers.
-- =====================================================================================

begin;

-- -------------------------------------------------------------------------------------
-- 1. Empty project only: create the base tables. (Skipped when public.events already exists.)
-- -------------------------------------------------------------------------------------
do $boot$
begin
  if to_regclass('public.events') is null then
    create table public.profiles (
      id                  uuid primary key references auth.users (id) on delete cascade,
      first_name          text,
      last_name           text,
      phone_number        text,
      bio                 text,
      profile_picture_url text,
      created_at          timestamptz not null default now(),
      updated_at          timestamptz not null default now()
    );

    create table public.events (
      id            uuid primary key default gen_random_uuid(),
      organizer_id  uuid not null references auth.users (id) on delete cascade,
      title         text not null check (char_length(title) between 1 and 255),
      description   text,
      category      text,
      start_date    timestamptz not null,
      end_date      timestamptz not null,
      location      text,
      latitude      double precision,
      longitude     double precision,
      image_url     text,
      max_attendees integer check (max_attendees is null or max_attendees > 0),
      price         numeric(12, 2) not null default 0 check (price >= 0),
      created_at    timestamptz not null default now(),
      updated_at    timestamptz not null default now(),
      check (end_date > start_date)
    );

    create table public.bookings (
      id                  uuid primary key default gen_random_uuid(),
      event_id            uuid not null references public.events (id) on delete cascade,
      user_id             uuid not null references auth.users (id) on delete cascade,
      number_of_attendees integer not null default 1 check (number_of_attendees between 1 and 10),
      total_price         numeric(12, 2) not null default 0,
      booking_status      text not null default 'confirmed' check (booking_status in ('confirmed', 'cancelled')),
      booking_date        timestamptz not null default now(),
      created_at          timestamptz not null default now(),
      updated_at          timestamptz not null default now(),
      unique (event_id, user_id)
    );

    -- Keep updated_at honest.
    create function public.ent_touch_updated_at() returns trigger language plpgsql as $fn$
    begin
      new.updated_at := now();
      return new;
    end
    $fn$;
    create trigger ent_touch_events   before update on public.events   for each row execute function public.ent_touch_updated_at();
    create trigger ent_touch_bookings before update on public.bookings for each row execute function public.ent_touch_updated_at();
    create trigger ent_touch_profiles before update on public.profiles for each row execute function public.ent_touch_updated_at();

    -- A profile row for every new account (name and phone come from the sign-up form).
    create function public.ent_handle_new_user() returns trigger language plpgsql security definer set search_path = public as $fn$
    begin
      insert into public.profiles (id, first_name, last_name, phone_number)
      values (new.id, new.raw_user_meta_data ->> 'first_name', new.raw_user_meta_data ->> 'last_name', new.raw_user_meta_data ->> 'phone_number')
      on conflict (id) do nothing;
      return new;
    end
    $fn$;
    create trigger ent_on_auth_user_created after insert on auth.users for each row execute function public.ent_handle_new_user();
  end if;
end
$boot$;

-- -------------------------------------------------------------------------------------
-- 2. New columns and indexes
-- -------------------------------------------------------------------------------------
alter table public.events   add column if not exists image_url text;
alter table public.events   add column if not exists created_at timestamptz not null default now();
alter table public.bookings add column if not exists code text;
alter table public.bookings add column if not exists checked_in_at timestamptz;
alter table public.bookings add column if not exists hold_expires_at timestamptz; -- seats held while someone pays
alter table public.events   add column if not exists cancelled_at timestamptz;     -- set only by organizer_cancel_event
alter table public.events   add column if not exists cancel_reason text;

-- A booking can be waiting for payment ("pending"). Replace any status check with one that allows it.
do $status$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.bookings'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%booking_status%'
  loop
    execute format('alter table public.bookings drop constraint %I', c.conname);
  end loop;
  alter table public.bookings add constraint bookings_status_check check (booking_status in ('confirmed', 'pending', 'cancelled'));
end
$status$;

-- Payments. Nobody reads these tables directly (no policies, no grants): the functions below are the only way in.
create table if not exists public.ent_payments (
  reference        text primary key,
  booking_id       uuid not null references public.bookings (id) on delete cascade,
  amount_subunits  bigint not null check (amount_subunits > 0),
  currency         text not null default 'KES',
  status           text not null default 'initiated' check (status in ('initiated', 'paid', 'refund_due', 'refunded')),
  created_at       timestamptz not null default now(),
  paid_at          timestamptz
);
create index if not exists ent_payments_booking_idx on public.ent_payments (booking_id);

-- One row holding a hash of the secret that only your server knows. While it exists, paid events can only be
-- booked by paying. See ent_set_payment_secret() below.
create table if not exists public.ent_payment_secret (
  id          integer primary key default 1 check (id = 1),
  secret_hash text not null
);

-- Keeps "updated_at" honest. A fresh project gets this above; a project that already had events and bookings gets it here.
create or replace function public.ent_touch_updated_at() returns trigger language plpgsql as $fn$
begin
  new.updated_at := now();
  return new;
end
$fn$;

-- The public face of a host: the name, picture, description and links shown on their events and their own page.
-- Everything in this table is meant to be public, so anyone can read it; only its owner can write it.
create table if not exists public.organizer_profiles (
  user_id       uuid primary key references auth.users (id) on delete cascade,
  display_name  text not null check (char_length(display_name) between 2 and 80),
  bio           text check (bio is null or char_length(bio) <= 1000),
  logo_url      text check (logo_url is null or char_length(logo_url) <= 2000),
  cover_url     text check (cover_url is null or char_length(cover_url) <= 2000),
  website_url   text check (website_url is null or char_length(website_url) <= 300),
  instagram_url text check (instagram_url is null or char_length(instagram_url) <= 300),
  facebook_url  text check (facebook_url is null or char_length(facebook_url) <= 300),
  x_url         text check (x_url is null or char_length(x_url) <= 300),
  contact_email text check (contact_email is null or char_length(contact_email) <= 120),
  contact_phone text check (contact_phone is null or char_length(contact_phone) <= 30),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
drop trigger if exists ent_touch_organizer_profiles on public.organizer_profiles;
create trigger ent_touch_organizer_profiles before update on public.organizer_profiles for each row execute function public.ent_touch_updated_at();

-- Events people have saved ("heart" on a card). One row per person and event. Each person can only see and change
-- their own rows (policies in section 9), and can keep up to 200.
create table if not exists public.saved_events (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  event_id   uuid not null references public.events (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, event_id)
);
create index if not exists saved_events_event_idx on public.saved_events (event_id);

create or replace function public.ent_limit_saved_events() returns trigger language plpgsql as $fn$
begin
  if (select count(*) from public.saved_events where user_id = new.user_id) >= 200 then
    raise exception 'TOO_MANY_SAVED';
  end if;
  return new;
end
$fn$;
drop trigger if exists ent_limit_saved_events on public.saved_events;
create trigger ent_limit_saved_events before insert on public.saved_events for each row execute function public.ent_limit_saved_events();

create index if not exists events_organizer_idx on public.events (organizer_id);
create index if not exists events_start_idx     on public.events (start_date);
create index if not exists bookings_event_idx   on public.bookings (event_id);
create index if not exists bookings_user_idx    on public.bookings (user_id);

-- Deleting an event removes its bookings (the host form already says so). Constraint name is the one
-- Lovable generated; if yours differs this block does nothing and deletes of booked events will be refused.
do $fk$
begin
  if exists (select 1 from pg_constraint where conname = 'bookings_event_id_fkey' and conrelid = 'public.bookings'::regclass) then
    alter table public.bookings drop constraint bookings_event_id_fkey;
    alter table public.bookings add constraint bookings_event_id_fkey
      foreign key (event_id) references public.events (id) on delete cascade;
  end if;
end
$fk$;

-- One booking per person per event. If your old data already has duplicates this only prints a notice.
do $uq$
begin
  if not exists (
    select 1 from pg_index i where i.indrelid = 'public.bookings'::regclass and i.indisunique
      and (select array_agg(a.attname::text order by a.attname::text) from pg_attribute a
           where a.attrelid = i.indrelid and a.attnum = any (i.indkey)) = array['event_id', 'user_id']
  ) then
    begin
      create unique index bookings_one_per_user_event on public.bookings (event_id, user_id);
    exception when unique_violation then
      raise notice 'Some people already have more than one booking for the same event, so the one-booking-per-person rule was not added. book_event() still handles this safely.';
    end;
  end if;
end
$uq$;

-- -------------------------------------------------------------------------------------
-- 3. Door codes
--    31 characters with no 0/O/1/I/L, so a code read aloud at the door is hard to get wrong.
-- -------------------------------------------------------------------------------------
create or replace function public.generate_booking_code()
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  candidate text;
  i integer;
begin
  loop
    candidate := 'ENT-';
    for i in 1..6 loop
      candidate := candidate || substr(alphabet, 1 + floor(random() * length(alphabet))::integer, 1);
    end loop;
    exit when not exists (select 1 from public.bookings b where b.code = candidate);
  end loop;
  return candidate;
end
$$;

-- Old bookings get a code too.
do $backfill$
declare r record;
begin
  for r in select id from public.bookings where code is null loop
    update public.bookings set code = public.generate_booking_code() where id = r.id;
  end loop;
end
$backfill$;

create unique index if not exists bookings_code_key on public.bookings (code);

-- -------------------------------------------------------------------------------------
-- 4. Counting seats (anyone may see how many are taken; nothing about who)
-- -------------------------------------------------------------------------------------
create or replace function public.event_seats_taken()
returns table (event_id uuid, seats_taken integer)
language sql
stable
security definer
set search_path = public
as $$
  select b.event_id, coalesce(sum(b.number_of_attendees), 0)::integer
  from public.bookings b
  where b.booking_status = 'confirmed' or (b.booking_status = 'pending' and b.hold_expires_at > now())
  group by b.event_id
$$;

create or replace function public.seats_taken(_event_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(b.number_of_attendees), 0)::integer
  from public.bookings b
  where b.event_id = _event_id and (b.booking_status = 'confirmed' or (b.booking_status = 'pending' and b.hold_expires_at > now()))
$$;

-- -------------------------------------------------------------------------------------
-- 5. Booking and cancelling
-- -------------------------------------------------------------------------------------
-- True once a payment secret has been stored: from then on, paid events cannot be booked without paying.
create or replace function public.ent_payments_enabled()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.ent_payment_secret)
$$;

create or replace function public.book_event(_event_id uuid, _quantity integer)
returns public.bookings
language plpgsql
security definer
set search_path = public
as $$
declare
  uid      uuid := auth.uid();
  ev       public.events%rowtype;
  existing public.bookings%rowtype;
  taken    integer;
  result   public.bookings%rowtype;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  if _quantity is null or _quantity < 1 or _quantity > 10 then
    raise exception 'BAD_QUANTITY' using errcode = '22023';
  end if;

  -- Lock the event row so two people booking the last seats cannot both succeed.
  select * into ev from public.events where id = _event_id for update;
  if not found then
    raise exception 'EVENT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if ev.end_date < now() then
    raise exception 'EVENT_ENDED' using errcode = 'P0001';
  end if;
  if ev.cancelled_at is not null then
    raise exception 'EVENT_CANCELLED' using errcode = 'P0001';
  end if;
  if ev.price > 0 and public.ent_payments_enabled() then
    raise exception 'PAYMENT_REQUIRED' using errcode = 'P0001';
  end if;

  select * into existing from public.bookings where event_id = _event_id and user_id = uid
   order by (booking_status = 'confirmed') desc, booking_date desc limit 1;
  if found and existing.booking_status = 'confirmed' then
    raise exception 'ALREADY_BOOKED' using errcode = '23505';
  end if;

  if ev.max_attendees is not null then
    taken := public.seats_taken(_event_id);
    if found and existing.booking_status = 'pending' and existing.hold_expires_at > now() then
      taken := taken - existing.number_of_attendees; -- their own unpaid hold does not count against them
    end if;
    if taken + _quantity > ev.max_attendees then
      raise exception 'SOLD_OUT:%', greatest(ev.max_attendees - taken, 0) using errcode = 'P0001';
    end if;
  end if;

  if found then
    -- Booking again after cancelling re-opens the old row (and keeps its code).
    update public.bookings
       set booking_status = 'confirmed',
           number_of_attendees = _quantity,
           total_price = ev.price * _quantity,
           booking_date = now(),
           checked_in_at = null,
           hold_expires_at = null,
           updated_at = now()
     where id = existing.id
     returning * into result;
  else
    insert into public.bookings (event_id, user_id, number_of_attendees, total_price, booking_status, code)
    values (_event_id, uid, _quantity, ev.price * _quantity, 'confirmed', public.generate_booking_code())
    returning * into result;
  end if;

  return result;
end
$$;

-- Paid events: reserve the seats for 15 minutes while the person pays. Free events never need this.
create or replace function public.hold_event(_event_id uuid, _quantity integer)
returns public.bookings
language plpgsql
security definer
set search_path = public
as $$
declare
  uid      uuid := auth.uid();
  ev       public.events%rowtype;
  existing public.bookings%rowtype;
  taken    integer;
  result   public.bookings%rowtype;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  if _quantity is null or _quantity < 1 or _quantity > 10 then
    raise exception 'BAD_QUANTITY' using errcode = '22023';
  end if;

  select * into ev from public.events where id = _event_id for update;
  if not found then
    raise exception 'EVENT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if ev.end_date < now() then
    raise exception 'EVENT_ENDED' using errcode = 'P0001';
  end if;
  if ev.cancelled_at is not null then
    raise exception 'EVENT_CANCELLED' using errcode = 'P0001';
  end if;
  if ev.price <= 0 then
    raise exception 'PAYMENT_NOT_NEEDED' using errcode = 'P0001';
  end if;

  select * into existing from public.bookings where event_id = _event_id and user_id = uid
   order by (booking_status = 'confirmed') desc, booking_date desc limit 1;
  if found and existing.booking_status = 'confirmed' then
    raise exception 'ALREADY_BOOKED' using errcode = '23505';
  end if;

  if ev.max_attendees is not null then
    taken := public.seats_taken(_event_id);
    if found and existing.booking_status = 'pending' and existing.hold_expires_at > now() then
      taken := taken - existing.number_of_attendees;
    end if;
    if taken + _quantity > ev.max_attendees then
      raise exception 'SOLD_OUT:%', greatest(ev.max_attendees - taken, 0) using errcode = 'P0001';
    end if;
  end if;

  if found then
    update public.bookings
       set booking_status = 'pending',
           number_of_attendees = _quantity,
           total_price = ev.price * _quantity,
           booking_date = now(),
           checked_in_at = null,
           hold_expires_at = now() + interval '15 minutes',
           updated_at = now()
     where id = existing.id
     returning * into result;
  else
    insert into public.bookings (event_id, user_id, number_of_attendees, total_price, booking_status, code, hold_expires_at)
    values (_event_id, uid, _quantity, ev.price * _quantity, 'pending', public.generate_booking_code(), now() + interval '15 minutes')
    returning * into result;
  end if;

  return result;
end
$$;

-- Start a payment attempt for my own unpaid booking. Each attempt gets its own reference.
create or replace function public.begin_payment(_booking_id uuid)
returns table (reference text, amount_subunits bigint, currency text, event_title text, hold_expires_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  b   public.bookings%rowtype;
  ref text;
  amt bigint;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  select * into b from public.bookings x where x.id = _booking_id and x.user_id = uid for update;
  if not found then
    raise exception 'BOOKING_NOT_FOUND' using errcode = 'P0002';
  end if;
  if b.booking_status = 'confirmed' then
    raise exception 'ALREADY_PAID' using errcode = 'P0001';
  end if;
  if b.booking_status <> 'pending' or b.hold_expires_at is null or b.hold_expires_at <= now() then
    raise exception 'HOLD_EXPIRED' using errcode = 'P0001';
  end if;
  amt := round(b.total_price * 100)::bigint;
  if amt <= 0 then
    raise exception 'PAYMENT_NOT_NEEDED' using errcode = 'P0001';
  end if;
  ref := 'ENT' || replace(gen_random_uuid()::text, '-', '');
  insert into public.ent_payments (reference, booking_id, amount_subunits, currency) values (ref, b.id, amt, 'KES');
  return query
    select ref, amt, 'KES'::text, e.title::text, b.hold_expires_at from public.events e where e.id = b.event_id;
end
$$;

-- What I can see about one of my own payment attempts.
create or replace function public.my_payment(_reference text)
returns table (reference text, booking_id uuid, amount_subunits bigint, currency text, status text, event_title text)
language sql
stable
security definer
set search_path = public
as $$
  select p.reference, p.booking_id, p.amount_subunits, p.currency, p.status, e.title::text
    from public.ent_payments p
    join public.bookings b on b.id = p.booking_id
    join public.events e on e.id = b.event_id
   where p.reference = _reference and b.user_id = auth.uid()
$$;

-- Called by your server, once Paystack has confirmed a payment. It needs the secret that only your server knows
-- (stored as a hash by ent_set_payment_secret), so a visitor calling it directly gets nowhere.
create or replace function public.confirm_booking_payment(_reference text, _amount bigint, _currency text, _secret text)
returns table (out_booking_id uuid, out_booking_status text, out_payment_status text)
language plpgsql
security definer
set search_path = public
as $$
declare
  p     public.ent_payments%rowtype;
  b     public.bookings%rowtype;
  ev    public.events%rowtype;
  taken integer;
begin
  if not exists (select 1 from public.ent_payment_secret s
                  where s.secret_hash = encode(sha256(convert_to(coalesce(_secret, ''), 'UTF8')), 'hex')) then
    raise exception 'PAYMENT_SECRET_INVALID' using errcode = '42501';
  end if;

  select * into p from public.ent_payments x where x.reference = _reference for update;
  if not found then
    raise exception 'PAYMENT_NOT_FOUND' using errcode = 'P0002';
  end if;
  select * into b from public.bookings x where x.id = p.booking_id for update;

  -- Asked twice (browser return and webhook both arrive): the second time changes nothing.
  if p.status <> 'initiated' then
    return query select b.id, b.booking_status::text, p.status::text;
    return;
  end if;

  if _amount is distinct from p.amount_subunits or upper(coalesce(_currency, '')) <> p.currency then
    raise exception 'AMOUNT_MISMATCH' using errcode = 'P0001';
  end if;

  select * into ev from public.events x where x.id = b.event_id for update;

  -- Money has arrived. Either the seats can be confirmed, or it is owed back.
  if b.booking_status = 'confirmed' or ev.end_date < now() or ev.cancelled_at is not null or p.amount_subunits <> round(b.total_price * 100)::bigint then
    update public.ent_payments set status = 'refund_due', paid_at = now() where reference = p.reference returning * into p;
    return query select b.id, b.booking_status::text, p.status::text;
    return;
  end if;

  if ev.max_attendees is not null then
    taken := public.seats_taken(b.event_id);
    if b.booking_status = 'pending' and b.hold_expires_at > now() then
      taken := taken - b.number_of_attendees;
    end if;
    if taken + b.number_of_attendees > ev.max_attendees then
      update public.bookings set booking_status = 'cancelled', hold_expires_at = null, updated_at = now() where id = b.id returning * into b;
      update public.ent_payments set status = 'refund_due', paid_at = now() where reference = p.reference returning * into p;
      return query select b.id, b.booking_status::text, p.status::text;
      return;
    end if;
  end if;

  update public.bookings set booking_status = 'confirmed', hold_expires_at = null, updated_at = now() where id = b.id returning * into b;
  update public.ent_payments set status = 'paid', paid_at = now() where reference = p.reference returning * into p;
  return query select b.id, b.booking_status::text, p.status::text;
end
$$;

-- Run once in the SQL editor (never from the app) to turn payments on: select public.ent_set_payment_secret('...');
-- Use the same value as PAYMENTS_DB_SECRET in backend/.env. To turn payments off again: select public.ent_clear_payment_secret();
create or replace function public.ent_set_payment_secret(_secret text)
returns void
language plpgsql
set search_path = public
as $$
begin
  if _secret is null or length(_secret) < 24 then
    raise exception 'The secret must be at least 24 characters.' using errcode = '22023';
  end if;
  insert into public.ent_payment_secret (id, secret_hash)
  values (1, encode(sha256(convert_to(_secret, 'UTF8')), 'hex'))
  on conflict (id) do update set secret_hash = excluded.secret_hash;
end
$$;

create or replace function public.ent_clear_payment_secret()
returns void
language sql
set search_path = public
as $$
  delete from public.ent_payment_secret
$$;

create or replace function public.cancel_booking(_booking_id uuid)
returns public.bookings
language plpgsql
security definer
set search_path = public
as $$
declare
  uid    uuid := auth.uid();
  b      public.bookings%rowtype;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  select * into b from public.bookings where id = _booking_id and user_id = uid for update;
  if not found then
    raise exception 'BOOKING_NOT_FOUND' using errcode = 'P0002';
  end if;
  if b.checked_in_at is not null then
    raise exception 'ALREADY_CHECKED_IN' using errcode = 'P0001';
  end if;
  update public.bookings set booking_status = 'cancelled', updated_at = now() where id = b.id returning * into b;
  return b;
end
$$;

-- -------------------------------------------------------------------------------------
-- 6. Organizer tools. Every function checks, inside the database, that the caller hosts the event.
-- -------------------------------------------------------------------------------------
create or replace function public.ent_assert_host(_event_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  if not exists (select 1 from public.events e where e.id = _event_id) then
    raise exception 'EVENT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.events e where e.id = _event_id and e.organizer_id = auth.uid()) then
    raise exception 'NOT_HOST' using errcode = '42501';
  end if;
  -- Owning the event is not enough: the person must still be an approved organizer (see section 8b).
  if not public.ent_can_host() then
    raise exception 'NOT_HOST' using errcode = '42501';
  end if;
end
$$;

-- Door staff: people a host invites to check guests in. Nobody reads these tables directly (no policies, no grants);
-- everything goes through the functions below, which run with the owner's rights and check who is asking.
create table if not exists public.event_staff (
  event_id uuid not null references public.events (id) on delete cascade,
  user_id  uuid not null references auth.users (id) on delete cascade,
  label    text,
  added_at timestamptz not null default now(),
  primary key (event_id, user_id)
);

-- An invite is bound to one email address and works once, for seven days. Only a hash of its secret is stored.
create table if not exists public.event_staff_invites (
  id         uuid primary key default gen_random_uuid(),
  event_id   uuid not null references public.events (id) on delete cascade,
  email      text not null,
  label      text,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists event_staff_invites_event_idx on public.event_staff_invites (event_id);

-- 'host', 'staff' or null for the person asking.
create or replace function public.ent_door_role(_event_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when exists (select 1 from public.events e where e.id = _event_id and e.organizer_id = auth.uid()) then 'host'
    when exists (select 1 from public.event_staff s where s.event_id = _event_id and s.user_id = auth.uid()) then 'staff'
  end
$$;

create or replace function public.ent_assert_door(_event_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  if not exists (select 1 from public.events e where e.id = _event_id) then
    raise exception 'EVENT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if public.ent_door_role(_event_id) is null then
    raise exception 'NOT_DOOR_STAFF' using errcode = '42501';
  end if;
end
$$;

create or replace function public.organizer_attendees(_event_id uuid)
returns table (
  booking_id          uuid,
  first_name          text,
  last_name           text,
  email               text,
  number_of_attendees integer,
  total_price         numeric,
  booking_status      text,
  booking_date        timestamptz,
  code                text,
  checked_in_at       timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_host(_event_id);
  return query
    select b.id,
           coalesce(p.first_name, u.raw_user_meta_data ->> 'first_name', '')::text,
           coalesce(p.last_name,  u.raw_user_meta_data ->> 'last_name',  '')::text,
           coalesce(u.email, '')::text,
           b.number_of_attendees::integer,
           b.total_price::numeric,
           b.booking_status::text,
           b.booking_date,
           b.code::text,
           b.checked_in_at
      from public.bookings b
      join auth.users u on u.id = b.user_id
      left join public.profiles p on p.id = b.user_id
     where b.event_id = _event_id and b.booking_status = 'confirmed'
     order by b.booking_date asc;
end
$$;

create or replace function public.organizer_check_in(_event_id uuid, _code text)
returns table (
  booking_id          uuid,
  first_name          text,
  last_name           text,
  number_of_attendees integer,
  code                text,
  checked_in_at       timestamptz,
  was_already_in      boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  b       public.bookings%rowtype;
  already boolean;
  fn      text;
  ln      text;
begin
  perform public.ent_assert_door(_event_id);

  select * into b from public.bookings x
   where x.event_id = _event_id and x.code = upper(btrim(_code)) for update;
  if not found then
    raise exception 'BOOKING_NOT_FOUND' using errcode = 'P0002';
  end if;
  if b.booking_status <> 'confirmed' then
    raise exception 'BOOKING_CANCELLED' using errcode = 'P0001';
  end if;

  already := b.checked_in_at is not null;
  if not already then
    update public.bookings set checked_in_at = now(), updated_at = now() where id = b.id returning * into b;
  end if;

  select coalesce(p.first_name, u.raw_user_meta_data ->> 'first_name', ''), coalesce(p.last_name, u.raw_user_meta_data ->> 'last_name', '')
    into fn, ln
    from auth.users u left join public.profiles p on p.id = u.id where u.id = b.user_id;

  return query select b.id, fn, ln, b.number_of_attendees::integer, b.code::text, b.checked_in_at, already;
end
$$;

create or replace function public.organizer_undo_check_in(_event_id uuid, _booking_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_door(_event_id);
  update public.bookings set checked_in_at = null, updated_at = now()
   where id = _booking_id and event_id = _event_id;
  if not found then
    raise exception 'BOOKING_NOT_FOUND' using errcode = 'P0002';
  end if;
end
$$;

-- One row per event you host: tickets sold, income, and how many people are already inside.
create or replace function public.organizer_event_stats()
returns table (
  event_id       uuid,
  tickets_sold   integer,
  bookings_count integer,
  revenue        numeric,
  checked_in     integer
)
language sql
stable
security definer
set search_path = public
as $$
  select e.id,
         coalesce(sum(b.number_of_attendees) filter (where b.booking_status = 'confirmed'), 0)::integer,
         (count(b.id) filter (where b.booking_status = 'confirmed'))::integer,
         coalesce(sum(b.total_price) filter (where b.booking_status = 'confirmed'), 0)::numeric,
         coalesce(sum(b.number_of_attendees) filter (where b.booking_status = 'confirmed' and b.checked_in_at is not null), 0)::integer
    from public.events e
    left join public.bookings b on b.event_id = e.id
   where e.organizer_id = auth.uid()
   group by e.id
$$;

-- Tickets and income per day (Nairobi time) over the last N days, across all your events.
create or replace function public.organizer_sales_by_day(_days integer default 14)
returns table (day date, tickets integer, revenue numeric)
language sql
stable
security definer
set search_path = public
as $$
  select (b.booking_date at time zone 'Africa/Nairobi')::date as day,
         sum(b.number_of_attendees)::integer,
         coalesce(sum(b.total_price), 0)::numeric
    from public.bookings b
    join public.events e on e.id = b.event_id
   where e.organizer_id = auth.uid()
     and b.booking_status = 'confirmed'
     and (b.booking_date at time zone 'Africa/Nairobi')::date >= ((now() at time zone 'Africa/Nairobi')::date - (greatest(least(coalesce(_days, 14), 90), 1) - 1))
   group by 1
   order by 1
$$;

-- -------------------------------------------------------------------------------------
-- 6b. Door staff. The host's own guest list stays host-only; staff see names, ticket counts and who is in.
-- -------------------------------------------------------------------------------------
create or replace function public.door_events()
returns table (event_id uuid, title text, start_date timestamptz, end_date timestamptz, location text, role text)
language sql
stable
security definer
set search_path = public
as $$
  select e.id, e.title::text, e.start_date, e.end_date, e.location::text, 'host'::text
    from public.events e
   where e.organizer_id = auth.uid() and e.end_date > now() - interval '1 day'
  union all
  select e.id, e.title::text, e.start_date, e.end_date, e.location::text, 'staff'::text
    from public.event_staff s join public.events e on e.id = s.event_id
   where s.user_id = auth.uid() and e.end_date > now() - interval '1 day'
  order by 3
$$;

create or replace function public.door_event(_event_id uuid)
returns table (event_id uuid, title text, start_date timestamptz, end_date timestamptz, location text, role text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_door(_event_id);
  return query
    select e.id, e.title::text, e.start_date, e.end_date, e.location::text, public.ent_door_role(_event_id)
      from public.events e where e.id = _event_id;
end
$$;

create or replace function public.door_guests(_event_id uuid)
returns table (booking_id uuid, first_name text, last_name text, number_of_attendees integer, checked_in_at timestamptz)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_door(_event_id);
  return query
    select b.id,
           coalesce(p.first_name, u.raw_user_meta_data ->> 'first_name', '')::text,
           coalesce(p.last_name,  u.raw_user_meta_data ->> 'last_name',  '')::text,
           b.number_of_attendees::integer,
           b.checked_in_at
      from public.bookings b
      join auth.users u on u.id = b.user_id
      left join public.profiles p on p.id = b.user_id
     where b.event_id = _event_id and b.booking_status = 'confirmed'
     order by b.booking_date asc;
end
$$;

-- Check in by choosing a name from the list (for guests who lost their ticket).
create or replace function public.door_check_in_booking(_event_id uuid, _booking_id uuid)
returns table (
  booking_id          uuid,
  first_name          text,
  last_name           text,
  number_of_attendees integer,
  code                text,
  checked_in_at       timestamptz,
  was_already_in      boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  found_code text;
begin
  perform public.ent_assert_door(_event_id);
  select b.code into found_code from public.bookings b where b.id = _booking_id and b.event_id = _event_id;
  if found_code is null then
    raise exception 'BOOKING_NOT_FOUND' using errcode = 'P0002';
  end if;
  return query select * from public.organizer_check_in(_event_id, found_code);
end
$$;

-- Host only: who is on the door team, and which invites are still open.
create or replace function public.organizer_staff(_event_id uuid)
returns table (kind text, member_id uuid, email text, first_name text, last_name text, label text, added_at timestamptz, expires_at timestamptz)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_host(_event_id);
  return query
    select 'staff'::text, s.user_id, coalesce(u.email, '')::text,
           coalesce(p.first_name, u.raw_user_meta_data ->> 'first_name', '')::text,
           coalesce(p.last_name,  u.raw_user_meta_data ->> 'last_name',  '')::text,
           s.label::text, s.added_at, null::timestamptz
      from public.event_staff s
      join auth.users u on u.id = s.user_id
      left join public.profiles p on p.id = s.user_id
     where s.event_id = _event_id
    union all
    select 'invite'::text, i.id, i.email::text, ''::text, ''::text, i.label::text, i.created_at, i.expires_at
      from public.event_staff_invites i
     where i.event_id = _event_id and i.expires_at > now()
    order by 1, 7;
end
$$;

-- Returns the invite's secret once. Only its hash is kept, so it cannot be looked up again later.
create or replace function public.organizer_create_staff_invite(_event_id uuid, _email text, _label text default null)
returns table (invite_id uuid, invite_token text, invite_email text, invite_label text, invite_expires_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  clean_email text := lower(btrim(coalesce(_email, '')));
  clean_label text := nullif(left(btrim(coalesce(_label, '')), 60), '');
  secret      text;
  new_id      uuid;
  expiry      timestamptz := now() + interval '7 days';
begin
  perform public.ent_assert_host(_event_id);
  if clean_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or length(clean_email) > 254 then
    raise exception 'BAD_EMAIL' using errcode = '22023';
  end if;
  if (select count(*) from public.event_staff s where s.event_id = _event_id) >= 20 then
    raise exception 'TOO_MANY_STAFF' using errcode = 'P0001';
  end if;
  -- A new invite for the same address replaces the old one.
  delete from public.event_staff_invites i where i.event_id = _event_id and i.email = clean_email;
  if (select count(*) from public.event_staff_invites i where i.event_id = _event_id and i.expires_at > now()) >= 25 then
    raise exception 'TOO_MANY_INVITES' using errcode = 'P0001';
  end if;
  secret := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.event_staff_invites (event_id, email, label, token_hash, expires_at)
  values (_event_id, clean_email, clean_label, encode(sha256(convert_to(secret, 'UTF8')), 'hex'), expiry)
  returning id into new_id;
  return query select new_id, secret, clean_email, clean_label, expiry;
end
$$;

create or replace function public.organizer_revoke_staff_invite(_event_id uuid, _invite_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_host(_event_id);
  delete from public.event_staff_invites i where i.id = _invite_id and i.event_id = _event_id;
  if not found then
    raise exception 'INVITE_NOT_FOUND' using errcode = 'P0002';
  end if;
end
$$;

create or replace function public.organizer_remove_staff(_event_id uuid, _user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_host(_event_id);
  delete from public.event_staff s where s.event_id = _event_id and s.user_id = _user_id;
  if not found then
    raise exception 'STAFF_NOT_FOUND' using errcode = 'P0002';
  end if;
end
$$;

-- What the invite page shows before the person signs in: the event and a hint of the address it was sent to.
create or replace function public.staff_invite_preview(_token text)
returns table (event_title text, event_start timestamptz, event_location text, email_hint text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  inv public.event_staff_invites%rowtype;
begin
  select * into inv from public.event_staff_invites i
   where i.token_hash = encode(sha256(convert_to(coalesce(_token, ''), 'UTF8')), 'hex') and i.expires_at > now();
  if not found then
    raise exception 'INVITE_INVALID' using errcode = 'P0002';
  end if;
  return query
    select e.title::text, e.start_date, e.location::text, (left(inv.email, 1) || '***' || substring(inv.email from '@.*$'))::text
      from public.events e where e.id = inv.event_id;
end
$$;

-- The signed-in person's address must be the one the invite was sent to. The invite is used up.
create or replace function public.staff_accept_invite(_token text)
returns table (ev_id uuid, ev_title text)
language plpgsql
security definer
set search_path = public
as $$
declare
  inv public.event_staff_invites%rowtype;
  me  text;
begin
  if auth.uid() is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  select * into inv from public.event_staff_invites i
   where i.token_hash = encode(sha256(convert_to(coalesce(_token, ''), 'UTF8')), 'hex') and i.expires_at > now()
   for update;
  if not found then
    raise exception 'INVITE_INVALID' using errcode = 'P0002';
  end if;
  select lower(u.email) into me from auth.users u where u.id = auth.uid();
  if me is distinct from inv.email then
    raise exception 'INVITE_EMAIL_MISMATCH' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events e where e.id = inv.event_id and e.organizer_id = auth.uid()) then
    insert into public.event_staff (event_id, user_id, label) values (inv.event_id, auth.uid(), inv.label)
    on conflict (event_id, user_id) do update set label = coalesce(excluded.label, public.event_staff.label);
  end if;
  delete from public.event_staff_invites i where i.id = inv.id;
  return query select e.id, e.title::text from public.events e where e.id = inv.event_id;
end
$$;

-- -------------------------------------------------------------------------------------
-- 7. Guard: people cannot tamper with their own bookings through the public API.
--    Calls that come through book_event()/cancel_booking() run as the function owner and pass straight through.
-- -------------------------------------------------------------------------------------
create or replace function public.bookings_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  ev public.events%rowtype;
begin
  -- Trusted callers (the functions above, the dashboard, the service key): just make sure there is a code.
  if current_user not in ('anon', 'authenticated') then
    if tg_op = 'INSERT' and new.code is null then
      new.code := public.generate_booking_code();
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- A direct insert (for example from an older front end) is accepted, but the numbers are ours, not theirs.
    select * into ev from public.events where id = new.event_id;
    if not found then
      raise exception 'EVENT_NOT_FOUND' using errcode = 'P0002';
    end if;
    if ev.end_date < now() then
      raise exception 'EVENT_ENDED' using errcode = 'P0001';
    end if;
    if ev.cancelled_at is not null then
      raise exception 'EVENT_CANCELLED' using errcode = 'P0001';
    end if;
    if ev.price > 0 and public.ent_payments_enabled() then
      raise exception 'PAYMENT_REQUIRED' using errcode = 'P0001';
    end if;
    if new.number_of_attendees is null or new.number_of_attendees < 1 or new.number_of_attendees > 10 then
      raise exception 'BAD_QUANTITY' using errcode = '22023';
    end if;
    if ev.max_attendees is not null and public.seats_taken(new.event_id) + new.number_of_attendees > ev.max_attendees then
      raise exception 'SOLD_OUT:%', greatest(ev.max_attendees - public.seats_taken(new.event_id), 0) using errcode = 'P0001';
    end if;
    new.booking_status := 'confirmed';
    new.total_price    := ev.price * new.number_of_attendees;
    new.checked_in_at  := null;
    new.hold_expires_at := null;
    new.code           := public.generate_booking_code();
    return new;
  end if;

  -- A direct update may only cancel a booking that is confirmed or waiting for payment. Nothing else about it can change.
  if new.event_id is distinct from old.event_id
     or new.user_id is distinct from old.user_id
     or new.number_of_attendees is distinct from old.number_of_attendees
     or new.total_price is distinct from old.total_price
     or new.booking_date is distinct from old.booking_date
     or new.code is distinct from old.code
     or new.checked_in_at is distinct from old.checked_in_at
     or new.hold_expires_at is distinct from old.hold_expires_at
     or (new.booking_status is distinct from old.booking_status
         and not (old.booking_status in ('confirmed', 'pending') and new.booking_status = 'cancelled'))
  then
    raise exception 'BOOKING_UPDATE_NOT_ALLOWED' using errcode = '42501';
  end if;
  return new;
end
$$;

-- Cancelling a paid booking, by any route, puts the money on the host's "refunds to send" list.
create or replace function public.bookings_refund_on_cancel()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.booking_status = 'confirmed' and new.booking_status = 'cancelled' then
    update public.ent_payments set status = 'refund_due' where booking_id = new.id and status = 'paid';
  end if;
  return null;
end
$$;

drop trigger if exists ent_bookings_refund on public.bookings;
create trigger ent_bookings_refund
  after update on public.bookings
  for each row execute function public.bookings_refund_on_cancel();

-- An event with money attached cannot be deleted, or the record of who is owed what would go with it.
create or replace function public.events_block_delete_with_payments()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.ent_payments p join public.bookings b on b.id = p.booking_id
              where b.event_id = old.id and p.status in ('paid', 'refund_due')) then
    raise exception 'HAS_PAYMENTS' using errcode = 'P0001';
  end if;
  return old;
end
$$;

drop trigger if exists ent_events_block_delete on public.events;
create trigger ent_events_block_delete
  before delete on public.events
  for each row execute function public.events_block_delete_with_payments();

-- Host only: payments that have to go back to guests (someone cancelled a paid booking, or paid after the seats were gone).
create or replace function public.organizer_refunds(_event_id uuid)
returns table (ref text, first_name text, last_name text, email text, amount numeric, paid_at timestamptz)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_host(_event_id);
  return query
    select p.reference,
           coalesce(pr.first_name, u.raw_user_meta_data ->> 'first_name', '')::text,
           coalesce(pr.last_name,  u.raw_user_meta_data ->> 'last_name',  '')::text,
           coalesce(u.email, '')::text,
           (p.amount_subunits / 100.0)::numeric,
           p.paid_at
      from public.ent_payments p
      join public.bookings b on b.id = p.booking_id
      join auth.users u on u.id = b.user_id
      left join public.profiles pr on pr.id = b.user_id
     where b.event_id = _event_id and p.status = 'refund_due'
     order by p.paid_at;
end
$$;

create or replace function public.organizer_mark_refunded(_event_id uuid, _reference text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r     record;
  title text;
begin
  perform public.ent_assert_host(_event_id);
  update public.ent_payments p set status = 'refunded'
    from public.bookings b
   where p.booking_id = b.id and b.event_id = _event_id and p.reference = _reference and p.status = 'refund_due'
  returning b.user_id as uid, p.amount_subunits as subunits into r;
  if not found then
    raise exception 'PAYMENT_NOT_FOUND' using errcode = 'P0002';
  end if;
  select e.title into title from public.events e where e.id = _event_id;
  perform public.ent_notify(r.uid, 'refund_sent', 'Your refund has been sent',
    'The host of ' || title || ' sent your refund of KSh ' || trim(to_char(r.subunits / 100.0, 'FM999,999,990')) || '. It can take a little while to reach your account.',
    '/bookings', _event_id, auth.uid());
end
$$;

drop trigger if exists ent_bookings_guard on public.bookings;
create trigger ent_bookings_guard
  before insert or update on public.bookings
  for each row execute function public.bookings_guard();

-- -------------------------------------------------------------------------------------
-- 8. Who may call what
--    New functions start with no access; each grant below is deliberate.
-- -------------------------------------------------------------------------------------
revoke all on function public.generate_booking_code()           from public, anon, authenticated;
revoke all on function public.ent_assert_host(uuid)             from public, anon, authenticated;
revoke all on function public.event_seats_taken()               from public, anon, authenticated;
revoke all on function public.seats_taken(uuid)                 from public, anon, authenticated;
revoke all on function public.book_event(uuid, integer)         from public, anon, authenticated;
revoke all on function public.cancel_booking(uuid)              from public, anon, authenticated;
revoke all on function public.organizer_attendees(uuid)         from public, anon, authenticated;
revoke all on function public.organizer_check_in(uuid, text)    from public, anon, authenticated;
revoke all on function public.organizer_undo_check_in(uuid, uuid) from public, anon, authenticated;
revoke all on function public.organizer_event_stats()           from public, anon, authenticated;
revoke all on function public.organizer_sales_by_day(integer)   from public, anon, authenticated;
revoke all on function public.ent_door_role(uuid)               from public, anon, authenticated;
revoke all on function public.ent_assert_door(uuid)             from public, anon, authenticated;
revoke all on function public.door_events()                     from public, anon, authenticated;
revoke all on function public.door_event(uuid)                  from public, anon, authenticated;
revoke all on function public.door_guests(uuid)                 from public, anon, authenticated;
revoke all on function public.door_check_in_booking(uuid, uuid) from public, anon, authenticated;
revoke all on function public.organizer_staff(uuid)             from public, anon, authenticated;
revoke all on function public.organizer_create_staff_invite(uuid, text, text) from public, anon, authenticated;
revoke all on function public.organizer_revoke_staff_invite(uuid, uuid) from public, anon, authenticated;
revoke all on function public.organizer_remove_staff(uuid, uuid) from public, anon, authenticated;
revoke all on function public.staff_invite_preview(text)        from public, anon, authenticated;
revoke all on function public.staff_accept_invite(text)         from public, anon, authenticated;
revoke all on function public.ent_payments_enabled()            from public, anon, authenticated;
revoke all on function public.ent_limit_saved_events()          from public, anon, authenticated;
revoke all on function public.hold_event(uuid, integer)         from public, anon, authenticated;
revoke all on function public.begin_payment(uuid)               from public, anon, authenticated;
revoke all on function public.my_payment(text)                  from public, anon, authenticated;
revoke all on function public.confirm_booking_payment(text, bigint, text, text) from public, anon, authenticated;
revoke all on function public.organizer_refunds(uuid)           from public, anon, authenticated;
revoke all on function public.organizer_mark_refunded(uuid, text) from public, anon, authenticated;
revoke all on function public.ent_set_payment_secret(text)      from public, anon, authenticated;
revoke all on function public.ent_clear_payment_secret()        from public, anon, authenticated;

-- The booking guard and the booking-code generator run for the caller, so they need to be callable by the API roles.
grant execute on function public.generate_booking_code()        to anon, authenticated;
grant execute on function public.seats_taken(uuid)              to anon, authenticated;
grant execute on function public.event_seats_taken()            to anon, authenticated;
grant execute on function public.book_event(uuid, integer)      to authenticated;
grant execute on function public.cancel_booking(uuid)           to authenticated;
grant execute on function public.organizer_attendees(uuid)      to authenticated;
grant execute on function public.organizer_check_in(uuid, text) to authenticated;
grant execute on function public.organizer_undo_check_in(uuid, uuid) to authenticated;
grant execute on function public.organizer_event_stats()        to authenticated;
grant execute on function public.organizer_sales_by_day(integer) to authenticated;
grant execute on function public.door_events()                     to authenticated;
grant execute on function public.door_event(uuid)                  to authenticated;
grant execute on function public.door_guests(uuid)                 to authenticated;
grant execute on function public.door_check_in_booking(uuid, uuid) to authenticated;
grant execute on function public.organizer_staff(uuid)            to authenticated;
grant execute on function public.organizer_create_staff_invite(uuid, text, text) to authenticated;
grant execute on function public.organizer_revoke_staff_invite(uuid, uuid) to authenticated;
grant execute on function public.organizer_remove_staff(uuid, uuid) to authenticated;
grant execute on function public.staff_invite_preview(text)       to anon, authenticated;
grant execute on function public.staff_accept_invite(text)        to authenticated;
grant execute on function public.ent_payments_enabled()           to anon, authenticated;
grant execute on function public.hold_event(uuid, integer)        to authenticated;
grant execute on function public.begin_payment(uuid)              to authenticated;
grant execute on function public.my_payment(text)                 to authenticated;
grant execute on function public.confirm_booking_payment(text, bigint, text, text) to anon, authenticated;
grant execute on function public.organizer_refunds(uuid)          to authenticated;
grant execute on function public.organizer_mark_refunded(uuid, text) to authenticated;
-- ent_set_payment_secret and ent_clear_payment_secret are for you, in the SQL editor. The app cannot call them.
-- ent_assert_host, ent_assert_door and ent_door_role are only called from inside the functions above (which run as their owner).

-- -------------------------------------------------------------------------------------
-- 8b. Roles, host applications and the admin area
--     Everyone is an attendee until the database says otherwise. "organizer" and "admin" are rows in user_roles,
--     and only the functions below (or you, in the SQL editor) can write them: nobody can change their own role
--     through the API. People who already had events or a host page before this section ran keep hosting
--     (they are added as organizers first, below), so nothing that works today stops working.
-- -------------------------------------------------------------------------------------
create table if not exists public.user_roles (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  role       text not null check (role in ('organizer', 'admin')),
  granted_at timestamptz not null default now(),
  granted_by uuid references auth.users (id) on delete set null
);

-- A request to become a host. One waiting request per person; a rejected person may apply again.
create table if not exists public.organizer_applications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  brand_name  text not null check (char_length(brand_name) between 2 and 80),
  about       text not null check (char_length(about) between 20 and 1000),
  event_types text check (event_types is null or char_length(event_types) <= 200),
  website_url   text check (website_url is null or char_length(website_url) <= 300),
  instagram_url text check (instagram_url is null or char_length(instagram_url) <= 300),
  phone       text check (phone is null or char_length(phone) <= 30),
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  admin_note  text check (admin_note is null or char_length(admin_note) <= 500),
  created_at  timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users (id) on delete set null
);
create unique index if not exists organizer_applications_one_pending on public.organizer_applications (user_id) where status = 'pending';
create index if not exists organizer_applications_status_idx on public.organizer_applications (status, created_at desc);

-- What admins did, newest last. Only admins can read it (through admin_activity()).
create table if not exists public.admin_audit (
  id          bigint generated always as identity primary key,
  admin_id    uuid references auth.users (id) on delete set null,
  action      text not null,
  target_user uuid,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

-- Nobody reads these tables directly: no policies and no table privileges, only the functions below.
alter table public.user_roles              enable row level security;
alter table public.organizer_applications  enable row level security;
alter table public.admin_audit             enable row level security;
revoke all on public.user_roles, public.organizer_applications, public.admin_audit from anon, authenticated;

-- A town or area for each attendee ("Near you" on the home page uses it).
do $loc$
begin
  if to_regclass('public.profiles') is not null then
    alter table public.profiles add column if not exists location text;
    if not exists (select 1 from pg_constraint where conname = 'profiles_location_len' and conrelid = 'public.profiles'::regclass) then
      alter table public.profiles add constraint profiles_location_len check (location is null or char_length(location) <= 80);
    end if;
  end if;
end
$loc$;

-- Everyone who already hosts keeps hosting: anyone with an event or a host page becomes an organizer.
-- This runs before the policies below are tightened, and never removes or changes an existing role.
insert into public.user_roles (user_id, role)
select u.id, 'organizer'
  from auth.users u
 where exists (select 1 from public.events e where e.organizer_id = u.id)
    or exists (select 1 from public.organizer_profiles p where p.user_id = u.id)
on conflict (user_id) do nothing;

-- Used by the policies below and by the checks in the organizer functions. Says only whether the caller may host.
create or replace function public.ent_can_host()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.user_roles r where r.user_id = auth.uid() and r.role in ('organizer', 'admin'))
$$;

create or replace function public.ent_role_of(_user_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select r.role from public.user_roles r where r.user_id = _user_id), 'attendee')
$$;

create or replace function public.ent_assert_admin()
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  if public.ent_role_of(auth.uid()) <> 'admin' then
    raise exception 'NOT_ADMIN' using errcode = '42501';
  end if;
end
$$;

-- "attendee", "organizer" or "admin" for the signed-in person.
create or replace function public.my_role()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  return public.ent_role_of(auth.uid());
end
$$;

-- Ask to become a host. A person who already hosts, or who already has a request waiting, cannot send another.
create or replace function public.apply_organizer(_brand_name text, _about text, _event_types text, _website_url text, _instagram_url text, _phone text)
returns setof public.organizer_applications
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  app public.organizer_applications;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  if public.ent_can_host() then
    raise exception 'ALREADY_ORGANIZER' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.organizer_applications a where a.user_id = uid and a.status = 'pending') then
    raise exception 'APPLICATION_PENDING' using errcode = 'P0001';
  end if;
  if (select count(*) from public.organizer_applications a where a.user_id = uid and a.created_at > now() - interval '1 day') >= 3 then
    raise exception 'TOO_MANY_APPLICATIONS' using errcode = 'P0001';
  end if;
  _brand_name := btrim(coalesce(_brand_name, ''));
  _about      := btrim(coalesce(_about, ''));
  if char_length(_brand_name) < 2 or char_length(_brand_name) > 80 then
    raise exception 'BAD_BRAND_NAME' using errcode = '22023';
  end if;
  if char_length(_about) < 20 or char_length(_about) > 1000 then
    raise exception 'BAD_ABOUT' using errcode = '22023';
  end if;
  insert into public.organizer_applications (user_id, brand_name, about, event_types, website_url, instagram_url, phone)
  values (uid, _brand_name, _about, nullif(btrim(_event_types), ''), nullif(btrim(_website_url), ''), nullif(btrim(_instagram_url), ''), nullif(btrim(_phone), ''))
  returning * into app;
  return next app;
  return;
end
$$;

-- My latest request (none yet: no rows).
create or replace function public.my_application()
returns setof public.organizer_applications
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  return query select a.* from public.organizer_applications a where a.user_id = auth.uid() order by a.created_at desc limit 1;
end
$$;

-- Admin only: requests waiting for a decision (_status = 'pending'), or 'approved', 'rejected', 'all'.
create or replace function public.admin_list_applications(_status text default 'pending', _limit integer default 100)
returns table (
  id uuid, user_id uuid, email text, first_name text, last_name text, brand_name text, about text, event_types text,
  website_url text, instagram_url text, phone text, status text, admin_note text, created_at timestamptz, reviewed_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_admin();
  return query
    select a.id, a.user_id, u.email::text, coalesce(u.raw_user_meta_data ->> 'first_name', ''), coalesce(u.raw_user_meta_data ->> 'last_name', ''),
           a.brand_name, a.about, a.event_types, a.website_url, a.instagram_url, a.phone, a.status, a.admin_note, a.created_at, a.reviewed_at
      from public.organizer_applications a
      left join auth.users u on u.id = a.user_id
     where _status = 'all' or a.status = _status
     order by (a.status = 'pending') desc, a.created_at desc
     limit greatest(1, least(coalesce(_limit, 100), 200));
end
$$;

-- Admin only: approve or reject a waiting request. Approving makes the person an organizer and gives them a host page
-- (from what they wrote), which they can then edit. Rejecting needs a reason, which the applicant sees.
create or replace function public.admin_review_application(_id uuid, _decision text, _note text default null)
returns setof public.organizer_applications
language plpgsql
security definer
set search_path = public
as $$
declare
  app public.organizer_applications;
  note text := nullif(btrim(coalesce(_note, '')), '');
begin
  perform public.ent_assert_admin();
  if _decision not in ('approved', 'rejected') then
    raise exception 'BAD_DECISION' using errcode = '22023';
  end if;
  select * into app from public.organizer_applications a where a.id = _id for update;
  if not found then
    raise exception 'APPLICATION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if app.status <> 'pending' then
    raise exception 'ALREADY_REVIEWED' using errcode = 'P0001';
  end if;
  if _decision = 'rejected' and note is null then
    raise exception 'NOTE_REQUIRED' using errcode = '22023';
  end if;
  if note is not null and char_length(note) > 500 then
    raise exception 'NOTE_TOO_LONG' using errcode = '22023';
  end if;

  update public.organizer_applications
     set status = _decision, admin_note = note, reviewed_at = now(), reviewed_by = auth.uid()
   where id = _id
   returning * into app;

  if _decision = 'approved' then
    insert into public.user_roles (user_id, role, granted_by) values (app.user_id, 'organizer', auth.uid())
    on conflict (user_id) do nothing; -- someone who is already an admin stays an admin
    insert into public.organizer_profiles (user_id, display_name, bio, website_url, instagram_url, contact_phone)
    values (app.user_id, app.brand_name, app.about, app.website_url, app.instagram_url, app.phone)
    on conflict (user_id) do nothing;
  end if;

  insert into public.admin_audit (admin_id, action, target_user, detail)
  values (auth.uid(), 'application_' || _decision, app.user_id, jsonb_build_object('application_id', app.id, 'brand_name', app.brand_name));

  perform public.ent_notify(app.user_id, 'request_decided',
    case when _decision = 'approved' then 'You are now a host on digi' else 'An update on your host request' end,
    case when _decision = 'approved' then 'Your request was approved. Open Organize to create your first event.'
         else 'Your request was not approved this time. ' || coalesce(note, '') end,
    case when _decision = 'approved' then '/organize' else '/become-organizer' end, null, auth.uid());

  return next app;
  return;
end
$$;

-- Admin only: find people by email or name.
drop function if exists public.admin_list_users(text, integer);
create function public.admin_list_users(_q text default null, _limit integer default 50)
returns table (id uuid, email text, first_name text, last_name text, role text, approved boolean)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  needle text := lower(btrim(coalesce(_q, '')));
begin
  perform public.ent_assert_admin();
  return query
    select u.id, u.email::text, coalesce(u.raw_user_meta_data ->> 'first_name', ''), coalesce(u.raw_user_meta_data ->> 'last_name', ''),
           public.ent_role_of(u.id),
           public.host_is_approved(u.id)
      from auth.users u
     where needle = ''
        or position(needle in lower(coalesce(u.email, ''))) > 0
        or position(needle in lower(coalesce(u.raw_user_meta_data ->> 'first_name', '') || ' ' || coalesce(u.raw_user_meta_data ->> 'last_name', ''))) > 0
     order by (public.ent_role_of(u.id) = 'attendee'), lower(coalesce(u.email, ''))
     limit greatest(1, least(coalesce(_limit, 50), 100));
end
$$;

-- Admin only: make someone an organizer, or take that away. It never changes an admin and never your own role.
-- (Admins are added and removed by you in the SQL editor: see ent_grant_admin() and ent_revoke_admin() below.)
create or replace function public.admin_set_role(_user_id uuid, _role text)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_admin();
  if _user_id = auth.uid() then
    raise exception 'CANNOT_CHANGE_SELF' using errcode = 'P0001';
  end if;
  if _role not in ('organizer', 'attendee') then
    raise exception 'BAD_ROLE' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = _user_id) then
    raise exception 'USER_NOT_FOUND' using errcode = 'P0002';
  end if;
  if public.ent_role_of(_user_id) = 'admin' then
    raise exception 'CANNOT_CHANGE_ADMIN' using errcode = 'P0001';
  end if;
  if _role = 'organizer' then
    insert into public.user_roles (user_id, role, granted_by) values (_user_id, 'organizer', auth.uid())
    on conflict (user_id) do update set role = 'organizer', granted_at = now(), granted_by = auth.uid();
  else
    delete from public.user_roles where user_id = _user_id;
  end if;
  insert into public.admin_audit (admin_id, action, target_user, detail)
  values (auth.uid(), 'role_' || _role, _user_id, '{}'::jsonb);
  return _role;
end
$$;

-- Admin only: the numbers at the top of the admin screen.
create or replace function public.admin_overview()
returns table (users bigint, organizers bigint, admins bigint, pending_applications bigint, events bigint, upcoming_events bigint, confirmed_bookings bigint, tickets bigint)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_admin();
  return query select
    (select count(*) from auth.users),
    (select count(*) from public.user_roles r where r.role = 'organizer'),
    (select count(*) from public.user_roles r where r.role = 'admin'),
    (select count(*) from public.organizer_applications a where a.status = 'pending'),
    (select count(*) from public.events),
    (select count(*) from public.events e where e.end_date >= now()),
    (select count(*) from public.bookings b where b.booking_status = 'confirmed'),
    (select coalesce(sum(b.number_of_attendees), 0) from public.bookings b where b.booking_status = 'confirmed');
end
$$;

-- Admin only: what admins have done, newest first.
create or replace function public.admin_activity(_limit integer default 30)
returns table (id bigint, action text, admin_email text, target_email text, detail jsonb, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_admin();
  return query
    select l.id, l.action, a.email::text, t.email::text, l.detail, l.created_at
      from public.admin_audit l
      left join auth.users a on a.id = l.admin_id
      left join auth.users t on t.id = l.target_user
     order by l.id desc
     limit greatest(1, least(coalesce(_limit, 30), 100));
end
$$;

-- For you, in the SQL editor (never from the app): make someone an admin, or stop them being one.
-- The person must have an account first. See backend/sql/make-admin.sql.
create or replace function public.ent_grant_admin(_email text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid;
begin
  select u.id into uid from auth.users u where lower(u.email) = lower(btrim(_email)) limit 1;
  if uid is null then
    raise exception 'There is no account for % yet. Register on the site with that address first, then run this again.', _email;
  end if;
  insert into public.user_roles (user_id, role) values (uid, 'admin')
  on conflict (user_id) do update set role = 'admin', granted_at = now();
  insert into public.admin_audit (admin_id, action, target_user, detail) values (null, 'admin_granted', uid, '{"by":"sql editor"}'::jsonb);
  return format('%s is now an admin.', _email);
end
$$;

create or replace function public.ent_revoke_admin(_email text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid;
begin
  select u.id into uid from auth.users u where lower(u.email) = lower(btrim(_email)) limit 1;
  if uid is null then
    raise exception 'There is no account for %.', _email;
  end if;
  delete from public.user_roles where user_id = uid and role = 'admin';
  insert into public.admin_audit (admin_id, action, target_user, detail) values (null, 'admin_revoked', uid, '{"by":"sql editor"}'::jsonb);
  return format('%s is no longer an admin.', _email);
end
$$;

revoke all on function public.ent_can_host()                    from public, anon, authenticated;
revoke all on function public.ent_role_of(uuid)                 from public, anon, authenticated;
revoke all on function public.ent_assert_admin()                from public, anon, authenticated;
revoke all on function public.my_role()                         from public, anon, authenticated;
revoke all on function public.apply_organizer(text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.my_application()                  from public, anon, authenticated;
revoke all on function public.admin_list_applications(text, integer) from public, anon, authenticated;
revoke all on function public.admin_review_application(uuid, text, text) from public, anon, authenticated;
revoke all on function public.admin_list_users(text, integer)   from public, anon, authenticated;
revoke all on function public.admin_set_role(uuid, text)        from public, anon, authenticated;
revoke all on function public.admin_overview()                  from public, anon, authenticated;
revoke all on function public.admin_activity(integer)           from public, anon, authenticated;
revoke all on function public.ent_grant_admin(text)             from public, anon, authenticated;
revoke all on function public.ent_revoke_admin(text)            from public, anon, authenticated;

-- The row-level-security policies call ent_can_host(), so the API role needs it; it only ever answers for the caller.
grant execute on function public.ent_can_host()                    to authenticated;
grant execute on function public.my_role()                         to authenticated;
grant execute on function public.apply_organizer(text, text, text, text, text, text) to authenticated;
grant execute on function public.my_application()                  to authenticated;
grant execute on function public.admin_list_applications(text, integer) to authenticated;
grant execute on function public.admin_review_application(uuid, text, text) to authenticated;
grant execute on function public.admin_list_users(text, integer)   to authenticated;
grant execute on function public.admin_set_role(uuid, text)        to authenticated;
grant execute on function public.admin_overview()                  to authenticated;
grant execute on function public.admin_activity(integer)           to authenticated;
-- ent_role_of and ent_assert_admin are only called from inside the functions above. ent_grant_admin and
-- ent_revoke_admin are for you in the SQL editor: the app cannot call them.

-- -------------------------------------------------------------------------------------
-- 8c. Following hosts, featured events, the host directory and what is trending (v9)
-- -------------------------------------------------------------------------------------

-- Who follows which host. Each person can see and change only their own rows (policies below); the number of
-- followers a host has is public (host_follower_count), the names never are. A person can follow up to 200 hosts.
create table if not exists public.host_follows (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  host_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, host_id),
  constraint host_follows_not_self check (user_id <> host_id)
);
create index if not exists host_follows_host_idx on public.host_follows (host_id);

create or replace function public.ent_limit_host_follows() returns trigger language plpgsql as $fn$
begin
  -- Following someone you already follow adds nothing, so it is never "too many".
  if exists (select 1 from public.host_follows where user_id = new.user_id and host_id = new.host_id) then
    return new;
  end if;
  if (select count(*) from public.host_follows where user_id = new.user_id) >= 200 then
    raise exception 'TOO_MANY_FOLLOWS';
  end if;
  return new;
end
$fn$;
drop trigger if exists ent_limit_host_follows on public.host_follows;
create trigger ent_limit_host_follows before insert on public.host_follows for each row execute function public.ent_limit_host_follows();

-- Events an admin has chosen to show first on the home page. Anyone can read the list; only admin_set_featured writes it.
create table if not exists public.featured_events (
  event_id   uuid primary key references public.events (id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null
);

alter table public.host_follows    enable row level security;
alter table public.featured_events enable row level security;
revoke all on public.host_follows    from anon, authenticated;
revoke all on public.featured_events from anon, authenticated;
grant select, insert, delete on public.host_follows to authenticated;
grant select on public.featured_events to anon, authenticated;
revoke all on function public.ent_limit_host_follows() from public, anon, authenticated;

drop policy if exists ent_follows_read   on public.host_follows;
drop policy if exists ent_follows_insert on public.host_follows;
drop policy if exists ent_follows_delete on public.host_follows;
create policy ent_follows_read   on public.host_follows for select to authenticated using (user_id = (select auth.uid()));
create policy ent_follows_insert on public.host_follows for insert to authenticated
  with check (user_id = (select auth.uid()) and exists (select 1 from public.organizer_profiles p where p.user_id = host_id));
create policy ent_follows_delete on public.host_follows for delete to authenticated using (user_id = (select auth.uid()));
drop policy if exists ent_featured_read on public.featured_events;
create policy ent_featured_read on public.featured_events for select to anon, authenticated using (true);

-- True for hosts the digi team approved (an admin approved their request or made them a host) and for admins.
-- Hosts who were already hosting before roles existed have no badge until an admin approves them.
create or replace function public.host_is_approved(_host uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.user_roles r
     where r.user_id = _host and (r.role = 'admin' or (r.role = 'organizer' and r.granted_by is not null))
  );
$$;

-- How many people follow a host. A number only.
create or replace function public.host_follower_count(_host uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer from public.host_follows where host_id = _host;
$$;

-- Hosts with a public page who have something coming up, busiest first. Public information only.
create or replace function public.host_directory(_limit integer default 12)
returns table (user_id uuid, display_name text, logo_url text, upcoming integer, followers integer, approved boolean)
language sql
stable
security definer
set search_path = public
as $$
  select p.user_id, p.display_name, p.logo_url,
         (select count(*)::integer from public.events e where e.organizer_id = p.user_id and e.end_date >= now() and e.cancelled_at is null) as upcoming,
         public.host_follower_count(p.user_id) as followers,
         public.host_is_approved(p.user_id) as approved
    from public.organizer_profiles p
   where exists (select 1 from public.events e where e.organizer_id = p.user_id and e.end_date >= now() and e.cancelled_at is null)
   order by 4 desc, 5 desc, lower(p.display_name)
   limit greatest(1, least(coalesce(_limit, 12), 40));
$$;

-- Tickets booked in the last few days for events that have not finished: totals per event, never who booked.
create or replace function public.trending_events(_days integer default 7, _limit integer default 12)
returns table (event_id uuid, tickets bigint)
language sql
stable
security definer
set search_path = public
as $$
  select b.event_id, sum(b.number_of_attendees)::bigint as tickets
    from public.bookings b
    join public.events e on e.id = b.event_id
   where b.booking_status = 'confirmed'
     and b.booking_date >= now() - make_interval(days => greatest(1, least(coalesce(_days, 7), 30)))
     and e.end_date >= now()
     and e.cancelled_at is null
   group by b.event_id
   order by 2 desc
   limit greatest(1, least(coalesce(_limit, 12), 40));
$$;

-- Admin only: put an event on the home page's Featured list, or take it off. Up to six at a time.
create or replace function public.admin_set_featured(_event_id uuid, _on boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  ev public.events%rowtype;
begin
  perform public.ent_assert_admin();
  select * into ev from public.events where id = _event_id;
  if not found then
    raise exception 'EVENT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if _on then
    if ev.end_date < now() then
      raise exception 'EVENT_ENDED' using errcode = 'P0001';
    end if;
    if ev.cancelled_at is not null then
      raise exception 'EVENT_CANCELLED' using errcode = 'P0001';
    end if;
    if not exists (select 1 from public.featured_events where event_id = _event_id)
       and (select count(*) from public.featured_events f join public.events e on e.id = f.event_id where e.end_date >= now()) >= 6 then
      raise exception 'TOO_MANY_FEATURED' using errcode = 'P0001';
    end if;
    insert into public.featured_events (event_id, created_by) values (_event_id, auth.uid()) on conflict (event_id) do nothing;
  else
    delete from public.featured_events where event_id = _event_id;
  end if;
  insert into public.admin_audit (admin_id, action, target_user, detail)
  values (auth.uid(), case when _on then 'event_featured' else 'event_unfeatured' end, ev.organizer_id, jsonb_build_object('event_id', ev.id, 'title', ev.title));
  return _on;
end
$$;

revoke all on function public.host_is_approved(uuid)            from public, anon, authenticated;
revoke all on function public.host_follower_count(uuid)         from public, anon, authenticated;
revoke all on function public.host_directory(integer)           from public, anon, authenticated;
revoke all on function public.trending_events(integer, integer) from public, anon, authenticated;
revoke all on function public.admin_set_featured(uuid, boolean) from public, anon, authenticated;
grant execute on function public.host_is_approved(uuid)            to anon, authenticated;
grant execute on function public.host_follower_count(uuid)         to anon, authenticated;
grant execute on function public.host_directory(integer)           to anon, authenticated;
grant execute on function public.trending_events(integer, integer) to anon, authenticated;
grant execute on function public.admin_set_featured(uuid, boolean) to authenticated;

-- -------------------------------------------------------------------------------------
-- 8d. Cancelling and changing events, notifications, browser push and the delivery queue (v10)
--     Nothing here deletes events, bookings or payments.
-- -------------------------------------------------------------------------------------

-- A public log of the changes guests care about: the date, the time, the place, and cancellation.
create table if not exists public.event_changes (
  id         bigint generated always as identity primary key,
  event_id   uuid not null references public.events (id) on delete cascade,
  kind       text not null check (kind in ('updated', 'cancelled')),
  changed_at timestamptz not null default now(),
  changed_by uuid references auth.users (id) on delete set null,
  changes    jsonb not null default '{}',
  reason     text
);
create index if not exists event_changes_event_idx on public.event_changes (event_id, changed_at desc);

-- One person's notification centre. Rows are written only by the database functions below; the owner can read them.
create table if not exists public.notifications (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  kind       text not null check (kind in ('event_cancelled', 'event_changed', 'refund_sent', 'request_decided', 'host_new_event')),
  title      text not null,
  body       text not null default '',
  url        text,
  event_id   uuid references public.events (id) on delete cascade,
  actor_id   uuid,                       -- whose action caused it: only that person's server call may send the push for it
  created_at timestamptz not null default now(),
  read_at    timestamptz
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);

-- What each person wants. Browser push for ticket updates is on once they allow it on a device; everything else is their choice.
-- WhatsApp is off until the person turns it on, gives a number and confirms it is theirs; the time they agreed is kept.
create table if not exists public.notification_preferences (
  user_id               uuid primary key references auth.users (id) on delete cascade,
  tickets_push          boolean not null default true,
  news_in_app           boolean not null default true,
  news_push             boolean not null default false,
  tickets_whatsapp      boolean not null default false,
  whatsapp_number       text check (whatsapp_number is null or whatsapp_number ~ '^\+[1-9][0-9]{7,14}$'),
  whatsapp_consent_at   timestamptz,
  updated_at            timestamptz not null default now()
);

-- Browsers that agreed to receive push. Nobody reads this table directly; the endpoint is a private address.
create table if not exists public.push_subscriptions (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  endpoint   text not null unique check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  p256dh     text not null check (char_length(p256dh) between 20 and 200),
  auth       text not null check (char_length(auth) between 8 and 100),
  user_agent text check (user_agent is null or char_length(user_agent) <= 300),
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

-- Messages waiting to go out by browser push or WhatsApp. Only the person whose action created them can collect them,
-- once, through claim_my_deliveries; the site then sends them and reports back with finish_my_delivery.
create table if not exists public.notification_deliveries (
  id              bigint generated always as identity primary key,
  notification_id bigint not null references public.notifications (id) on delete cascade,
  channel         text not null check (channel in ('push', 'whatsapp')),
  subscription_id bigint references public.push_subscriptions (id) on delete cascade,
  target          text,                  -- the WhatsApp number, as agreed at the time
  status          text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'skipped')),
  claimed_at      timestamptz,
  sent_at         timestamptz,
  error           text,
  created_at      timestamptz not null default now()
);
create index if not exists notification_deliveries_queue_idx on public.notification_deliveries (status, id);

alter table public.event_changes            enable row level security;
alter table public.notifications            enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.push_subscriptions       enable row level security;
alter table public.notification_deliveries  enable row level security;
revoke all on public.event_changes, public.notifications, public.notification_preferences,
              public.push_subscriptions, public.notification_deliveries from anon, authenticated;
grant select on public.event_changes to anon, authenticated;
grant select on public.notifications to authenticated;
drop policy if exists ent_event_changes_read on public.event_changes;
create policy ent_event_changes_read on public.event_changes for select to anon, authenticated using (true);
drop policy if exists ent_notifications_read on public.notifications;
create policy ent_notifications_read on public.notifications for select to authenticated using (user_id = (select auth.uid()));

-- Sends one notification to one person, respecting what they chose. Internal: no API role can call it.
create or replace function public.ent_notify(_user uuid, _kind text, _title text, _body text, _url text, _event_id uuid, _actor uuid)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  prefs public.notification_preferences%rowtype;
  nid   bigint;
  news  boolean := (_kind = 'host_new_event');
  push  boolean;
begin
  if _user is null then
    return null;
  end if;
  select * into prefs from public.notification_preferences where user_id = _user;
  if not found then
    prefs.tickets_push := true; prefs.news_in_app := true; prefs.news_push := false; prefs.tickets_whatsapp := false;
  end if;
  if news and not prefs.news_in_app then
    return null;
  end if;

  insert into public.notifications (user_id, kind, title, body, url, event_id, actor_id)
  values (_user, _kind, left(_title, 200), left(coalesce(_body, ''), 1000), _url, _event_id, _actor)
  returning id into nid;
  delete from public.notifications where user_id = _user and created_at < now() - interval '90 days';

  push := case when news then prefs.news_push else prefs.tickets_push end;
  if push then
    insert into public.notification_deliveries (notification_id, channel, subscription_id)
    select nid, 'push', s.id from public.push_subscriptions s where s.user_id = _user;
  end if;
  if not news and _kind <> 'request_decided' and prefs.tickets_whatsapp and prefs.whatsapp_number is not null and prefs.whatsapp_consent_at is not null then
    insert into public.notification_deliveries (notification_id, channel, target) values (nid, 'whatsapp', prefs.whatsapp_number);
  end if;
  return nid;
end
$$;

-- Only the cancel function may set the cancellation columns, and a cancelled event is frozen for hosts.
create or replace function public.events_guard_cancel()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if new.cancelled_at is distinct from old.cancelled_at or new.cancel_reason is distinct from old.cancel_reason then
      raise exception 'CANCEL_VIA_FUNCTION' using errcode = '42501';
    end if;
    if old.cancelled_at is not null then
      raise exception 'EVENT_CANCELLED' using errcode = 'P0001';
    end if;
  end if;
  return new;
end
$$;
drop trigger if exists ent_events_guard_cancel on public.events;
create trigger ent_events_guard_cancel before update on public.events for each row execute function public.events_guard_cancel();

-- When the date, time or place of an event changes: write it to the public log and tell everyone holding a ticket.
create or replace function public.events_track_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  changes jsonb := '{}'::jsonb;
  lines   text[] := '{}';
  b       record;
  tz      constant text := 'Africa/Nairobi';
begin
  if new.cancelled_at is not null or old.cancelled_at is not null then
    return null;
  end if;
  if new.start_date is distinct from old.start_date then
    changes := changes || jsonb_build_object('start_date', jsonb_build_object('from', old.start_date, 'to', new.start_date));
    lines := lines || ('Starts ' || to_char(new.start_date at time zone tz, 'Dy DD Mon HH24:MI') || ' (was ' || to_char(old.start_date at time zone tz, 'Dy DD Mon HH24:MI') || ')');
  end if;
  if new.end_date is distinct from old.end_date then
    changes := changes || jsonb_build_object('end_date', jsonb_build_object('from', old.end_date, 'to', new.end_date));
    lines := lines || ('Ends ' || to_char(new.end_date at time zone tz, 'Dy DD Mon HH24:MI') || ' (was ' || to_char(old.end_date at time zone tz, 'Dy DD Mon HH24:MI') || ')');
  end if;
  if new.location is distinct from old.location then
    changes := changes || jsonb_build_object('location', jsonb_build_object('from', old.location, 'to', new.location));
    lines := lines || ('Place: ' || coalesce(nullif(new.location, ''), 'not set') || ' (was ' || coalesce(nullif(old.location, ''), 'not set') || ')');
  end if;
  if changes = '{}'::jsonb then
    return null;
  end if;
  insert into public.event_changes (event_id, kind, changed_by, changes) values (new.id, 'updated', auth.uid(), changes);
  if new.end_date >= now() then
    for b in select distinct bk.user_id from public.bookings bk
              where bk.event_id = new.id and bk.booking_status in ('confirmed', 'pending') and bk.user_id is distinct from auth.uid()
    loop
      perform public.ent_notify(b.user_id, 'event_changed', new.title || ' has changed', array_to_string(lines, E'\n'), '/events/' || new.id, new.id, auth.uid());
    end loop;
  end if;
  return null;
end
$$;
drop trigger if exists ent_events_track_changes on public.events;
create trigger ent_events_track_changes after update on public.events for each row execute function public.events_track_changes();

-- A new event from a host someone follows shows up in their notifications (if they want that).
create or replace function public.events_notify_followers()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  f    record;
  host text;
begin
  if new.end_date < now() then
    return null;
  end if;
  select coalesce(p.display_name, 'A host you follow') into host from (select 1) x left join public.organizer_profiles p on p.user_id = new.organizer_id;
  for f in select hf.user_id from public.host_follows hf where hf.host_id = new.organizer_id limit 2000 loop
    perform public.ent_notify(f.user_id, 'host_new_event', host || ' posted a new event', new.title, '/events/' || new.id, new.id, auth.uid());
  end loop;
  return null;
end
$$;
drop trigger if exists ent_events_notify_followers on public.events;
create trigger ent_events_notify_followers after insert on public.events for each row execute function public.events_notify_followers();

-- Host only: cancel an event. Everyone holding a ticket is cancelled and told; paid tickets go on the "refunds to send" list.
-- The event stays in the database, marked cancelled. Guests who already checked in are left alone.
create or replace function public.organizer_cancel_event(_event_id uuid, _reason text)
returns table (out_cancelled_bookings integer, out_refunds_due integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  ev        public.events%rowtype;
  why       text := nullif(btrim(coalesce(_reason, '')), '');
  b         record;
  paid_sum  bigint;
  n_cancel  integer := 0;
  n_refunds integer := 0;
begin
  perform public.ent_assert_host(_event_id);
  select * into ev from public.events where id = _event_id for update;
  if ev.cancelled_at is not null then
    raise exception 'ALREADY_CANCELLED' using errcode = 'P0001';
  end if;
  if ev.end_date < now() then
    raise exception 'EVENT_ENDED' using errcode = 'P0001';
  end if;
  if why is null then
    raise exception 'REASON_REQUIRED' using errcode = '22023';
  end if;
  if char_length(why) > 500 then
    raise exception 'REASON_TOO_LONG' using errcode = '22023';
  end if;

  update public.events set cancelled_at = now(), cancel_reason = why where id = _event_id;
  delete from public.featured_events where event_id = _event_id;

  for b in select bk.* from public.bookings bk
            where bk.event_id = _event_id and bk.booking_status in ('confirmed', 'pending') and bk.checked_in_at is null
            for update
  loop
    select coalesce(sum(p.amount_subunits), 0) into paid_sum from public.ent_payments p where p.booking_id = b.id and p.status = 'paid';
    update public.bookings set booking_status = 'cancelled', hold_expires_at = null, updated_at = now() where id = b.id;
    n_cancel := n_cancel + 1;
    if paid_sum > 0 then
      n_refunds := n_refunds + 1; -- ent_bookings_refund has just put the payment on the refunds list
    end if;
    perform public.ent_notify(b.user_id, 'event_cancelled', ev.title || ' was cancelled',
      'The host cancelled it. Reason: ' || why ||
      case when paid_sum > 0 then ' Your payment of KSh ' || trim(to_char(paid_sum / 100.0, 'FM999,999,990')) || ' will be refunded by the host. You can follow it in My bookings.' else '' end,
      '/events/' || _event_id, _event_id, auth.uid());
  end loop;

  insert into public.event_changes (event_id, kind, changed_by, changes, reason) values (_event_id, 'cancelled', auth.uid(), '{}', why);
  return query select n_cancel, n_refunds;
end
$$;

-- Guest: where each refund on my bookings stands. 'due' = the host still has to send it; 'refunded' = sent.
create or replace function public.my_refund_states()
returns table (out_booking_id uuid, out_state text)
language sql
stable
security definer
set search_path = public
as $$
  select b.id, case when bool_or(p.status = 'refund_due') then 'due' else 'refunded' end
    from public.ent_payments p join public.bookings b on b.id = p.booking_id
   where b.user_id = auth.uid() and p.status in ('refund_due', 'refunded')
   group by b.id
$$;

-- Mark my notifications read: the ones listed, or all of them.
create or replace function public.notifications_mark_read(_ids bigint[], _all boolean default false)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  n   integer;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  update public.notifications set read_at = now()
   where user_id = uid and read_at is null and (_all or id = any (coalesce(_ids, '{}')));
  get diagnostics n = row_count;
  return n;
end
$$;

-- My choices, with the defaults filled in, and how many browsers I have allowed.
create or replace function public.notification_prefs_get()
returns table (out_tickets_push boolean, out_news_in_app boolean, out_news_push boolean, out_tickets_whatsapp boolean,
               out_whatsapp_number text, out_whatsapp_consent_at timestamptz, out_push_devices integer)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  p   public.notification_preferences%rowtype;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  select * into p from public.notification_preferences where user_id = uid;
  if not found then
    p.tickets_push := true; p.news_in_app := true; p.news_push := false; p.tickets_whatsapp := false;
  end if;
  return query select p.tickets_push, p.news_in_app, p.news_push, p.tickets_whatsapp, p.whatsapp_number, p.whatsapp_consent_at,
                      (select count(*)::integer from public.push_subscriptions s where s.user_id = uid);
end
$$;

-- Change my choices. WhatsApp needs a number in international form and an explicit "yes, this is my number".
create or replace function public.notification_prefs_set(_prefs jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid     uuid := auth.uid();
  cur     public.notification_preferences%rowtype;
  tp      boolean;
  ni      boolean;
  np      boolean;
  tw      boolean;
  num     text;
  consent timestamptz;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  select * into cur from public.notification_preferences where user_id = uid;
  if not found then
    cur.tickets_push := true; cur.news_in_app := true; cur.news_push := false; cur.tickets_whatsapp := false;
  end if;
  tp := coalesce((_prefs ->> 'tickets_push')::boolean, cur.tickets_push);
  ni := coalesce((_prefs ->> 'news_in_app')::boolean, cur.news_in_app);
  np := coalesce((_prefs ->> 'news_push')::boolean, cur.news_push);
  tw := coalesce((_prefs ->> 'tickets_whatsapp')::boolean, cur.tickets_whatsapp);
  num := case when _prefs ? 'whatsapp_number' then nullif(btrim(_prefs ->> 'whatsapp_number'), '') else cur.whatsapp_number end;
  consent := cur.whatsapp_consent_at;

  if tw then
    if num is null or num !~ '^\+[1-9][0-9]{7,14}$' then
      raise exception 'WHATSAPP_NUMBER_INVALID' using errcode = '22023';
    end if;
    if coalesce((_prefs ->> 'whatsapp_consent')::boolean, false) then
      consent := now();
    elsif consent is null or num is distinct from cur.whatsapp_number then
      raise exception 'WHATSAPP_CONSENT_REQUIRED' using errcode = '22023';
    end if;
  else
    consent := null; -- switching it off withdraws the agreement and forgets the number
    num := null;
  end if;

  insert into public.notification_preferences (user_id, tickets_push, news_in_app, news_push, tickets_whatsapp, whatsapp_number, whatsapp_consent_at, updated_at)
  values (uid, tp, ni, np, tw, num, consent, now())
  on conflict (user_id) do update
    set tickets_push = excluded.tickets_push, news_in_app = excluded.news_in_app, news_push = excluded.news_push,
        tickets_whatsapp = excluded.tickets_whatsapp, whatsapp_number = excluded.whatsapp_number,
        whatsapp_consent_at = excluded.whatsapp_consent_at, updated_at = now();
end
$$;

-- This browser agrees to receive push for me (at most 5 browsers; the oldest is dropped).
create or replace function public.push_subscribe(_endpoint text, _p256dh text, _auth text, _user_agent text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (uid, _endpoint, _p256dh, _auth, left(_user_agent, 300))
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent;
  delete from public.push_subscriptions
   where user_id = uid and id not in (select id from public.push_subscriptions where user_id = uid order by created_at desc, id desc limit 5);
end
$$;

create or replace function public.push_unsubscribe(_endpoint text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.push_subscriptions where endpoint = _endpoint and user_id = auth.uid();
end
$$;

-- The site collects the push and WhatsApp messages that the caller's own action created (a host cancelling an event,
-- an admin answering a request). Each message is handed out once; nobody else's messages can be collected.
create or replace function public.claim_my_deliveries(_limit integer default 200)
returns table (out_id bigint, out_channel text, out_endpoint text, out_p256dh text, out_auth text, out_phone text,
               out_title text, out_body text, out_url text)
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  return query
    with picked as (
      select d.id from public.notification_deliveries d join public.notifications n on n.id = d.notification_id
       where n.actor_id = uid
         and (d.status = 'queued' or (d.status = 'sending' and d.claimed_at < now() - interval '10 minutes'))
       order by d.id
       limit least(greatest(coalesce(_limit, 200), 1), 500)
       for update of d skip locked
    ), marked as (
      update public.notification_deliveries d set status = 'sending', claimed_at = now()
        from picked where d.id = picked.id
      returning d.id, d.channel, d.subscription_id, d.target, d.notification_id
    )
    select m.id, m.channel, s.endpoint, s.p256dh, s.auth, m.target, n.title, n.body, n.url
      from marked m
      join public.notifications n on n.id = m.notification_id
      left join public.push_subscriptions s on s.id = m.subscription_id
     order by m.id;
end
$$;

create or replace function public.finish_my_delivery(_id bigint, _status text, _error text default null, _gone boolean default false)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  sid bigint;
begin
  if auth.uid() is null then
    raise exception 'NOT_SIGNED_IN' using errcode = '28000';
  end if;
  if _status not in ('sent', 'failed', 'skipped') then
    raise exception 'BAD_STATUS' using errcode = '22023';
  end if;
  update public.notification_deliveries d
     set status = _status, error = left(_error, 300), sent_at = case when _status = 'sent' then now() else null end
    from public.notifications n
   where d.id = _id and n.id = d.notification_id and n.actor_id = auth.uid() and d.status = 'sending'
  returning d.subscription_id into sid;
  if not found then
    raise exception 'DELIVERY_NOT_FOUND' using errcode = 'P0002';
  end if;
  if _gone and sid is not null then
    delete from public.push_subscriptions where id = sid; -- the browser says this address no longer exists
  end if;
end
$$;

revoke all on function public.ent_notify(uuid, text, text, text, text, uuid, uuid)  from public, anon, authenticated;
revoke all on function public.events_guard_cancel()                from public, anon, authenticated;
revoke all on function public.events_track_changes()               from public, anon, authenticated;
revoke all on function public.events_notify_followers()            from public, anon, authenticated;
revoke all on function public.organizer_cancel_event(uuid, text)   from public, anon, authenticated;
revoke all on function public.my_refund_states()                   from public, anon, authenticated;
revoke all on function public.notifications_mark_read(bigint[], boolean) from public, anon, authenticated;
revoke all on function public.notification_prefs_get()             from public, anon, authenticated;
revoke all on function public.notification_prefs_set(jsonb)        from public, anon, authenticated;
revoke all on function public.push_subscribe(text, text, text, text) from public, anon, authenticated;
revoke all on function public.push_unsubscribe(text)               from public, anon, authenticated;
revoke all on function public.claim_my_deliveries(integer)         from public, anon, authenticated;
revoke all on function public.finish_my_delivery(bigint, text, text, boolean) from public, anon, authenticated;
grant execute on function public.organizer_cancel_event(uuid, text)   to authenticated;
grant execute on function public.my_refund_states()                   to authenticated;
grant execute on function public.notifications_mark_read(bigint[], boolean) to authenticated;
grant execute on function public.notification_prefs_get()             to authenticated;
grant execute on function public.notification_prefs_set(jsonb)        to authenticated;
grant execute on function public.push_subscribe(text, text, text, text) to authenticated;
grant execute on function public.push_unsubscribe(text)               to authenticated;
grant execute on function public.claim_my_deliveries(integer)         to authenticated;
grant execute on function public.finish_my_delivery(bigint, text, text, boolean) to authenticated;
-- ent_notify and the three event triggers run only from inside the functions above and the table triggers (as their owner).

-- -------------------------------------------------------------------------------------
-- 9. Row-level security (adds to whatever policies you already have; it never removes any)
-- -------------------------------------------------------------------------------------
alter table public.events   enable row level security;
alter table public.bookings enable row level security;
alter table public.event_staff         enable row level security;
alter table public.event_staff_invites enable row level security;
alter table public.ent_payments         enable row level security;
alter table public.ent_payment_secret   enable row level security;
alter table public.saved_events         enable row level security;
alter table public.organizer_profiles   enable row level security;
revoke all on public.ent_payments, public.ent_payment_secret from anon, authenticated;
-- No policies on the two door-staff tables, and no table privileges: only the functions above can touch them.
revoke all on public.event_staff, public.event_staff_invites from anon, authenticated;

drop policy if exists ent_events_read   on public.events;
drop policy if exists ent_events_insert on public.events;
drop policy if exists ent_events_update on public.events;
drop policy if exists ent_events_delete on public.events;
create policy ent_events_read   on public.events for select to anon, authenticated using (true);
-- Only approved organizers (and admins) can add, change or remove events, and only their own (see section 8b).
create policy ent_events_insert on public.events for insert to authenticated with check (organizer_id = (select auth.uid()) and public.ent_can_host());
create policy ent_events_update on public.events for update to authenticated using (organizer_id = (select auth.uid()) and public.ent_can_host()) with check (organizer_id = (select auth.uid()) and public.ent_can_host());
create policy ent_events_delete on public.events for delete to authenticated using (organizer_id = (select auth.uid()) and public.ent_can_host());

drop policy if exists ent_hosts_read   on public.organizer_profiles;
drop policy if exists ent_hosts_insert on public.organizer_profiles;
drop policy if exists ent_hosts_update on public.organizer_profiles;
drop policy if exists ent_hosts_delete on public.organizer_profiles;
create policy ent_hosts_read   on public.organizer_profiles for select to anon, authenticated using (true);
create policy ent_hosts_insert on public.organizer_profiles for insert to authenticated with check (user_id = (select auth.uid()) and public.ent_can_host());
create policy ent_hosts_update on public.organizer_profiles for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy ent_hosts_delete on public.organizer_profiles for delete to authenticated using (user_id = (select auth.uid()));

drop policy if exists ent_saved_read   on public.saved_events;
drop policy if exists ent_saved_insert on public.saved_events;
drop policy if exists ent_saved_delete on public.saved_events;
create policy ent_saved_read   on public.saved_events for select to authenticated using (user_id = (select auth.uid()));
create policy ent_saved_insert on public.saved_events for insert to authenticated with check (user_id = (select auth.uid()));
create policy ent_saved_delete on public.saved_events for delete to authenticated using (user_id = (select auth.uid()));

drop policy if exists ent_bookings_read_own on public.bookings;
create policy ent_bookings_read_own on public.bookings for select to authenticated using (user_id = (select auth.uid()));

do $profiles$
begin
  if to_regclass('public.profiles') is not null then
    alter table public.profiles enable row level security;
    drop policy if exists ent_profiles_read_own   on public.profiles;
    drop policy if exists ent_profiles_insert_own on public.profiles;
    drop policy if exists ent_profiles_update_own on public.profiles;
    create policy ent_profiles_read_own   on public.profiles for select to authenticated using (id = (select auth.uid()));
    create policy ent_profiles_insert_own on public.profiles for insert to authenticated with check (id = (select auth.uid()));
    create policy ent_profiles_update_own on public.profiles for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));
  end if;
end
$profiles$;

-- Table privileges the API roles need (row-level security still decides which rows).
grant select on public.events to anon, authenticated;
grant insert, update, delete on public.events to authenticated;
grant select on public.bookings to authenticated;
revoke all on public.saved_events from anon, authenticated;
grant select, insert, delete on public.saved_events to authenticated;
revoke all on public.organizer_profiles from anon, authenticated;
grant select on public.organizer_profiles to anon, authenticated;
grant insert, update, delete on public.organizer_profiles to authenticated;

-- -------------------------------------------------------------------------------------
-- 10. Event photos: a public bucket. Anyone can view a photo; people can only add, change or
--     remove files inside a folder named after their own user id.
-- -------------------------------------------------------------------------------------
do $storage$
begin
  if to_regclass('storage.buckets') is not null and to_regclass('storage.objects') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('event-images', 'event-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
    on conflict (id) do update
      set public = true, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

    drop policy if exists ent_event_images_insert on storage.objects;
    drop policy if exists ent_event_images_update on storage.objects;
    drop policy if exists ent_event_images_delete on storage.objects;
    create policy ent_event_images_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'event-images' and (storage.foldername(name))[1] = (select auth.uid())::text);
    create policy ent_event_images_update on storage.objects for update to authenticated
      using (bucket_id = 'event-images' and (storage.foldername(name))[1] = (select auth.uid())::text);
    create policy ent_event_images_delete on storage.objects for delete to authenticated
      using (bucket_id = 'event-images' and (storage.foldername(name))[1] = (select auth.uid())::text);
  else
    raise notice 'Storage is not available here, so the event-images bucket was not created. Create it in Storage > New bucket (public) instead.';
  end if;
end
$storage$;

commit;

-- Make the API notice the new columns and functions straight away.
notify pgrst, 'reload schema';

-- =====================================================================================
-- OPTIONAL, NOT RUN: lock the bookings table completely.
-- The guard above already stops people changing their own price, ticket count or check-in. If you have
-- retired every older front end that writes to "bookings" directly, you can go one step further and
-- allow writes only through book_event() and cancel_booking(). Uncomment and run:
--
--   revoke insert, update, delete on public.bookings from anon, authenticated;
-- =====================================================================================
