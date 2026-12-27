// v10: cancelling an event (with refunds), change tracking, the notification centre, browser push, and the WhatsApp adapter.
// Uses the in-memory store and pretend push / WhatsApp services; the same rules are checked in the database by test/sql.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { client, eventBody, inDays, signUp, startServer } from './helpers.js';
import { createMemoryStore } from '../src/store/memory.js';
import { loadConfig } from '../src/config.js';
import { createNotifier, notifyProblems } from '../src/notify/index.js';
import { createWhatsApp, templateText, whatsappProblems } from '../src/notify/whatsapp.js';
import { createPushSender, pushProblems } from '../src/notify/push.js';

const KEYS = { publicKey: 'B'.repeat(87), privateKey: 'k'.repeat(43), subject: 'mailto:owner@example.com' };
const WA = { mode: 'on', token: 'wa-token-123', phoneNumberId: '123456789012345', template: 'digi_update', templateLang: 'en', apiVersion: 'v21.0' };
const OFF = { mode: 'off', token: '', phoneNumberId: '', template: '', templateLang: 'en', apiVersion: 'v21.0' };
const sub = (n) => ({ endpoint: `https://push.example.com/send/${n}`, keys: { p256dh: `BP${'x'.repeat(40)}${n}`, auth: `auth-key-${n}` } });

/** A push service and a WhatsApp that remember what they were asked and can be told to fail. */
function pretend() {
  const state = { pushes: [], whatsapps: [], pushFail: null, waFail: null };
  const importer = async () => ({
    sendNotification: async (subscription, payload, options) => {
      if (state.pushFail) throw Object.assign(new Error(`push said ${state.pushFail}`), { statusCode: state.pushFail });
      state.pushes.push({ subscription, payload: JSON.parse(payload), options });
    },
  });
  const waFetch = async (url, init) => {
    state.whatsapps.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    if (state.waFail) return new Response(JSON.stringify({ error: { message: 'Template not approved' } }), { status: state.waFail });
    return Response.json({ messages: [{ id: 'wamid.1' }] });
  };
  return { state, importer, waFetch };
}

const make = ({ push = KEYS, whatsapp = OFF } = {}) => {
  const p = pretend();
  const notifier = (config, store) => {
    const cfg = { ...config, notify: { vapid: push, whatsapp } };
    return createNotifier({ config: cfg, store, push: createPushSender(cfg, { importer: p.importer }), whatsapp: createWhatsApp({ config: cfg, fetchImpl: p.waFetch }), log: { warn() {} } });
  };
  return { p, notifier };
};

/** A world with a host, a free event and a paid event (practice checkout), and a way to make signed-in guests. */
async function world({ push = KEYS, whatsapp = OFF } = {}) {
  const { p, notifier } = make({ push, whatsapp });
  const store = createMemoryStore({ paymentsEnabled: true });
  const ctx = await startServer({ store, notifier, payments: { mode: 'demo', paystackKey: '', dbSecret: '', holdMinutes: 15 } });
  const host = client(ctx.base);
  const hostUser = await signUp(host, 'Host', 'organizer');
  await host.put('/api/organizer/profile', { display_name: 'Amani Events' });
  const free = (await host.post('/api/organizer/events', eventBody({ title: 'Free market', price: 0, max_attendees: null }))).json.event;
  const paid = (await host.post('/api/organizer/events', eventBody({ title: 'Paid night', price: 1000, max_attendees: 20 }))).json.event;
  const guest = async (name) => {
    const c = client(ctx.base);
    const u = await signUp(c, name);
    return { c, ...u };
  };
  const pay = async (g, event) => {
    const booked = await g.c.post(`/api/events/${event.id}/bookings`, { tickets: 2 });
    assert.equal(booked.status, 201, booked.text);
    const reference = new URL(booked.json.payment.url, 'http://x').searchParams.get('reference');
    const done = await g.c.post(`/api/payments/demo/${reference}`, { outcome: 'success' });
    assert.equal(done.status, 200, done.text);
    return reference;
  };
  return { ctx, p, host, hostUser, free, paid, guest, pay, store, close: () => ctx.server.close() };
}

