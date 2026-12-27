import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseStore } from '../src/store/supabase.js';

// A fake Supabase (PostgREST, Auth and Storage) so the real store code runs end to end without a network.
// This proves request building, row mapping and error mapping. It does NOT prove your live project behaves
// the same: the rules inside the database are tested separately (npm run test:sql), and
// scripts/smoke.mjs checks the real connection.
const URL_ = 'https://demo-project.supabase.co';
const KEY = 'sb_publishable_test_key';
const TOKEN = 'user-access-token';
const ctx = { user: { id: 'host-1', email: 'host@example.com' }, token: TOKEN };

const soon = new Date(Date.now() + 5 * 86_400_000).toISOString();
const later = new Date(Date.now() + 5 * 86_400_000 + 3 * 3_600_000).toISOString();

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const missingFn = (name) => json(404, { code: 'PGRST202', message: `Could not find the function public.${name} in the schema cache` });
const dbRaise = (message, code = 'P0001') => json(400, { code, message });

const EVENT = { id: 'e1', title: 'Gig', description: 'Loud.', category: 'Music', start_date: soon, end_date: later, location: 'Nairobi', image_url: null, max_attendees: 10, price: 500, organizer_id: 'host-1' };

/** rpc: { name: (args, headers) => Response }. Everything the store sends is recorded in `calls`. */
function fake({ rpc = {}, events = [EVENT], storage = () => json(200, { Key: 'ok' }), saved = () => json(200, []), hosts = () => json(200, []), tables = {} } = {}) {
  const calls = [];
  async function fetchImpl(input, init = {}) {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers);
    const body = typeof init.body === 'string' ? init.body : undefined;
    calls.push({ method, path: url.pathname, query: url.search, authorization: headers.get('authorization'), apikey: headers.get('apikey'), body: body ? safeParse(body) : init.body });
    const p = url.pathname;
    if (p.startsWith('/rest/v1/rpc/')) {
      const name = p.slice('/rest/v1/rpc/'.length);
      return rpc[name] ? rpc[name](body ? safeParse(body) : {}, headers) : missingFn(name);
    }
    if (p === '/rest/v1/events' && method === 'GET') {
      let rows = events;
      const id = url.searchParams.get('id');
      const org = url.searchParams.get('organizer_id');
      if (id) rows = rows.filter((r) => `eq.${r.id}` === id);
      if (org) rows = rows.filter((r) => `eq.${r.organizer_id}` === org);
      for (const filter of url.searchParams.getAll('end_date')) {
        const dot = filter.indexOf('.');
        const [op, value] = [filter.slice(0, dot), filter.slice(dot + 1)];
        if (op === 'gte') rows = rows.filter((r) => r.end_date >= value);
        if (op === 'lt') rows = rows.filter((r) => r.end_date < value);
      }
      return json(200, rows);
    }
    if (p === '/rest/v1/organizer_profiles') return hosts(method, url, body ? safeParse(body) : undefined, headers);
    const table = p.startsWith('/rest/v1/') ? tables[p.slice('/rest/v1/'.length)] : null;
    if (table) return table(method, url, body ? safeParse(body) : undefined, headers);
    if (p === '/rest/v1/saved_events') return saved(method, url, body ? safeParse(body) : undefined, headers);
    if (p.startsWith('/storage/v1/object/event-images')) return storage(method, p, init);
    return json(404, { message: `unhandled ${method} ${p}` });
  }
  return { fetchImpl, calls };
}
const safeParse = (text) => { try { return JSON.parse(text); } catch { return text; } };
const make = (f) => createSupabaseStore({ url: URL_, key: KEY, fetchImpl: f.fetchImpl });

