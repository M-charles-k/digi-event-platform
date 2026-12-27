// Paying for tickets, over HTTP, against the in-memory store with a pretend Paystack. Nothing here touches a network.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { client, eventBody, signUp, startServer } from './helpers.js';
import { createMemoryStore } from '../src/store/memory.js';
import { paymentProblems } from '../src/payments.js';
import { loadConfig } from '../src/config.js';

const KEY = ['sk', 'test', 'digi', 'unit', 'test', 'fixture'].join('_');
const PAY = (mode, extra = {}) => ({ mode, paystackKey: mode === 'paystack' ? KEY : '', dbSecret: '', holdMinutes: 15, ...extra });
const minutes = (n) => n * 60_000;

/** A Paystack that remembers what it was asked and answers from `state`. */
function fakePaystack() {
  const state = { initialized: [], verify: () => ({ status: 'abandoned' }), down: false, calls: [] };
  async function fetchImpl(url, init = {}) {
    const path = new URL(url).pathname;
    state.calls.push({ url: String(url), method: init.method, auth: init.headers?.Authorization });
    if (state.down) return new Response('boom', { status: 500 });
    if (path === '/transaction/initialize') {
      const body = JSON.parse(init.body);
      state.initialized.push(body);
      return Response.json({ status: true, data: { authorization_url: `https://checkout.paystack.com/${body.reference}`, reference: body.reference } });
    }
    const m = path.match(/^\/transaction\/verify\/(.+)$/);
    if (m) {
      const out = state.verify(decodeURIComponent(m[1]));
      if (out === null) return Response.json({ status: false, message: 'Transaction reference not found' }, { status: 404 });
      return Response.json({ status: true, data: { reference: m[1], currency: 'KES', ...out } });
    }
    return new Response('nope', { status: 404 });
  }
  return { fetchImpl, state };
}

let clock = Date.now();
const startedAt = () => new Date(clock);

async function world({ mode = 'demo', maxAttendees = 30 } = {}) {
  const paystack = fakePaystack();
  const store = createMemoryStore({ now: startedAt, paymentsEnabled: mode !== 'off' });
  const ctx = await startServer({ store, payments: PAY(mode), paymentsFetch: paystack.fetchImpl });
  const host = client(ctx.base);
  await signUp(host, 'Host', 'organizer');
  const paid = (await host.post('/api/organizer/events', eventBody({ title: 'Paid Gig', price: 500, max_attendees: maxAttendees }))).json.event;
  const free = (await host.post('/api/organizer/events', eventBody({ title: 'Free Gig', price: 0, max_attendees: maxAttendees }))).json.event;
  const guest = async (name) => {
    const c = client(ctx.base);
    const { email } = await signUp(c, name);
    return { c, email };
  };
  return { ctx, host, paid, free, guest, paystack, close: () => ctx.server.close() };
}

const refOf = (url) => new URL(url, 'http://x').searchParams.get('reference') ?? url.split('/').pop();

describe('payment settings', () => {
  it('explains what is wrong in plain sentences', () => {
    const base = loadConfig({ store: 'memory' });
    assert.deepEqual(paymentProblems({ ...base, payments: PAY('off') }), []);
    assert.deepEqual(paymentProblems({ ...base, payments: PAY('paystack') }), []);
    assert.match(paymentProblems({ ...base, payments: PAY('paystack', { paystackKey: '' }) })[0], /PAYSTACK_SECRET_KEY/);
    assert.match(paymentProblems({ ...base, payments: PAY('paystack', { paystackKey: 'pk_test_123' }) })[0], /sk_test_ or sk_live_/);
    assert.match(paymentProblems({ ...base, payments: PAY('banana') })[0], /paystack, demo or off/);
    const supa = { ...base, store: 'supabase' };
    assert.match(paymentProblems({ ...supa, payments: PAY('paystack') })[0], /PAYMENTS_DB_SECRET/);
    assert.match(paymentProblems({ ...supa, payments: PAY('paystack', { dbSecret: 'short' }) })[0], /at least 24/);
    assert.deepEqual(paymentProblems({ ...supa, payments: PAY('paystack', { dbSecret: 'x'.repeat(30) }) }), []);
    assert.deepEqual(paymentProblems({ ...supa, payments: PAY('off') }), []);
    assert.match(paymentProblems({ ...base, isProd: true, demo: false, payments: PAY('demo') })[0], /DEMO_MODE/);
  });

  it('picks sensible defaults from what is set', () => {
    const keep = { ...process.env };
    try {
      for (const k of ['PAYMENTS', 'PAYSTACK_SECRET_KEY', 'STORE', 'DEMO_MODE', 'NODE_ENV', 'SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY']) delete process.env[k];
      assert.equal(loadConfig().payments.mode, 'demo', 'no database: the practice checkout');
      process.env.PAYSTACK_SECRET_KEY = KEY;
      assert.equal(loadConfig().payments.mode, 'paystack');
      process.env.PAYMENTS = 'off';
      assert.equal(loadConfig().payments.mode, 'off');
      delete process.env.PAYMENTS;
      delete process.env.PAYSTACK_SECRET_KEY;
      process.env.NODE_ENV = 'production';
      assert.equal(loadConfig().payments.mode, 'off', 'production with nothing set never pretends');
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
      Object.assign(process.env, keep);
    }
  });
});