describe('notification settings', () => {
  it('push and WhatsApp are off with nothing set, and say nothing is wrong', () => {
    const config = loadConfig({ store: 'memory', notify: { vapid: { publicKey: '', privateKey: '', subject: '' }, whatsapp: OFF } });
    assert.deepEqual(notifyProblems(config), []);
    const n = createNotifier({ config, store: createMemoryStore({}) });
    assert.deepEqual(n.publicConfig(), { push: { enabled: false, public_key: null }, whatsapp: { enabled: false } });
  });

  it('explains what is wrong with push keys in plain sentences', () => {
    const c = (vapid) => ({ notify: { vapid, whatsapp: OFF } });
    assert.match(pushProblems(c({ publicKey: KEYS.publicKey, privateKey: '', subject: KEYS.subject }))[0], /both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY/);
    assert.match(pushProblems(c({ ...KEYS, publicKey: 'short' })).join(' '), /VAPID_PUBLIC_KEY is not a valid key/);
    assert.match(pushProblems(c({ ...KEYS, subject: '' })).join(' '), /VAPID_SUBJECT/);
    assert.deepEqual(pushProblems(c(KEYS)), []);
  });

  it('WhatsApp=on without every credential is an error, never a pretend success', () => {
    const c = (whatsapp) => ({ notify: { vapid: { publicKey: '', privateKey: '', subject: '' }, whatsapp } });
    assert.match(whatsappProblems(c({ ...WA, token: '' })).join(' '), /WHATSAPP_TOKEN/);
    assert.match(whatsappProblems(c({ ...WA, phoneNumberId: '' })).join(' '), /WHATSAPP_PHONE_NUMBER_ID/);
    assert.match(whatsappProblems(c({ ...WA, template: '' })).join(' '), /WHATSAPP_TEMPLATE/);
    assert.match(whatsappProblems(c({ ...WA, mode: 'maybe' })).join(' '), /on or off/);
    assert.deepEqual(whatsappProblems(c(WA)), []);
    assert.throws(() => createWhatsApp({ config: c({ ...WA, token: '' }) }), /WHATSAPP_TOKEN/);
  });

  it('turns the settings into config from the environment, with WhatsApp off by default', () => {
    const keep = { ...process.env };
    try {
      for (const k of Object.keys(process.env)) if (/^(VAPID_|WHATSAPP)/.test(k)) delete process.env[k];
      const off = loadConfig({ store: 'memory' }).notify;
      assert.equal(off.whatsapp.mode, 'off');
      assert.equal(off.vapid.publicKey, '');
      process.env.WHATSAPP = 'ON';
      process.env.VAPID_PUBLIC_KEY = KEYS.publicKey;
      process.env.SUPPORT_EMAIL = 'help@example.com';
      const on = loadConfig({ store: 'memory' }).notify;
      assert.equal(on.whatsapp.mode, 'on');
      assert.equal(on.vapid.subject, 'mailto:help@example.com');
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
      Object.assign(process.env, keep);
    }
  });
});

