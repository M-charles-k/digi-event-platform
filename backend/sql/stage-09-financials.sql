-- Digi Stage 09: organizer financial reporting and controlled M-Pesa payout requests.
-- Run AFTER supabase-setup.sql in the Supabase SQL editor.
-- This migration records payout decisions; it DOES NOT send money to M-Pesa.

begin;

create table if not exists public.ent_payout_requests (
  id uuid primary key default gen_random_uuid(),
  organizer_id uuid not null references auth.users(id) on delete restrict,
  amount_subunits bigint not null check (amount_subunits >= 10000 and amount_subunits % 100 = 0),
  currency text not null default 'KES' check (currency = 'KES'),
  method text not null check (method = 'mpesa'),
  destination text not null check (destination ~ '^\+254(7|1)[0-9]{8}$'),
  status text not null default 'pending' check (status in ('pending','approved','rejected','paid')),
  requested_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  admin_note text check (admin_note is null or char_length(admin_note) <= 500),
  external_reference text check (external_reference is null or char_length(external_reference) between 3 and 120)
);

create table if not exists public.ent_payment_finance (
  reference text primary key references public.ent_payments(reference) on delete cascade,
  commission_bps integer not null check (commission_bps between 0 and 5000),
  commission_subunits bigint not null check (commission_subunits >= 0),
  captured_at timestamptz not null default now()
);

-- Historical payments are grandfathered at a zero platform fee. This prevents applying a newly chosen
-- commission rate retroactively to transactions that pre-date Stage 09.
insert into public.ent_payment_finance(reference,commission_bps,commission_subunits)
select reference,0,0 from public.ent_payments where status='paid'
on conflict (reference) do nothing;

create table if not exists public.ent_finance_secret (
  id integer primary key default 1 check (id = 1),
  secret_hash text not null
);

create index if not exists ent_payout_requests_organizer_idx
  on public.ent_payout_requests (organizer_id, requested_at desc);
create index if not exists ent_payout_requests_status_idx
  on public.ent_payout_requests (status, requested_at desc);
create unique index if not exists ent_payout_requests_external_ref_unique
  on public.ent_payout_requests (external_reference) where external_reference is not null;

alter table public.ent_payout_requests enable row level security;
alter table public.ent_finance_secret enable row level security;
alter table public.ent_payment_finance enable row level security;
revoke all on public.ent_payout_requests, public.ent_finance_secret, public.ent_payment_finance from public, anon, authenticated;

-- Organizer-only read. Commission basis points are supplied by the trusted application config;
-- this function is read-only and cannot create or approve a payout.
create or replace function public.organizer_financial_summary(_commission_bps integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  gross bigint := 0;
  fee bigint := 0;
  pending bigint := 0;
  approved bigint := 0;
  paid bigint := 0;
  refund_due bigint := 0;
  history jsonb := '[]'::jsonb;
begin
  if uid is null then raise exception 'NOT_SIGNED_IN' using errcode = '28000'; end if;
  if public.ent_role_of(uid) not in ('organizer','admin') then raise exception 'NOT_HOST' using errcode = '42501'; end if;
  if _commission_bps is null or _commission_bps < 0 or _commission_bps > 5000 then raise exception 'BAD_COMMISSION' using errcode = '22023'; end if;

  select coalesce(sum(p.amount_subunits) filter (where p.status in ('paid','refund_due')),0),
         coalesce(sum(coalesce(pf.commission_subunits,0)) filter (where p.status='paid'),0)
    into gross, fee
    from public.ent_payments p
    join public.bookings b on b.id = p.booking_id
    join public.events e on e.id = b.event_id
    left join public.ent_payment_finance pf on pf.reference=p.reference
   where e.organizer_id = uid and p.status in ('paid','refund_due');

  select coalesce(sum(amount_subunits) filter (where status = 'pending'),0),
         coalesce(sum(amount_subunits) filter (where status = 'approved'),0),
         coalesce(sum(amount_subunits) filter (where status = 'paid'),0)
    into pending, approved, paid
    from public.ent_payout_requests where organizer_id = uid;

  select coalesce(sum(p.amount_subunits),0) into refund_due
    from public.ent_payments p
    join public.bookings b on b.id=p.booking_id
    join public.events e on e.id=b.event_id
   where e.organizer_id=uid and p.status='refund_due';

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'amount_subunits', p.amount_subunits,
      'currency', p.currency,
      'method', p.method,
      'destination_masked', '••••' || right(p.destination,4),
      'status', p.status,
      'requested_at', p.requested_at,
      'reviewed_at', p.reviewed_at,
      'admin_note', p.admin_note,
      'external_reference', p.external_reference
    ) order by p.requested_at desc), '[]'::jsonb)
    into history
    from (select * from public.ent_payout_requests where organizer_id = uid order by requested_at desc limit 25) p;

  return jsonb_build_object(
    'currency','KES',
    'gross_subunits',gross,
    'commission_subunits',fee,
    'refund_due_subunits',refund_due,
    'net_earnings_subunits',greatest(0,gross-fee-refund_due),
    'pending_subunits',pending,
    'approved_subunits',approved,
    'paid_out_subunits',paid,
    'available_subunits',greatest(0,gross-fee-refund_due-pending-approved-paid),
    'commission_bps',_commission_bps,
    'payouts',history
  );
