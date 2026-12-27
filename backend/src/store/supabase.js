import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { HttpError, forbidden, notFound } from '../errors.js';
import { SALES_DAYS, buildSummary } from '../summary.js';
import { canonicalCategory, sameCategory } from '../categories.js';
import { adminActivityView, adminApplicationView, adminOverviewView, adminUserView, applicationView, attendeeView, bookingView, changeView, checkInView, doorEventView, doorGuestView, eventView, hostView, notificationView, prefsView, profileView, staffRowView } from '../views.js';
import { ADMIN_MESSAGE } from '../middleware/roles.js';

const EVENT_COLS = 'id,title,description,category,start_date,end_date,location,image_url,max_attendees,price,organizer_id,created_at';
// v10 adds events.cancelled_at / cancel_reason. Until the setup SQL has been run, the old columns are used so nothing stops working.
const EVENT_COLS_V10 = `${EVENT_COLS},cancelled_at,cancel_reason`;
const bookingCols = (cancel) =>
  `id,event_id,booking_date,number_of_attendees,total_price,booking_status,code,checked_in_at,hold_expires_at,events(id,title,category,start_date,end_date,location,image_url${cancel ? ',cancelled_at,cancel_reason' : ''})`;
const PROFILE_COLS = 'first_name,last_name,phone_number,location,profile_picture_url';
const HOST_COLS = 'user_id,display_name,bio,logo_url,cover_url,website_url,instagram_url,facebook_url,x_url,contact_email,contact_phone';
export const IMAGE_BUCKET = 'event-images';

const spots = (n) => `${n} spot${n === 1 ? '' : 's'}`;

const SETUP_MESSAGE = 'The database isn’t fully set up yet. Run backend/sql/supabase-setup.sql in the Supabase SQL editor, then try again.';
const isMissingFunction = (error) =>
  error?.code === 'PGRST202' || error?.code === '42883' || /could not find the function|schema cache/i.test(error?.message ?? '');
// A table that isn't there (PostgREST says "could not find the table ... in the schema cache").
const isMissingTable = (error) => error?.code === '42P01' || error?.code === 'PGRST205' || /could not find the table/i.test(error?.message ?? '');
const isMissingColumn = (error) => error?.code === '42703' || /column .* does not exist|could not find the '.*' column/i.test(error?.message ?? '');

/**
 * Map a Supabase/PostgREST error to an error that is safe to show. Nothing internal leaks.
 * `missing` is what a "not found" from the database means for the call being made.
 */
function dbError(error, { fallback = 'Something went wrong. Please try again.', missing = 'That' } = {}) {
  if (error instanceof HttpError) return error;
  const msg = String(error?.message ?? '');
  const code = error?.code;
  if (msg.startsWith('SOLD_OUT')) {
    const left = Number(msg.split(':')[1]) || 0;
    return new HttpError(409, left > 0 ? `Only ${spots(left)} left for this event.` : 'This event is sold out.', 'sold_out');
  }
  if (msg.startsWith('ALREADY_BOOKED') || (code === '23505' && !msg.includes('bookings_code'))) return new HttpError(409, 'You already have a booking for this event.', 'already_booked');
  if (msg.startsWith('EVENT_ENDED')) return new HttpError(409, 'This event has already finished.', 'event_ended');
  if (msg.startsWith('EVENT_CANCELLED') || msg.startsWith('CANCEL_VIA_FUNCTION')) return new HttpError(409, 'This event was cancelled by the host.', 'event_cancelled');
  if (msg.startsWith('ALREADY_CANCELLED')) return new HttpError(409, 'This event is already cancelled.', 'already_cancelled');
  if (msg.startsWith('REASON_REQUIRED')) return new HttpError(400, 'Tell guests why the event is cancelled.', 'validation_error', { reason: 'Tell guests why the event is cancelled.' });
  if (msg.startsWith('REASON_TOO_LONG')) return new HttpError(400, 'Keep the reason under 500 characters.', 'validation_error', { reason: 'Keep the reason under 500 characters.' });
  if (msg.startsWith('WHATSAPP_NUMBER_INVALID')) return new HttpError(400, 'Enter your WhatsApp number with + and the country code, for example +254712345678.', 'validation_error', { whatsapp_number: 'Enter your WhatsApp number with + and the country code, for example +254712345678.' });
  if (msg.startsWith('WHATSAPP_CONSENT_REQUIRED')) return new HttpError(400, 'Tick the box to confirm this is your number and that you want WhatsApp messages.', 'whatsapp_consent_required', { whatsapp_consent: 'Tick the box to confirm this is your number and that you want WhatsApp messages.' });
  if (msg.startsWith('DELIVERY_NOT_FOUND')) return notFound('That delivery');
  if (msg.startsWith('EVENT_NOT_FOUND')) return notFound('That event');
  if (msg.startsWith('BOOKING_NOT_FOUND') || code === '22P02') return new HttpError(404, `${missing} could not be found.`, 'not_found');
  if (msg.startsWith('BOOKING_CANCELLED')) return new HttpError(409, 'That booking was cancelled, so it can’t be checked in.', 'booking_cancelled');
  if (msg.startsWith('ALREADY_CHECKED_IN')) return new HttpError(409, 'You’ve already checked in, so this booking can’t be cancelled.', 'already_checked_in');
  if (msg.startsWith('PAYMENT_REQUIRED')) return new HttpError(409, 'This event needs payment. Use the pay button on the event page.', 'payment_required');
  if (msg.startsWith('PAYMENT_NOT_NEEDED')) return new HttpError(409, 'This booking is free, so there is nothing to pay.', 'payment_not_needed');
  if (msg.startsWith('ALREADY_PAID')) return new HttpError(409, 'This booking is already paid.', 'already_paid');
  if (msg.startsWith('HOLD_EXPIRED')) return new HttpError(409, 'The 15 minutes to pay ran out, so the seats were released. Please book again.', 'hold_expired');
  if (msg.startsWith('AMOUNT_MISMATCH')) return new HttpError(409, 'The amount paid doesn’t match the booking.', 'amount_mismatch');
  if (msg.startsWith('PAYMENT_NOT_FOUND')) return new HttpError(404, 'We couldn’t find that payment.', 'not_found');
  if (msg.startsWith('REFUND_METHOD_INVALID') || msg.startsWith('REFUND_REFERENCE_INVALID') || msg.startsWith('REFUND_NOTE_INVALID')) return new HttpError(400, 'Check the refund method, settlement reference, and note.', 'validation_error');
  if (code === '23505' && /ent_refund_records/i.test(msg)) return new HttpError(409, 'That settlement reference has already been recorded.', 'duplicate_refund_reference');
  if (msg.startsWith('FINANCE_SECRET_INVALID')) return new HttpError(503, 'Payout requests are not configured correctly. Please contact Digi support.', 'finance_not_configured');
  if (msg.startsWith('INSUFFICIENT_PAYOUT_BALANCE')) return new HttpError(409, 'That amount is greater than your available balance.', 'insufficient_balance');
  if (msg.startsWith('PAYOUT_TOO_SMALL')) return new HttpError(400, 'The minimum payout request is KSh 100.', 'validation_error');
  if (msg.startsWith('BAD_PAYOUT_DESTINATION')) return new HttpError(400, 'Enter a valid Kenyan M-Pesa number.', 'validation_error');
  if (msg.startsWith('PAYOUT_ALREADY_REVIEWED')) return new HttpError(409, 'That payout request has already been reviewed.', 'already_reviewed');
  if (msg.startsWith('PAYOUT_NOT_APPROVED')) return new HttpError(409, 'Only an approved payout can be marked as paid.', 'payout_not_approved');
  if (msg.startsWith('PAYOUT_BALANCE_CHANGED')) return new HttpError(409, 'The organizer’s available balance changed because of a refund liability. Reconcile the balance before approving.', 'payout_balance_changed');
  if (msg.startsWith('PAYOUT_NOT_FOUND')) return notFound('That payout request');
  if (msg.startsWith('PAYMENT_SECRET_INVALID')) {
    console.error('[payments] PAYMENTS_DB_SECRET does not match the one stored in the database (ent_set_payment_secret).');
    return new HttpError(503, 'Payments aren’t set up correctly on our side yet. Please try again later.', 'payments_misconfigured');
  }
  if (msg.startsWith('HAS_PAYMENTS')) return new HttpError(409, 'This event has payments, so it can’t be deleted. Refund your guests and keep the event page, or contact us to close it.', 'has_payments');
  if (msg.startsWith('TOO_MANY_SAVED')) return new HttpError(409, 'You can save up to 200 events. Remove a few, then try again.', 'too_many_saved');
  if (msg.startsWith('TOO_MANY_FOLLOWS')) return new HttpError(409, 'You can follow up to 200 hosts. Unfollow a few, then try again.', 'too_many_follows');
  if (msg.startsWith('TOO_MANY_FEATURED')) return new HttpError(409, 'Six events are already featured. Remove one first.', 'too_many_featured');
  if (msg.startsWith('NOT_ADMIN')) return new HttpError(403, ADMIN_MESSAGE, 'role_required');
  if (msg.startsWith('ALREADY_ORGANIZER')) return new HttpError(409, 'You can already host events.', 'already_organizer');
  if (msg.startsWith('APPLICATION_PENDING')) return new HttpError(409, 'You already have a request waiting for review.', 'application_pending');
  if (msg.startsWith('TOO_MANY_APPLICATIONS')) return new HttpError(429, 'You have sent three requests today. Please try again tomorrow.', 'too_many_applications');
  if (msg.startsWith('BAD_BRAND_NAME')) return new HttpError(400, 'Enter the name you host under (2 to 80 characters).', 'validation_error', { brand_name: 'Enter the name you host under (2 to 80 characters).' });
  if (msg.startsWith('BAD_ABOUT')) return new HttpError(400, 'Tell us a little more (20 to 1000 characters).', 'validation_error', { about: 'Tell us a little more (20 to 1000 characters).' });
  if (msg.startsWith('APPLICATION_NOT_FOUND')) return notFound('That request');
  if (msg.startsWith('ALREADY_REVIEWED')) return new HttpError(409, 'That request was already reviewed.', 'already_reviewed');
  if (msg.startsWith('BAD_DECISION')) return new HttpError(400, 'Choose approve or reject.', 'validation_error');
  if (msg.startsWith('NOTE_REQUIRED')) return new HttpError(400, 'Tell the applicant why, so they know what to change.', 'validation_error', { note: 'Tell the applicant why, so they know what to change.' });
  if (msg.startsWith('NOTE_TOO_LONG')) return new HttpError(400, 'Keep the note under 500 characters.', 'validation_error', { note: 'Keep the note under 500 characters.' });
  if (msg.startsWith('CANNOT_CHANGE_SELF')) return new HttpError(409, 'You can’t change your own role.', 'cannot_change_self');
  if (msg.startsWith('CANNOT_CHANGE_ADMIN')) return new HttpError(409, 'Admins can only be changed in the database, not here.', 'cannot_change_admin');
  if (msg.startsWith('BAD_ROLE')) return new HttpError(400, 'Choose organizer or attendee.', 'validation_error');
  if (msg.startsWith('USER_NOT_FOUND')) return notFound('That person');
  if (msg.startsWith('NOT_HOST')) return forbidden('Only the host can do that for this event.');
  if (msg.startsWith('NOT_DOOR_STAFF')) return forbidden('Only the host and door staff can do that for this event.');
  if (msg.startsWith('INVITE_EMAIL_MISMATCH')) return new HttpError(403, 'This invite was sent to a different email address. Sign in with the address it was sent to.', 'invite_wrong_account');
  if (msg.startsWith('INVITE_INVALID')) return new HttpError(404, 'This invite link isn’t valid any more. It may have expired or been used. Ask the host for a new one.', 'invite_invalid');
  if (msg.startsWith('INVITE_NOT_FOUND')) return new HttpError(404, 'We couldn’t find that invite.', 'not_found');
  if (msg.startsWith('STAFF_NOT_FOUND')) return new HttpError(404, 'That person isn’t on the door team.', 'not_found');
  if (msg.startsWith('TOO_MANY_STAFF')) return new HttpError(409, 'This event already has 20 door staff. Remove someone first.', 'too_many_staff');
  if (msg.startsWith('TOO_MANY_INVITES')) return new HttpError(409, 'There are too many open invites. Revoke some, or wait for them to expire.', 'too_many_invites');
  if (msg.startsWith('BAD_EMAIL')) return new HttpError(400, 'Enter a valid email address.', 'validation_error', { email: 'Enter a valid email address.' });
  if (msg.startsWith('NOT_SIGNED_IN') || code === 'PGRST301' || code === 'PGRST303') return new HttpError(401, 'Your session has expired. Please sign in again.', 'unauthorized');
  if (msg.startsWith('BAD_QUANTITY')) return new HttpError(400, 'Choose between 1 and 10 tickets.', 'validation_error');
  if (msg.startsWith('BOOKING_UPDATE_NOT_ALLOWED') || code === '42501') return forbidden();
  if (code === '23503') return new HttpError(409, 'This event still has bookings that the database won’t remove. Run backend/sql/supabase-setup.sql to allow deleting it.', 'has_bookings');
  if (isMissingFunction(error) || isMissingColumn(error) || code === '42P01') {
    console.error('[supabase] setup is incomplete:', msg);
    return new HttpError(503, SETUP_MESSAGE, 'setup_required');
  }
  console.error('[supabase]', code ?? '', msg);
  return new HttpError(502, fallback, 'upstream_error');
}