describe('WhatsApp adapter', () => {
  const cfg = (whatsapp) => ({ notify: { vapid: { publicKey: '', privateKey: '', subject: '' }, whatsapp } });

  it('refuses to send while it is off', async () => {
    const p = pretend();
    const wa = createWhatsApp({ config: cfg(OFF), fetchImpl: p.waFetch });
    assert.equal(wa.enabled, false);
    await assert.rejects(wa.send({ to: '+254712345678', title: 'x', body: 'y' }), /not switched on/);
    assert.equal(p.state.whatsapps.length, 0);
  });

  it('sends the approved template with the update in its one slot', async () => {
    const p = pretend();
    const wa = createWhatsApp({ config: cfg(WA), fetchImpl: p.waFetch });
    await wa.send({ to: '+254712345678', title: 'Paid night was cancelled', body: 'Reason: rain.\n\n  Refund   coming.' });
    const call = p.state.whatsapps[0];
    assert.equal(call.url, 'https://graph.facebook.com/v21.0/123456789012345/messages');
    assert.equal(call.headers.Authorization, 'Bearer wa-token-123');
    assert.equal(call.body.to, '254712345678');
    assert.equal(call.body.type, 'template');
    assert.equal(call.body.template.name, 'digi_update');
    assert.equal(call.body.template.components[0].parameters[0].text, 'Paid night was cancelled. Reason: rain. Refund coming.');
  });

  it('keeps template text to one line and a safe length', () => {
    assert.equal(templateText('A', 'one\ntwo\tthree    four'), 'A. one two three four');
    assert.equal(templateText('x'.repeat(900), '').length, 600);
  });

  it('rejects a bad number and reports WhatsApp’s own reason without leaking the token', async () => {
    const p = pretend();
    p.state.waFail = 400;
    const wa = createWhatsApp({ config: cfg(WA), fetchImpl: p.waFetch });
    await assert.rejects(wa.send({ to: '0712345678', title: 't', body: 'b' }), /not a valid WhatsApp number/);
    await assert.rejects(wa.send({ to: '+254712345678', title: 't', body: 'b' }), (e) => /HTTP 400: Template not approved/.test(e.message) && !/wa-token/.test(e.message));
  });
});