describe('supabase store: talking to the database', () => {
  it('sends the publishable key as apikey only, and the visitor’s own token as the bearer', async () => {
    const f = fake({ rpc: { event_seats_taken: () => json(200, []) } });
    const store = make(f);
    await store.events.list({});
    await store.organizer.summary(ctx).catch(() => {});
    for (const c of f.calls) assert.equal(c.apikey, KEY);
    assert.ok(f.calls.every((c) => c.authorization !== `Bearer ${KEY}`), 'the opaque key must never be sent as a bearer token');
    const asHost = f.calls.filter((c) => c.path.includes('organizer_') || (c.path === '/rest/v1/events' && c.query.includes('organizer_id=eq.')));
    assert.ok(asHost.length >= 3);
    assert.ok(asHost.every((c) => c.authorization === `Bearer ${TOKEN}`));
  });

  it('lists events with spots left from event_seats_taken, and hides spots when that function is missing', async () => {
    const withSeats = make(fake({ rpc: { event_seats_taken: () => json(200, [{ event_id: 'e1', seats_taken: 7 }]) } }));
    const [e] = await withSeats.events.list({});
    assert.equal(e.spots_left, 3);
    assert.equal(e.sold_out, false);
    assert.equal(e.price, 500);
    const without = make(fake());
    assert.equal((await without.events.list({}))[0].spots_left, null);
  });

  it('books through book_event and returns the booking with its door code', async () => {
    const f = fake({ rpc: { book_event: (args) => json(200, { id: 'b1', event_id: args._event_id, number_of_attendees: args._quantity, total_price: 1500, booking_status: 'confirmed', booking_date: soon, code: 'ENT-7K2M9Q', checked_in_at: null }) } });
    const booking = await make(f).bookings.book(ctx, 'e1', 3);
    assert.deepEqual(f.calls.find((c) => c.path.endsWith('/book_event')).body, { _event_id: 'e1', _quantity: 3 });
    assert.equal(booking.code, 'ENT-7K2M9Q');
    assert.equal(booking.total_price, 1500);
    assert.equal(booking.number_of_attendees, 3);
    assert.equal(booking.event.title, 'Gig');
  });

  it('turns database refusals into messages a person can act on', async () => {
    const cases = [
      ['SOLD_OUT:2', 409, 'sold_out', 'Only 2 spots left for this event.'],
      ['SOLD_OUT:1', 409, 'sold_out', 'Only 1 spot left for this event.'],
      ['SOLD_OUT:0', 409, 'sold_out', 'This event is sold out.'],
      ['ALREADY_BOOKED', 409, 'already_booked', 'You already have a booking for this event.'],
      ['EVENT_ENDED', 409, 'event_ended', 'This event has already finished.'],
      ['NOT_SIGNED_IN', 401, 'unauthorized', 'Your session has expired. Please sign in again.'],
    ];
    for (const [raised, status, code, detail] of cases) {
      const store = make(fake({ rpc: { book_event: () => dbRaise(raised) } }));
      await assert.rejects(store.bookings.book(ctx, 'e1', 1), (e) => e.status === status && e.code === code && e.message === detail, raised);
    }
  });

  it('says plainly when the setup SQL has not been run, and never leaks the raw database error', async () => {
    const store = make(fake());
    const err = await store.bookings.book(ctx, 'e1', 1).catch((e) => e);
    assert.equal(err.status, 503);
    assert.equal(err.code, 'setup_required');
    assert.match(err.message, /supabase-setup\.sql/);
    assert.doesNotMatch(err.message, /PGRST|schema cache/);
    const broken = make(fake({ rpc: { book_event: () => json(500, { code: 'XX000', message: 'relation "secret_table" exploded' }) } }));
    const hidden = await broken.bookings.book(ctx, 'e1', 1).catch((e) => e);
    assert.equal(hidden.status, 502);
    assert.doesNotMatch(hidden.message, /secret_table/);
  });
});

