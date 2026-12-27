-- Digi Stage 10: refund settlement records and organizer refund history.
-- Run AFTER supabase-setup.sql and stage-09-financials.sql in the Supabase SQL editor.
-- This records refunds already sent through a payment provider/bank; it does not move money.

begin;

create table if not exists public.ent_refund_records (
  id uuid primary key default gen_random_uuid(),
  -- Deliberately no cascading foreign keys: the reconciliation record survives later event/payment cleanup.
  payment_reference text not null unique,
  event_id uuid not null,
  amount_subunits bigint not null check (amount_subunits > 0),
  method text not null check (method in ('paystack','mpesa','bank','other')),
  external_reference text not null check (char_length(external_reference) between 3 and 120),
  note text check (note is null or char_length(note) <= 300),
  recorded_by uuid references auth.users(id) on delete set null,
  recorded_at timestamptz not null default now()
);

create unique index if not exists ent_refund_records_external_ref_unique
  on public.ent_refund_records (lower(external_reference));
create index if not exists ent_refund_records_event_idx
  on public.ent_refund_records (event_id, recorded_at desc);

alter table public.ent_refund_records enable row level security;
revoke all on public.ent_refund_records from public, anon, authenticated;

-- A refund is only marked complete after the organizer supplies the external provider/bank reference.
-- The payment row is locked to prevent two concurrent requests recording the same refund.
create or replace function public.organizer_mark_refunded_v2(
  _event_id uuid,
  _reference text,
  _method text,
  _external_reference text,
  _note text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.ent_payments%rowtype;
  uid uuid;
  title text;
  external_ref text := btrim(coalesce(_external_reference,''));
  note_text text := nullif(btrim(coalesce(_note,'')), '');
begin
  perform public.ent_assert_host(_event_id);
  if _method not in ('paystack','mpesa','bank','other') then
    raise exception 'REFUND_METHOD_INVALID' using errcode = '22023';
  end if;
  if char_length(external_ref) < 3 or char_length(external_ref) > 120 then
    raise exception 'REFUND_REFERENCE_INVALID' using errcode = '22023';
  end if;
  if note_text is not null and char_length(note_text) > 300 then
    raise exception 'REFUND_NOTE_INVALID' using errcode = '22023';
  end if;

  select ep.* into p
    from public.ent_payments ep
    join public.bookings b on b.id = ep.booking_id
   where b.event_id = _event_id and ep.reference = _reference and ep.status = 'refund_due'
   for update of ep;
  if not found then
    raise exception 'PAYMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  insert into public.ent_refund_records(payment_reference,event_id,amount_subunits,method,external_reference,note,recorded_by)
  values (p.reference,_event_id,p.amount_subunits,_method,external_ref,note_text,auth.uid());

  update public.ent_payments set status = 'refunded'
   where reference = p.reference and status = 'refund_due';
  if not found then
    raise exception 'PAYMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select e.title, b.user_id into title, uid
    from public.bookings b join public.events e on e.id = b.event_id
   where b.id = p.booking_id;
  perform public.ent_notify(uid, 'refund_sent', 'Your refund has been sent',
    'The host of ' || title || ' recorded your refund of KSh ' || trim(to_char(p.amount_subunits / 100.0, 'FM999,999,990')) || '. It can take a little while to reach your account.',
    '/bookings', _event_id, auth.uid());
end
$$;

create or replace function public.organizer_refund_history(_event_id uuid)
returns table (
  ref text,
  amount numeric,
  method text,
  external_reference text,
  recorded_at timestamptz,
  note text
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.ent_assert_host(_event_id);
  return query
    select r.payment_reference,
           (r.amount_subunits / 100.0)::numeric,
           r.method,
           r.external_reference,
           r.recorded_at,
           r.note
      from public.ent_refund_records r
     where r.event_id = _event_id
     order by r.recorded_at desc
     limit 100;
end
$$;

-- Disable the legacy refund function.
-- All completed refunds must use the Stage 10 settlement-recording workflow.
revoke all on function public.organizer_mark_refunded(uuid, text)
from public, anon, authenticated;

revoke all on function public.organizer_mark_refunded_v2(uuid,text,text,text,text) from public, anon;
revoke all on function public.organizer_refund_history(uuid) from public, anon;
grant execute on function public.organizer_mark_refunded_v2(uuid,text,text,text,text) to authenticated;
grant execute on function public.organizer_refund_history(uuid) to authenticated;

commit;