describe('payments off', () => {
  let w;
  before(async () => { w = await world({ mode: 'off' }); });
  after(() => w.close());

  it('books a priced event straight away, as before, and does not claim it needs payment', async () => {
    const { c } = await w.guest('Amina');
    const event = (await c.get(`/api/events/${w.paid.id}`)).json.event;
    assert.equal(event.requires_payment, false);
    const res = await c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 1 });
    assert.equal(res.status, 201);
    assert.equal(res.json.booking.booking_status, 'confirmed');
    assert.equal(res.json.payment, undefined);
  });

  it('has no payment pages', async () => {
    const { c } = await w.guest('Brian');
    assert.equal((await c.get('/api/payments/demo/ENTabcdef123')).status, 404);
    assert.equal((await c.post('/api/payments/paystack/webhook', {})).status, 404);
  });
});

describe('practice checkout (demo mode)', () => {
  let w;
  before(async () => { w = await world({ mode: 'demo' }); });
  after(() => w.close());

  it('still books free events straight away', async () => {
    const { c } = await w.guest('Free');
    const res = await c.post(`/api/events/${w.free.id}/bookings`, { tickets: 2 });
    assert.equal(res.status, 201);
    assert.equal(res.json.booking.booking_status, 'confirmed');
    assert.equal((await c.get(`/api/events/${w.free.id}`)).json.event.requires_payment, false);
  });

  it('holds the seats, sends the person to pay, and confirms only once the payment succeeds', async () => {
    const { c } = await w.guest('Amina');
    assert.equal((await c.get(`/api/events/${w.paid.id}`)).json.event.requires_payment, true);
    const res = await c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 2 });
    assert.equal(res.status, 201, res.text);
    const { booking, payment } = res.json;
    assert.equal(booking.booking_status, 'pending');
    assert.equal(booking.total_price, 1000);
    assert.equal(Date.parse(booking.hold_expires_at) - clock, minutes(15));
    assert.match(payment.url, /^http:\/\/127\.0\.0\.1:\d+\/pay\/demo\?reference=ENT[0-9a-f]{32}$/);
    // The seats are held: the public page already shows fewer spots.
    assert.equal((await c.get(`/api/events/${w.paid.id}`)).json.event.spots_left, 28);
    // A pending booking has no ticket yet.
    assert.equal((await c.get(`/api/bookings/${booking.id}/qr.svg`)).status, 404);
    assert.equal((await c.get('/api/bookings')).json.bookings[0].booking_status, 'pending');

    const reference = refOf(payment.url);
    const shown = (await c.get(`/api/payments/demo/${reference}`)).json.payment;
    assert.deepEqual(shown, { reference, amount: 1000, currency: 'KES', status: 'initiated', event_title: 'Paid Gig' });
    assert.equal((await c.post('/api/payments/verify', { reference })).json.status, 'pending', 'not paid yet');

    const paid = await c.post(`/api/payments/demo/${reference}`, { outcome: 'success' });
    assert.equal(paid.json.status, 'paid');
    const mine = (await c.get('/api/bookings')).json.bookings[0];
    assert.equal(mine.booking_status, 'confirmed');
    assert.equal(mine.hold_expires_at, null);
    assert.equal((await c.get(`/api/bookings/${booking.id}/qr.svg`)).status, 200);
    // Asking again, from the return page or a webhook, changes nothing.
    assert.equal((await c.post('/api/payments/verify', { reference })).json.status, 'paid');
    assert.equal((await c.post(`/api/payments/demo/${reference}`, { outcome: 'success' })).json.status, 'paid');
    assert.equal((await c.get(`/api/events/${w.paid.id}`)).json.event.spots_left, 28);
    // Booking again is refused: it is already paid.
    assert.equal((await c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 1 })).json.code, 'already_booked');
  });

  it('keeps the booking pending when the payment is declined, and lets the person try again', async () => {
    const { c } = await w.guest('Brian');
    const { booking, payment } = (await c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 1 })).json;
    const declined = await c.post(`/api/payments/demo/${refOf(payment.url)}`, { outcome: 'failed' });
    assert.equal(declined.json.status, 'failed');
    assert.equal((await c.get('/api/bookings')).json.bookings[0].booking_status, 'pending');
    const again = await c.post(`/api/bookings/${booking.id}/pay`);
    assert.equal(again.status, 200);
    assert.notEqual(refOf(again.json.payment.url), refOf(payment.url), 'each attempt has its own reference');
    assert.equal((await c.post(`/api/payments/demo/${refOf(again.json.payment.url)}`, { outcome: 'success' })).json.status, 'paid');
    assert.equal((await c.post(`/api/bookings/${booking.id}/pay`)).json.code, 'already_paid');
  });

  it('keeps one person’s payment private from another', async () => {
    const a = await w.guest('Priya');
    const b = await w.guest('Quincy');
    const { booking, payment } = (await a.c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 1 })).json;
    const reference = refOf(payment.url);
    assert.equal((await b.c.get(`/api/payments/demo/${reference}`)).status, 404);
    assert.equal((await b.c.post(`/api/payments/demo/${reference}`, { outcome: 'success' })).status, 404);
    assert.equal((await b.c.post('/api/payments/verify', { reference })).status, 404);
    assert.equal((await b.c.post(`/api/bookings/${booking.id}/pay`)).status, 404);
    assert.equal((await client(w.ctx.base).post('/api/payments/verify', { reference })).status, 401);
    await a.c.post(`/api/bookings/${booking.id}/cancel`);
  });

  it('rejects nonsense', async () => {
    const { c } = await w.guest('Nonsense');
    assert.equal((await c.post('/api/payments/verify', { reference: '../../etc' })).status, 400);
    assert.equal((await c.post('/api/payments/verify', {})).status, 400);
    const { payment } = (await c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 1 })).json;
    assert.equal((await c.post(`/api/payments/demo/${refOf(payment.url)}`, { outcome: 'banana' })).status, 400);
  });
});

