import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError, forbidden, notFound, paymentRequired, unauthorized } from '../errors.js';
import { generateCode } from '../codes.js';
import { buildSummary, dayKey } from '../summary.js';
import { canonicalCategory, sameCategory } from '../categories.js';
import { adminActivityView, adminApplicationView, adminOverviewView, adminUserView, applicationView, attendeeView, bookingView, changeView, checkInView, doorEventView, doorGuestView, eventView, hostView, maskEmail, notificationView, prefsView, profileView, staffRowView } from '../views.js';
import { ADMIN_MESSAGE, HOST_MESSAGE } from '../middleware/roles.js';
import { demoAdmin, demoApplicant, demoAttendees, demoHost, demoHostProfile, sampleEvents } from './seed.js';

// Sample events added later than the first eight; they keep out of the sample sales and guest list.
const LATER_DEMO_EVENTS = new Set(['founders-breakfast', 'old-town-street-food-walk', 'phone-photography-basics', 'rooftop-sundowner', 'lakeside-poetry-evening', 'sunday-bread-class']);

const scrypt = promisify(scryptCb);
const SESSION_TTL_S = 7 * 24 * 3600;
const INVITE_TTL_MS = 7 * 24 * 3600_000;
const MAX_STAFF = 20;
const MAX_OPEN_INVITES = 25;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const MAX_DEMO_IMAGES = 100;

async function hashPassword(password, salt = randomBytes(16)) {
  return { salt, hash: await scrypt(password, salt, 64) };
}

/**
 * In-memory store with the same interface as the Supabase store. Nothing persists across restarts.
 * Used for demo mode (try the whole site without a database) and by the tests.
 *
 *   seed  - add the sample events
 *   demo  - also add a demo host (host@demo.test) with attendees and two weeks of sales, so the organizer
 *           dashboard has something to show. Never used when Supabase is configured.
 */