describe('cancelling an event, over HTTP', () => {
  let w;
  before(async () => { w = await world(); });
  after(() => w.close());

  it('only the host of an event can cancel it, and a reason is required', async () => {
    const stranger = await w.guest('Stranger');
    assert.equal((await stranger.c.post(`/api/organizer/events/${w.free.id}/cancel`, { reason: 'Because' })).status, 403);
    assert.equal((await client(w.ctx.base).post(`/api/organizer/events/${w.free.id}/cancel`, { reason: 'Because' })).status, 401);
    const noReason = await w.host.post(`/api/organizer/events/${w.free.id}/cancel`, { reason: '  ' });
    assert.equal(noReason.status, 400);
    assert.ok(noReason.json.fields.reason);
    assert.equal((await w.host.post(`/api/organizer/events/${w.free.id}/cancel`, { reason: 'x'.repeat(501) })).status, 400);
    assert.equal((await client(w.ctx.base).get(`/api/events/${w.free.id}`)).json.event.cancelled, false);
  });

  it('cancels every ticket, lists the refunds, tells every guest and keeps the event page', async () => {
    const amina = await w.guest('Amina');
    const brian = await w.guest('Brian');
    const walkIn = await w.guest('Walkin');
    await amina.c.post(`/api/events/${w.free.id}/bookings`, { tickets: 1 });
    await brian.c.post(`/api/events/${w.free.id}/bookings`, { tickets: 2 });
    const reference = await w.pay(amina, w.paid);
    await brian.c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 1 }); // an unpaid hold
    await w.pay(walkIn, w.paid); // walk-in paid too, but is already through the door
    const code = (await walkIn.c.get('/api/bookings')).json.bookings.find((b) => b.event_id === w.paid.id).code;
    const checkedIn = await w.host.post(`/api/door/events/${w.paid.id}/check-in`, { code });
    assert.equal(checkedIn.status, 200, checkedIn.text);

    const result = await w.host.post(`/api/organizer/events/${w.paid.id}/cancel`, { reason: 'The venue flooded.' });
    assert.equal(result.status, 200, result.text);
    assert.deepEqual(result.json, { cancelled_bookings: 2, refunds_due: 1 }, 'amina and brian; walk-in was already at the door');
    assert.equal((await walkIn.c.get('/api/bookings')).json.bookings.find((b) => b.event_id === w.paid.id).booking_status, 'confirmed');

    const page = (await client(w.ctx.base).get(`/api/events/${w.paid.id}`)).json.event;
    assert.equal(page.cancelled, true);
    assert.equal(page.cancel_reason, 'The venue flooded.');
    assert.equal(page.changes[0].kind, 'cancelled');
    assert.equal(page.changes[0].reason, 'The venue flooded.');

    const refunds = (await w.host.get(`/api/organizer/events/${w.paid.id}/refunds`)).json.refunds;
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].reference, reference);

    const mine = (await amina.c.get('/api/bookings')).json.bookings.find((b) => b.event_id === w.paid.id);
    assert.equal(mine.booking_status, 'cancelled');
    assert.equal(mine.refund, 'due');
    assert.equal(mine.event.cancelled, true);

    const inbox = (await amina.c.get('/api/notifications')).json;
    assert.equal(inbox.unread, 1);
    assert.equal(inbox.notifications[0].kind, 'event_cancelled');
    assert.match(inbox.notifications[0].body, /Reason: The venue flooded\./);
    assert.match(inbox.notifications[0].body, /KSh 2,000/);
    const brianNote = (await brian.c.get('/api/notifications')).json.notifications.find((n) => n.kind === 'event_cancelled');
    assert.doesNotMatch(brianNote.body, /refunded/);

    assert.equal((await w.host.post(`/api/organizer/events/${w.paid.id}/cancel`, { reason: 'Again' })).status, 409);
    w.amina = amina;
    w.reference = reference;
  });

  it('a cancelled event is gone from public lists but still opens, and cannot be booked or edited', async () => {
    const anyone = client(w.ctx.base);
    assert.ok(!(await anyone.get('/api/events')).json.events.some((e) => e.id === w.paid.id));
    assert.ok((await anyone.get('/api/events')).json.events.some((e) => e.id === w.free.id));
    const home = (await anyone.get('/api/home')).json;
    assert.ok(!JSON.stringify(home).includes(w.paid.id));
    const html = (await anyone.get(`/events/${w.paid.id}`)).text;
    assert.match(html, /Cancelled: Paid night/);
    assert.match(html, /EventCancelled/);
    assert.ok(!(await anyone.get('/sitemap.xml')).text.includes(w.paid.id));

    const late = await w.guest('Late');
    const tried = await late.c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 1 });
    assert.equal(tried.status, 409);
    assert.equal(tried.json.code, 'event_cancelled');
    const edit = await w.host.put(`/api/organizer/events/${w.paid.id}`, eventBody({ title: 'Back from the dead', price: 1000, max_attendees: 20 }));
    assert.equal(edit.status, 409);
    assert.equal(edit.json.code, 'event_cancelled');
    assert.equal((await w.host.get('/api/organizer/summary')).json.totals.upcoming, 1, 'a cancelled event is not counted as upcoming');
  });

  it('the guest is told when the host sends the refund, and sees it in My bookings', async () => {
    const refundDetails = {
      method: 'paystack',
      external_reference: 'V10-REFUND-001'
    };
    assert.equal((await w.amina.c.post(`/api/organizer/events/${w.paid.id}/refunds/${w.reference}/refunded`, refundDetails)).status, 403);
    assert.equal((await w.host.post(`/api/organizer/events/${w.paid.id}/refunds/${w.reference}/refunded`, refundDetails)).status, 204);
    const mine = (await w.amina.c.get('/api/bookings')).json.bookings.find((b) => b.event_id === w.paid.id);
    assert.equal(mine.refund, 'refunded');
    const note = (await w.amina.c.get('/api/notifications')).json.notifications.find((n) => n.kind === 'refund_sent');
    assert.match(note.body, /refund of KSh 2,000/);
  });

  it('a payment that lands after the cancellation is owed back instead of making a seat', async () => {
    const store = createMemoryStore({ paymentsEnabled: true });
    const ctx = await startServer({ store, payments: { mode: 'demo', paystackKey: '', dbSecret: '', holdMinutes: 15 } });
    try {
      const host = client(ctx.base);
      await signUp(host, 'Host2', 'organizer');
      const ev = (await host.post('/api/organizer/events', eventBody({ price: 800, max_attendees: 5 }))).json.event;
      const g = client(ctx.base);
      await signUp(g, 'Slow');
      const booked = await g.post(`/api/events/${ev.id}/bookings`, { tickets: 1 });
      const reference = new URL(booked.json.payment.url, 'http://x').searchParams.get('reference');
      await host.post(`/api/organizer/events/${ev.id}/cancel`, { reason: 'Not happening.' });
      const done = await g.post(`/api/payments/demo/${reference}`, { outcome: 'success' });
      assert.equal(done.status, 200, done.text);
      assert.equal((await host.get(`/api/organizer/events/${ev.id}/refunds`)).json.refunds.length, 1);
      assert.equal((await g.get('/api/bookings')).json.bookings[0].booking_status, 'cancelled');
    } finally {
      ctx.server.close();
    }
  });
});