describe('seats while paying', () => {
  let w;
  before(async () => { w = await world({ mode: 'demo', maxAttendees: 2 }); });
  after(() => w.close());

  it('releases held seats after 15 minutes, and a late payment is owed back instead of overselling', async () => {
    const a = await w.guest('Early');
    const b = await w.guest('Other');
    const first = (await a.c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 2 })).json;
    // All seats are held, so the next person is told it is full.
    const full = await b.c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 1 });
    assert.equal(full.status, 409);
    assert.equal(full.json.code, 'sold_out');
    assert.equal((await b.c.get(`/api/events/${w.paid.id}`)).json.event.sold_out, true);

    clock += minutes(16); // the first person never paid in time
    assert.equal((await a.c.get('/api/bookings')).json.bookings.length, 0, 'an expired hold disappears');
    assert.equal((await b.c.get(`/api/events/${w.paid.id}`)).json.event.spots_left, 2);
    assert.equal((await a.c.post(`/api/bookings/${first.booking.id}/pay`)).json.code, 'hold_expired');

    const second = (await b.c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 2 })).json;
    assert.equal((await b.c.post(`/api/payments/demo/${refOf(second.payment.url)}`, { outcome: 'success' })).json.status, 'paid');

    // The first person's payment turns up late, with the seats gone: the money is owed back, no seat is created.
    const late = await a.c.post(`/api/payments/demo/${refOf(first.payment.url)}`, { outcome: 'success' });
    assert.equal(late.json.status, 'refund_due');
    assert.equal((await b.c.get(`/api/events/${w.paid.id}`)).json.event.spots_left, 0);

    const refunds = (await w.host.get(`/api/organizer/events/${w.paid.id}/refunds`)).json.refunds;
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].email, a.email);
    assert.equal(refunds[0].amount, 1000);
    assert.equal(refunds[0].reference, refOf(first.payment.url));
  });

  it('shows refunds to the host only, and lets them tick one off', async () => {
    const [refund] = (await w.host.get(`/api/organizer/events/${w.paid.id}/refunds`)).json.refunds;
    const stranger = client(w.ctx.base);
    await signUp(stranger, 'Stranger');
    assert.equal((await stranger.get(`/api/organizer/events/${w.paid.id}/refunds`)).status, 403);
    const refundDetails = {
      method: 'paystack',
      external_reference: 'TEST-REFUND-001'
    };
    assert.equal((await stranger.post(`/api/organizer/events/${w.paid.id}/refunds/${refund.reference}/refunded`, refundDetails)).status, 403);
    assert.equal((await w.host.post(`/api/organizer/events/${w.paid.id}/refunds/${refund.reference}/refunded`, refundDetails)).status, 204);
    assert.deepEqual((await w.host.get(`/api/organizer/events/${w.paid.id}/refunds`)).json.refunds, []);
    assert.equal((await w.host.post(`/api/organizer/events/${w.paid.id}/refunds/${refund.reference}/refunded`, refundDetails)).status, 404, 'already done');
  });

  it('records a refund when a paid booking is cancelled, and will not delete an event that has payments', async () => {
    const e2 = (await w.host.post('/api/organizer/events', eventBody({ price: 300, max_attendees: 5 }))).json.event;
    const c = (await w.guest('Canceller')).c;
    const { booking, payment } = (await c.post(`/api/events/${e2.id}/bookings`, { tickets: 1 })).json;
    await c.post(`/api/payments/demo/${refOf(payment.url)}`, { outcome: 'success' });
    assert.equal((await c.post(`/api/bookings/${booking.id}/cancel`)).json.booking.booking_status, 'cancelled');
    const refunds = (await w.host.get(`/api/organizer/events/${e2.id}/refunds`)).json.refunds;
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].amount, 300);
    const del = await w.host.del(`/api/organizer/events/${e2.id}`);
    assert.equal(del.status, 409);
    assert.equal(del.json.code, 'has_payments');
    await w.host.post(`/api/organizer/events/${e2.id}/refunds/${refunds[0].reference}/refunded`, {
      method: 'paystack',
      external_reference: 'CANCEL-REFUND-001'
    });
    assert.equal((await w.host.del(`/api/organizer/events/${e2.id}`)).status, 204, 'once every refund is settled, the event can go');
  });

  it('refuses a payment whose amount does not match', async () => {
    const e3 = (await w.host.post('/api/organizer/events', eventBody({ price: 800, max_attendees: 5 }))).json.event;
    const c = (await w.guest('Short')).c;
    const { payment } = (await c.post(`/api/events/${e3.id}/bookings`, { tickets: 1 })).json;
    await assert.rejects(w.ctx.store.payments.confirm({ reference: refOf(payment.url), amount: 100, currency: 'KES' }), (e) => e.code === 'amount_mismatch');
    assert.equal((await c.get('/api/bookings')).json.bookings.find((b) => b.event.id === e3.id).booking_status, 'pending');
  });

  it('keeps direct booking of a paid event closed while payments are on', async () => {
    const c = client(w.ctx.base);
    const { user } = await signUp(c, 'Sneaky');
    await assert.rejects(w.ctx.store.bookings.book({ user, token: 'x' }, w.paid.id, 1), (e) => e.code === 'payment_required');
  });
});