export function createMemoryStore({ now = () => new Date(), seed = true, demo = false, onMail = null, paymentsEnabled = false } = {}) {
  const users = new Map(); // id -> user
  const usersByEmail = new Map();
  const sessions = new Map(); // token -> { userId, expires }
  const events = new Map(); // id -> row shaped like the Supabase table
  const saves = new Map(); // user id -> Map(event id -> when it was saved)
  const hostProfiles = new Map(); // user id -> public host profile row
  const follows = new Map(); // user id -> Set of host ids they follow
  const featured = []; // event ids an admin put on the home page, in order
  const bookings = new Map();
  const images = new Map(); // file name -> { buffer, type }
  const recoveries = new Map(); // password-reset token -> { userId, refresh, expires }
  const oauthTokens = new Map(); // demo "Google" token -> expires
  const staff = new Map(); // event id -> Map(user id -> { label, added_at })
  const invites = new Map(); // invite id -> { id, event_id, email, label, token_hash, created_at, expires }
  const payments = new Map(); // reference -> { reference, booking_id, amount_subunits, currency, status, created_at, paid_at }
  const payoutRequests = new Map(); // id -> protected organizer payout request; demo store only
  const refundRecords = []; // immutable demo ledger of refunds recorded after external settlement
  const applications = new Map(); // id -> request to become a host (same columns as the Supabase table)
  const audit = []; // what admins did, oldest first
  const eventChanges = []; // the public log of moved dates, new places and cancellations (same columns as the Supabase table)
  const inbox = []; // every notification, oldest first (same columns as the Supabase table)
  const prefsByUser = new Map(); // user id -> notification choices
  const pushSubs = new Map(); // endpoint -> { id, user_id, p256dh, auth, created_at }
  const deliveries = []; // push / WhatsApp messages waiting to go out, like the database's delivery queue
  let nextId = 1; // ids for the three lists above
  const HOLD_MS = 15 * 60_000; // how long seats are kept for someone who is paying
  // Demo mode has no email service: a reset "email" is printed in the terminal instead (tests can pass onMail).
  const sendMail = onMail ?? (demo ? (m) => console.log(`\n[demo email] To: ${m.to}\n  ${m.subject}\n  ${m.link}\n`) : () => {});

  const publicUser = (u) => ({ id: u.id, email: u.email, first_name: u.first_name, last_name: u.last_name });

  // A pending booking keeps its seats only while its hold is running.
  const holding = (b) => b.booking_status === 'pending' && b.hold_expires_at != null && new Date(b.hold_expires_at).getTime() > now().getTime();
  const seatsTaken = (eventId) => {
    let n = 0;
    for (const b of bookings.values()) if (b.event_id === eventId && (b.booking_status === 'confirmed' || holding(b))) n += b.number_of_attendees;
    return n;
  };

  const statsFor = (eventId) => {
    const s = { tickets_sold: 0, bookings_count: 0, revenue: 0, checked_in: 0 };
    for (const b of bookings.values()) {
      if (b.event_id !== eventId || b.booking_status !== 'confirmed') continue;
      s.tickets_sold += b.number_of_attendees;
      s.bookings_count += 1;
      s.revenue += b.total_price;
      if (b.checked_in_at) s.checked_in += b.number_of_attendees;
    }
    return s;
  };

  const need = (ctx) => {
    if (!ctx?.user) throw unauthorized();
    return ctx.user;
  };

  // Everyone is an attendee until an admin approves them (or, for admins, until the owner of the site says so).
  const roleOfUser = (id) => users.get(id)?.role ?? 'attendee';
  const canHost = (user) => ['organizer', 'admin'].includes(roleOfUser(user.id));
  const needHost = (ctx) => {
    const user = need(ctx);
    if (!canHost(user)) throw new HttpError(403, HOST_MESSAGE, 'role_required');
    return user;
  };
  const needAdmin = (ctx) => {
    const user = need(ctx);
    if (roleOfUser(user.id) !== 'admin') throw new HttpError(403, ADMIN_MESSAGE, 'role_required');
    return user;
  };
  const emailOf = (id) => users.get(id)?.email ?? null;
  // "Approved" hosts are the ones an admin approved (or admins). Hosts made by `testing.setRole` have no badge, like hosts from before roles existed.
  const approvedHost = (id) => {
    const u = users.get(id);
    return Boolean(u && (u.role === 'admin' || (u.role === 'organizer' && u.approved)));
  };
  const followerCount = (hostId) => {
    let n = 0;
    for (const set of follows.values()) if (set.has(hostId)) n += 1;
    return n;
  };
  const ended = (e) => new Date(e.end_date).getTime() < now().getTime();
  const cancelledEvent = (e) => e.cancelled_at != null;
  const eventCancelled = () => new HttpError(409, 'This event was cancelled by the host.', 'event_cancelled');
  const DEFAULT_PREFS = { tickets_push: true, news_in_app: true, news_push: false, tickets_whatsapp: false, whatsapp_number: null, whatsapp_consent_at: null };
  const prefsOf = (userId) => ({ ...DEFAULT_PREFS, ...(prefsByUser.get(userId) ?? {}) });
  const pushDevices = (userId) => [...pushSubs.values()].filter((x) => x.user_id === userId);

  /**
   * One message for one person, honouring what they chose. Mirrors ent_notify() in the setup SQL: the in-app
   * notification is always written (news only if they want it); browser push and WhatsApp are queued only if they opted in.
   */
  function notify(userId, kind, title, body, url, eventId, actorId) {
    if (!userId) return null;
    const prefs = prefsOf(userId);
    const news = kind === 'host_new_event';
    if (news && !prefs.news_in_app) return null;
    const row = { id: nextId++, user_id: userId, kind, title: title.slice(0, 200), body: String(body ?? '').slice(0, 1000), url: url ?? null, event_id: eventId ?? null, actor_id: actorId ?? null, created_at: now().toISOString(), read_at: null };
    inbox.push(row);
    const cutoff = now().getTime() - 90 * 86_400_000;
    for (let i = inbox.length - 1; i >= 0; i -= 1) if (inbox[i].user_id === userId && new Date(inbox[i].created_at).getTime() < cutoff) inbox.splice(i, 1);
    if (news ? prefs.news_push : prefs.tickets_push) {
      for (const sub of pushDevices(userId)) deliveries.push({ id: nextId++, notification_id: row.id, channel: 'push', subscription_id: sub.id, target: null, status: 'queued', claimed_at: null, error: null });
    }
    if (!news && kind !== 'request_decided' && prefs.tickets_whatsapp && prefs.whatsapp_number && prefs.whatsapp_consent_at) {
      deliveries.push({ id: nextId++, notification_id: row.id, channel: 'whatsapp', subscription_id: null, target: prefs.whatsapp_number, status: 'queued', claimed_at: null, error: null });
    }
    return row.id;
  }

  const refundStateOf = (bookingId) => {
    const mine = [...payments.values()].filter((p) => p.booking_id === bookingId && ['refund_due', 'refunded'].includes(p.status));
    if (!mine.length) return null;
    return mine.some((p) => p.status === 'refund_due') ? 'due' : 'refunded';
  };
  const money = (amount) => `KSh ${Number(amount).toLocaleString('en-US')}`;
  const stamp = (iso) =>
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(iso))
      .reduce((acc, part) => ({ ...acc, [part.type]: part.value }), {});
  const when = (iso) => {
    const t = stamp(iso);
    return `${t.weekday} ${t.day} ${t.month} ${t.hour}:${t.minute}`;
  };
  const logAdmin = (adminId, action, targetId, detail = {}) =>
    audit.push({ id: audit.length + 1, action, admin_email: emailOf(adminId), target_email: emailOf(targetId), detail, created_at: now().toISOString() });

  const owned = (ctx, id) => {
    const user = needHost(ctx);
    const e = events.get(id);
    if (!e) throw notFound('That event');
    if (e.organizer_id !== user.id) throw forbidden('Only the host can do that for this event.');
    return e;
  };

  const roleOf = (user, e) => (e.organizer_id === user.id ? 'host' : staff.get(e.id)?.has(user.id) ? 'staff' : null);

  /** The event plus the caller's role, for the host or someone on the door team. */
  const atDoor = (ctx, id) => {
    const user = need(ctx);
    const e = events.get(id);
    if (!e) throw notFound('That event');
    const role = roleOf(user, e);
    if (!role) throw forbidden('Only the host and door staff can do that for this event.');
    return { event: e, role };
  };

  const openInvites = (eventId) => [...invites.values()].filter((i) => i.event_id === eventId && i.expires > now().getTime());

  const forgetImage = (url) => {
    const m = /^\/uploads\/([A-Za-z0-9._-]+)$/.exec(url ?? '');
    if (m) images.delete(m[1]);
  };

  function newSession(user) {
    const accessToken = randomBytes(32).toString('hex');
    sessions.set(accessToken, { userId: user.id, expires: now().getTime() + SESSION_TTL_S * 1000 });
    return { accessToken, refreshToken: null, expiresIn: SESSION_TTL_S, user: publicUser(user) };
  }

  async function addUser({ email, password, first_name, last_name, phone_number }) {
    const { salt, hash } = await hashPassword(password);
    const user = { id: randomUUID(), email, first_name, last_name: last_name ?? '', phone_number: phone_number ?? null, location: null, picture_url: null, role: 'attendee', salt, hash };
    users.set(user.id, user);
    usersByEmail.set(email, user);
    return user;
  }

  const hostEvents = (userId) =>
    [...events.values()].filter((e) => e.organizer_id === userId).sort((a, b) => a.start_date.localeCompare(b.start_date));

  const store = {
    kind: 'memory',
    images: { get: (name) => images.get(name) ?? null },

    auth: {
      async signUp(input) {
        if (usersByEmail.has(input.email)) throw new HttpError(409, 'An account with that email already exists. Try signing in.', 'email_taken');
        const user = await addUser(input);
        return { user: publicUser(user), session: newSession(user) };
      },

      async signIn({ email, password }) {
        const user = usersByEmail.get(email);
        const { hash } = await hashPassword(password, user?.salt); // same work whether or not the email exists
        if (!user || !timingSafeEqual(hash, user.hash)) throw new HttpError(401, 'That email and password don’t match.', 'invalid_credentials');
        return { user: publicUser(user), session: newSession(user) };
      },

      async getUser(token) {
        const s = sessions.get(token);
        if (!s) return null;
        if (s.expires < now().getTime()) {
          sessions.delete(token);
          return null;
        }
        const user = users.get(s.userId);
        return user ? publicUser(user) : null;
      },

      async signOut(token) {
        sessions.delete(token);
      },

      async resetPassword({ email, redirectTo }) {
        const user = usersByEmail.get(email);
        if (!user) return; // same silence as for a known address
        const accessToken = randomBytes(32).toString('hex');
        const refreshToken = randomBytes(16).toString('hex');
        recoveries.set(accessToken, { userId: user.id, refresh: refreshToken, expires: now().getTime() + 3600_000 });
        sendMail({ to: email, subject: 'Reset your password', link: `${redirectTo}#access_token=${accessToken}&refresh_token=${refreshToken}&expires_in=3600&token_type=bearer&type=recovery` });
      },

      async updatePassword({ accessToken, refreshToken, password }) {
        const r = recoveries.get(accessToken);
        recoveries.delete(accessToken); // one use
        const user = r && r.refresh === refreshToken && r.expires > now().getTime() ? users.get(r.userId) : null;
        if (!user) throw new HttpError(400, 'This reset link is not valid or has expired. Request a new one.', 'invalid_reset_link');
        const { salt, hash } = await hashPassword(password);
        Object.assign(user, { salt, hash });
        for (const [token, s] of sessions) if (s.userId === user.id) sessions.delete(token); // sign out everywhere else
        return { user: publicUser(user), session: newSession(user) };
      },

      // Demo "Google": the same round trip as the real thing (redirect with tokens, then POST /api/auth/session).
      oauthUrl({ redirectTo }) {
        if (!demo) throw new HttpError(404, 'Google sign-in is not turned on for this site.', 'provider_disabled');
        const token = `demo-google-${randomBytes(24).toString('hex')}`;
        oauthTokens.set(token, now().getTime() + 600_000);
        return `${redirectTo}#access_token=${token}&refresh_token=${token}&expires_in=3600&token_type=bearer`;
      },

      async sessionFromTokens({ accessToken }) {
        const expires = oauthTokens.get(accessToken);
        oauthTokens.delete(accessToken);
        if (!expires || expires < now().getTime()) throw new HttpError(401, 'That sign-in link is not valid or has expired. Please try again.', 'invalid_session');
        const email = 'gina.google@example.com';
        const user = usersByEmail.get(email) ?? (await addUser({ email, password: randomBytes(24).toString('hex'), first_name: 'Gina', last_name: 'Google' }));
        const session = newSession(user);
        return { user: session.user, session };
      },

      async providers() {
        return { google: demo };
      },
    },

    events: {
      async list({ q, category } = {}) {
        const needle = q?.trim().toLowerCase();
        const cat = category && category !== 'All events' ? category : null;
        const t = now().getTime();
        return [...events.values()]
          .filter((e) => new Date(e.end_date).getTime() >= t && !cancelledEvent(e))
          .filter((e) => !cat || sameCategory(e.category, cat))
          .filter((e) => !needle || [e.title, e.description, e.location, e.category].some((v) => (v ?? '').toLowerCase().includes(needle)))
          .sort((a, b) => a.start_date.localeCompare(b.start_date))
          .map((e) => eventView(e, seatsTaken(e.id)));
      },

      async get(id) {
        const e = events.get(id);
        return e ? eventView(e, seatsTaken(e.id)) : null;
      },

      /** The public log of date, time and place changes (and the cancellation), newest first. */
      async changes(id) {
        return eventChanges.filter((c) => c.event_id === id).sort((a, b) => b.id - a.id).slice(0, 20).map(changeView);
      },
    },

    saved: {
      async list(ctx) {
        const mine = saves.get(need(ctx).id) ?? new Map();
        return [...mine].sort((a, b) => b[1] - a[1]).map(([id]) => id).filter((id) => events.has(id));
      },

      async add(ctx, eventId) {
        const user = need(ctx);
        if (!events.has(eventId)) throw notFound('That event');
        const mine = saves.get(user.id) ?? new Map();
        saves.set(user.id, mine);
        if (mine.has(eventId)) return;
        if (mine.size >= 200) throw new HttpError(409, 'You can save up to 200 events. Remove a few, then try again.', 'too_many_saved');
        mine.set(eventId, now().getTime());
      },

      async remove(ctx, eventId) {
        saves.get(need(ctx).id)?.delete(eventId);
      },
    },

    // The public face of a host (name, picture, links), shown on their events and on their own page.
    hosts: {
      /** A host's page: the profile, their events that haven't finished, and the last few that have. Null when they have no profile. */
      async get(id, ctx = null) {
        const row = hostProfiles.get(id);
        if (!row) return null;
        const all = hostEvents(id);
        const past = all.filter(ended).sort((a, b) => b.start_date.localeCompare(a.start_date)).slice(0, 12);
        return {
          host: { ...hostView(row), approved: approvedHost(id), follower_count: followerCount(id), following: Boolean(ctx?.user && follows.get(ctx.user.id)?.has(id)) },
          events: all.filter((e) => !ended(e) && !cancelledEvent(e)).map((e) => eventView(e, seatsTaken(e.id))),
          past_events: past.map((e) => eventView(e, seatsTaken(e.id))),
        };
      },

      /** Hosts with a public page and something coming up, for the "Hosts on digi" strip. */
      async list(limit = 12) {
        const out = [];
        for (const row of hostProfiles.values()) {
          const upcoming = hostEvents(row.user_id).filter((e) => !ended(e) && !cancelledEvent(e)).length;
          if (upcoming) out.push({ id: row.user_id, display_name: row.display_name, logo_url: row.logo_url ?? null, upcoming, followers: followerCount(row.user_id), approved: approvedHost(row.user_id) });
        }
        return out.sort((a, b) => b.upcoming - a.upcoming || b.followers - a.followers || a.display_name.localeCompare(b.display_name)).slice(0, limit);
      },

      /** Who is behind an event, in the few fields an event page needs. Null when the host has no profile. */
      async ofEvent(eventId) {
        const e = events.get(eventId);
        const row = e && hostProfiles.get(e.organizer_id);
        return row ? { id: row.user_id, name: row.display_name, logo_url: row.logo_url ?? null } : null;
      },

      async mine(ctx) {
        const row = hostProfiles.get(need(ctx).id);
        return row ? hostView(row) : null;
      },

      async save(ctx, input) {
        const user = needHost(ctx);
        const before = hostProfiles.get(user.id);
        for (const field of ['logo_url', 'cover_url']) if (before && before[field] !== input[field]) forgetImage(before[field]);
        const row = { ...input, user_id: user.id, created_at: before?.created_at ?? now().toISOString(), updated_at: now().toISOString() };
        hostProfiles.set(user.id, row);
        return hostView(row);
      },

      async remove(ctx) {
        const user = need(ctx);
        const before = hostProfiles.get(user.id);
        if (!before) return;
        forgetImage(before.logo_url);
        forgetImage(before.cover_url);
        hostProfiles.delete(user.id);
      },
    },

    follows: {
      async list(ctx) {
        return [...(follows.get(need(ctx).id) ?? [])];
      },

      async add(ctx, hostId) {
        const user = need(ctx);
        if (user.id === hostId) throw new HttpError(409, 'You can’t follow yourself.', 'cannot_follow_self');
        if (!hostProfiles.has(hostId)) throw notFound('That host');
        const mine = follows.get(user.id) ?? new Set();
        follows.set(user.id, mine);
        if (mine.has(hostId)) return;
        if (mine.size >= 200) throw new HttpError(409, 'You can follow up to 200 hosts. Unfollow a few, then try again.', 'too_many_follows');
        mine.add(hostId);
      },

      async remove(ctx, hostId) {
        follows.get(need(ctx).id)?.delete(hostId);
      },
    },

    // What the home page's lists are worked out from (see src/home.js).
    home: {
      async upcoming() {
        return [...events.values()]
          .filter((e) => !ended(e) && !cancelledEvent(e))
          .sort((a, b) => a.start_date.localeCompare(b.start_date))
          .map((e) => ({ event: eventView(e, seatsTaken(e.id)), host_id: hostProfiles.has(e.organizer_id) ? e.organizer_id : null }));
      },

      async trending(days = 7) {
        const since = now().getTime() - days * 86_400_000;
        const totals = new Map();
        for (const b of bookings.values()) {
          const e = events.get(b.event_id);
          if (b.booking_status !== 'confirmed' || !e || ended(e) || cancelledEvent(e) || new Date(b.booking_date).getTime() < since) continue;
          totals.set(b.event_id, (totals.get(b.event_id) ?? 0) + b.number_of_attendees);
        }
        return [...totals].map(([event_id, tickets]) => ({ event_id, tickets }));
      },

      async featured() {
        return featured.filter((id) => events.has(id) && !ended(events.get(id)) && !cancelledEvent(events.get(id)));
      },

      async signals(ctx) {
        const user = ctx?.user;
        if (!user) return { signed_in: false, saved: [], booked: [], follows: [], location: null };
        const booked = [...bookings.values()]
          .filter((b) => b.user_id === user.id && b.booking_status !== 'cancelled' && events.has(b.event_id))
          .map((b) => ({ event_id: b.event_id, category: canonicalCategory(events.get(b.event_id).category) }));
        return {
          signed_in: true,
          saved: [...(saves.get(user.id)?.keys() ?? [])].filter((id) => events.has(id)),
          booked,
          follows: [...(follows.get(user.id) ?? [])],
          location: users.get(user.id)?.location ?? null,
        };
      },
    },

    bookings: {
      async book(ctx, eventId, quantity) {
        const user = need(ctx);
        const e = events.get(eventId);
        if (!e) throw notFound('That event');
        if (new Date(e.end_date).getTime() < now().getTime()) throw new HttpError(409, 'This event has already finished.', 'event_ended');
        if (cancelledEvent(e)) throw eventCancelled();

        if (e.price > 0 && paymentsEnabled) throw paymentRequired();
        const mine = [...bookings.values()].find((b) => b.event_id === eventId && b.user_id === user.id);
        if (mine?.booking_status === 'confirmed') throw new HttpError(409, 'You already have a booking for this event.', 'already_booked');

        if (e.max_attendees != null) {
          const left = e.max_attendees - seatsTaken(eventId) + (holding(mine ?? {}) ? mine.number_of_attendees : 0);
          if (left <= 0) throw new HttpError(409, 'This event is sold out.', 'sold_out');
          if (quantity > left) throw new HttpError(409, `Only ${left} spot${left === 1 ? '' : 's'} left for this event.`, 'sold_out');
        }

        const fields = {
          number_of_attendees: quantity,
          total_price: e.price * quantity,
          booking_status: 'confirmed',
          booking_date: now().toISOString(),
          checked_in_at: null,
          hold_expires_at: null,
        };
        if (mine) {
          // Booking again after a cancellation re-opens the old row and keeps its code.
          Object.assign(mine, fields);
          return bookingView(mine, e);
        }
        const b = { id: randomUUID(), event_id: eventId, user_id: user.id, code: generateCode(), ...fields };
        bookings.set(b.id, b);
        return bookingView(b, e);
      },

      /** Paid events: keep the seats for 15 minutes while the person pays. */
      async hold(ctx, eventId, quantity) {
        const user = need(ctx);
        const e = events.get(eventId);
        if (!e) throw notFound('That event');
        if (new Date(e.end_date).getTime() < now().getTime()) throw new HttpError(409, 'This event has already finished.', 'event_ended');
        if (cancelledEvent(e)) throw eventCancelled();
        if (!(e.price > 0)) throw new HttpError(409, 'This event is free, so there is nothing to pay.', 'payment_not_needed');
        const mine = [...bookings.values()].find((b) => b.event_id === eventId && b.user_id === user.id);
        if (mine?.booking_status === 'confirmed') throw new HttpError(409, 'You already have a booking for this event.', 'already_booked');
        if (e.max_attendees != null) {
          const left = e.max_attendees - seatsTaken(eventId) + (mine && holding(mine) ? mine.number_of_attendees : 0);
          if (left <= 0) throw new HttpError(409, 'This event is sold out.', 'sold_out');
          if (quantity > left) throw new HttpError(409, `Only ${left} spot${left === 1 ? '' : 's'} left for this event.`, 'sold_out');
        }
        const fields = {
          number_of_attendees: quantity,
          total_price: e.price * quantity,
          booking_status: 'pending',
          booking_date: now().toISOString(),
          checked_in_at: null,
          hold_expires_at: new Date(now().getTime() + HOLD_MS).toISOString(),
        };
        if (mine) {
          Object.assign(mine, fields);
          return bookingView(mine, e);
        }
        const b = { id: randomUUID(), event_id: eventId, user_id: user.id, code: generateCode(), ...fields };
        bookings.set(b.id, b);
        return bookingView(b, e);
      },

      async listMine(ctx) {
        const user = need(ctx);
        return [...bookings.values()]
          .filter((b) => b.user_id === user.id && (b.booking_status !== 'pending' || holding(b)))
          .sort((a, b) => b.booking_date.localeCompare(a.booking_date))
          .map((b) => bookingView({ ...b, refund: refundStateOf(b.id) }, events.get(b.event_id)));
      },

      async cancel(ctx, id) {
        const user = need(ctx);
        const b = bookings.get(id);
        if (!b || b.user_id !== user.id) throw notFound('That booking');
        if (b.checked_in_at) throw new HttpError(409, 'You’ve already checked in, so this booking can’t be cancelled.', 'already_checked_in');
        if (b.booking_status === 'confirmed') {
          for (const p of payments.values()) if (p.booking_id === b.id && p.status === 'paid') p.status = 'refund_due';
        }
        b.booking_status = 'cancelled';
        return bookingView(b, events.get(b.event_id));
      },
    },

    payments: {
      /** Start a payment attempt for my own unpaid booking. */
      async begin(ctx, bookingId) {
        const user = need(ctx);
        const b = bookings.get(bookingId);
        if (!b || b.user_id !== user.id) throw notFound('That booking');
        if (b.booking_status === 'confirmed') throw new HttpError(409, 'This booking is already paid.', 'already_paid');
        if (!holding(b)) throw new HttpError(409, 'The 15 minutes to pay ran out, so the seats were released. Please book again.', 'hold_expired');
        const amount = Math.round(b.total_price * 100);
        if (amount <= 0) throw new HttpError(409, 'This booking is free, so there is nothing to pay.', 'payment_not_needed');
        const reference = `ENT${randomUUID().replaceAll('-', '')}`;
        payments.set(reference, { reference, booking_id: b.id, amount_subunits: amount, currency: 'KES', status: 'initiated', created_at: now().toISOString(), paid_at: null });
        return { reference, amount_subunits: amount, currency: 'KES', event_title: events.get(b.event_id)?.title ?? '', hold_expires_at: b.hold_expires_at };
      },

      /** What I can see about one of my own payments (null when it is not mine). */
      async lookup(ctx, reference) {
        const user = need(ctx);
        const p = payments.get(reference);
        const b = p && bookings.get(p.booking_id);
        if (!p || !b || b.user_id !== user.id) return null;
        return { ...p, event_title: events.get(b.event_id)?.title ?? '' };
      },

      /** Money has arrived (Paystack said so): confirm the seats, or record that it is owed back. Safe to repeat. */
      async confirm({ reference, amount, currency, commissionBps = 0 }) {
        const p = payments.get(reference);
        if (!p) throw new HttpError(404, 'We couldn’t find that payment.', 'not_found');
        const b = bookings.get(p.booking_id);
        const result = () => ({ booking_id: b.id, booking_status: b.booking_status, payment_status: p.status });
        if (p.status !== 'initiated') return result();
        if (amount !== p.amount_subunits || String(currency ?? '').toUpperCase() !== p.currency) {
          throw new HttpError(409, 'The amount paid doesn’t match the booking.', 'amount_mismatch');
        }
        const e = events.get(b.event_id);
        const paidAt = now().toISOString();
        if (b.booking_status === 'confirmed' || new Date(e.end_date).getTime() < now().getTime() || cancelledEvent(e) || p.amount_subunits !== Math.round(b.total_price * 100)) {
          Object.assign(p, { status: 'refund_due', paid_at: paidAt });
          return result();
        }
        if (e.max_attendees != null) {
          const taken = seatsTaken(b.event_id) - (holding(b) ? b.number_of_attendees : 0);
          if (taken + b.number_of_attendees > e.max_attendees) {
            Object.assign(b, { booking_status: 'cancelled', hold_expires_at: null });
            Object.assign(p, { status: 'refund_due', paid_at: paidAt });
            return result();
          }
        }
        Object.assign(b, { booking_status: 'confirmed', hold_expires_at: null });
        Object.assign(p, { status: 'paid', paid_at: paidAt, commission_bps: commissionBps, commission_subunits: Math.round(p.amount_subunits * commissionBps / 10_000) });
        return result();
      },
    },

    organizer: {
      async financialSummary(ctx, commissionBps = 0) {
        const user = needHost(ctx);
        const mine = new Set([...events.values()].filter((e) => e.organizer_id === user.id).map((e) => e.id));
        let gross = 0;
        let fee = 0;
        let refundDue = 0;
        for (const p of payments.values()) {
          const b = bookings.get(p.booking_id);
          if (!b || !mine.has(b.event_id)) continue;
          if (p.status === 'paid') {
            gross += p.amount_subunits;
            fee += Number(p.commission_subunits ?? 0);
          } else if (p.status === 'refund_due') {
            gross += p.amount_subunits;
            refundDue += p.amount_subunits;
          }
        }
        const requests = [...payoutRequests.values()].filter((p) => p.organizer_id === user.id).sort((a,b) => b.requested_at.localeCompare(a.requested_at));
        const reserved = requests.filter((p) => ['pending','approved','paid'].includes(p.status)).reduce((n,p) => n + p.amount_subunits, 0);
        return { currency: 'KES', gross_subunits: gross, commission_subunits: fee, refund_due_subunits: refundDue, net_earnings_subunits: Math.max(0, gross - fee - refundDue), pending_subunits: requests.filter(p => p.status === 'pending').reduce((n,p) => n+p.amount_subunits,0), approved_subunits: requests.filter(p => p.status === 'approved').reduce((n,p) => n+p.amount_subunits,0), paid_out_subunits: requests.filter(p => p.status === 'paid').reduce((n,p) => n+p.amount_subunits,0), available_subunits: Math.max(0, gross - fee - refundDue - reserved), commission_bps: commissionBps, payouts: requests.slice(0,25).map(({destination, ...p}) => ({...p, destination_masked: destination.replace(/.(?=.{4})/g, '•')})) };
      },

      async requestPayout(ctx, { amount_subunits, method, destination, commissionBps = 0 }) {
        const user = needHost(ctx);
        const summary = await this.financialSummary(ctx, commissionBps);
        if (!Number.isSafeInteger(amount_subunits) || amount_subunits < 10000) throw new HttpError(400, 'The minimum payout request is KSh 100.', 'validation_error');
        if (amount_subunits > summary.available_subunits) throw new HttpError(409, 'That amount is greater than your available balance.', 'insufficient_balance');
        const stamp = now().toISOString();
        const row = { id: randomUUID(), organizer_id: user.id, amount_subunits, currency: 'KES', method, destination, status: 'pending', requested_at: stamp, reviewed_at: null, reviewed_by: null, admin_note: null, external_reference: null };
        payoutRequests.set(row.id, row);
        const { destination: _privateDestination, ...safeRow } = row;
        return { ...safeRow, destination_masked: destination.replace(/.(?=.{4})/g, '•') };
      },

      async summary(ctx) {
        const user = needHost(ctx);
        const mine = hostEvents(user.id);
        const stats = new Map(mine.map((e) => [e.id, statsFor(e.id)]));
        const ids = new Set(mine.map((e) => e.id));
        const perDay = new Map();
        for (const b of bookings.values()) {
          if (!ids.has(b.event_id) || b.booking_status !== 'confirmed') continue;
          const day = dayKey(new Date(b.booking_date));
          const d = perDay.get(day) ?? { day, tickets: 0, revenue: 0 };
          d.tickets += b.number_of_attendees;
          d.revenue += b.total_price;
          perDay.set(day, d);
        }
        return buildSummary({ events: mine.map((e) => eventView(e, null)), stats, daily: [...perDay.values()], now: now() });
      },

      async get(ctx, id) {
        const e = owned(ctx, id);
        const s = statsFor(id);
        const view = eventView(e, s.tickets_sold);
        return { ...view, tickets_booked: s.tickets_sold, bookings_count: s.bookings_count, revenue: s.revenue, checked_in: s.checked_in };
      },

      async create(ctx, input) {
        const user = needHost(ctx);
        const e = { id: randomUUID(), organizer_id: user.id, created_at: now().toISOString(), cancelled_at: null, cancel_reason: null, ...input };
        events.set(e.id, e);
        const host = hostProfiles.get(user.id)?.display_name ?? 'A host you follow';
        for (const [followerId, set] of follows) if (set.has(user.id)) notify(followerId, 'host_new_event', `${host} posted a new event`, e.title, `/events/${e.id}`, e.id, user.id);
        return eventView(e, 0);
      },

      async update(ctx, id, input) {
        const e = owned(ctx, id);
        if (cancelledEvent(e)) throw eventCancelled();
        const taken = seatsTaken(id);
        if (input.max_attendees != null && input.max_attendees < taken) {
          const message = `${taken} ticket${taken === 1 ? ' is' : 's are'} already booked, so the limit can’t go below that.`;
          throw new HttpError(409, message, 'capacity_below_booked', { max_attendees: message });
        }
        if (e.image_url !== input.image_url) forgetImage(e.image_url);
        const before = { ...e };
        Object.assign(e, input);
        // The date, time and place are what guests plan around: log the change for everyone and tell the people holding a ticket.
        const changes = {};
        const lines = [];
        const same = (a, b) => new Date(a).getTime() === new Date(b).getTime();
        if (!same(before.start_date, e.start_date)) { changes.start_date = { from: before.start_date, to: e.start_date }; lines.push(`Starts ${when(e.start_date)} (was ${when(before.start_date)})`); }
        if (!same(before.end_date, e.end_date)) { changes.end_date = { from: before.end_date, to: e.end_date }; lines.push(`Ends ${when(e.end_date)} (was ${when(before.end_date)})`); }
        if ((before.location ?? null) !== (e.location ?? null)) { changes.location = { from: before.location ?? null, to: e.location ?? null }; lines.push(`Place: ${e.location || 'not set'} (was ${before.location || 'not set'})`); }
        if (Object.keys(changes).length) {
          eventChanges.push({ id: nextId++, event_id: id, kind: 'updated', changed_at: now().toISOString(), changed_by: ctx.user.id, changes, reason: null });
          if (!ended(e)) {
            const guests = new Set([...bookings.values()].filter((b) => b.event_id === id && ['confirmed', 'pending'].includes(b.booking_status) && b.user_id !== ctx.user.id).map((b) => b.user_id));
            for (const guest of guests) notify(guest, 'event_changed', `${e.title} has changed`, lines.join('\n'), `/events/${id}`, id, ctx.user.id);
          }
        }
        return eventView(e, taken);
      },

      /**
       * Cancel an event. Everyone holding a ticket (who has not already checked in) is cancelled and told, and paid tickets
       * go on the refund list. The event stays, marked cancelled. Mirrors organizer_cancel_event() in the setup SQL.
       */
      async cancel(ctx, id, reason) {
        const e = owned(ctx, id);
        if (cancelledEvent(e)) throw new HttpError(409, 'This event is already cancelled.', 'already_cancelled');
        if (ended(e)) throw new HttpError(409, 'This event has already finished.', 'event_ended');
        const why = String(reason ?? '').trim();
        if (!why) throw new HttpError(400, 'Tell guests why the event is cancelled.', 'validation_error', { reason: 'Tell guests why the event is cancelled.' });
        if (why.length > 500) throw new HttpError(400, 'Keep the reason under 500 characters.', 'validation_error', { reason: 'Keep the reason under 500 characters.' });
        Object.assign(e, { cancelled_at: now().toISOString(), cancel_reason: why });
        if (featured.includes(id)) featured.splice(featured.indexOf(id), 1);
        let cancelledBookings = 0;
        let refundsDue = 0;
        for (const b of bookings.values()) {
          if (b.event_id !== id || !['confirmed', 'pending'].includes(b.booking_status) || b.checked_in_at) continue;
          let owed = 0;
          for (const p of payments.values()) {
            if (p.booking_id === b.id && p.status === 'paid') {
              owed += p.amount_subunits;
              p.status = 'refund_due';
            }
          }
          Object.assign(b, { booking_status: 'cancelled', hold_expires_at: null });
          cancelledBookings += 1;
          if (owed > 0) refundsDue += 1;
          notify(b.user_id, 'event_cancelled', `${e.title} was cancelled`, `The host cancelled it. Reason: ${why}${owed > 0 ? ` Your payment of ${money(owed / 100)} will be refunded by the host. You can follow it in My bookings.` : ''}`, `/events/${id}`, id, ctx.user.id);
        }
        eventChanges.push({ id: nextId++, event_id: id, kind: 'cancelled', changed_at: now().toISOString(), changed_by: ctx.user.id, changes: {}, reason: why });
        return { cancelled_bookings: cancelledBookings, refunds_due: refundsDue };
      },

      async remove(ctx, id) {
        const e = owned(ctx, id);
        const mine = new Set([...bookings.values()].filter((b) => b.event_id === id).map((b) => b.id));
        if ([...payments.values()].some((p) => mine.has(p.booking_id) && ['paid', 'refund_due'].includes(p.status))) {
          throw new HttpError(409, 'This event has payments, so it can’t be deleted. Refund your guests and keep the event page, or contact us to close it.', 'has_payments');
        }
        forgetImage(e.image_url);
        events.delete(id);
        for (const [bid, b] of bookings) if (b.event_id === id) bookings.delete(bid);
        for (const [ref, p] of payments) if (mine.has(p.booking_id)) payments.delete(ref);
        staff.delete(id);
        for (const [key, i] of invites) if (i.event_id === id) invites.delete(key);
      },

      /** Payments that have to go back to guests. */
      async refunds(ctx, id) {
        owned(ctx, id);
        return [...payments.values()]
          .filter((p) => p.status === 'refund_due' && bookings.get(p.booking_id)?.event_id === id)
          .sort((a, b) => String(a.paid_at).localeCompare(String(b.paid_at)))
          .map((p) => {
            const u = users.get(bookings.get(p.booking_id).user_id);
            return { reference: p.reference, first_name: u?.first_name ?? '', last_name: u?.last_name ?? '', email: u?.email ?? '', amount: p.amount_subunits / 100, paid_at: p.paid_at };
          });
      },

      async refundHistory(ctx, id) {
        owned(ctx, id);
        return refundRecords.filter((r) => r.event_id === id).slice().sort((a,b) => String(b.recorded_at).localeCompare(String(a.recorded_at)));
      },

      async markRefunded(ctx, id, reference, details) {
        owned(ctx, id);
        const p = payments.get(reference);
        if (!p || p.status !== 'refund_due' || bookings.get(p.booking_id)?.event_id !== id) throw notFound('That payment');
        if (refundRecords.some((r) => r.external_reference.toLowerCase() === details.external_reference.toLowerCase())) throw new HttpError(409, 'That refund reference has already been recorded.', 'duplicate_refund_reference');
        p.status = 'refunded';
        refundRecords.push({ event_id: id, reference, method: details.method, external_reference: details.external_reference, amount: p.amount_subunits / 100, recorded_at: now().toISOString(), note: details.note ?? null });
        notify(bookings.get(p.booking_id).user_id, 'refund_sent', 'Your refund has been sent', `The host of ${events.get(id).title} recorded your refund of ${money(p.amount_subunits / 100)}. It can take a little while to reach your account.`, '/bookings', id, ctx.user.id);
      },

      async attendees(ctx, id) {
        owned(ctx, id);
        return [...bookings.values()]
          .filter((b) => b.event_id === id && b.booking_status === 'confirmed')
          .sort((a, b) => a.booking_date.localeCompare(b.booking_date))
          .map((b) => {
            const u = users.get(b.user_id);
            return attendeeView({ ...b, booking_id: b.id, first_name: u?.first_name, last_name: u?.last_name, email: u?.email });
          });
      },

      async listStaff(ctx, id) {
        owned(ctx, id);
        const members = [...(staff.get(id) ?? new Map())].map(([userId, m]) => {
          const u = users.get(userId);
          return staffRowView({ kind: 'staff', member_id: userId, email: u?.email, first_name: u?.first_name, last_name: u?.last_name, label: m.label, added_at: m.added_at });
        });
        const waiting = openInvites(id).map((i) => staffRowView({ kind: 'invite', id: i.id, email: i.email, label: i.label, created_at: i.created_at, expires_at: new Date(i.expires).toISOString() }));
        return { staff: members, invites: waiting };
      },

      /** Returns the secret once. Only its hash is kept. */
      async inviteStaff(ctx, id, { email, label }) {
        owned(ctx, id);
        if ((staff.get(id)?.size ?? 0) >= MAX_STAFF) throw new HttpError(409, `This event already has ${MAX_STAFF} door staff. Remove someone first.`, 'too_many_staff');
        for (const [key, i] of invites) if (i.event_id === id && i.email === email) invites.delete(key); // a new invite replaces the old one
        if (openInvites(id).length >= MAX_OPEN_INVITES) throw new HttpError(409, 'There are too many open invites. Revoke some, or wait for them to expire.', 'too_many_invites');
        const token = randomBytes(32).toString('hex');
        const invite = { id: randomUUID(), event_id: id, email, label: label ?? null, token_hash: sha256(token), created_at: now().toISOString(), expires: now().getTime() + INVITE_TTL_MS };
        invites.set(invite.id, invite);
        return { invite: { id: invite.id, email, label: invite.label, expires_at: new Date(invite.expires).toISOString() }, token };
      },

      async revokeStaffInvite(ctx, id, inviteId) {
        owned(ctx, id);
        const i = invites.get(inviteId);
        if (!i || i.event_id !== id) throw new HttpError(404, 'We couldn’t find that invite.', 'not_found');
        invites.delete(inviteId);
      },

      async removeStaff(ctx, id, userId) {
        owned(ctx, id);
        if (!staff.get(id)?.delete(userId)) throw new HttpError(404, 'That person isn’t on the door team.', 'not_found');
      },

      async uploadImage(ctx, { buffer, type, ext }) {
        needHost(ctx);
        const name = `${randomUUID()}.${ext}`;
        images.set(name, { buffer, type });
        while (images.size > MAX_DEMO_IMAGES) images.delete(images.keys().next().value);
        return { image_url: `/uploads/${name}` };
      },
    },

    // Who the signed-in person is allowed to be: "attendee", "organizer" or "admin".
    roles: {
      async mine(ctx) {
        return roleOfUser(need(ctx).id);
      },
    },

    // Asking to become a host. An admin decides (see `admin` below).
    application: {
      async mine(ctx) {
        const user = need(ctx);
        const latest = [...applications.values()].filter((a) => a.user_id === user.id).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
        return latest ? applicationView(latest) : null;
      },

      async apply(ctx, input) {
        const user = need(ctx);
        if (canHost(user)) throw new HttpError(409, 'You can already host events.', 'already_organizer');
        const mine = [...applications.values()].filter((a) => a.user_id === user.id);
        if (mine.some((a) => a.status === 'pending')) throw new HttpError(409, 'You already have a request waiting for review.', 'application_pending');
        const since = now().getTime() - 86_400_000;
        if (mine.filter((a) => new Date(a.created_at).getTime() > since).length >= 3) {
          throw new HttpError(429, 'You have sent three requests today. Please try again tomorrow.', 'too_many_applications');
        }
        const row = {
          id: randomUUID(), user_id: user.id, brand_name: input.brand_name, about: input.about, event_types: input.event_types ?? null,
          website_url: input.website_url ?? null, instagram_url: input.instagram_url ?? null, phone: input.phone ?? null,
          status: 'pending', admin_note: null, created_at: now().toISOString(), reviewed_at: null, reviewed_by: null,
        };
        applications.set(row.id, row);
        return applicationView(row);
      },
    },

    // The admin area. Every call checks the caller's role itself.
    admin: {
      async organizerFinancialPosition(organizerId) {
        const mine = new Set([...events.values()].filter(e => e.organizer_id === organizerId).map(e => e.id));
        let gross=0, fee=0, refund=0;
        for (const p of payments.values()) { const b=bookings.get(p.booking_id); if(!b || !mine.has(b.event_id)) continue; if(p.status==='paid'){gross+=p.amount_subunits;fee+=Number(p.commission_subunits??0);} else if(p.status==='refund_due'){gross+=p.amount_subunits;refund+=p.amount_subunits;} }
        const reserved=[...payoutRequests.values()].filter(p=>p.organizer_id===organizerId && ['pending','approved','paid'].includes(p.status)).reduce((n,p)=>n+p.amount_subunits,0);
        return {net_earnings_subunits:Math.max(0,gross-fee-refund),reserved_subunits:reserved};
      },

      async payoutRequests(ctx, { status = 'all' } = {}) {
        needAdmin(ctx);
        return [...payoutRequests.values()].filter(p => status === 'all' || p.status === status).sort((a,b) => b.requested_at.localeCompare(a.requested_at)).slice(0,200).map(({destination, ...p}) => { const u=users.get(p.organizer_id); return { ...p, destination_masked: destination.replace(/.(?=.{4})/g,'•'), email:u?.email ?? '', organizer_name:[u?.first_name,u?.last_name].filter(Boolean).join(' ') }; });
      },

      async reviewPayout(ctx, id, { decision, note }) {
        const admin=needAdmin(ctx); const p=payoutRequests.get(id); if(!p) throw notFound('That payout request'); if(p.status!=='pending') throw new HttpError(409,'That payout request has already been reviewed.','already_reviewed');
        if (decision === 'approved') { const summary = await this.organizerFinancialPosition(p.organizer_id); if (summary.reserved_subunits > summary.net_earnings_subunits) throw new HttpError(409,'The organizer’s available balance changed because of a refund liability. Reconcile the balance before approving.','payout_balance_changed'); }
        Object.assign(p,{status:decision,admin_note:note??null,reviewed_at:now().toISOString(),reviewed_by:admin.id}); logAdmin(admin.id,`payout_${decision}`,p.organizer_id,{payout_id:id,amount_subunits:p.amount_subunits}); notify(p.organizer_id,'payout_update',decision==='approved'?'Your payout request was approved':'Your payout request was declined',decision==='approved'?'Your payout request has been approved. Digi will record the M-Pesa settlement once it has been sent.':`Your payout request was declined. ${note??''}`.trim(),'/organize',null,admin.id); const {destination,...safe}=p; return { ...safe, destination_masked:destination.replace(/.(?=.{4})/g,'•') };
      },

      async markPayoutPaid(ctx, id, externalReference) {
        const admin=needAdmin(ctx); const p=payoutRequests.get(id); if(!p) throw notFound('That payout request'); if(p.status!=='approved') throw new HttpError(409,'Only an approved payout can be marked as paid.','payout_not_approved');
        Object.assign(p,{status:'paid',external_reference:externalReference,reviewed_at:now().toISOString(),reviewed_by:admin.id}); logAdmin(admin.id,'payout_paid',p.organizer_id,{payout_id:id,external_reference:externalReference}); notify(p.organizer_id,'payout_paid','Your payout was recorded as paid',`Digi recorded your M-Pesa payout. Reference: ${externalReference}.`,'/organize',null,admin.id); const {destination,...safe}=p; return { ...safe, destination_masked:destination.replace(/.(?=.{4})/g,'•') };
      },

      async overview(ctx) {
        needAdmin(ctx);
        const t = now().getTime();
        const roles = [...users.values()].map((u) => u.role);
        let tickets = 0;
        let confirmed = 0;
        for (const b of bookings.values()) if (b.booking_status === 'confirmed') { confirmed += 1; tickets += b.number_of_attendees; }
        return adminOverviewView({
          users: users.size,
          organizers: roles.filter((r) => r === 'organizer').length,
          admins: roles.filter((r) => r === 'admin').length,
          pending_applications: [...applications.values()].filter((a) => a.status === 'pending').length,
          events: events.size,
          upcoming_events: [...events.values()].filter((e) => new Date(e.end_date).getTime() >= t).length,
          confirmed_bookings: confirmed,
          tickets,
        });
      },

      async applications(ctx, { status = 'pending' } = {}) {
        needAdmin(ctx);
        return [...applications.values()]
          .filter((a) => status === 'all' || a.status === status)
          .sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.created_at.localeCompare(a.created_at))
          .slice(0, 200)
          .map((a) => {
            const u = users.get(a.user_id);
            return adminApplicationView({ ...a, email: u?.email, first_name: u?.first_name, last_name: u?.last_name });
          });
      },

      async review(ctx, id, { decision, note }) {
        const admin = needAdmin(ctx);
        const a = applications.get(id);
        if (!a) throw notFound('That request');
        if (a.status !== 'pending') throw new HttpError(409, 'That request was already reviewed.', 'already_reviewed');
        if (decision === 'rejected' && !note) throw new HttpError(400, 'Tell the applicant why, so they know what to change.', 'validation_error', { note: 'Tell the applicant why, so they know what to change.' });
        Object.assign(a, { status: decision, admin_note: note ?? null, reviewed_at: now().toISOString(), reviewed_by: admin.id });
        if (decision === 'approved') {
          const person = users.get(a.user_id);
          if (person && person.role !== 'admin') Object.assign(person, { role: 'organizer', approved: true });
          if (!hostProfiles.has(a.user_id)) {
            const stamp = now().toISOString();
            hostProfiles.set(a.user_id, {
              user_id: a.user_id, display_name: a.brand_name, bio: a.about, logo_url: null, cover_url: null, website_url: a.website_url,
              instagram_url: a.instagram_url, facebook_url: null, x_url: null, contact_email: null, contact_phone: a.phone, created_at: stamp, updated_at: stamp,
            });
          }
        }
        logAdmin(admin.id, `application_${decision}`, a.user_id, { application_id: a.id, brand_name: a.brand_name });
        notify(
          a.user_id,
          'request_decided',
          decision === 'approved' ? 'You are now a host on digi' : 'An update on your host request',
          decision === 'approved' ? 'Your request was approved. Open Organize to create your first event.' : `Your request was not approved this time. ${note ?? ''}`.trim(),
          decision === 'approved' ? '/organize' : '/become-organizer',
          null,
          admin.id,
        );
        return applicationView(a);
      },

      async users(ctx, { q } = {}) {
        needAdmin(ctx);
        const needle = (q ?? '').trim().toLowerCase();
        return [...users.values()]
          .filter((u) => !needle || u.email.toLowerCase().includes(needle) || `${u.first_name} ${u.last_name}`.toLowerCase().includes(needle))
          .sort((a, b) => Number(a.role === 'attendee') - Number(b.role === 'attendee') || a.email.localeCompare(b.email))
          .slice(0, 100)
          .map((u) => adminUserView({ ...u, approved: approvedHost(u.id) }));
      },

      async setRole(ctx, userId, role) {
        const admin = needAdmin(ctx);
        if (userId === admin.id) throw new HttpError(409, 'You can’t change your own role.', 'cannot_change_self');
        const person = users.get(userId);
        if (!person) throw notFound('That person');
        if (person.role === 'admin') throw new HttpError(409, 'Admins can only be changed in the database, not here.', 'cannot_change_admin');
        person.role = role;
        person.approved = role === 'organizer'; // approving again is how a host from before roles gets the badge
        logAdmin(admin.id, `role_${role}`, userId);
        return role;
      },

      /** Upcoming events with whether each is on the home page's Featured list. */
      async featured(ctx) {
        needAdmin(ctx);
        return [...events.values()]
          .filter((e) => !ended(e) && !cancelledEvent(e))
          .sort((a, b) => Number(featured.includes(b.id)) - Number(featured.includes(a.id)) || a.start_date.localeCompare(b.start_date))
          .map((e) => ({ event: eventView(e, seatsTaken(e.id)), featured: featured.includes(e.id) }));
      },

      async setFeatured(ctx, eventId, on) {
        const admin = needAdmin(ctx);
        const e = events.get(eventId);
        if (!e) throw notFound('That event');
        if (on) {
          if (ended(e)) throw new HttpError(409, 'This event has already finished.', 'event_ended');
          if (cancelledEvent(e)) throw eventCancelled();
          if (!featured.includes(eventId)) {
            if (featured.filter((id) => events.has(id) && !ended(events.get(id))).length >= 6) {
              throw new HttpError(409, 'Six events are already featured. Remove one first.', 'too_many_featured');
            }
            featured.push(eventId);
          }
        } else if (featured.includes(eventId)) featured.splice(featured.indexOf(eventId), 1);
        logAdmin(admin.id, on ? 'event_featured' : 'event_unfeatured', e.organizer_id, { event_id: e.id, title: e.title });
        return on;
      },

      async activity(ctx) {
        needAdmin(ctx);
        return audit.slice(-100).reverse().map(adminActivityView);
      },
    },

    // The signed-in person's own details. Hosts have a separate public page (`hosts`).
    profile: {
      async get(ctx) {
        const u = users.get(need(ctx).id);
        return profileView({ ...u, profile_picture_url: u.picture_url });
      },

      async update(ctx, input) {
        const u = users.get(need(ctx).id);
        Object.assign(u, { first_name: input.first_name, last_name: input.last_name ?? '', phone_number: input.phone_number ?? null, location: input.location ?? null });
        return profileView({ ...u, profile_picture_url: u.picture_url });
      },

      async uploadPicture(ctx, { buffer, type, ext }) {
        const u = users.get(need(ctx).id);
        const name = `${randomUUID()}.${ext}`;
        images.set(name, { buffer, type });
        while (images.size > MAX_DEMO_IMAGES) images.delete(images.keys().next().value);
        forgetImage(u.picture_url);
        u.picture_url = `/uploads/${name}`;
        return profileView({ ...u, profile_picture_url: u.picture_url });
      },

      async removePicture(ctx) {
        const u = users.get(need(ctx).id);
        forgetImage(u.picture_url);
        u.picture_url = null;
      },

      async changePassword(ctx, { current_password, new_password }) {
        const u = users.get(need(ctx).id);
        const { hash } = await hashPassword(current_password, u.salt);
        if (!timingSafeEqual(hash, u.hash)) {
          throw new HttpError(400, 'That isn’t your current password.', 'validation_error', { current_password: 'That isn’t your current password.' });
        }
        const next = await hashPassword(new_password);
        Object.assign(u, next);
        for (const [token, s] of sessions) if (s.userId === u.id && token !== ctx.token) sessions.delete(token); // sign out everywhere else
      },

      // Changing an address needs a confirmation email to the new one, which demo mode has no way to send.
      async changeEmail() {
        throw new HttpError(409, 'Changing your email needs the real email service, which this demo does not have.', 'email_change_unavailable');
      },
    },

    // Everything the door screen needs. Works for the host and for people on the door team.
    door: {
      async events(ctx) {
        const user = need(ctx);
        const cutoff = now().getTime() - 86_400_000;
        return [...events.values()]
          .filter((e) => new Date(e.end_date).getTime() > cutoff)
          .map((e) => ({ e, role: roleOf(user, e) }))
          .filter((x) => x.role)
          .sort((a, b) => a.e.start_date.localeCompare(b.e.start_date))
          .map(({ e, role }) => doorEventView({ ...e, role }));
      },

      async event(ctx, id) {
        const { event, role } = atDoor(ctx, id);
        return doorEventView({ ...event, role });
      },

      async guests(ctx, id) {
        atDoor(ctx, id);
        return [...bookings.values()]
          .filter((b) => b.event_id === id && b.booking_status === 'confirmed')
          .sort((a, b) => a.booking_date.localeCompare(b.booking_date))
          .map((b) => {
            const u = users.get(b.user_id);
            return doorGuestView({ ...b, booking_id: b.id, first_name: u?.first_name, last_name: u?.last_name });
          });
      },

      /** Check in by `code` (typed or scanned) or by `bookingId` (picked from the list). */
      async checkIn(ctx, id, { code, bookingId }) {
        atDoor(ctx, id);
        const b = [...bookings.values()].find((x) => x.event_id === id && (code ? x.code === code : x.id === bookingId));
        if (!b) throw new HttpError(404, code ? 'No booking with that code for this event.' : 'We couldn’t find that booking.', code ? 'code_not_found' : 'not_found');
        if (b.booking_status !== 'confirmed') throw new HttpError(409, 'That booking was cancelled, so it can’t be checked in.', 'booking_cancelled');
        const already = Boolean(b.checked_in_at);
        if (!already) b.checked_in_at = now().toISOString();
        const u = users.get(b.user_id);
        return checkInView({ ...b, booking_id: b.id, first_name: u?.first_name, last_name: u?.last_name, was_already_in: already });
      },

      async undoCheckIn(ctx, id, bookingId) {
        atDoor(ctx, id);
        const b = bookings.get(bookingId);
        if (!b || b.event_id !== id) throw new HttpError(404, 'We couldn’t find that booking.', 'not_found');
        b.checked_in_at = null;
      },
    },

    // Invite links for door staff. The person must be signed in with the address the invite was sent to.
    staff: {
      async preview(token) {
        const i = [...invites.values()].find((x) => x.token_hash === sha256(String(token ?? '')) && x.expires > now().getTime());
        const e = i && events.get(i.event_id);
        if (!e) throw new HttpError(404, 'This invite link isn’t valid any more. It may have expired or been used. Ask the host for a new one.', 'invite_invalid');
        return { event_title: e.title, event_start: e.start_date, event_location: e.location ?? null, email_hint: maskEmail(i.email) };
      },

      async accept(ctx, token) {
        const user = need(ctx);
        const i = [...invites.values()].find((x) => x.token_hash === sha256(String(token ?? '')) && x.expires > now().getTime());
        const e = i && events.get(i.event_id);
        if (!e) throw new HttpError(404, 'This invite link isn’t valid any more. It may have expired or been used. Ask the host for a new one.', 'invite_invalid');
        if (user.email.toLowerCase() !== i.email) throw new HttpError(403, 'This invite was sent to a different email address. Sign in with the address it was sent to.', 'invite_wrong_account');
        if (e.organizer_id !== user.id) {
          if (!staff.has(e.id)) staff.set(e.id, new Map());
          const team = staff.get(e.id);
          team.set(user.id, { label: i.label ?? team.get(user.id)?.label ?? null, added_at: now().toISOString() });
        }
        invites.delete(i.id);
        return { id: e.id, title: e.title };
      },
    },
  };

  // Each person's notification centre, their choices, the browsers they allowed, and the queue the server sends from.
  store.notifications = {
    async list(ctx, limit = 30) {
      const user = need(ctx);
      const mine = inbox.filter((n) => n.user_id === user.id);
      return { notifications: mine.slice().reverse().slice(0, limit).map(notificationView), unread: mine.filter((n) => !n.read_at).length };
    },

    async unread(ctx) {
      const user = need(ctx);
      return inbox.filter((n) => n.user_id === user.id && !n.read_at).length;
    },

    async markRead(ctx, { ids = [], all = false }) {
      const user = need(ctx);
      let n = 0;
      for (const row of inbox) {
        if (row.user_id !== user.id || row.read_at || !(all || ids.includes(row.id))) continue;
        row.read_at = now().toISOString();
        n += 1;
      }
      return n;
    },

    async getPrefs(ctx) {
      const user = need(ctx);
      return prefsView({ ...prefsOf(user.id), push_devices: pushDevices(user.id).length });
    },

    async setPrefs(ctx, input) {
      const user = need(ctx);
      const cur = prefsOf(user.id);
      const next = { ...cur };
      for (const key of ['tickets_push', 'news_in_app', 'news_push', 'tickets_whatsapp']) if (typeof input[key] === 'boolean') next[key] = input[key];
      if ('whatsapp_number' in input) next.whatsapp_number = input.whatsapp_number ?? null;
      if (next.tickets_whatsapp) {
        if (!next.whatsapp_number) throw new HttpError(400, 'Enter your WhatsApp number with + and the country code, for example +254712345678.', 'validation_error', { whatsapp_number: 'Enter your WhatsApp number with + and the country code, for example +254712345678.' });
        if (input.whatsapp_consent === true) next.whatsapp_consent_at = now().toISOString();
        else if (!cur.whatsapp_consent_at || next.whatsapp_number !== cur.whatsapp_number) {
          throw new HttpError(400, 'Tick the box to confirm this is your number and that you want WhatsApp messages.', 'whatsapp_consent_required', { whatsapp_consent: 'Tick the box to confirm this is your number and that you want WhatsApp messages.' });
        }
      } else {
        next.whatsapp_number = null; // switching it off withdraws the agreement and forgets the number
        next.whatsapp_consent_at = null;
      }
      prefsByUser.set(user.id, next);
    },

    async subscribe(ctx, { endpoint, keys }, userAgent = null) {
      const user = need(ctx);
      const existing = pushSubs.get(endpoint);
      pushSubs.set(endpoint, { id: existing?.id ?? nextId++, user_id: user.id, p256dh: keys.p256dh, auth: keys.auth, user_agent: userAgent, created_at: existing?.created_at ?? now().toISOString() });
      const mine = pushDevices(user.id).sort((a, b) => b.id - a.id);
      for (const old of mine.slice(5)) pushSubs.delete([...pushSubs].find(([, v]) => v.id === old.id)[0]);
    },

    async unsubscribe(ctx, endpoint) {
      const user = need(ctx);
      if (pushSubs.get(endpoint)?.user_id === user.id) pushSubs.delete(endpoint);
    },

    /** The messages that the caller's own action created, handed out once. Mirrors claim_my_deliveries(). */
    async claim(ctx, limit = 200) {
      const user = need(ctx);
      const out = [];
      for (const d of deliveries) {
        if (out.length >= Math.min(Math.max(limit, 1), 500)) break;
        const n = inbox.find((x) => x.id === d.notification_id);
        if (!n || n.actor_id !== user.id) continue;
        const stale = d.status === 'sending' && d.claimed_at && now().getTime() - new Date(d.claimed_at).getTime() > 600_000;
        if (d.status !== 'queued' && !stale) continue;
        const sub = d.subscription_id ? [...pushSubs.values()].find((x) => x.id === d.subscription_id) : null;
        if (d.channel === 'push' && !sub) continue;
        Object.assign(d, { status: 'sending', claimed_at: now().toISOString() });
        const endpoint = sub ? [...pushSubs].find(([, v]) => v === sub)[0] : null;
        out.push({ id: d.id, channel: d.channel, endpoint, p256dh: sub?.p256dh ?? null, auth: sub?.auth ?? null, phone: d.target, title: n.title, body: n.body, url: n.url });
      }
      return out;
    },

    async finish(ctx, id, status, error = null, gone = false) {
      const user = need(ctx);
      const d = deliveries.find((x) => x.id === id);
      const n = d && inbox.find((x) => x.id === d.notification_id);
      if (!d || !n || n.actor_id !== user.id || d.status !== 'sending') throw notFound('That delivery');
      Object.assign(d, { status, error: error ? String(error).slice(0, 300) : null });
      if (gone && d.subscription_id) {
        const entry = [...pushSubs].find(([, v]) => v.id === d.subscription_id);
        if (entry) pushSubs.delete(entry[0]);
        for (let i = deliveries.length - 1; i >= 0; i -= 1) if (deliveries[i].subscription_id === d.subscription_id) deliveries.splice(i, 1);
      }
    },
  };

  // For tests and the demo seed only: nothing in the HTTP API reaches this. Real admins are made in the database.
  store.testing = {
    setRole(userId, role, { approved = false } = {}) {
      const u = users.get(userId);
      if (!u) throw new Error('No such user');
      u.role = role;
      u.approved = approved;
    },
  };

  if (seed) for (const e of sampleEvents(now())) events.set(e.id, e);

  /** Demo data needs hashed passwords, so it is built on demand (the server awaits it before listening). */
  store.ready = (async () => {
    if (!demo) return;
    const host = await addUser(demoHost);
    host.role = 'organizer';
    host.approved = true;
    const admin = await addUser(demoAdmin);
    admin.role = 'admin';
    for (const e of events.values()) e.organizer_id = host.id;
    hostProfiles.set(host.id, { ...demoHostProfile, user_id: host.id, created_at: now().toISOString(), updated_at: now().toISOString() });
    const guests = [];
    for (const g of demoAttendees) guests.push(await addUser(g));
    // One request is already waiting, so the admin screen has something to review.
    const applicant = guests[demoApplicant.guest];
    const requestId = randomUUID();
    applications.set(requestId, { id: requestId, user_id: applicant.id, ...demoApplicant.request, status: 'pending', admin_note: null, created_at: new Date(now().getTime() - 3 * 3_600_000).toISOString(), reviewed_at: null, reviewed_by: null });
    // The first five events get the sample sales and the guest list (the others stay quiet).
    const live = [...events.values()].filter((e) => !LATER_DEMO_EVENTS.has(e.id)).sort((a, b) => a.start_date.localeCompare(b.start_date)).slice(0, 5);
    const pattern = [2, 0, 3, 1, 4, 2, 0, 5, 3, 2, 6, 3, 4, 7]; // tickets-ish per day, oldest first
    const used = new Set();
    let n = 0;
    for (let i = 0; i < pattern.length; i += 1) {
      const orders = pattern[i] === 0 ? 0 : pattern[i] > 4 ? 2 : 1;
      for (let k = 0; k < orders; k += 1) {
        const event = live[(n * 2 + k) % live.length];
        const guest = guests[(n * 3 + k) % guests.length];
        const key = `${event.id}:${guest.id}`;
        n += 1;
        if (used.has(key)) continue;
        const qty = Math.max(1, Math.round(pattern[i] / orders));
        if (event.max_attendees != null && seatsTaken(event.id) + qty > event.max_attendees) continue;
        used.add(key);
        const when = new Date(now().getTime() - (pattern.length - 1 - i) * 86_400_000 - (9 + k * 3) * 3_600_000);
        const b = {
          id: randomUUID(), event_id: event.id, user_id: guest.id, code: generateCode(), number_of_attendees: qty,
          total_price: event.price * qty, booking_status: 'confirmed', booking_date: when.toISOString(), checked_in_at: null,
        };
        bookings.set(b.id, b);
      }
    }
    // Give the first event a proper guest list (five people) so the guest table and the door have something to show.
    const lead = live[0];
    for (const guest of guests) {
      if ([...bookings.values()].filter((b) => b.event_id === lead.id).length >= 5) break;
      if (used.has(`${lead.id}:${guest.id}`)) continue;
      used.add(`${lead.id}:${guest.id}`);
      const b = {
        id: randomUUID(), event_id: lead.id, user_id: guest.id, code: generateCode(), number_of_attendees: 1 + (used.size % 2),
        total_price: lead.price * (1 + (used.size % 2)), booking_status: 'confirmed', booking_date: new Date(now().getTime() - 3_600_000 * (used.size + 2)).toISOString(), checked_in_at: null,
      };
      bookings.set(b.id, b);
    }
    // One small event is nearly full, so the "Selling fast" shelf on the home page has something real to show.
    const small = events.get('print-and-paper-weekend');
    if (small) {
      for (const guest of guests) {
        const qty = 1 + (bookings.size % 4);
        if (seatsTaken(small.id) + qty > Math.ceil(small.max_attendees * 0.8)) break;
        const b = {
          id: randomUUID(), event_id: small.id, user_id: guest.id, code: generateCode(), number_of_attendees: qty,
          total_price: small.price * qty, booking_status: 'confirmed', booking_date: new Date(now().getTime() - 3_600_000 * (bookings.size + 5)).toISOString(), checked_in_at: null,
        };
        bookings.set(b.id, b);
      }
    }
    // Two of them are already through the door, so the check-in screen has a story and three are still to come.
    const first = [...bookings.values()].filter((b) => b.event_id === lead.id).slice(0, 2);
    for (const b of first) b.checked_in_at = now().toISOString();
  })();

  return store;
}