describe('moving an event and following hosts', () => {
  let w;
  before(async () => { w = await world(); });
  after(() => w.close());

  it('a moved date or place is logged publicly and tells the people holding tickets, not a title change', async () => {
    const amina = await w.guest('Amina');
    const bystander = await w.guest('Bystander');
    await amina.c.post(`/api/events/${w.free.id}/bookings`, { tickets: 1 });
    const body = (over) => eventBody({ title: w.free.title, price: 0, max_attendees: null, location: w.free.location, start_date: w.free.start_date, end_date: w.free.end_date, ...over });

    await w.host.put(`/api/organizer/events/${w.free.id}`, body({ title: 'Free market (new name)' }));
    assert.equal((await client(w.ctx.base).get(`/api/events/${w.free.id}`)).json.event.changes.length, 0);
    assert.equal((await amina.c.get('/api/notifications/unread')).json.unread, 0);

    await w.host.put(`/api/organizer/events/${w.free.id}`, body({ title: 'Free market (new name)', location: 'Karura Forest', start_date: inDays(9), end_date: inDays(9, 3) }));
    const log = (await client(w.ctx.base).get(`/api/events/${w.free.id}`)).json.event.changes;
    assert.equal(log.length, 1);
    assert.deepEqual(Object.keys(log[0].changes).sort(), ['end_date', 'location', 'start_date']);
    const note = (await amina.c.get('/api/notifications')).json.notifications[0];
    assert.equal(note.kind, 'event_changed');
    assert.match(note.body, /Place: Karura Forest/);
    assert.equal(note.url, `/events/${w.free.id}`);
    assert.equal((await bystander.c.get('/api/notifications/unread')).json.unread, 0);
    assert.equal((await w.host.get('/api/notifications/unread')).json.unread, 0, 'the host is not told about their own change');
  });

  it('followers hear about a new event, unless they turned news off', async () => {
    const fan = await w.guest('Fan');
    const quiet = await w.guest('Quiet');
    for (const g of [fan, quiet]) assert.equal((await g.c.put(`/api/follows/${w.hostUser.user.id}`)).status, 200);
    await quiet.c.put('/api/notifications/preferences', { news_in_app: false });
    await w.host.post('/api/organizer/events', eventBody({ title: 'Sunset yoga', price: 0, max_attendees: null }));
    const note = (await fan.c.get('/api/notifications')).json.notifications[0];
    assert.equal(note.kind, 'host_new_event');
    assert.equal(note.title, 'Amani Events posted a new event');
    assert.equal(note.body, 'Sunset yoga');
    assert.equal((await quiet.c.get('/api/notifications/unread')).json.unread, 0);
  });
});