describe('Paystack (pretend server)', () => {
  let w;
  before(async () => { w = await world({ mode: 'paystack' }); });
  after(() => w.close());

  const sign = (raw) => createHmac('sha512', KEY).update(raw).digest('hex');
  const hook = (c, body, signature) => {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    return c.postRaw('/api/payments/paystack/webhook', raw, { 'content-type': 'application/json', ...(signature === null ? {} : { 'x-paystack-signature': signature ?? sign(raw) }) });
  };

  it('starts a checkout for M-Pesa and cards, in the smallest currency unit, with our own reference', async () => {
    const { c, email } = await w.guest('Amina');
    const res = await c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 2 });
    assert.equal(res.status, 201, res.text);
    const sent = w.paystack.state.initialized.at(-1);
    assert.equal(sent.email, email);
    assert.equal(sent.amount, '100000', 'KSh 1,000 is 100000 cents');
    assert.equal(sent.currency, 'KES');
    assert.match(sent.reference, /^ENT[0-9a-f]{32}$/);
    assert.deepEqual(sent.channels, ['mobile_money', 'card']);
    assert.equal(sent.callback_url, `${w.ctx.base}/payment/return`);
    assert.equal(res.json.payment.url, `https://checkout.paystack.com/${sent.reference}`);
    assert.equal(w.paystack.state.calls.at(-1).auth, `Bearer ${KEY}`);
    assert.ok(!res.text.includes(KEY), 'the secret key never reaches the browser');
    assert.equal(res.json.booking.booking_status, 'pending');
  });

  it('confirms when Paystack says the charge went through, and not on anything the browser claims', async () => {
    const { c } = await w.guest('Brian');
    const { booking, payment } = (await c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 1 })).json;
    const reference = refOf(payment.url);
    w.paystack.state.verify = () => ({ status: 'abandoned' });
    assert.equal((await c.post('/api/payments/verify', { reference })).json.status, 'failed');
    w.paystack.state.verify = () => null; // M-Pesa prompt not answered yet: Paystack knows nothing
    assert.equal((await c.post('/api/payments/verify', { reference })).json.status, 'pending');
    w.paystack.state.verify = () => ({ status: 'ongoing' });
    assert.equal((await c.post('/api/payments/verify', { reference })).json.status, 'pending');
    assert.equal((await c.get('/api/bookings')).json.bookings.find((b) => b.id === booking.id).booking_status, 'pending');
    w.paystack.state.verify = () => ({ status: 'success', amount: 40000 }); // paid the right reference, wrong amount
    assert.equal((await c.post('/api/payments/verify', { reference })).json.code, 'amount_mismatch');
    assert.equal((await c.get('/api/bookings')).json.bookings.find((b) => b.id === booking.id).booking_status, 'pending');
    w.paystack.state.verify = () => ({ status: 'success', amount: 50000 });
    assert.equal((await c.post('/api/payments/verify', { reference })).json.status, 'paid');
    assert.equal((await c.get('/api/bookings')).json.bookings.find((b) => b.id === booking.id).booking_status, 'confirmed');
  });

  it('accepts a signed webhook with no cookies, ignores a forged one, and handles repeats', async () => {
    const { c } = await w.guest('Chloe');
    const { booking, payment } = (await c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 1 })).json;
    const reference = refOf(payment.url);
    w.paystack.state.verify = () => ({ status: 'success', amount: 50000 });
    const anon = client(w.ctx.base);
    const event = { event: 'charge.success', data: { reference, amount: 50000 } };

    assert.equal((await hook(anon, event, 'f'.repeat(128))).status, 401, 'wrong signature');
    assert.equal((await hook(anon, event, null)).status, 401, 'no signature');
    assert.equal((await hook(anon, event, sign(JSON.stringify({ ...event, extra: 1 })))).status, 401, 'signature of a different body');
    assert.equal((await c.get('/api/bookings')).json.bookings.find((b) => b.id === booking.id).booking_status, 'pending', 'forged calls change nothing');

    assert.equal((await hook(anon, event)).status, 200);
    assert.equal((await c.get('/api/bookings')).json.bookings.find((b) => b.id === booking.id).booking_status, 'confirmed');
    assert.equal((await hook(anon, event)).status, 200, 'the second delivery is harmless');
    assert.equal((await hook(anon, { event: 'charge.success', data: { reference: 'ENTunknown00000000' } })).status, 200, 'someone else’s payment on the same account');
    assert.equal((await hook(anon, { event: 'transfer.success', data: {} })).status, 200);
    assert.equal((await hook(anon, '{not json')).status, 400);
    assert.equal(w.paystack.state.calls.filter((x) => x.url.includes('verify')).every((x) => x.method === 'GET'), true);
  });

  it('asks Paystack again instead of trusting the webhook body: a signed claim of success is not enough', async () => {
    const { c } = await w.guest('Dev');
    const { booking, payment } = (await c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 1 })).json;
    w.paystack.state.verify = () => ({ status: 'failed' });
    assert.equal((await hook(client(w.ctx.base), { event: 'charge.success', data: { reference: refOf(payment.url), amount: 50000 } })).status, 200);
    assert.equal((await c.get('/api/bookings')).json.bookings.find((b) => b.id === booking.id).booking_status, 'pending');
  });

  it('keeps the seats and offers “Pay now” when Paystack is down, and recovers', async () => {
    const { c } = await w.guest('Efe');
    w.paystack.state.down = true;
    const res = await c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 1 });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.json.payment, null);
    assert.match(res.json.message, /payment service/i);
    assert.equal(res.json.booking.booking_status, 'pending');
    const retry = await c.post(`/api/bookings/${res.json.booking.id}/pay`);
    assert.equal(retry.status, 502);
    assert.equal(retry.json.code, 'payment_unavailable');
    assert.ok(!retry.text.includes(KEY));
    w.paystack.state.down = false;
    assert.match((await c.post(`/api/bookings/${res.json.booking.id}/pay`)).json.payment.url, /^https:\/\/checkout\.paystack\.com\/ENT/);
  });

  it('has no practice checkout', async () => {
    const { c } = await w.guest('Nope');
    assert.equal((await c.get('/api/payments/demo/ENTabcdef123')).status, 404);
  });
});