describe('supabase store: organizer', () => {
  const stats = [{ event_id: 'e1', tickets_sold: 4, bookings_count: 2, revenue: '2000.00', checked_in: 1 }];
  const daily = [{ day: new Date().toISOString().slice(0, 10), tickets: 4, revenue: '2000.00' }];

  it('builds the dashboard from the events plus the two organizer functions', async () => {
    const store = make(fake({ rpc: { organizer_event_stats: () => json(200, stats), organizer_sales_by_day: () => json(200, daily) } }));
    const s = await store.organizer.summary(ctx);
    assert.equal(s.events.length, 1);
    assert.equal(s.events[0].tickets_booked, 4);
    assert.equal(s.events[0].revenue, 2000);
    assert.equal(s.events[0].spots_left, 6);
    assert.equal(s.events[0].checked_in, 1);
    assert.deepEqual(s.totals, { events: 1, upcoming: 1, tickets_sold: 4, revenue: 2000, checked_in: 1 });
    assert.equal(s.sales_by_day.length, 14);
  });

  it('will not let someone read another host’s event, whatever the database says', async () => {
    const store = make(fake({ events: [{ ...EVENT, organizer_id: 'someone-else' }] }));
    await assert.rejects(store.organizer.get(ctx, 'e1'), (e) => e.status === 403);
    await assert.rejects(store.organizer.update(ctx, 'e1', {}), (e) => e.status === 403);
    await assert.rejects(store.organizer.remove(ctx, 'e1'), (e) => e.status === 403);
  });

  it('refuses to lower the limit below the tickets already booked', async () => {
    const store = make(fake({ rpc: { organizer_event_stats: () => json(200, stats) } }));
    const err = await store.organizer.update(ctx, 'e1', { title: 'Gig', max_attendees: 3 }).catch((e) => e);
    assert.equal(err.status, 409);
    assert.match(err.fields.max_attendees, /4 tickets are already booked/);
  });

  it('maps attendees to the field names the pages read', async () => {
    const row = { booking_id: 'b1', first_name: 'Ada', last_name: 'L', email: 'ada@example.com', number_of_attendees: 2, total_price: '1000.00', booking_status: 'confirmed', booking_date: soon, code: 'ENT-AAAAAA', checked_in_at: null };
    const f = fake({ rpc: { organizer_attendees: () => json(200, [row]) } });
    const [a] = await make(f).organizer.attendees(ctx, 'e1');
    assert.deepEqual(f.calls.find((c) => c.path.endsWith('/organizer_attendees')).body, { _event_id: 'e1' });
    assert.equal(a.total_price, 1000);
    assert.equal(a.code, 'ENT-AAAAAA');
    assert.equal(a.email, 'ada@example.com');
  });

  it('checks a guest in and reports whether they were already in', async () => {
    const row = (already) => ({ booking_id: 'b1', first_name: 'Ada', last_name: 'L', number_of_attendees: 2, code: 'ENT-AAAAAA', checked_in_at: soon, was_already_in: already });
    const f = fake({ rpc: { organizer_check_in: () => json(200, [row(false)]) } });
    const r = await make(f).door.checkIn(ctx, 'e1', { code: 'ENT-AAAAAA' });
    assert.deepEqual(f.calls.find((c) => c.path.endsWith('/organizer_check_in')).body, { _event_id: 'e1', _code: 'ENT-AAAAAA' });
    assert.equal(r.already_checked_in, false);
    assert.equal((await make(fake({ rpc: { organizer_check_in: () => json(200, [row(true)]) } })).door.checkIn(ctx, 'e1', { code: 'ENT-AAAAAA' })).already_checked_in, true);
  });

  it('explains check-in refusals', async () => {
    const run = (raised, code) => make(fake({ rpc: { organizer_check_in: () => dbRaise(raised, code) } })).door.checkIn(ctx, 'e1', { code: 'ENT-AAAAAA' }).catch((e) => e);
    const notFound = await run('BOOKING_NOT_FOUND', 'P0002');
    assert.equal(notFound.status, 404);
    assert.equal(notFound.code, 'code_not_found');
    assert.equal((await run('BOOKING_CANCELLED')).status, 409);
    assert.equal((await run('NOT_HOST', '42501')).status, 403);
  });

  it('uploads a photo into the host’s own folder and returns its public address', async () => {
    let seen;
    const f = fake({ storage: (method, path, init) => { seen = { method, path, type: new Headers(init.headers).get('content-type') }; return json(200, { Key: 'x' }); } });
    const { image_url } = await make(f).organizer.uploadImage(ctx, { buffer: Buffer.from([1, 2, 3]), type: 'image/png', ext: 'png' });
    assert.equal(seen.method, 'POST');
    assert.match(seen.path, /^\/storage\/v1\/object\/event-images\/host-1\/[0-9a-f-]{36}\.png$/);
    assert.match(image_url, new RegExp(`^${URL_}/storage/v1/object/public/event-images/host-1/[0-9a-f-]{36}\\.png$`));
  });

  it('reports a missing storage bucket as a setup problem', async () => {
    const f = fake({ storage: () => json(404, { statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' }) });
    const err = await make(f).organizer.uploadImage(ctx, { buffer: Buffer.from([1]), type: 'image/png', ext: 'png' }).catch((e) => e);
    assert.equal(err.status, 503);
    assert.equal(err.code, 'setup_required');
  });
});

describe('supabase store: setup check', () => {
  it('lists exactly which parts of the setup SQL are missing', async () => {
    const result = await make(fake({ rpc: { event_seats_taken: () => json(200, []) } })).checkSetup().catch((e) => ({ error: e.message }));
    assert.equal(result.ok, false);
    assert.ok(result.missing.includes('book_event()'));
    assert.ok(result.missing.includes('organizer_event_stats()'));
    assert.ok(!result.missing.includes('event_seats_taken()'));
  });

  it('is happy when everything is installed', async () => {
    const present = () => json(200, []);
    const f = fake({ rpc: { event_seats_taken: present, book_event: () => dbRaise('NOT_SIGNED_IN', '28000'), hold_event: () => dbRaise('NOT_SIGNED_IN', '28000'), begin_payment: () => dbRaise('NOT_SIGNED_IN', '28000'), ent_payments_enabled: () => json(200, true), organizer_event_stats: () => json(401, { code: '42501', message: 'permission denied for function organizer_event_stats' }), my_role: () => dbRaise('NOT_SIGNED_IN', '28000'), apply_organizer: () => dbRaise('NOT_SIGNED_IN', '28000'), admin_overview: () => dbRaise('NOT_SIGNED_IN', '28000'), ent_finance_setup_status: () => json(200, { ready: true }), confirm_booking_payment_v2: () => dbRaise('NOT_SIGNED_IN', '28000'), record_payment_commission: () => dbRaise('NOT_SIGNED_IN', '28000'), organizer_request_payout: () => dbRaise('FINANCE_SECRET_INVALID', '42501'), host_directory: present, trending_events: present, organizer_cancel_event: () => dbRaise('NOT_SIGNED_IN', '28000'), notification_prefs_get: () => dbRaise('NOT_SIGNED_IN', '28000'), claim_my_deliveries: () => dbRaise('NOT_SIGNED_IN', '28000') } });
    const original = f.fetchImpl;
    f.fetchImpl = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      if (['/rest/v1/bookings', '/rest/v1/profiles', '/rest/v1/host_follows', '/rest/v1/featured_events', '/rest/v1/notifications', '/rest/v1/event_changes'].includes(url.pathname)) return json(200, []);
      return original(input, init);
    };
    const result = await make(f).checkSetup();
    assert.deepEqual(result, { ok: true, reachable: true, missing: [], paymentsEnforced: true });
  });
});

describe('supabase store: payments', () => {
  const SECRET = 'a-long-random-server-secret-value';
  const makePaid = (f) => createSupabaseStore({ url: URL_, key: KEY, fetchImpl: f.fetchImpl, paymentsSecret: SECRET });
  const pending = (over = {}) => ({ id: 'b1', event_id: 'e1', number_of_attendees: 2, total_price: 1000, booking_status: 'pending', booking_date: soon, code: 'ENT-7K2M9Q', checked_in_at: null, hold_expires_at: new Date(Date.now() + 600_000).toISOString(), ...over });

  it('holds seats through hold_event as the visitor and returns the countdown', async () => {
    const f = fake({ rpc: { hold_event: (a) => json(200, pending({ number_of_attendees: a._quantity })) } });
    const b = await makePaid(f).bookings.hold(ctx, 'e1', 2);
    const call = f.calls.find((c) => c.path.endsWith('/hold_event'));
    assert.deepEqual(call.body, { _event_id: 'e1', _quantity: 2 });
    assert.equal(call.authorization, `Bearer ${TOKEN}`);
    assert.equal(b.booking_status, 'pending');
    assert.ok(b.hold_expires_at);
  });

  it('starts a payment attempt and reads back one of my own payments', async () => {
    const f = fake({ rpc: {
      begin_payment: () => json(200, [{ reference: 'ENTabc123', amount_subunits: 100000, currency: 'KES', event_title: 'Gig', hold_expires_at: soon }]),
      my_payment: (a) => json(200, a._reference === 'ENTabc123' ? [{ reference: 'ENTabc123', booking_id: 'b1', amount_subunits: 100000, currency: 'KES', status: 'initiated', event_title: 'Gig' }] : []),
    } });
    const store = makePaid(f);
    const begun = await store.payments.begin(ctx, 'b1');
    assert.equal(begun.reference, 'ENTabc123');
    assert.equal(begun.amount_subunits, 100000);
    assert.equal((await store.payments.lookup(ctx, 'ENTabc123')).status, 'initiated');
    assert.equal(await store.payments.lookup(ctx, 'ENTother'), null);
  });

  it('confirms a payment with the server secret and with no visitor token at all', async () => {
    const f = fake({ rpc: { confirm_booking_payment: () => json(200, [{ out_booking_id: 'b1', out_booking_status: 'confirmed', out_payment_status: 'paid' }]) } });
    const done = await makePaid(f).payments.confirm({ reference: 'ENTabc123', amount: 100000, currency: 'KES' });
    const call = f.calls.find((c) => c.path.endsWith('/confirm_booking_payment'));
    assert.deepEqual(call.body, { _reference: 'ENTabc123', _amount: 100000, _currency: 'KES', _secret: SECRET });
    assert.notEqual(call.authorization, `Bearer ${TOKEN}`);
    assert.deepEqual(done, { booking_id: 'b1', booking_status: 'confirmed', payment_status: 'paid' });
  });

  it('turns payment errors from the database into messages a person can use', async () => {
    const cases = [
      ['hold_event', 'PAYMENT_NOT_NEEDED', 409, 'payment_not_needed', (s) => s.bookings.hold(ctx, 'e1', 1)],
      ['hold_event', 'SOLD_OUT:1', 409, 'sold_out', (s) => s.bookings.hold(ctx, 'e1', 5)],
      ['book_event', 'PAYMENT_REQUIRED', 409, 'payment_required', (s) => s.bookings.book(ctx, 'e1', 1)],
      ['begin_payment', 'HOLD_EXPIRED', 409, 'hold_expired', (s) => s.payments.begin(ctx, 'b1')],
      ['begin_payment', 'ALREADY_PAID', 409, 'already_paid', (s) => s.payments.begin(ctx, 'b1')],
      ['confirm_booking_payment', 'AMOUNT_MISMATCH', 409, 'amount_mismatch', (s) => s.payments.confirm({ reference: 'r', amount: 1, currency: 'KES' })],
      ['confirm_booking_payment', 'PAYMENT_SECRET_INVALID', 503, 'payments_misconfigured', (s) => s.payments.confirm({ reference: 'r', amount: 1, currency: 'KES' }), '42501'],
      ['organizer_mark_refunded_v2', 'PAYMENT_NOT_FOUND', 404, 'not_found', (s) => s.organizer.markRefunded(ctx, 'e1', 'ENTx', { method: 'paystack', external_reference: 'RFND-123', note: null }), 'P0002'],
    ];
    for (const [fn, message, status, code, run, errcode] of cases) {
      const err = await run(makePaid(fake({ rpc: { [fn]: () => dbRaise(message, errcode) } }))).then(() => null, (e) => e);
      assert.equal(err?.status, status, `${message}: ${err?.message}`);
      assert.equal(err?.code, code, message);
      assert.doesNotMatch(err.message, /PAYMENT_|HOLD_|[a-z]+_[a-z]+\(/, 'no internal names in the message');
    }
  });

  it('hides a booking whose payment window has run out, and reads the host’s refund list', async () => {
    const f = fake({ rpc: { organizer_refunds: () => json(200, [{ ref: 'ENTabc123', first_name: 'Amina', last_name: 'Otieno', email: 'a@example.com', amount: 1000, paid_at: soon }]) } });
    const inner = f.fetchImpl;
    f.fetchImpl = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      if (url.pathname === '/rest/v1/bookings') {
        return json(200, [
          { ...pending(), events: EVENT },
          { ...pending({ id: 'b2', hold_expires_at: new Date(Date.now() - 1000).toISOString() }), events: EVENT },
          { ...pending({ id: 'b3', booking_status: 'confirmed', hold_expires_at: null }), events: EVENT },
        ]);
      }
      return inner(input, init);
    };
    const store = makePaid(f);
    assert.deepEqual((await store.bookings.listMine(ctx)).map((b) => b.id), ['b1', 'b3']);
    const [refund] = await store.organizer.refunds(ctx, 'e1');
    assert.deepEqual(refund, { reference: 'ENTabc123', first_name: 'Amina', last_name: 'Otieno', email: 'a@example.com', amount: 1000, paid_at: soon });
  });
});


describe('supabase store: saved events and categories', () => {
  it('shows an older category under its current name, and finds it by either spelling', async () => {
    const old = { ...EVENT, id: 'e2', category: 'Art & culture' };
    const store = make(fake({ events: [EVENT, old], rpc: { event_seats_taken: () => json(200, []) } }));
    const all = await store.events.list({});
    assert.equal(all.find((e) => e.id === 'e2').category, 'Arts & Culture');
    assert.deepEqual((await store.events.list({ category: 'Art & culture' })).map((e) => e.id), ['e2']);
    assert.deepEqual((await store.events.list({ category: 'Arts & Culture' })).map((e) => e.id), ['e2']);
  });

  it('lists saved events as the visitor, newest first', async () => {
    const f = fake({ saved: () => json(200, [{ event_id: 'e2' }, { event_id: 'e1' }]) });
    assert.deepEqual(await make(f).saved.list(ctx), ['e2', 'e1']);
    const call = f.calls.find((c) => c.path === '/rest/v1/saved_events');
    assert.equal(call.authorization, `Bearer ${TOKEN}`);
    assert.match(call.query, /order=created_at\.desc/);
  });

  it('saves with an upsert that ignores repeats, and sends no user id (the database fills it in)', async () => {
    const f = fake({ saved: () => json(201, []) });
    await make(f).saved.add(ctx, 'e1');
    const post = f.calls.find((c) => c.method === 'POST' && c.path === '/rest/v1/saved_events');
    assert.deepEqual(post.body, { event_id: 'e1' });
    assert.match(post.query, /on_conflict=user_id%2Cevent_id|on_conflict=user_id,event_id/);
    await assert.rejects(make(fake({ events: [], saved: () => json(201, []) })).saved.add(ctx, 'nope'), (e) => e.status === 404);
  });

  it('removes only the named event from the visitor’s list', async () => {
    const f = fake({ saved: () => new Response(null, { status: 204 }) });
    await make(f).saved.remove(ctx, 'e1');
    const del = f.calls.find((c) => c.method === 'DELETE');
    assert.match(del.query, /event_id=eq\.e1/);
  });

  it('explains the limit, and says plainly when the table has not been created yet', async () => {
    await assert.rejects(make(fake({ saved: () => dbRaise('TOO_MANY_SAVED') })).saved.add(ctx, 'e1'), (e) => e.status === 409 && e.code === 'too_many_saved');
    const missingTable = () => json(404, { code: 'PGRST205', message: "Could not find the table 'public.saved_events' in the schema cache" });
    await assert.rejects(make(fake({ saved: missingTable })).saved.list(ctx), (e) => e.status === 503 && e.code === 'setup_required' && !/saved_events/.test(e.message));
  });

  it('the setup check names the saved events table when it is missing', async () => {
    const missingTable = () => json(404, { code: 'PGRST205', message: "Could not find the table 'public.saved_events' in the schema cache" });
    const result = await make(fake({ saved: missingTable, rpc: { event_seats_taken: () => json(200, []) } })).checkSetup();
    assert.ok(result.missing.includes('saved_events table'));
  });
});


describe('supabase store: host profiles', () => {
  const PROFILE = {
    user_id: 'host-1', display_name: 'Amani Events', bio: 'Small events.', logo_url: null, cover_url: null,
    website_url: null, instagram_url: 'https://instagram.com/amani', facebook_url: null, x_url: null, contact_email: null, contact_phone: null,
  };
  const missingTable = () => json(404, { code: 'PGRST205', message: "Could not find the table 'public.organizer_profiles' in the schema cache" });

  it('reads a public host page without the visitor’s token, with their coming events', async () => {
    const f = fake({ hosts: () => json(200, [PROFILE]), rpc: { event_seats_taken: () => json(200, []) } });
    const found = await make(f).hosts.get('host-1');
    assert.equal(found.host.id, 'host-1');
    assert.equal(found.host.display_name, 'Amani Events');
    assert.equal(found.host.instagram_url, 'https://instagram.com/amani');
    assert.deepEqual(found.events.map((e) => e.id), ['e1']);
    assert.ok(!('organizer_id' in found.events[0]));
    const read = f.calls.find((c) => c.path === '/rest/v1/organizer_profiles');
    assert.equal(read.apikey, KEY);
    assert.equal(read.authorization, null, 'no visitor token is sent for a public read');
    assert.match(read.query, /user_id=eq\.host-1/);
  });

  it('says there is no such host for no profile, a bad id, or profiles not set up yet', async () => {
    assert.equal(await make(fake({ hosts: () => json(200, []) })).hosts.get('nobody'), null);
    assert.equal(await make(fake({ hosts: () => dbRaise('invalid input syntax for type uuid', '22P02') })).hosts.get('x'), null);
    assert.equal(await make(fake({ hosts: missingTable })).hosts.get('host-1'), null);
  });

  it('names the host on an event, and keeps the event working when profiles are missing or there is none', async () => {
    const withHost = await make(fake({ hosts: () => json(200, [{ user_id: 'host-1', display_name: 'Amani Events', logo_url: 'https://x.example/l.png' }]) })).hosts.ofEvent('e1');
    assert.deepEqual(withHost, { id: 'host-1', name: 'Amani Events', logo_url: 'https://x.example/l.png' });
    assert.equal(await make(fake({ hosts: () => json(200, []) })).hosts.ofEvent('e1'), null);
    assert.equal(await make(fake({ hosts: missingTable })).hosts.ofEvent('e1'), null);
    assert.equal(await make(fake({ events: [] })).hosts.ofEvent('nope'), null);
  });

  it('reads and saves the visitor’s own profile with their own token', async () => {
    const f = fake({ hosts: (method) => (method === 'GET' ? json(200, [PROFILE]) : json(201, PROFILE)) });
    const store = make(f);
    assert.equal((await store.hosts.mine(ctx)).display_name, 'Amani Events');
    const saved = await store.hosts.save(ctx, { display_name: 'Amani Events', bio: null, logo_url: null, cover_url: null, website_url: null, instagram_url: null, facebook_url: null, x_url: null, contact_email: null, contact_phone: null });
    assert.equal(saved.id, 'host-1');
    const post = f.calls.find((c) => c.method === 'POST' && c.path === '/rest/v1/organizer_profiles');
    assert.equal(post.authorization, `Bearer ${TOKEN}`);
    assert.equal(post.body.user_id, 'host-1');
    assert.match(post.query, /on_conflict=user_id/);
    for (const c of f.calls.filter((x) => x.path === '/rest/v1/organizer_profiles' && x.method === 'GET')) assert.equal(c.authorization, `Bearer ${TOKEN}`);
  });

  it('removes the old picture from storage when a new one replaces it', async () => {
    const old = `${URL_}/storage/v1/object/public/event-images/host-1/old.png`;
    const removed = [];
    const f = fake({
      hosts: (method) => (method === 'GET' ? json(200, [{ ...PROFILE, logo_url: old }]) : json(201, { ...PROFILE, logo_url: null })),
      storage: (method, p, init) => { removed.push([method, p, init.body]); return json(200, [{}]); },
    });
    await make(f).hosts.save(ctx, { display_name: 'Amani Events', bio: null, logo_url: null, cover_url: null, website_url: null, instagram_url: null, facebook_url: null, x_url: null, contact_email: null, contact_phone: null });
    assert.equal(removed.length, 1);
    assert.match(String(removed[0][2]), /host-1\/old\.png/);
  });

  it('never deletes a picture that is not in the visitor’s own folder', async () => {
    const theirs = `${URL_}/storage/v1/object/public/event-images/someone-else/pic.png`;
    const removed = [];
    const f = fake({
      hosts: (method) => (method === 'DELETE' ? new Response(null, { status: 204 }) : json(200, [{ ...PROFILE, logo_url: theirs }])),
      storage: (...args) => { removed.push(args); return json(200, [{}]); },
    });
    await make(f).hosts.remove(ctx);
    assert.equal(removed.length, 0);
    const del = f.calls.find((c) => c.method === 'DELETE' && c.path === '/rest/v1/organizer_profiles');
    assert.match(del.query, /user_id=eq\.host-1/);
  });

  it('says plainly that setup is needed when saving without the table, and the setup check names it', async () => {
    await assert.rejects(make(fake({ hosts: missingTable })).hosts.save(ctx, { display_name: 'Amani' }), (e) => e.status === 503 && e.code === 'setup_required' && !/organizer_profiles/.test(e.message));
    const result = await make(fake({ hosts: missingTable, rpc: { event_seats_taken: () => json(200, []) } })).checkSetup();
    assert.ok(result.missing.includes('organizer_profiles table'));
  });
});

describe('supabase store: following, home lists and featured events (v9)', () => {
  const HOST_ROW = { user_id: 'host-1', display_name: 'Amani Events', bio: null, logo_url: null, cover_url: null, website_url: null, instagram_url: null, facebook_url: null, x_url: null, contact_email: null, contact_phone: null };
  const fan = { user: { id: 'fan-1', email: 'fan@example.com' }, token: TOKEN };
  const pastEvent = { ...EVENT, id: 'old1', title: 'Last year', start_date: new Date(Date.now() - 9 * 86_400_000).toISOString(), end_date: new Date(Date.now() - 9 * 86_400_000 + 3_600_000).toISOString() };
  const missingTable = (name) => () => json(404, { code: 'PGRST205', message: `Could not find the table 'public.${name}' in the schema cache` });

  it('follows through host_follows as the visitor, after checking the host has a page', async () => {
    const f = fake({ hosts: () => json(200, [HOST_ROW]), tables: { host_follows: () => json(201, []) } });
    await make(f).follows.add(fan, 'host-1');
    const post = f.calls.find((c) => c.method === 'POST' && c.path === '/rest/v1/host_follows');
    assert.deepEqual(post.body, { host_id: 'host-1' });
    assert.equal(post.authorization, `Bearer ${TOKEN}`);
    assert.match(post.query, /on_conflict=user_id%2Chost_id/);
    assert.equal(f.calls.find((c) => c.path === '/rest/v1/organizer_profiles').authorization, null); // the host check is a public read
  });

  it('refuses to follow yourself, or a person with no host page, before writing anything', async () => {
    const f = fake({ hosts: () => json(200, []), tables: { host_follows: () => json(201, []) } });
    const store = make(f);
    const self = await store.follows.add({ ...fan, user: { id: 'host-1' } }, 'host-1').catch((e) => e);
    assert.equal(self.code, 'cannot_follow_self');
    const none = await store.follows.add(fan, 'host-2').catch((e) => e);
    assert.equal(none.status, 404);
    assert.ok(!f.calls.some((c) => c.method === 'POST' && c.path === '/rest/v1/host_follows'));
  });

  it('says so when someone follows too many hosts', async () => {
    const f = fake({ hosts: () => json(200, [HOST_ROW]), tables: { host_follows: () => dbRaise('TOO_MANY_FOLLOWS') } });
    const err = await make(f).follows.add(fan, 'host-1').catch((e) => e);
    assert.equal(err.status, 409);
    assert.equal(err.code, 'too_many_follows');
  });

  it('lists and removes follows as the visitor', async () => {
    const f = fake({ tables: { host_follows: (method) => (method === 'GET' ? json(200, [{ host_id: 'host-1' }]) : new Response(null, { status: 204 })) } });
    const store = make(f);
    assert.deepEqual(await store.follows.list(fan), ['host-1']);
    await store.follows.remove(fan, 'host-1');
    const del = f.calls.find((c) => c.method === 'DELETE' && c.path === '/rest/v1/host_follows');
    assert.match(del.query, /host_id=eq\.host-1/);
    assert.equal(del.authorization, `Bearer ${TOKEN}`);
  });

  it('builds a host page with upcoming and past events, follower count, badge and whether you follow', async () => {
    const f = fake({
      events: [EVENT, pastEvent],
      hosts: () => json(200, [HOST_ROW]),
      rpc: { event_seats_taken: () => json(200, []), host_follower_count: () => json(200, 12), host_is_approved: () => json(200, true) },
      tables: { host_follows: () => json(200, { host_id: 'host-1' }) },
    });
    const page = await make(f).hosts.get('host-1', fan);
    assert.equal(page.host.follower_count, 12);
    assert.equal(page.host.approved, true);
    assert.equal(page.host.following, true);
    assert.deepEqual(page.events.map((e) => e.id), ['e1']);
    assert.deepEqual(page.past_events.map((e) => e.id), ['old1']);
  });

  it('still shows a host page when the v9 database functions are not installed yet', async () => {
    const f = fake({ hosts: () => json(200, [HOST_ROW]), tables: { host_follows: missingTable('host_follows') } });
    const page = await make(f).hosts.get('host-1', fan);
    assert.equal(page.host.follower_count, 0);
    assert.equal(page.host.approved, false);
    assert.equal(page.host.following, false);
    assert.equal(page.events.length, 1);
  });

  it('reads the host directory from host_directory(), and gives an empty strip if it is not installed', async () => {
    const rows = [{ user_id: 'host-1', display_name: 'Amani Events', logo_url: null, upcoming: 2, followers: 5, approved: true }];
    assert.deepEqual(await make(fake({ rpc: { host_directory: () => json(200, rows) } })).hosts.list(12), rows);
    assert.deepEqual(await make(fake()).hosts.list(12), []);
  });

  it('works out the home lists from events, trending, featured and the person’s own signals', async () => {
    const f = fake({
      hosts: () => json(200, [HOST_ROW]),
      rpc: { event_seats_taken: () => json(200, []), trending_events: () => json(200, [{ event_id: 'e1', tickets: 4 }]) },
      tables: {
        featured_events: () => json(200, [{ event_id: 'e1' }]),
        saved_events: () => json(200, [{ event_id: 'e1' }]),
        bookings: () => json(200, [{ event_id: 'e9', booking_status: 'confirmed', events: { category: 'Music' } }]),
        host_follows: () => json(200, [{ host_id: 'host-1' }]),
        profiles: () => json(200, { location: 'Karen, Nairobi' }),
      },
    });
    const store = make(f);
    const upcoming = await store.home.upcoming();
    assert.equal(upcoming[0].event.id, 'e1');
    assert.equal(upcoming[0].host_id, 'host-1');
    assert.deepEqual(await store.home.trending(7), [{ event_id: 'e1', tickets: 4 }]);
    assert.deepEqual(await store.home.featured(), ['e1']);
    const signals = await store.home.signals(fan);
    assert.deepEqual(signals, { signed_in: true, saved: ['e1'], booked: [{ event_id: 'e9', category: 'Music' }], follows: ['host-1'], location: 'Karen, Nairobi' });
    assert.deepEqual(await store.home.signals({ user: null }), { signed_in: false, saved: [], booked: [], follows: [], location: null });
  });

  it('keeps the home page working when the v9 parts of the database are missing', async () => {
    const f = fake({ rpc: { event_seats_taken: () => json(200, []) }, tables: { featured_events: missingTable('featured_events'), host_follows: missingTable('host_follows') } });
    const store = make(f);
    assert.deepEqual(await store.home.trending(7), []);
    assert.deepEqual(await store.home.featured(), []);
    assert.equal((await store.home.upcoming()).length, 1);
  });

  it('features an event only through admin_set_featured, with clear messages when it cannot', async () => {
    const f = fake({ rpc: { admin_set_featured: (args) => json(200, args._on) } });
    assert.equal(await make(f).admin.setFeatured(ctx, 'e1', true), true);
    assert.deepEqual(f.calls.find((c) => c.path.endsWith('/admin_set_featured')).body, { _event_id: 'e1', _on: true });
    const run = (raised) => make(fake({ rpc: { admin_set_featured: () => dbRaise(raised) } })).admin.setFeatured(ctx, 'e1', true).catch((e) => e);
    const full = await run('TOO_MANY_FEATURED');
    assert.equal(full.status, 409);
    assert.equal(full.code, 'too_many_featured');
    assert.equal((await run('NOT_ADMIN')).status, 403);
  });
});