function authError(error) {
  const msg = String(error?.message ?? '');
  const status = error?.status;
  if (/invalid login credentials/i.test(msg)) return new HttpError(401, 'That email and password don’t match.', 'invalid_credentials');
  if (/email not confirmed/i.test(msg)) return new HttpError(403, 'Confirm your email address first, then sign in.', 'email_not_confirmed');
  if (/already registered|already been registered/i.test(msg)) return new HttpError(409, 'An account with that email already exists. Try signing in.', 'email_taken');
  if (/password/i.test(msg) && (status === 400 || status === 422)) return new HttpError(400, msg, 'validation_error', { password: msg });
  if (status === 429) return new HttpError(429, 'Too many attempts. Please wait a moment and try again.', 'rate_limited');
  console.error('[supabase auth]', status ?? '', msg);
  return new HttpError(502, 'Sign-in is unavailable right now. Please try again.', 'upstream_error');
}

export function createSupabaseStore({ url, key, fetchImpl, paymentsSecret = '', financeSecret = '', commissionBps = 0 }) {
  const opaqueKey = key.startsWith('sb_publishable_') || key.startsWith('sb_secret_');

  // Same header handling as the generated Lovable client: new-style API keys are not JWTs,
  // so they must go in `apikey` only, never in `Authorization`.
  const wrappedFetch = (input, init = {}) => {
    const headers = new Headers(typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined);
    if (init.headers) new Headers(init.headers).forEach((v, k) => headers.set(k, v));
    if (opaqueKey && headers.get('Authorization') === `Bearer ${key}`) headers.delete('Authorization');
    headers.set('apikey', key);
    return (fetchImpl ?? fetch)(input, { ...init, headers });
  };

  const make = (headers = {}) =>
    createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers, fetch: wrappedFetch },
    });

  let providerCache = { at: 0, value: null };
  const anon = make();
  // A fresh client per request with the visitor's own token, so row-level security applies to them.
  const asUser = (ctx) => make({ Authorization: `Bearer ${ctx.token}` });

  // Names come from what the person typed at sign-up, or from Google's profile (given_name, family_name, full_name).
  const mapUser = (u) => {
    if (!u) return u;
    const m = u.user_metadata ?? {};
    const [firstOfFull = '', ...restOfFull] = String(m.full_name ?? m.name ?? '').trim().split(/\s+/).filter(Boolean);
    return {
      id: u.id,
      email: u.email ?? '',
      first_name: m.first_name || m.given_name || firstOfFull,
      last_name: m.last_name || m.family_name || restOfFull.join(' '),
    };
  };
  const mapSession = (s) => s && { accessToken: s.access_token, refreshToken: s.refresh_token ?? null, expiresIn: s.expires_in ?? 3600, user: mapUser(s.user) };

  // Seat counts need to see everyone's bookings, which row-level security hides. They come from event_seats_taken().
  let seatsMissingUntil = 0;
  async function seatMap() {
    if (Date.now() < seatsMissingUntil) return null;
    const { data, error } = await anon.rpc('event_seats_taken');
    if (error) {
      if (isMissingFunction(error)) seatsMissingUntil = Date.now() + 60_000;
      console.warn('[supabase] event_seats_taken() unavailable, so "spots left" is hidden:', error.message);
      return null;
    }
    return new Map((data ?? []).map((r) => [r.event_id, Number(r.seats_taken)]));
  }
  const takenOf = (map, id) => (map ? (map.get(id) ?? 0) : null);

  async function eventRow(id) {
    const { data, error } = await selectEvents((cols) => anon.from('events').select(cols).eq('id', id).maybeSingle());
    if (error) {
      if (error.code === '22P02') return null; // not a valid uuid
      throw dbError(error);
    }
    return data;
  }

  async function ownedRow(ctx, id) {
    const row = await eventRow(id);
    if (!row) throw notFound('That event');
    if (row.organizer_id !== ctx.user.id) throw forbidden('Only the host can do that for this event.');
    return row;
  }

  const toStats = (r) => ({
    tickets_sold: Number(r.tickets_sold ?? 0),
    bookings_count: Number(r.bookings_count ?? 0),
    revenue: Number(r.revenue ?? 0),
    checked_in: Number(r.checked_in ?? 0),
  });

  async function statsFor(ctx, id) {
    const { data, error } = await asUser(ctx).rpc('organizer_event_stats');
    if (error) throw dbError(error);
    const row = (data ?? []).find((r) => r.event_id === id);
    return row ? toStats(row) : { tickets_sold: 0, bookings_count: 0, revenue: 0, checked_in: 0 };
  }

  const toRow = (input) => ({
    title: input.title,
    category: input.category,
    description: input.description,
    start_date: input.start_date,
    end_date: input.end_date,
    location: input.location,
    max_attendees: input.max_attendees,
    price: input.price,
    image_url: input.image_url,
  });

  // Changing a password, an email address or the name kept with the account goes to Supabase Auth with the person's own token.
  async function updateAuthUser(ctx, body) {
    const res = await wrappedFetch(`${url}/auth/v1/user`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${ctx.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* no body */
    }
    return { ok: res.ok, status: res.status, data, message: String(data?.msg ?? data?.message ?? data?.error_description ?? '') };
  }

  /** The person must type their current password again before it or their email changes. */
  async function confirmPassword(ctx, password, field = 'password') {
    const { error } = await anon.auth.signInWithPassword({ email: ctx.user.email, password });
    if (!error) return;
    if (/invalid login credentials/i.test(error.message)) {
      throw new HttpError(400, 'That isn’t your password.', 'validation_error', { [field]: 'That isn’t your password.' });
    }
    throw authError(error);
  }

  // Photos live in the public event-images bucket: https://<project>.supabase.co/storage/v1/object/public/event-images/<user>/<file>
  const publicPrefix = `${url}/storage/v1/object/public/${IMAGE_BUCKET}/`;
  async function dropImage(ctx, imageUrl) {
    if (!imageUrl?.startsWith(publicPrefix)) return;
    const path = decodeURIComponent(imageUrl.slice(publicPrefix.length));
    if (!path.startsWith(`${ctx.user.id}/`)) return;
    const { error } = await asUser(ctx).storage.from(IMAGE_BUCKET).remove([path]);
    if (error) console.warn('[supabase] could not remove an old event photo:', error.message);
  }

  /** Put a photo in the person's own folder of the public bucket and return its public address. */
  async function putImage(ctx, { buffer, type, ext }, namePrefix = '') {
    const client = asUser(ctx);
    const path = `${ctx.user.id}/${namePrefix}${randomUUID()}.${ext}`;
    const { error } = await client.storage.from(IMAGE_BUCKET).upload(path, buffer, { contentType: type, cacheControl: '31536000', upsert: false });
    if (error) {
      if (/bucket not found/i.test(error.message)) throw new HttpError(503, SETUP_MESSAGE, 'setup_required');
      if (/row-level security|unauthorized|not allowed/i.test(error.message)) throw forbidden('You can’t upload photos right now. Please sign in again.');
      console.error('[supabase storage]', error.message);
      throw new HttpError(502, 'We couldn’t upload that photo. Please try again.', 'upstream_error');
    }
    return client.storage.from(IMAGE_BUCKET).getPublicUrl(path).data.publicUrl;
  }

  const one = (data) => (Array.isArray(data) ? data[0] : data) ?? null;

  // Reads of events and bookings ask for the cancellation columns; if the database does not have them yet, ask again without.
  let cancelColumns = { ok: true, retryAt: 0 };
  const tryCancelColumns = () => cancelColumns.ok || Date.now() >= cancelColumns.retryAt;
  const noCancelColumns = (error) => {
    if (!isMissingColumn(error) || !/cancel/i.test(error.message ?? '')) return false;
    cancelColumns = { ok: false, retryAt: Date.now() + 60_000 };
    console.warn('[supabase] events.cancelled_at is missing, so event cancelling is off (run backend/sql/supabase-setup.sql to turn it on).');
    return true;
  };
  async function selectEvents(build) {
    const first = tryCancelColumns();
    let result = await build(first ? EVENT_COLS_V10 : EVENT_COLS);
    if (first && result.error && noCancelColumns(result.error)) result = await build(EVENT_COLS);
    else if (first && !result.error) cancelColumns = { ok: true, retryAt: 0 };
    return result;
  }
  async function selectBookings(build) {
    const first = tryCancelColumns();
    let result = await build(bookingCols(first));
    if (first && result.error && noCancelColumns(result.error)) result = await build(bookingCols(false));
    return result;
  }

  /**
   * Extras (follower counts, trending, featured ...) must never take a page down. If the part of the database that
   * serves one has not been set up yet, use the fallback and say so in the log.
   */
  async function soft(label, run, fallback) {
    try {
      const { data, error } = await run();
      if (error) {
        if (isMissingFunction(error) || isMissingTable(error)) console.warn(`[supabase] ${label} is not set up yet (run backend/sql/supabase-setup.sql):`, error.message);
        else console.warn(`[supabase] ${label} failed:`, error.message);
        return fallback;
      }
      return data ?? fallback;
    } catch (e) {
      console.warn(`[supabase] ${label} failed:`, e.message);
      return fallback;
    }
  }

  return {
    kind: 'supabase',
    ready: Promise.resolve(),

    /** Which parts of sql/supabase-setup.sql are missing (used at start-up and by /api/health). */
    async checkSetup() {
      const missing = [];
      const probe = async (name, args, label) => {
        const { error } = await anon.rpc(name, args);
        if (error && isMissingFunction(error)) missing.push(label);
      };
      const reachable = await anon.from('events').select('id').limit(1);
      if (reachable.error) return { ok: false, reachable: false, error: reachable.error.message, missing };
      await probe('event_seats_taken', undefined, 'event_seats_taken()');
      await probe('book_event', { _event_id: '00000000-0000-0000-0000-000000000000', _quantity: 1 }, 'book_event()');
      await probe('organizer_event_stats', undefined, 'organizer_event_stats()');
      await probe('hold_event', { _event_id: '00000000-0000-0000-0000-000000000000', _quantity: 1 }, 'hold_event()');
      await probe('begin_payment', { _booking_id: '00000000-0000-0000-0000-000000000000' }, 'begin_payment()');
      await probe('my_role', undefined, 'my_role()');
      await probe('apply_organizer', { _brand_name: '', _about: '', _event_types: null, _website_url: null, _instagram_url: null, _phone: null }, 'apply_organizer()');
      await probe('admin_overview', undefined, 'admin_overview()');
      await probe('record_payment_commission', { _reference: 'STAGE09_PROBE', _commission_bps: 0, _secret: '' }, 'record_payment_commission()');
      await probe('organizer_request_payout', { _organizer_id: '00000000-0000-0000-0000-000000000000', _amount_subunits: 10000, _method: 'mpesa', _destination: '+254712345678', _commission_bps: 0, _secret: '' }, 'organizer_request_payout()');
      const financeSetup = await anon.rpc('ent_finance_setup_status');
      if (financeSetup.error && isMissingFunction(financeSetup.error)) missing.push('Stage 09 financial migration');
      else if (!financeSetup.error && financeSetup.data?.ready !== true) missing.push('Stage 09 financial migration');
      await probe('host_directory', { _limit: 1 }, 'host_directory()');
      await probe('trending_events', { _days: 7, _limit: 1 }, 'trending_events()');
      await probe('organizer_cancel_event', { _event_id: '00000000-0000-0000-0000-000000000000', _reason: '' }, 'organizer_cancel_event()');
      await probe('notification_prefs_get', undefined, 'notification_prefs_get()');
      await probe('claim_my_deliveries', { _limit: 1 }, 'claim_my_deliveries()');
      for (const table of ['host_follows', 'featured_events', 'notifications', 'event_changes']) {
        const t = await anon.from(table).select('*').limit(1);
        if (t.error && isMissingTable(t.error)) missing.push(`${table} table`);
      }
      const loc = await anon.from('profiles').select('location').limit(1);
      if (loc.error && isMissingColumn(loc.error)) missing.push('profiles.location');
      const col = await anon.from('bookings').select('code').limit(1);
      if (col.error && isMissingColumn(col.error)) missing.push('bookings.code');
      const hold = await anon.from('bookings').select('hold_expires_at').limit(1);
      if (hold.error && isMissingColumn(hold.error)) missing.push('bookings.hold_expires_at');
      const cancels = await anon.from('events').select('cancelled_at').limit(1);
      if (cancels.error && isMissingColumn(cancels.error)) missing.push('events.cancelled_at');
      const made = await anon.from('events').select('created_at').limit(1);
      if (made.error && isMissingColumn(made.error)) missing.push('events.created_at');
      // Signed out, the saved list is off limits ("permission denied"); only a table that isn't there counts as missing.
      const saved = await anon.from('saved_events').select('event_id').limit(1);
      if (saved.error && (isMissingFunction(saved.error) || saved.error.code === '42P01')) missing.push('saved_events table');
      const hosts = await anon.from('organizer_profiles').select('user_id').limit(1);
      if (hosts.error && isMissingTable(hosts.error)) missing.push('organizer_profiles table');
      // True once ent_set_payment_secret() has been run: from then on paid events can only be booked by paying.
      const enforced = missing.includes('book_event()') ? null : await anon.rpc('ent_payments_enabled');
      return { ok: missing.length === 0, reachable: true, missing, paymentsEnforced: enforced?.error ? null : (enforced?.data ?? null) };
    },

    auth: {
      async signUp({ email, password, first_name, last_name, phone_number }) {
        const { data, error } = await anon.auth.signUp({
          email,
          password,
          options: { data: { first_name, last_name: last_name ?? '', phone_number: phone_number ?? '' } },
        });
        if (error) throw authError(error);
        // An address that is already registered comes back as a user with no identities and no session.
        if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          throw new HttpError(409, 'An account with that email already exists. Try signing in.', 'email_taken');
        }
        return { user: mapUser(data.user), session: mapSession(data.session) };
      },

      async signIn({ email, password }) {
        const { data, error } = await anon.auth.signInWithPassword({ email, password });
        if (error) throw authError(error);
        return { user: mapUser(data.user), session: mapSession(data.session) };
      },

      async getUser(token) {
        const { data, error } = await anon.auth.getUser(token);
        return error ? null : mapUser(data.user);
      },

      async refresh(refreshToken) {
        const { data, error } = await anon.auth.refreshSession({ refresh_token: refreshToken });
        return error || !data.session ? null : mapSession(data.session);
      },

      async signOut(token) {
        try {
          await wrappedFetch(`${url}/auth/v1/logout?scope=local`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
        } catch (error) {
          console.warn('[supabase] sign-out request failed:', error.message);
        }
      },

      async resetPassword({ email, redirectTo }) {
        const { error } = await anon.auth.resetPasswordForEmail(email, { redirectTo });
        if (error) console.warn('[supabase] password reset failed:', error.message); // never reveal whether the email exists
      },

      /** The tokens come from the link in the reset email. Returns a signed-in session, so the person lands signed in. */
      async updatePassword({ accessToken, refreshToken, password }) {
        const client = make();
        const set = await client.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
        if (set.error || !set.data.session) throw new HttpError(400, 'This reset link is not valid or has expired. Request a new one.', 'invalid_reset_link');
        const { data, error } = await client.auth.updateUser({ password });
        if (error) {
          if (/same.*password|different from the old/i.test(error.message)) {
            throw new HttpError(400, 'Choose a password you haven’t used before.', 'validation_error', { password: 'Choose a password you haven’t used before.' });
          }
          throw authError(error);
        }
        return { user: mapUser(data.user), session: mapSession(set.data.session) };
      },

      /** Turn tokens received from a sign-in redirect (Google) into a session, after checking them with Supabase. */
      async sessionFromTokens({ accessToken, refreshToken, expiresIn }) {
        const { data, error } = await anon.auth.getUser(accessToken);
        if (error || !data.user) throw new HttpError(401, 'That sign-in link is not valid or has expired. Please try again.', 'invalid_session');
        return { user: mapUser(data.user), session: { accessToken, refreshToken: refreshToken ?? null, expiresIn: expiresIn ?? 3600, user: mapUser(data.user) } };
      },

      oauthUrl({ provider, redirectTo }) {
        return `${url}/auth/v1/authorize?provider=${encodeURIComponent(provider)}&redirect_to=${encodeURIComponent(redirectTo)}`;
      },

      /** Which sign-in providers the project has switched on (cached for five minutes). */
      async providers() {
        if (providerCache.value && Date.now() - providerCache.at < 300_000) return providerCache.value;
        let value = { google: false };
        try {
          const res = await wrappedFetch(`${url}/auth/v1/settings`);
          if (res.ok) value = { google: (await res.json())?.external?.google === true };
        } catch (error) {
          console.warn('[supabase] could not read the auth settings:', error.message);
        }
        providerCache = { at: Date.now(), value };
        return value;
      },
    },

    events: {
      async list({ q, category } = {}) {
        const { data, error } = await selectEvents((cols) =>
          anon.from('events').select(cols).gte('end_date', new Date().toISOString()).order('start_date', { ascending: true }).limit(500),
        );
        if (error) throw dbError(error);
        const taken = await seatMap();
        const needle = q?.trim().toLowerCase();
        const cat = category && category !== 'All events' ? category : null;
        return data
          .filter((r) => !r.cancelled_at)
          .filter((r) => !cat || sameCategory(r.category, cat))
          .filter((r) => !needle || [r.title, r.description, r.location, r.category].some((v) => (v ?? '').toLowerCase().includes(needle)))
          .map((r) => eventView(r, takenOf(taken, r.id)));
      },

      async get(id) {
        const row = await eventRow(id);
        if (!row) return null;
        return eventView(row, takenOf(await seatMap(), row.id));
      },

      /** The public log of date, time and place changes (and the cancellation), newest first. */
      async changes(id) {
        const rows = await soft('event_changes', () => anon.from('event_changes').select('id,kind,changed_at,changes,reason').eq('event_id', id).order('changed_at', { ascending: false }).order('id', { ascending: false }).limit(20), []);
        return rows.map(changeView);
      },
    },

    // Events a signed-in person has saved. Row-level security keeps each person to their own rows.
    saved: {
      async list(ctx) {
        const { data, error } = await asUser(ctx).from('saved_events').select('event_id').order('created_at', { ascending: false }).limit(200);
        if (error) throw dbError(error, { fallback: 'We couldn’t load your saved events.' });
        return data.map((r) => r.event_id);
      },

      async add(ctx, eventId) {
        if (!(await eventRow(eventId))) throw notFound('That event');
        const { error } = await asUser(ctx).from('saved_events').upsert({ event_id: eventId }, { onConflict: 'user_id,event_id', ignoreDuplicates: true });
        if (error) throw dbError(error, { fallback: 'We couldn’t save that event.' });
      },

      async remove(ctx, eventId) {
        const { error } = await asUser(ctx).from('saved_events').delete().eq('event_id', eventId);
        if (error) throw dbError(error, { fallback: 'We couldn’t remove that event from your saved list.' });
      },
    },

    // The public face of a host. Anyone can read it; only its owner can write it (row-level security).
    hosts: {
      async get(id, ctx = null) {
        const { data, error } = await anon.from('organizer_profiles').select(HOST_COLS).eq('user_id', id).maybeSingle();
        if (error) {
          if (error.code === '22P02' || isMissingTable(error)) return null; // not a valid uuid, or profiles not set up yet
          throw dbError(error, { fallback: 'We couldn’t load that host.' });
        }
        if (!data) return null;
        const now = new Date().toISOString();
        const [{ data: rows, error: eventsError }, { data: pastRows }] = await Promise.all([
          selectEvents((cols) => anon.from('events').select(cols).eq('organizer_id', id).gte('end_date', now).order('start_date', { ascending: true }).limit(100)),
          selectEvents((cols) => anon.from('events').select(cols).eq('organizer_id', id).lt('end_date', now).order('start_date', { ascending: false }).limit(12)),
        ]);
        if (eventsError) throw dbError(eventsError, { fallback: 'We couldn’t load that host’s events.' });
        const [taken, followers, approved, following] = await Promise.all([
          seatMap(),
          soft('host_follower_count()', () => anon.rpc('host_follower_count', { _host: id }), 0),
          soft('host_is_approved()', () => anon.rpc('host_is_approved', { _host: id }), false),
          ctx?.user ? soft('host_follows', () => asUser(ctx).from('host_follows').select('host_id').eq('host_id', id).maybeSingle(), null) : null,
        ]);
        return {
          host: { ...hostView(data), approved: approved === true, follower_count: Number(followers) || 0, following: Boolean(following) },
          events: rows.filter((r) => !r.cancelled_at).map((r) => eventView(r, takenOf(taken, r.id))),
          past_events: (pastRows ?? []).map((r) => eventView(r, takenOf(taken, r.id))),
        };
      },

      /** Hosts with a public page and something coming up, for the "Hosts on digi" strip. */
      async list(limit = 12) {
        return soft('host_directory()', () => anon.rpc('host_directory', { _limit: limit }), []);
      },

      async ofEvent(eventId) {
        const row = await eventRow(eventId);
        if (!row?.organizer_id) return null;
        const { data, error } = await anon.from('organizer_profiles').select('user_id,display_name,logo_url').eq('user_id', row.organizer_id).maybeSingle();
        if (error) {
          // An event page must keep working even if the profiles table hasn't been created yet.
          if (!isMissingTable(error)) console.warn('[supabase] could not read the host profile:', error.message);
          return null;
        }
        return data ? { id: data.user_id, name: data.display_name, logo_url: data.logo_url ?? null } : null;
      },

      async mine(ctx) {
        const { data, error } = await asUser(ctx).from('organizer_profiles').select(HOST_COLS).eq('user_id', ctx.user.id).maybeSingle();
        if (error) throw dbError(error, { fallback: 'We couldn’t load your host profile.' });
        return data ? hostView(data) : null;
      },

      async save(ctx, input) {
        const client = asUser(ctx);
        const { data: before, error: readError } = await client.from('organizer_profiles').select('logo_url,cover_url').eq('user_id', ctx.user.id).maybeSingle();
        if (readError) throw dbError(readError, { fallback: 'We couldn’t save your host profile.' });
        const { data, error } = await client
          .from('organizer_profiles')
          .upsert({ ...input, user_id: ctx.user.id, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
          .select(HOST_COLS)
          .single();
        if (error) throw dbError(error, { fallback: 'We couldn’t save your host profile.' });
        for (const field of ['logo_url', 'cover_url']) if (before && before[field] !== data[field]) await dropImage(ctx, before[field]);
        return hostView(data);
      },

      async remove(ctx) {
        const client = asUser(ctx);
        const { data: before } = await client.from('organizer_profiles').select('logo_url,cover_url').eq('user_id', ctx.user.id).maybeSingle();
        const { error } = await client.from('organizer_profiles').delete().eq('user_id', ctx.user.id);
        if (error) throw dbError(error, { fallback: 'We couldn’t remove your host profile.' });
        if (before) {
          await dropImage(ctx, before.logo_url);
          await dropImage(ctx, before.cover_url);
        }
      },
    },

    // Hosts a signed-in person follows. Row-level security keeps each person to their own rows.
    follows: {
      async list(ctx) {
        const { data, error } = await asUser(ctx).from('host_follows').select('host_id').order('created_at', { ascending: false }).limit(200);
        if (error) throw dbError(error, { fallback: 'We couldn’t load the hosts you follow.' });
        return data.map((r) => r.host_id);
      },

      async add(ctx, hostId) {
        if (ctx.user.id === hostId) throw new HttpError(409, 'You can’t follow yourself.', 'cannot_follow_self');
        const { data, error: lookup } = await anon.from('organizer_profiles').select('user_id').eq('user_id', hostId).maybeSingle();
        if (lookup && lookup.code !== '22P02') throw dbError(lookup, { fallback: 'We couldn’t follow that host.' });
        if (!data) throw notFound('That host');
        const { error } = await asUser(ctx).from('host_follows').upsert({ host_id: hostId }, { onConflict: 'user_id,host_id', ignoreDuplicates: true });
        if (error) throw dbError(error, { fallback: 'We couldn’t follow that host.' });
      },

      async remove(ctx, hostId) {
        const { error } = await asUser(ctx).from('host_follows').delete().eq('host_id', hostId);
        if (error) throw dbError(error, { fallback: 'We couldn’t unfollow that host.' });
      },
    },

    // What the home page's lists are worked out from (see src/home.js).
    home: {
      async upcoming() {
        const { data: all, error } = await selectEvents((cols) => anon.from('events').select(cols).gte('end_date', new Date().toISOString()).order('start_date', { ascending: true }).limit(500));
        if (error) throw dbError(error);
        const data = all.filter((r) => !r.cancelled_at);
        const [taken, hosts] = await Promise.all([seatMap(), soft('organizer_profiles', () => anon.from('organizer_profiles').select('user_id').limit(2000), [])]);
        const withPage = new Set(hosts.map((h) => h.user_id));
        return data.map((r) => ({ event: eventView(r, takenOf(taken, r.id)), host_id: withPage.has(r.organizer_id) ? r.organizer_id : null }));
      },

      async trending(days = 7) {
        const rows = await soft('trending_events()', () => anon.rpc('trending_events', { _days: days, _limit: 20 }), []);
        return rows.map((r) => ({ event_id: r.event_id, tickets: Number(r.tickets) }));
      },

      async featured() {
        const rows = await soft('featured_events', () => anon.from('featured_events').select('event_id').order('created_at', { ascending: true }).limit(50), []);
        return rows.map((r) => r.event_id);
      },

      async signals(ctx) {
        const user = ctx?.user;
        if (!user) return { signed_in: false, saved: [], booked: [], follows: [], location: null };
        const client = asUser(ctx);
        const [saved, booked, follows, profile] = await Promise.all([
          soft('saved_events', () => client.from('saved_events').select('event_id').limit(200), []),
          soft('bookings', () => client.from('bookings').select('event_id,booking_status,events(category)').neq('booking_status', 'cancelled').limit(200), []),
          soft('host_follows', () => client.from('host_follows').select('host_id').limit(200), []),
          soft('profiles', () => client.from('profiles').select('location').eq('id', user.id).maybeSingle(), null),
        ]);
        return {
          signed_in: true,
          saved: saved.map((r) => r.event_id),
          booked: booked.map((r) => ({ event_id: r.event_id, category: canonicalCategory(r.events?.category) })),
          follows: follows.map((r) => r.host_id),
          location: profile?.location ?? null,
        };
      },
    },

    bookings: {
      async book(ctx, eventId, quantity) {
        const row = await eventRow(eventId);
        if (!row) throw notFound('That event');
        // One atomic database function: it locks the event, checks the seats left, then writes.
        const { data, error } = await asUser(ctx).rpc('book_event', { _event_id: eventId, _quantity: quantity });
        if (error) throw dbError(error, { fallback: 'We couldn’t complete that booking.' });
        return bookingView(Array.isArray(data) ? data[0] : data, row);
      },

      /** Paid events: keep the seats for 15 minutes while the person pays. */
      async hold(ctx, eventId, quantity) {
        const row = await eventRow(eventId);
        if (!row) throw notFound('That event');
        const { data, error } = await asUser(ctx).rpc('hold_event', { _event_id: eventId, _quantity: quantity });
        if (error) throw dbError(error, { fallback: 'We couldn’t reserve those seats.' });
        return bookingView(Array.isArray(data) ? data[0] : data, row);
      },

      async listMine(ctx) {
        const client = asUser(ctx);
        const [{ data, error }, states] = await Promise.all([
          selectBookings((cols) => client.from('bookings').select(cols).eq('user_id', ctx.user.id).order('booking_date', { ascending: false })),
          soft('my_refund_states()', () => client.rpc('my_refund_states'), []),
        ]);
        if (error) throw dbError(error);
        const refund = new Map(states.map((r) => [r.out_booking_id, r.out_state]));
        // A booking still waiting for payment is only worth showing while its seats are held.
        return data.filter((r) => r.booking_status !== 'pending' || new Date(r.hold_expires_at).getTime() > Date.now()).map((r) => bookingView({ ...r, refund: refund.get(r.id) ?? null }, r.events));
      },

      async cancel(ctx, id) {
        const { data, error } = await asUser(ctx).rpc('cancel_booking', { _booking_id: id });
        if (error) throw dbError(error, { fallback: 'We couldn’t cancel that booking.', missing: 'That booking' });
        const row = Array.isArray(data) ? data[0] : data;
        return bookingView(row, await eventRow(row.event_id));
      },
    },

    payments: {
      /** Start a payment attempt for my own unpaid booking. */
      async begin(ctx, bookingId) {
        const { data, error } = await asUser(ctx).rpc('begin_payment', { _booking_id: bookingId });
        if (error) throw dbError(error, { fallback: 'We couldn’t start that payment.', missing: 'That booking' });
        const r = Array.isArray(data) ? data[0] : data;
        return { reference: r.reference, amount_subunits: Number(r.amount_subunits), currency: r.currency, event_title: r.event_title, hold_expires_at: r.hold_expires_at };
      },

      /** What I can see about one of my own payments (null when it is not mine). */
      async lookup(ctx, reference) {
        const { data, error } = await asUser(ctx).rpc('my_payment', { _reference: reference });
        if (error) throw dbError(error);
        const r = Array.isArray(data) ? data[0] : data;
        return r ? { reference: r.reference, booking_id: r.booking_id, amount_subunits: Number(r.amount_subunits), currency: r.currency, status: r.status, event_title: r.event_title } : null;
      },

      /** Money has arrived (Paystack said so). Needs the server secret, so only this server can call it. */
      async confirm({ reference, amount, currency, commissionBps = 0 }) {
        let result = await anon.rpc('confirm_booking_payment_v2', { _reference: reference, _amount: amount, _currency: currency, _secret: paymentsSecret, _commission_bps: commissionBps });
        if (result.error && isMissingFunction(result.error)) {
          // Backward-compatible path until the Stage 09 SQL migration is installed. The later snapshot call is idempotent.
          result = await anon.rpc('confirm_booking_payment', { _reference: reference, _amount: amount, _currency: currency, _secret: paymentsSecret });
          if (!result.error) {
            const row = Array.isArray(result.data) ? result.data[0] : result.data;
            if (row?.out_payment_status === 'paid') {
              const snapshot = await anon.rpc('record_payment_commission', { _reference: reference, _commission_bps: commissionBps, _secret: paymentsSecret });
              if (snapshot.error && !isMissingFunction(snapshot.error)) throw dbError(snapshot.error, { fallback: 'The payment succeeded, but its financial record could not be completed. Please retry verification.' });
              if (snapshot.error && isMissingFunction(snapshot.error)) console.warn('[finance] apply stage-09-financials.sql to enable immutable commission snapshots.');
            }
          }
        }
        if (result.error) throw dbError(result.error, { fallback: 'We couldn’t record that payment.' });
        const r = Array.isArray(result.data) ? result.data[0] : result.data;
        return { booking_id: r.out_booking_id, booking_status: r.out_booking_status, payment_status: r.out_payment_status };
      },
    },

    organizer: {
      async financialSummary(ctx, commissionBps = 0) {
        const { data, error } = await asUser(ctx).rpc('organizer_financial_summary', { _commission_bps: commissionBps });
        if (error) throw dbError(error, { fallback: 'We couldn’t load your financial summary.' });
        return data ?? { currency: 'KES', gross_subunits: 0, commission_subunits: 0, net_earnings_subunits: 0, pending_subunits: 0, approved_subunits: 0, paid_out_subunits: 0, available_subunits: 0, payouts: [] };
      },

      async requestPayout(ctx, { amount_subunits, method, destination, commissionBps = 0 }) {
        if (!financeSecret || financeSecret.length < 32) throw new HttpError(503, 'Payout requests are not configured yet. Please contact Digi support.', 'finance_not_configured');
        const { data, error } = await anon.rpc('organizer_request_payout', { _organizer_id: ctx.user.id, _amount_subunits: amount_subunits, _method: method, _destination: destination, _commission_bps: commissionBps, _secret: financeSecret });
        if (error) throw dbError(error, { fallback: 'We couldn’t submit your payout request.' });
        return one(data);
      },

      /** Payments that have to go back to guests. */
      async refunds(ctx, id) {
        const { data, error } = await asUser(ctx).rpc('organizer_refunds', { _event_id: id });
        if (error) throw dbError(error, { missing: 'That event' });
        return (data ?? []).map((r) => ({ reference: r.ref, first_name: r.first_name, last_name: r.last_name, email: r.email, amount: Number(r.amount), paid_at: r.paid_at }));
      },

      async refundHistory(ctx, id) {
        const { data, error } = await asUser(ctx).rpc('organizer_refund_history', { _event_id: id });
        if (error) throw dbError(error, { missing: 'That event', fallback: 'We couldn’t load the refund history. Apply the Stage 10 database migration and try again.' });
        return (data ?? []).map((r) => ({ reference: r.ref, method: r.method, external_reference: r.external_reference, amount: Number(r.amount), recorded_at: r.recorded_at, note: r.note }));
      },

      async markRefunded(ctx, id, reference, details) {
        const { error } = await asUser(ctx).rpc('organizer_mark_refunded_v2', { _event_id: id, _reference: reference, _method: details.method, _external_reference: details.external_reference, _note: details.note });
        if (error) throw dbError(error, { missing: 'That payment', fallback: 'We couldn’t record this refund. Apply the Stage 10 database migration and try again.' });
      },

      async summary(ctx) {
        const client = asUser(ctx);
        const [mine, stats, daily] = await Promise.all([
          selectEvents((cols) => client.from('events').select(cols).eq('organizer_id', ctx.user.id).order('start_date', { ascending: true })),
          client.rpc('organizer_event_stats'),
          client.rpc('organizer_sales_by_day', { _days: SALES_DAYS }),
        ]);
        for (const r of [mine, stats, daily]) if (r.error) throw dbError(r.error);
        return buildSummary({
          events: mine.data.map((r) => eventView(r, null)),
          stats: new Map((stats.data ?? []).map((r) => [r.event_id, toStats(r)])),
          daily: (daily.data ?? []).map((r) => ({ day: r.day, tickets: Number(r.tickets), revenue: Number(r.revenue) })),
        });
      },

      async get(ctx, id) {
        const row = await ownedRow(ctx, id);
        const s = await statsFor(ctx, id);
        return { ...eventView(row, s.tickets_sold), tickets_booked: s.tickets_sold, bookings_count: s.bookings_count, revenue: s.revenue, checked_in: s.checked_in };
      },

      async create(ctx, input) {
        const { data, error } = await selectEvents((cols) => asUser(ctx).from('events').insert({ ...toRow(input), organizer_id: ctx.user.id }).select(cols).single());
        if (error) throw dbError(error, { fallback: 'We couldn’t save that event.' });
        return eventView(data, 0);
      },

      async update(ctx, id, input) {
        const current = await ownedRow(ctx, id);
        const { tickets_sold: taken } = await statsFor(ctx, id);
        if (input.max_attendees != null && input.max_attendees < taken) {
          const message = `${taken} ticket${taken === 1 ? ' is' : 's are'} already booked, so the limit can’t go below that.`;
          throw new HttpError(409, message, 'capacity_below_booked', { max_attendees: message });
        }
        if (current.cancelled_at) throw new HttpError(409, 'This event was cancelled by the host.', 'event_cancelled');
        const { data, error } = await selectEvents((cols) =>
          asUser(ctx).from('events').update({ ...toRow(input), updated_at: new Date().toISOString() }).eq('id', id).eq('organizer_id', ctx.user.id).select(cols).maybeSingle(),
        );
        if (error) throw dbError(error, { fallback: 'We couldn’t save those changes.' });
        if (!data) throw notFound('That event');
        if (current.image_url !== data.image_url) await dropImage(ctx, current.image_url);
        return eventView(data, taken);
      },

      /** Cancel an event: every ticket is cancelled and its holder told, paid tickets go on the refund list. The event stays. */
      async cancel(ctx, id, reason) {
        await ownedRow(ctx, id);
        const { data, error } = await asUser(ctx).rpc('organizer_cancel_event', { _event_id: id, _reason: reason });
        if (error) throw dbError(error, { fallback: 'We couldn’t cancel that event.', missing: 'That event' });
        const r = one(data);
        return { cancelled_bookings: Number(r?.out_cancelled_bookings ?? 0), refunds_due: Number(r?.out_refunds_due ?? 0) };
      },

      async remove(ctx, id) {
        const row = await ownedRow(ctx, id);
        const { error } = await asUser(ctx).from('events').delete().eq('id', id).eq('organizer_id', ctx.user.id);
        if (error) throw dbError(error, { fallback: 'We couldn’t delete that event.' });
        await dropImage(ctx, row.image_url);
      },

      async attendees(ctx, id) {
        const { data, error } = await asUser(ctx).rpc('organizer_attendees', { _event_id: id });
        if (error) throw dbError(error, { fallback: 'We couldn’t load the attendees.' });
        return (data ?? []).map(attendeeView);
      },

      async listStaff(ctx, id) {
        const { data, error } = await asUser(ctx).rpc('organizer_staff', { _event_id: id });
        if (error) throw dbError(error, { fallback: 'We couldn’t load your door team.' });
        const rows = (data ?? []).map(staffRowView);
        return { staff: rows.filter((r) => r.kind === 'staff'), invites: rows.filter((r) => r.kind === 'invite') };
      },

      /** Returns the invite's secret once. The database keeps only a hash of it. */
      async inviteStaff(ctx, id, { email, label }) {
        const { data, error } = await asUser(ctx).rpc('organizer_create_staff_invite', { _event_id: id, _email: email, _label: label });
        if (error) throw dbError(error, { fallback: 'We couldn’t create that invite.' });
        const r = Array.isArray(data) ? data[0] : data;
        return { invite: { id: r.invite_id, email: r.invite_email, label: r.invite_label, expires_at: r.invite_expires_at }, token: r.invite_token };
      },

      async revokeStaffInvite(ctx, id, inviteId) {
        const { error } = await asUser(ctx).rpc('organizer_revoke_staff_invite', { _event_id: id, _invite_id: inviteId });
        if (error) throw dbError(error, { fallback: 'We couldn’t revoke that invite.' });
      },

      async removeStaff(ctx, id, userId) {
        const { error } = await asUser(ctx).rpc('organizer_remove_staff', { _event_id: id, _user_id: userId });
        if (error) throw dbError(error, { fallback: 'We couldn’t remove that person.' });
      },

      async uploadImage(ctx, image) {
        return { image_url: await putImage(ctx, image) };
      },
    },

    // Each person's notification centre, their choices, the browsers they allowed, and the queue the server sends from.
    // Every call runs with the person's own token; the database decides what they may see or collect.
    notifications: {
      async list(ctx, limit = 30) {
        const client = asUser(ctx);
        const [rows, unread] = await Promise.all([
          soft('notifications', () => client.from('notifications').select('id,kind,title,body,url,event_id,created_at,read_at').order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit), []),
          this.unread(ctx),
        ]);
        return { notifications: rows.map(notificationView), unread };
      },

      async unread(ctx) {
        try {
          const { count, error } = await asUser(ctx).from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null);
          if (error) {
            if (!isMissingTable(error)) console.warn('[supabase] could not count notifications:', error.message);
            return 0;
          }
          return count ?? 0;
        } catch (e) {
          console.warn('[supabase] could not count notifications:', e.message);
          return 0;
        }
      },

      async markRead(ctx, { ids = [], all = false }) {
        const { data, error } = await asUser(ctx).rpc('notifications_mark_read', { _ids: ids, _all: all });
        if (error) throw dbError(error, { fallback: 'We couldn’t mark those as read.' });
        return Number(data ?? 0);
      },

      async getPrefs(ctx) {
        const { data, error } = await asUser(ctx).rpc('notification_prefs_get');
        if (error) throw dbError(error, { fallback: 'We couldn’t load your notification settings.' });
        const r = one(data) ?? {};
        return prefsView({
          tickets_push: r.out_tickets_push ?? true,
          news_in_app: r.out_news_in_app ?? true,
          news_push: r.out_news_push ?? false,
          tickets_whatsapp: r.out_tickets_whatsapp ?? false,
          whatsapp_number: r.out_whatsapp_number ?? null,
          whatsapp_consent_at: r.out_whatsapp_consent_at ?? null,
          push_devices: r.out_push_devices ?? 0,
        });
      },

      async setPrefs(ctx, input) {
        const { error } = await asUser(ctx).rpc('notification_prefs_set', { _prefs: Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) });
        if (error) throw dbError(error, { fallback: 'We couldn’t save your notification settings.' });
      },

      async subscribe(ctx, { endpoint, keys }, userAgent = null) {
        const { error } = await asUser(ctx).rpc('push_subscribe', { _endpoint: endpoint, _p256dh: keys.p256dh, _auth: keys.auth, _user_agent: userAgent });
        if (error) throw dbError(error, { fallback: 'We couldn’t turn on notifications for this browser.' });
      },

      async unsubscribe(ctx, endpoint) {
        const { error } = await asUser(ctx).rpc('push_unsubscribe', { _endpoint: endpoint });
        if (error) throw dbError(error, { fallback: 'We couldn’t turn off notifications for this browser.' });
      },

      /** The push and WhatsApp messages that the caller's own action created, handed out once. */
      async claim(ctx, limit = 200) {
        const { data, error } = await asUser(ctx).rpc('claim_my_deliveries', { _limit: limit });
        if (error) throw dbError(error, { fallback: 'We couldn’t collect the messages to send.' });
        return (data ?? []).map((r) => ({
          id: Number(r.out_id), channel: r.out_channel, endpoint: r.out_endpoint, p256dh: r.out_p256dh, auth: r.out_auth, phone: r.out_phone,
          title: r.out_title, body: r.out_body, url: r.out_url,
        }));
      },

      async finish(ctx, id, status, error = null, gone = false) {
        const { error: failed } = await asUser(ctx).rpc('finish_my_delivery', { _id: id, _status: status, _error: error, _gone: gone });
        if (failed) throw dbError(failed, { fallback: 'We couldn’t record that message.' });
      },
    },

    // "attendee", "organizer" or "admin". The database decides; nothing the browser sends is trusted for this.
    roles: {
      async mine(ctx) {
        const { data, error } = await asUser(ctx).rpc('my_role');
        if (error) throw dbError(error, { fallback: 'We couldn’t check your account.' });
        return String(data ?? 'attendee');
      },
    },

    // Asking to become a host. An admin decides (see `admin` below).
    application: {
      async mine(ctx) {
        const { data, error } = await asUser(ctx).rpc('my_application');
        if (error) throw dbError(error, { fallback: 'We couldn’t load your request.' });
        const row = one(data);
        return row ? applicationView(row) : null;
      },

      async apply(ctx, input) {
        const { data, error } = await asUser(ctx).rpc('apply_organizer', {
          _brand_name: input.brand_name,
          _about: input.about,
          _event_types: input.event_types,
          _website_url: input.website_url,
          _instagram_url: input.instagram_url,
          _phone: input.phone,
        });
        if (error) throw dbError(error, { fallback: 'We couldn’t send your request.' });
        return applicationView(one(data));
      },
    },

    // The admin area: every function checks, inside the database, that the caller is an admin.
    admin: {
      async payoutRequests(ctx, { status = 'all' } = {}) {
        const { data, error } = await asUser(ctx).rpc('admin_list_payout_requests', { _status: status, _limit: 200 });
        if (error) throw dbError(error, { fallback: 'We couldn’t load payout requests.' });
        return data ?? [];
      },

      async reviewPayout(ctx, id, { decision, note }) {
        const { data, error } = await asUser(ctx).rpc('admin_review_payout_request', { _id: id, _decision: decision, _note: note ?? null });
        if (error) throw dbError(error, { fallback: 'We couldn’t review that payout request.' });
        return one(data);
      },

      async markPayoutPaid(ctx, id, externalReference) {
        const { data, error } = await asUser(ctx).rpc('admin_mark_payout_paid', { _id: id, _external_reference: externalReference });
        if (error) throw dbError(error, { fallback: 'We couldn’t record that payout.' });
        return one(data);
      },

      async overview(ctx) {
        const { data, error } = await asUser(ctx).rpc('admin_overview');
        if (error) throw dbError(error, { fallback: 'We couldn’t load the overview.' });
        return adminOverviewView(one(data) ?? {});
      },

      async applications(ctx, { status = 'pending' } = {}) {
        const { data, error } = await asUser(ctx).rpc('admin_list_applications', { _status: status, _limit: 200 });
        if (error) throw dbError(error, { fallback: 'We couldn’t load the requests.' });
        return (data ?? []).map(adminApplicationView);
      },

      async review(ctx, id, { decision, note }) {
        const { data, error } = await asUser(ctx).rpc('admin_review_application', { _id: id, _decision: decision, _note: note });
        if (error) throw dbError(error, { fallback: 'We couldn’t save that decision.', missing: 'That request' });
        return applicationView(one(data));
      },

      async users(ctx, { q } = {}) {
        const { data, error } = await asUser(ctx).rpc('admin_list_users', { _q: q ?? null, _limit: 100 });
        if (error) throw dbError(error, { fallback: 'We couldn’t load the people.' });
        return (data ?? []).map(adminUserView);
      },

      async setRole(ctx, userId, role) {
        const { error } = await asUser(ctx).rpc('admin_set_role', { _user_id: userId, _role: role });
        if (error) throw dbError(error, { fallback: 'We couldn’t change that role.', missing: 'That person' });
        return role;
      },

      /** Upcoming events with whether each is on the home page's Featured list. Admins only (the call itself is not secret, the toggle is). */
      async featured(ctx) {
        const { error: gate } = await asUser(ctx).rpc('admin_overview');
        if (gate) throw dbError(gate, { fallback: 'We couldn’t load the events.' });
        const [events, ids] = await Promise.all([store.events.list(), store.home.featured()]);
        const on = new Set(ids);
        return events.map((event) => ({ event, featured: on.has(event.id) })).sort((a, b) => Number(b.featured) - Number(a.featured));
      },

      async setFeatured(ctx, eventId, on) {
        const { error } = await asUser(ctx).rpc('admin_set_featured', { _event_id: eventId, _on: on });
        if (error) throw dbError(error, { fallback: 'We couldn’t change that.', missing: 'That event' });
        return on;
      },

      async activity(ctx) {
        const { data, error } = await asUser(ctx).rpc('admin_activity', { _limit: 100 });
        if (error) throw dbError(error, { fallback: 'We couldn’t load the activity.' });
        return (data ?? []).map(adminActivityView);
      },
    },

    // The signed-in person's own details. Row-level security keeps each person to their own row.
    profile: {
      async get(ctx) {
        const { data, error } = await asUser(ctx).from('profiles').select(PROFILE_COLS).eq('id', ctx.user.id).maybeSingle();
        if (error) throw dbError(error, { fallback: 'We couldn’t load your profile.' });
        return profileView({
          email: ctx.user.email,
          first_name: data?.first_name || ctx.user.first_name,
          last_name: data?.last_name || ctx.user.last_name,
          phone_number: data?.phone_number ?? null,
          location: data?.location ?? null,
          profile_picture_url: data?.profile_picture_url ?? null,
        });
      },

      async update(ctx, input) {
        const row = { id: ctx.user.id, first_name: input.first_name, last_name: input.last_name ?? '', phone_number: input.phone_number, location: input.location, updated_at: new Date().toISOString() };
        const { data, error } = await asUser(ctx).from('profiles').upsert(row, { onConflict: 'id' }).select(PROFILE_COLS).single();
        if (error) throw dbError(error, { fallback: 'We couldn’t save your profile.' });
        // The name kept with the account (shown in the header, used on tickets) follows along.
        const kept = await updateAuthUser(ctx, { data: { first_name: input.first_name, last_name: input.last_name ?? '', phone_number: input.phone_number ?? '' } });
        if (!kept.ok) console.warn('[supabase] could not update the account name:', kept.message);
        return profileView({ email: ctx.user.email, ...data });
      },

      async uploadPicture(ctx, image) {
        const client = asUser(ctx);
        const { data: before, error: readError } = await client.from('profiles').select('profile_picture_url').eq('id', ctx.user.id).maybeSingle();
        if (readError) throw dbError(readError, { fallback: 'We couldn’t save your picture.' });
        const picture = await putImage(ctx, image, 'avatar-');
        const { data, error } = await client.from('profiles').upsert({ id: ctx.user.id, profile_picture_url: picture, updated_at: new Date().toISOString() }, { onConflict: 'id' }).select(PROFILE_COLS).single();
        if (error) {
          await dropImage(ctx, picture);
          throw dbError(error, { fallback: 'We couldn’t save your picture.' });
        }
        if (before?.profile_picture_url && before.profile_picture_url !== picture) await dropImage(ctx, before.profile_picture_url);
        return profileView({ email: ctx.user.email, ...data });
      },

      async removePicture(ctx) {
        const client = asUser(ctx);
        const { data: before } = await client.from('profiles').select('profile_picture_url').eq('id', ctx.user.id).maybeSingle();
        const { error } = await client.from('profiles').update({ profile_picture_url: null, updated_at: new Date().toISOString() }).eq('id', ctx.user.id);
        if (error) throw dbError(error, { fallback: 'We couldn’t remove your picture.' });
        if (before?.profile_picture_url) await dropImage(ctx, before.profile_picture_url);
      },

      async changePassword(ctx, { current_password, new_password }) {
        await confirmPassword(ctx, current_password, 'current_password');
        const res = await updateAuthUser(ctx, { password: new_password });
        if (res.ok) return;
        if (/same.*password|different from the old/i.test(res.message)) {
          throw new HttpError(400, 'Choose a password you haven’t used before.', 'validation_error', { new_password: 'Choose a password you haven’t used before.' });
        }
        if (/reauth|nonce/i.test(res.message)) {
          throw new HttpError(409, 'Your Supabase project asks for an emailed code before a password can change. Use “Forgot password” on the sign-in page instead, or switch off “Secure password change” in Supabase Auth settings.', 'reauthentication_needed');
        }
        if (/password/i.test(res.message) && (res.status === 400 || res.status === 422)) {
          throw new HttpError(400, res.message, 'validation_error', { new_password: res.message });
        }
        console.error('[supabase auth] password change failed:', res.status, res.message);
        throw new HttpError(502, 'We couldn’t change your password. Please try again.', 'upstream_error');
      },

      /** Supabase sends a confirmation link to the new address; the email only changes once it is used. */
      async changeEmail(ctx, { email, password }) {
        if (email === ctx.user.email.toLowerCase()) throw new HttpError(400, 'That is already your email address.', 'validation_error', { email: 'That is already your email address.' });
        await confirmPassword(ctx, password);
        const res = await updateAuthUser(ctx, { email });
        if (!res.ok) {
          if (/already|registered|exists/i.test(res.message)) throw new HttpError(409, 'We couldn’t use that address. Try a different one.', 'email_unavailable', { email: 'We couldn’t use that address. Try a different one.' });
          if (res.status === 429) throw new HttpError(429, 'Too many attempts. Please wait a moment and try again.', 'rate_limited');
          console.error('[supabase auth] email change failed:', res.status, res.message);
          throw new HttpError(502, 'We couldn’t change your email. Please try again.', 'upstream_error');
        }
        const pending = Boolean(res.data?.new_email);
        return { pending, email: res.data?.new_email ?? res.data?.email ?? email };
      },
    },

    door: {
      async events(ctx) {
        const { data, error } = await asUser(ctx).rpc('door_events');
        if (error) throw dbError(error, { fallback: 'We couldn’t load your door events.' });
        return (data ?? []).map(doorEventView);
      },

      async event(ctx, id) {
        const { data, error } = await asUser(ctx).rpc('door_event', { _event_id: id });
        if (error) throw dbError(error, { fallback: 'We couldn’t load that event.' });
        const row = Array.isArray(data) ? data[0] : data;
        if (!row) throw notFound('That event');
        return doorEventView(row);
      },

      async guests(ctx, id) {
        const { data, error } = await asUser(ctx).rpc('door_guests', { _event_id: id });
        if (error) throw dbError(error, { fallback: 'We couldn’t load the guest list.' });
        return (data ?? []).map(doorGuestView);
      },

      /** Check in by `code` (typed or scanned) or by `bookingId` (picked from the list). */
      async checkIn(ctx, id, { code, bookingId }) {
        const call = code
          ? asUser(ctx).rpc('organizer_check_in', { _event_id: id, _code: code })
          : asUser(ctx).rpc('door_check_in_booking', { _event_id: id, _booking_id: bookingId });
        const { data, error } = await call;
        if (error) {
          if (code && String(error.message).startsWith('BOOKING_NOT_FOUND')) throw new HttpError(404, 'No booking with that code for this event.', 'code_not_found');
          throw dbError(error, { fallback: 'We couldn’t check that booking in.', missing: 'That booking' });
        }
        return checkInView(Array.isArray(data) ? data[0] : data);
      },

      async undoCheckIn(ctx, id, bookingId) {
        const { error } = await asUser(ctx).rpc('organizer_undo_check_in', { _event_id: id, _booking_id: bookingId });
        if (error) throw dbError(error, { fallback: 'We couldn’t undo that check-in.', missing: 'That booking' });
      },
    },

    staff: {
      async preview(token) {
        const { data, error } = await anon.rpc('staff_invite_preview', { _token: String(token ?? '') });
        if (error) throw dbError(error, { fallback: 'We couldn’t check that invite.' });
        return Array.isArray(data) ? data[0] : data;
      },

      async accept(ctx, token) {
        const { data, error } = await asUser(ctx).rpc('staff_accept_invite', { _token: String(token ?? '') });
        if (error) throw dbError(error, { fallback: 'We couldn’t accept that invite.' });
        const r = Array.isArray(data) ? data[0] : data;
        return { id: r.ev_id, title: r.ev_title };
      },
    },
  };
}