end
$$;

-- Atomic payment confirmation + commission snapshot. The legacy function remains available for older app builds.
create or replace function public.confirm_booking_payment_v2(
  _reference text,_amount bigint,_currency text,_secret text,_commission_bps integer
)
returns table (out_booking_id uuid, out_booking_status text, out_payment_status text)
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.ent_payments%rowtype;
  b public.bookings%rowtype;
  ev public.events%rowtype;
  taken integer;
begin
  if not exists (select 1 from public.ent_payment_secret s where s.secret_hash=encode(sha256(convert_to(coalesce(_secret,''),'UTF8')),'hex')) then
    raise exception 'PAYMENT_SECRET_INVALID' using errcode='42501';
  end if;
  if _commission_bps is null or _commission_bps < 0 or _commission_bps > 5000 then raise exception 'BAD_COMMISSION' using errcode='22023'; end if;
  select * into p from public.ent_payments x where x.reference=_reference for update;
  if not found then raise exception 'PAYMENT_NOT_FOUND' using errcode='P0002'; end if;
  select * into b from public.bookings x where x.id=p.booking_id for update;
  if p.status <> 'initiated' then
    if p.status='paid' then
      insert into public.ent_payment_finance(reference,commission_bps,commission_subunits)
      values (_reference,_commission_bps,round(p.amount_subunits * _commission_bps / 10000.0)::bigint)
      on conflict (reference) do nothing;
    end if;
    return query select b.id,b.booking_status::text,p.status::text;
    return;
  end if;
  if _amount is distinct from p.amount_subunits or upper(coalesce(_currency,'')) <> p.currency then raise exception 'AMOUNT_MISMATCH' using errcode='P0001'; end if;
  select * into ev from public.events x where x.id=b.event_id for update;
  if b.booking_status='confirmed' or ev.end_date < now() or ev.cancelled_at is not null or p.amount_subunits <> round(b.total_price * 100)::bigint then
    update public.ent_payments set status='refund_due',paid_at=now() where reference=p.reference returning * into p;
    return query select b.id,b.booking_status::text,p.status::text;
    return;
  end if;
  if ev.max_attendees is not null then
    taken := public.seats_taken(b.event_id);
    if b.booking_status='pending' and b.hold_expires_at > now() then taken := taken - b.number_of_attendees; end if;
    if taken + b.number_of_attendees > ev.max_attendees then
      update public.bookings set booking_status='cancelled',hold_expires_at=null,updated_at=now() where id=b.id returning * into b;
      update public.ent_payments set status='refund_due',paid_at=now() where reference=p.reference returning * into p;
      return query select b.id,b.booking_status::text,p.status::text;
      return;
    end if;
  end if;
  update public.bookings set booking_status='confirmed',hold_expires_at=null,updated_at=now() where id=b.id returning * into b;
  update public.ent_payments set status='paid',paid_at=now() where reference=p.reference returning * into p;
  insert into public.ent_payment_finance(reference,commission_bps,commission_subunits)
  values (_reference,_commission_bps,round(p.amount_subunits * _commission_bps / 10000.0)::bigint)
  on conflict (reference) do nothing;
  return query select b.id,b.booking_status::text,p.status::text;
end
$$;