describe('the notification centre, over HTTP', () => {
  let w;
  before(async () => { w = await world(); });
  after(() => w.close());

  it('is for signed-in people only, except the public channel settings', async () => {
    const anon = client(w.ctx.base);
    assert.equal((await anon.get('/api/notifications/config')).status, 200);
    for (const [method, url] of [['get', '/api/notifications'], ['get', '/api/notifications/unread'], ['get', '/api/notifications/preferences']]) assert.equal((await anon[method](url)).status, 401);
    assert.equal((await anon.post('/api/notifications/read', { all: true })).status, 401);
    assert.equal((await anon.post('/api/notifications/push', sub(1))).status, 401);
    const config = (await anon.get('/api/notifications/config')).json;
    assert.deepEqual(config, { push: { enabled: true, public_key: KEYS.publicKey }, whatsapp: { enabled: false } });
    assert.ok(!JSON.stringify(config).includes(KEYS.privateKey));
  });

  it('marks notifications read, one at a time or all at once, only for the owner', async () => {
    const amina = await w.guest('Amina');
    const bob = await w.guest('Bob');
    await amina.c.post(`/api/events/${w.free.id}/bookings`, { tickets: 1 });
    await bob.c.post(`/api/events/${w.free.id}/bookings`, { tickets: 1 });
    const body = eventBody({ title: w.free.title, price: 0, max_attendees: null, location: 'New place', start_date: w.free.start_date, end_date: w.free.end_date });
    await w.host.put(`/api/organizer/events/${w.free.id}`, body);
    await w.host.put(`/api/organizer/events/${w.free.id}`, { ...body, location: 'Another place' });
    const list = (await amina.c.get('/api/notifications')).json;
    assert.equal(list.unread, 2);
    assert.equal((await bob.c.post('/api/notifications/read', { ids: [list.notifications[0].id] })).json.marked, 0, 'not bob’s');
    assert.equal((await amina.c.post('/api/notifications/read', { ids: [list.notifications[0].id] })).json.marked, 1);
    assert.equal((await amina.c.get('/api/notifications/unread')).json.unread, 1);
    assert.equal((await amina.c.post('/api/notifications/read', { all: true })).json.marked, 1);
    assert.equal((await amina.c.post('/api/notifications/read', {})).status, 400);
    assert.equal((await bob.c.get('/api/notifications/unread')).json.unread, 2);
  });

  it('keeps each person’s choices, with the defaults first', async () => {
    const g = await w.guest('Chooser');
    const first = (await g.c.get('/api/notifications/preferences')).json.preferences;
    assert.deepEqual(first, { tickets_push: true, news_in_app: true, news_push: false, tickets_whatsapp: false, whatsapp_number: null, whatsapp_consent_at: null, push_devices: 0 });
    const saved = (await g.c.put('/api/notifications/preferences', { news_push: true, tickets_push: false })).json.preferences;
    assert.equal(saved.news_push, true);
    assert.equal(saved.tickets_push, false);
    assert.equal((await g.c.put('/api/notifications/preferences', { role: 'admin' })).status, 400, 'unknown fields are refused');
  });

  it('WhatsApp cannot be turned on while the site has it switched off', async () => {
    const g = await w.guest('Wanda');
    const res = await g.c.put('/api/notifications/preferences', { tickets_whatsapp: true, whatsapp_number: '+254712345678', whatsapp_consent: true });
    assert.equal(res.status, 409);
    assert.equal(res.json.code, 'whatsapp_unavailable');
    assert.equal((await g.c.get('/api/notifications/preferences')).json.preferences.tickets_whatsapp, false);
    assert.equal((await g.c.get('/api/notifications/preferences')).json.channels.whatsapp.enabled, false);
  });

  it('browsers are added and removed by their owner only, at most five, https only', async () => {
    const g = await w.guest('Pusher');
    const other = await w.guest('Other');
    assert.equal((await g.c.post('/api/notifications/push', { endpoint: 'http://push.example.com/x', keys: sub(0).keys })).status, 400);
    assert.equal((await g.c.post('/api/notifications/push', { endpoint: sub(1).endpoint, keys: { p256dh: 'short', auth: 'x' } })).status, 400);
    for (let i = 1; i <= 7; i += 1) assert.equal((await g.c.post('/api/notifications/push', sub(i))).status, 204);
    assert.equal((await g.c.get('/api/notifications/preferences')).json.preferences.push_devices, 5);
    assert.equal((await other.c.del('/api/notifications/push', undefined)).status, 400);
    const call = await fetch(`${w.ctx.base}/api/notifications/push`, { method: 'DELETE', headers: { 'content-type': 'application/json', cookie: [...other.c.jar].map(([k, v]) => `${k}=${v}`).join('; ') }, body: JSON.stringify({ endpoint: sub(7).endpoint }) });
    assert.equal(call.status, 204);
    assert.equal((await g.c.get('/api/notifications/preferences')).json.preferences.push_devices, 5, 'someone else cannot remove my browser');
    const mine = await fetch(`${w.ctx.base}/api/notifications/push`, { method: 'DELETE', headers: { 'content-type': 'application/json', cookie: [...g.c.jar].map(([k, v]) => `${k}=${v}`).join('; ') }, body: JSON.stringify({ endpoint: sub(7).endpoint }) });
    assert.equal(mine.status, 204);
    assert.equal((await g.c.get('/api/notifications/preferences')).json.preferences.push_devices, 4);
  });
});