-- Capture the commission once, at the moment a payment is verified. ON CONFLICT DO NOTHING makes retries safe
-- and prevents a later change to PLATFORM_COMMISSION_BPS from rewriting historical earnings.
create or replace function public.record_payment_commission(_reference text,_commission_bps integer,_secret text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare p public.ent_payments%rowtype;
begin
  if not exists (select 1 from public.ent_payment_secret s where s.id=1 and s.secret_hash=encode(sha256(convert_to(coalesce(_secret,''),'UTF8')),'hex')) then
    raise exception 'PAYMENT_SECRET_INVALID' using errcode='42501';
  end if;
  if _commission_bps is null or _commission_bps < 0 or _commission_bps > 5000 then raise exception 'BAD_COMMISSION' using errcode='22023'; end if;
  select * into p from public.ent_payments where reference=_reference;
  if not found or p.status <> 'paid' then raise exception 'PAYMENT_NOT_PAID' using errcode='P0001'; end if;
  insert into public.ent_payment_finance(reference,commission_bps,commission_subunits)
  values (_reference,_commission_bps,round(p.amount_subunits * _commission_bps / 10000.0)::bigint)
  on conflict (reference) do nothing;
end
$$;

-- Only the trusted backend may create payout requests. The request's destination is never returned in full.
-- A separate random FINANCE_DB_SECRET is hashed here; only the backend keeps the original value.
create or replace function public.ent_set_finance_secret(_secret text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if _secret is null or length(_secret) < 32 then raise exception 'SECRET_TOO_SHORT' using errcode = '22023'; end if;
  insert into public.ent_finance_secret(id,secret_hash)
  values (1, encode(sha256(convert_to(_secret,'UTF8')),'hex'))
  on conflict (id) do update set secret_hash = excluded.secret_hash;
end
$$;

create or replace function public.organizer_request_payout(
  _organizer_id uuid,
  _amount_subunits bigint,
  _method text,
  _destination text,
  _commission_bps integer,
  _secret text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  gross bigint := 0;
  fee bigint := 0;
  reserved bigint := 0;
  refund_due bigint := 0;
  created public.ent_payout_requests%rowtype;
begin
  if not exists (select 1 from public.ent_finance_secret s where s.id=1 and s.secret_hash=encode(sha256(convert_to(coalesce(_secret,''),'UTF8')),'hex')) then
    raise exception 'FINANCE_SECRET_INVALID' using errcode = '42501';
  end if;
  if public.ent_role_of(_organizer_id) not in ('organizer','admin') then raise exception 'NOT_HOST' using errcode = '42501'; end if;
  if _amount_subunits is null or _amount_subunits < 10000 or _amount_subunits % 100 <> 0 then raise exception 'PAYOUT_TOO_SMALL' using errcode = '22023'; end if;
  if _method <> 'mpesa' or _destination !~ '^\+254(7|1)[0-9]{8}$' then raise exception 'BAD_PAYOUT_DESTINATION' using errcode = '22023'; end if;
  if _commission_bps is null or _commission_bps < 0 or _commission_bps > 5000 then raise exception 'BAD_COMMISSION' using errcode = '22023'; end if;

  -- Serialize concurrent payout requests for one organizer to prevent double-spending the balance.
  perform pg_advisory_xact_lock(hashtextextended(_organizer_id::text,0));

  select coalesce(sum(p.amount_subunits) filter (where p.status in ('paid','refund_due')),0),
         coalesce(sum(coalesce(pf.commission_subunits,0)) filter (where p.status='paid'),0)
    into gross, fee
    from public.ent_payments p
    join public.bookings b on b.id=p.booking_id
    join public.events e on e.id=b.event_id
    left join public.ent_payment_finance pf on pf.reference=p.reference
   where e.organizer_id=_organizer_id and p.status in ('paid','refund_due');

  select coalesce(sum(amount_subunits),0) into reserved
    from public.ent_payout_requests
   where organizer_id=_organizer_id and status in ('pending','approved','paid');

  select coalesce(sum(p.amount_subunits),0) into refund_due
    from public.ent_payments p join public.bookings b on b.id=p.booking_id join public.events e on e.id=b.event_id
   where e.organizer_id=_organizer_id and p.status='refund_due';

  if _amount_subunits > greatest(0,gross-fee-refund_due-reserved) then raise exception 'INSUFFICIENT_PAYOUT_BALANCE' using errcode = 'P0001'; end if;

  insert into public.ent_payout_requests(organizer_id,amount_subunits,method,destination)
  values (_organizer_id,_amount_subunits,_method,_destination)
  returning * into created;

  return jsonb_build_object(
    'id',created.id,'organizer_id',created.organizer_id,'amount_subunits',created.amount_subunits,
    'currency',created.currency,'method',created.method,'destination_masked','••••'||right(created.destination,4),
    'status',created.status,'requested_at',created.requested_at
  );
end
$$;

create or replace function public.admin_list_payout_requests(_status text default 'all', _limit integer default 200)
returns table (
  id uuid, organizer_id uuid, organizer_name text, email text, amount_subunits bigint,
  currency text, method text, destination_masked text, status text, requested_at timestamptz,
  reviewed_at timestamptz, admin_note text, external_reference text
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_admin();
  if _status not in ('all','pending','approved','rejected','paid') then raise exception 'BAD_PAYOUT_STATUS' using errcode='22023'; end if;
  return query
    select p.id,p.organizer_id,
      coalesce(nullif(trim(concat_ws(' ',pr.first_name,pr.last_name)),''),'Organizer'),
      coalesce(u.email,''),p.amount_subunits,p.currency,p.method,
      '••••'||right(p.destination,4),p.status,p.requested_at,p.reviewed_at,p.admin_note,p.external_reference
    from public.ent_payout_requests p
    join auth.users u on u.id=p.organizer_id
    left join public.profiles pr on pr.id=p.organizer_id
    where _status='all' or p.status=_status
    order by (p.status='pending') desc,p.requested_at desc
    limit greatest(1,least(coalesce(_limit,200),200));
end
$$;

create or replace function public.admin_review_payout_request(_id uuid,_decision text,_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.ent_payout_requests%rowtype;
  target_organizer uuid;
  gross bigint := 0; fee bigint := 0; refund_due bigint := 0; reserved bigint := 0;
begin
  perform public.ent_assert_admin();
  if _decision is null or _decision not in ('approved','rejected') then raise exception 'BAD_PAYOUT_DECISION' using errcode='22023'; end if;
  select organizer_id into target_organizer from public.ent_payout_requests where id=_id;
  if target_organizer is null then raise exception 'PAYOUT_NOT_FOUND' using errcode='P0002'; end if;
  perform pg_advisory_xact_lock(hashtextextended(target_organizer::text,0));
  if _decision='rejected' and (nullif(trim(_note),'') is null or char_length(_note)>500) then raise exception 'PAYOUT_NOTE_REQUIRED' using errcode='22023'; end if;
  if _decision='approved' then
    select coalesce(sum(p.amount_subunits) filter (where p.status in ('paid','refund_due')),0),coalesce(sum(coalesce(pf.commission_subunits,0)) filter (where p.status='paid'),0) into gross,fee
      from public.ent_payments p join public.bookings b on b.id=p.booking_id join public.events e on e.id=b.event_id
      left join public.ent_payment_finance pf on pf.reference=p.reference where e.organizer_id=target_organizer and p.status in ('paid','refund_due');
    select coalesce(sum(p.amount_subunits),0) into refund_due from public.ent_payments p join public.bookings b on b.id=p.booking_id join public.events e on e.id=b.event_id
      where e.organizer_id=target_organizer and p.status='refund_due';
    select coalesce(sum(amount_subunits),0) into reserved from public.ent_payout_requests where organizer_id=target_organizer and status in ('pending','approved','paid');
    if reserved > greatest(0,gross-fee-refund_due) then raise exception 'PAYOUT_BALANCE_CHANGED' using errcode='P0001'; end if;
  end if;
  update public.ent_payout_requests set status=_decision,admin_note=nullif(trim(_note),''),reviewed_at=now(),reviewed_by=auth.uid()
   where id=_id and status='pending' returning * into p;
  if not found then
    if exists(select 1 from public.ent_payout_requests where id=_id) then raise exception 'PAYOUT_ALREADY_REVIEWED' using errcode='P0001'; end if;
    raise exception 'PAYOUT_NOT_FOUND' using errcode='P0002';
  end if;
  insert into public.admin_audit(admin_id,action,target_user,detail)
  values(auth.uid(),'payout_'||_decision,p.organizer_id,jsonb_build_object('payout_id',p.id,'amount_subunits',p.amount_subunits));
  perform public.ent_notify(p.organizer_id,'payout_update',case when _decision='approved' then 'Your payout request was approved' else 'Your payout request was declined' end,case when _decision='approved' then 'Your payout request has been approved. Digi will record the M-Pesa settlement once it has been sent.' else 'Your payout request was declined. '||coalesce(_note,'') end,'/organize',null,auth.uid());
  return jsonb_build_object('id',p.id,'organizer_id',p.organizer_id,'amount_subunits',p.amount_subunits,'currency',p.currency,'method',p.method,'destination_masked','••••'||right(p.destination,4),'status',p.status,'requested_at',p.requested_at,'reviewed_at',p.reviewed_at,'admin_note',p.admin_note);
end
$$;

create or replace function public.admin_mark_payout_paid(_id uuid,_external_reference text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare p public.ent_payout_requests%rowtype;
begin
  perform public.ent_assert_admin();
  if nullif(trim(_external_reference),'') is null or char_length(_external_reference) not between 3 and 120 then raise exception 'BAD_PAYOUT_REFERENCE' using errcode='22023'; end if;
  update public.ent_payout_requests set status='paid',external_reference=trim(_external_reference),reviewed_at=now(),reviewed_by=auth.uid()
   where id=_id and status='approved' returning * into p;
  if not found then
    if exists(select 1 from public.ent_payout_requests where id=_id) then raise exception 'PAYOUT_NOT_APPROVED' using errcode='P0001'; end if;
    raise exception 'PAYOUT_NOT_FOUND' using errcode='P0002';
  end if;
  insert into public.admin_audit(admin_id,action,target_user,detail)
  values(auth.uid(),'payout_paid',p.organizer_id,jsonb_build_object('payout_id',p.id,'external_reference',p.external_reference,'amount_subunits',p.amount_subunits));
  perform public.ent_notify(p.organizer_id,'payout_paid','Your payout was recorded as paid','Digi recorded your M-Pesa payout. Reference: '||p.external_reference||'.','/organize',null,auth.uid());
  return jsonb_build_object('id',p.id,'organizer_id',p.organizer_id,'amount_subunits',p.amount_subunits,'currency',p.currency,'method',p.method,'destination_masked','••••'||right(p.destination,4),'status',p.status,'requested_at',p.requested_at,'reviewed_at',p.reviewed_at,'external_reference',p.external_reference);
end
$$;

-- Publicly callable readiness probe: exposes only a boolean, never table contents or secret material.
create or replace function public.ent_finance_setup_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('ready',
    to_regclass('public.ent_payout_requests') is not null and
    to_regclass('public.ent_payment_finance') is not null and
    to_regclass('public.ent_finance_secret') is not null and
    to_regprocedure('public.organizer_financial_summary(integer)') is not null and
    to_regprocedure('public.confirm_booking_payment_v2(text,bigint,text,text,integer)') is not null and
    to_regprocedure('public.organizer_request_payout(uuid,bigint,text,text,integer,text)') is not null and
    to_regprocedure('public.admin_list_payout_requests(text,integer)') is not null and
    to_regprocedure('public.admin_review_payout_request(uuid,text,text)') is not null and
    to_regprocedure('public.admin_mark_payout_paid(uuid,text)') is not null
  )
$$;

revoke all on function public.ent_finance_setup_status() from public;
revoke all on function public.organizer_financial_summary(integer) from public, anon;
revoke all on function public.confirm_booking_payment_v2(text,bigint,text,text,integer) from public, authenticated;
revoke all on function public.record_payment_commission(text,integer,text) from public, anon, authenticated;
revoke all on function public.organizer_request_payout(uuid,bigint,text,text,integer,text) from public, authenticated;
revoke all on function public.admin_list_payout_requests(text,integer) from public, anon;
revoke all on function public.admin_review_payout_request(uuid,text,text) from public, anon;
revoke all on function public.admin_mark_payout_paid(uuid,text) from public, anon;
revoke all on function public.ent_set_finance_secret(text) from public, anon, authenticated;
grant execute on function public.ent_finance_setup_status() to anon;
grant execute on function public.organizer_financial_summary(integer) to authenticated;
grant execute on function public.confirm_booking_payment_v2(text,bigint,text,text,integer) to anon;
grant execute on function public.record_payment_commission(text,integer,text) to anon;
grant execute on function public.organizer_request_payout(uuid,bigint,text,text,integer,text) to anon;
grant execute on function public.admin_list_payout_requests(text,integer) to authenticated;
grant execute on function public.admin_review_payout_request(uuid,text,text) to authenticated;
grant execute on function public.admin_mark_payout_paid(uuid,text) to authenticated;

commit;

-- Run manually in the SQL editor to configure the server-side payout-request secret:
-- select public.ent_set_finance_secret('REPLACE_WITH_A_RANDOM_SECRET_OF_AT_LEAST_32_CHARACTERS');
-- Store the exact same value in backend/.env as FINANCE_DB_SECRET.