describe('sending push and WhatsApp messages', () => {
  it('push goes to each allowed browser of each guest, and only after the host’s own action', async () => {
    const w = await world();
    try {
      const amina = await w.guest('Amina');
      const brian = await w.guest('Brian');
      await amina.c.post('/api/notifications/push', sub(1));
      await amina.c.post('/api/notifications/push', sub(2));
      await brian.c.post('/api/notifications/push', sub(3));
      await brian.c.put('/api/notifications/preferences', { tickets_push: false });
      for (const g of [amina, brian]) await g.c.post(`/api/events/${w.free.id}/bookings`, { tickets: 1 });
      assert.equal(w.p.state.pushes.length, 0, 'booking sends nothing');

      assert.equal((await w.host.post(`/api/organizer/events/${w.free.id}/cancel`, { reason: 'Rain.' })).status, 200);
      await w.ctx.notifier.idle();
      assert.equal(w.p.state.pushes.length, 2, 'two browsers for Amina; Brian turned ticket push off');
      assert.deepEqual(w.p.state.pushes.map((x) => x.subscription.endpoint).sort(), [sub(1).endpoint, sub(2).endpoint]);
      const sent = w.p.state.pushes[0];
      assert.equal(sent.payload.title, 'Free market was cancelled');
      assert.match(sent.payload.body, /Reason: Rain\./);
      assert.equal(sent.payload.url, `/events/${w.free.id}`);
      assert.equal(sent.options.vapidDetails.subject, KEYS.subject);
      assert.equal((await brian.c.get('/api/notifications')).json.unread, 1, 'Brian still has it in the app');

      // nothing is sent twice
      await w.ctx.notifier.dispatch({ user: w.hostUser.user, token: null }).catch(() => {});
      await w.ctx.notifier.idle();
      assert.equal(w.p.state.pushes.length, 2);
    } finally {
      w.close();
    }
  });

  it('a browser the push service no longer knows is forgotten, and other failures do not stop the rest', async () => {
    const w = await world();
    try {
      const amina = await w.guest('Amina');
      await amina.c.post('/api/notifications/push', sub(1));
      await amina.c.post(`/api/events/${w.free.id}/bookings`, { tickets: 1 });
      w.p.state.pushFail = 410;
      await w.host.post(`/api/organizer/events/${w.free.id}/cancel`, { reason: 'Rain.' });
      await w.ctx.notifier.idle();
      assert.equal((await amina.c.get('/api/notifications/preferences')).json.preferences.push_devices, 0);
      assert.equal((await amina.c.get('/api/notifications')).json.unread, 1, 'the in-app message is unaffected');

      await amina.c.post('/api/notifications/push', sub(2));
      await amina.c.post(`/api/events/${w.paid.id}/bookings`, { tickets: 1 }); // an unpaid hold also hears about it
      w.p.state.pushFail = 500;
      await w.host.post(`/api/organizer/events/${w.paid.id}/cancel`, { reason: 'Rain.' });
      await w.ctx.notifier.idle();
      assert.equal((await amina.c.get('/api/notifications/preferences')).json.preferences.push_devices, 1, 'a temporary failure keeps the browser');
    } finally {
      w.close();
    }
  });

  it('with push off, notifications still arrive in the app and nothing is sent or promised', async () => {
    const w = await world({ push: { publicKey: '', privateKey: '', subject: '' } });
    try {
      const amina = await w.guest('Amina');
      const refused = await amina.c.post('/api/notifications/push', sub(1));
      assert.equal(refused.status, 409);
      assert.equal(refused.json.code, 'push_unavailable');
      await amina.c.post(`/api/events/${w.free.id}/bookings`, { tickets: 1 });
      await w.host.post(`/api/organizer/events/${w.free.id}/cancel`, { reason: 'Rain.' });
      await w.ctx.notifier.idle();
      assert.equal(w.p.state.pushes.length, 0);
      assert.equal((await amina.c.get('/api/notifications')).json.unread, 1);
    } finally {
      w.close();
    }
  });

  it('WhatsApp only goes to people who opted in with a number and said yes, and only when the site has it on', async () => {
    const w = await world({ whatsapp: WA });
    try {
      const yes = await w.guest('Yes');
      const no = await w.guest('No');
      const noConsent = await yes.c.put('/api/notifications/preferences', { tickets_whatsapp: true, whatsapp_number: '+254712345678' });
      assert.equal(noConsent.status, 400);
      assert.equal(noConsent.json.code, 'whatsapp_consent_required');
      assert.equal((await yes.c.put('/api/notifications/preferences', { tickets_whatsapp: true, whatsapp_number: '0712345678', whatsapp_consent: true })).status, 400);
      const on = await yes.c.put('/api/notifications/preferences', { tickets_whatsapp: true, whatsapp_number: '+254712345678', whatsapp_consent: true });
      assert.equal(on.status, 200, on.text);
      assert.notEqual(on.json.preferences.whatsapp_consent_at, null);
      for (const g of [yes, no]) await g.c.post(`/api/events/${w.free.id}/bookings`, { tickets: 1 });

      await w.host.post(`/api/organizer/events/${w.free.id}/cancel`, { reason: 'Rain.' });
      await w.ctx.notifier.idle();
      assert.equal(w.p.state.whatsapps.length, 1);
      assert.equal(w.p.state.whatsapps[0].body.to, '254712345678');
      assert.match(w.p.state.whatsapps[0].body.template.components[0].parameters[0].text, /Free market was cancelled/);

      // switching it off withdraws the agreement and forgets the number
      const off = (await yes.c.put('/api/notifications/preferences', { tickets_whatsapp: false })).json.preferences;
      assert.deepEqual([off.tickets_whatsapp, off.whatsapp_number, off.whatsapp_consent_at], [false, null, null]);
    } finally {
      w.close();
    }
  });

  it('a WhatsApp failure is recorded and does not break the cancellation', async () => {
    const w = await world({ whatsapp: WA });
    try {
      const yes = await w.guest('Yes');
      await yes.c.put('/api/notifications/preferences', { tickets_whatsapp: true, whatsapp_number: '+254712345678', whatsapp_consent: true });
      await yes.c.post(`/api/events/${w.free.id}/bookings`, { tickets: 1 });
      w.p.state.waFail = 400;
      const res = await w.host.post(`/api/organizer/events/${w.free.id}/cancel`, { reason: 'Rain.' });
      assert.equal(res.status, 200);
      await w.ctx.notifier.idle();
      assert.equal((await yes.c.get('/api/notifications')).json.unread, 1);
    } finally {
      w.close();
    }
  });
});

describe('an approved host hears the decision', () => {
  it('tells the applicant in the app when an admin decides', async () => {
    const store = createMemoryStore({});
    const ctx = await startServer({ store });
    try {
      const admin = client(ctx.base);
      await signUp(admin, 'Admin', 'admin');
      const person = client(ctx.base);
      await signUp(person, 'Pat');
      const apply = await person.post('/api/application', { brand_name: 'Pat Presents', about: 'We run small friendly workshops and food walks around Nairobi.' });
      assert.equal(apply.status, 201, apply.text);
      const id = apply.json.application.id;
      assert.equal((await admin.post(`/api/admin/applications/${id}/review`, { decision: 'approved' })).status, 200);
      const note = (await person.get('/api/notifications')).json.notifications[0];
      assert.equal(note.kind, 'request_decided');
      assert.equal(note.title, 'You are now a host on digi');
      assert.equal(note.url, '/organize');
    } finally {
      ctx.server.close();
    }
  });
});
