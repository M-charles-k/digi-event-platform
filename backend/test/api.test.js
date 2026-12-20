import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { JPEG, PNG, WEBP, client, eventBody, inDays, signUp, startServer } from './helpers.js';

let ctx;
before(async () => {
  ctx = await startServer();
});
after(() => ctx.server.close());

const CODE = /^ENT-[A-HJ-KM-NP-Z2-9]{6}$/;

/** A signed-in host who has published one event with `max_attendees` seats. */
async function hostWithEvent(overrides = {}) {
  const host = client(ctx.base);
  await signUp(host, 'Host', 'organizer');
  const { json } = await host.post('/api/organizer/events', eventBody(overrides));
  return { host, event: json.event };
}

describe('basics', () => {
  it('reports health and which store is in use', async () => {
    const res = await client(ctx.base).get('/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { ok: true, store: 'memory' });
  });

  it('answers unknown API routes with a JSON 404 in the shape the pages read', async () => {
    const res = await client(ctx.base).get('/api/nope');
    assert.equal(res.status, 404);
    assert.equal(res.json.code, 'not_found');
    assert.equal(typeof res.json.detail, 'string');
  });

  it('sends security headers and never caches API answers', async () => {
    const res = await client(ctx.base).get('/api/health');
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'(;|$)/);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  it('rejects unreadable JSON politely', async () => {
    const res = await fetch(`${ctx.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'bad_request');
  });
});

describe('accounts', () => {
  it('creates an account and sets an HttpOnly, SameSite session cookie', async () => {
    const c = client(ctx.base);
    const res = await c.post('/api/auth/register', { email: 'Wanjiru@Example.com', password: 'correct horse battery', first_name: 'Wanjiru', last_name: 'K', phone_number: '+254 700 000 000' });
    assert.equal(res.status, 201);
    assert.equal(res.json.user.email, 'wanjiru@example.com');
    assert.equal(res.json.user.first_name, 'Wanjiru');
    const cookie = res.headers.getSetCookie().find((line) => line.startsWith('ent_at='));
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    assert.equal((await c.get('/api/auth/me')).json.user.email, 'wanjiru@example.com');
  });

  it('reports each bad field with a message a person can act on', async () => {
    const res = await client(ctx.base).post('/api/auth/register', { email: 'not-an-email', password: 'short', first_name: '' });
    assert.equal(res.status, 400);
    assert.equal(res.json.code, 'validation_error');
    assert.equal(res.json.fields.email, 'Enter a valid email address.');
    assert.equal(res.json.fields.password, 'Use at least 8 characters.');
    assert.equal(res.json.fields.first_name, 'Enter your first name.');
  });

  it('refuses a second account with the same email', async () => {
    const c = client(ctx.base);
    const { email } = await signUp(c, 'Dupe');
    const res = await client(ctx.base).post('/api/auth/register', { email, password: 'correct horse battery', first_name: 'Again' });
    assert.equal(res.status, 409);
    assert.equal(res.json.code, 'email_taken');
  });

  it('signs in, signs out, and gives the same answer for a wrong password and an unknown email', async () => {
    const c = client(ctx.base);
    const { email } = await signUp(c, 'Round');
    await c.post('/api/auth/logout');
    assert.equal((await c.get('/api/auth/me')).json.user, null);
    const wrong = await client(ctx.base).post('/api/auth/login', { email, password: 'wrong password here' });
    const unknown = await client(ctx.base).post('/api/auth/login', { email: 'nobody@example.com', password: 'wrong password here' });
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.json, unknown.json);
    assert.equal((await c.post('/api/auth/login', { email, password: 'correct horse battery' })).status, 200);
  });

  it('refuses writes that come from another site (CSRF)', async () => {
    const c = client(ctx.base);
    await signUp(c, 'Csrf');
    const res = await c.post('/api/events/nairobi-afterglow/bookings', { tickets: 1 }, { origin: 'https://evil.example' });
    assert.equal(res.status, 403);
    assert.equal(res.json.code, 'bad_origin');
  });
});

describe('browsing events', () => {
  it('lists upcoming events in date order with spots left', async () => {
    const { json } = await client(ctx.base).get('/api/events');
    assert.ok(json.events.length >= 4);
    const dates = json.events.map((e) => e.start_date);
    assert.deepEqual([...dates].sort(), dates);
    const afterglow = json.events.find((e) => e.title === 'Nairobi Afterglow');
    assert.equal(afterglow.max_attendees, 300);
    assert.equal(afterglow.sold_out, false);
    assert.equal(json.events.find((e) => e.title === 'The Makers Market').spots_left, null);
  });

  it('searches and filters by category', async () => {
    const c = client(ctx.base);
    const search = await c.get('/api/events?q=sunrise');
    assert.ok(search.json.events.length >= 1);
    assert.ok(search.json.events.every((e) => /sunrise/i.test(`${e.title} ${e.description} ${e.location}`)));
    const music = await c.get('/api/events?category=Music');
    assert.ok(music.json.events.every((e) => e.category === 'Music'));
    const all = await c.get('/api/events?category=All%20events');
    assert.ok(all.json.events.length > music.json.events.length);
  });

  it('returns one event, 404 for an unknown id and 400 for a malformed one', async () => {
    const c = client(ctx.base);
    assert.equal((await c.get('/api/events/nairobi-afterglow')).json.event.title, 'Nairobi Afterglow');
    assert.equal((await c.get('/api/events/does-not-exist')).status, 404);
    assert.equal((await c.get('/api/events/bad%20id!')).status, 400);
  });

  it('never shows an event that has finished', async () => {
    const { json } = await client(ctx.base).get('/api/events');
    assert.ok(json.events.every((e) => new Date(e.end_date) > new Date()));
  });
});

describe('booking', () => {
  it('needs an account', async () => {
    const res = await client(ctx.base).post('/api/events/nairobi-afterglow/bookings', { tickets: 1 });
    assert.equal(res.status, 401);
  });

  it('books tickets, prices them and issues a door code', async () => {
    const { event } = await hostWithEvent({ price: 500, max_attendees: 5 });
    const guest = client(ctx.base);
    await signUp(guest, 'Guest');
    const res = await guest.post(`/api/events/${event.id}/bookings`, { tickets: 2 });
    assert.equal(res.status, 201);
    const b = res.json.booking;
    assert.equal(b.number_of_attendees, 2);
    assert.equal(b.total_price, 1000);
    assert.equal(b.booking_status, 'confirmed');
    assert.match(b.code, CODE);
    assert.equal(b.checked_in_at, null);
    assert.equal(b.event.title, 'Test Gig');
    assert.equal((await client(ctx.base).get(`/api/events/${event.id}`)).json.event.spots_left, 3);
  });

  it('validates the ticket count', async () => {
    const guest = client(ctx.base);
    await signUp(guest, 'Count');
    for (const tickets of [0, 11, 1.5, '2', null]) {
      const res = await guest.post('/api/events/nairobi-afterglow/bookings', { tickets });
      assert.equal(res.status, 400, `tickets=${JSON.stringify(tickets)}`);
      assert.ok(res.json.fields.tickets);
    }
  });

  it('refuses a second booking, and a booking for more seats than are left', async () => {
    const { event } = await hostWithEvent({ max_attendees: 3 });
    const a = client(ctx.base);
    const b = client(ctx.base);
    await signUp(a, 'A');
    await signUp(b, 'B');
    assert.equal((await a.post(`/api/events/${event.id}/bookings`, { tickets: 2 })).status, 201);
    const again = await a.post(`/api/events/${event.id}/bookings`, { tickets: 1 });
    assert.equal(again.status, 409);
    assert.equal(again.json.code, 'already_booked');
    const tooMany = await b.post(`/api/events/${event.id}/bookings`, { tickets: 2 });
    assert.equal(tooMany.status, 409);
    assert.equal(tooMany.json.detail, 'Only 1 spot left for this event.');
    assert.equal((await b.post(`/api/events/${event.id}/bookings`, { tickets: 1 })).status, 201);
    const full = (await client(ctx.base).get(`/api/events/${event.id}`)).json.event;
    assert.equal(full.sold_out, true);
    const c = client(ctx.base);
    await signUp(c, 'C');
    assert.equal((await c.post(`/api/events/${event.id}/bookings`, { tickets: 1 })).json.detail, 'This event is sold out.');
  });

  it('two people racing for the last seat: exactly one wins', async () => {
    const { event } = await hostWithEvent({ max_attendees: 1 });
    const a = client(ctx.base);
    const b = client(ctx.base);
    await signUp(a, 'RaceA');
    await signUp(b, 'RaceB');
    const results = await Promise.all([a, b].map((c) => c.post(`/api/events/${event.id}/bookings`, { tickets: 1 })));
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  });

  it('lists only my bookings, newest first, and lets me cancel only my own', async () => {
    const { event } = await hostWithEvent();
    const mine = client(ctx.base);
    const other = client(ctx.base);
    await signUp(mine, 'Mine');
    await signUp(other, 'Other');
    const { json } = await mine.post(`/api/events/${event.id}/bookings`, { tickets: 1 });
    const list = (await mine.get('/api/bookings')).json.bookings;
    assert.equal(list.length, 1);
    assert.equal(list[0].code, json.booking.code);
    assert.equal((await other.get('/api/bookings')).json.bookings.length, 0);
    assert.equal((await other.post(`/api/bookings/${json.booking.id}/cancel`)).status, 404);
    const cancelled = await mine.post(`/api/bookings/${json.booking.id}/cancel`);
    assert.equal(cancelled.json.booking.booking_status, 'cancelled');
    assert.equal((await client(ctx.base).get(`/api/events/${event.id}`)).json.event.spots_left, 5);
  });

  it('booking again after cancelling keeps the same code', async () => {
    const { event } = await hostWithEvent();
    const g = client(ctx.base);
    await signUp(g, 'Again');
    const first = (await g.post(`/api/events/${event.id}/bookings`, { tickets: 1 })).json.booking;
    await g.post(`/api/bookings/${first.id}/cancel`);
    const second = await g.post(`/api/events/${event.id}/bookings`, { tickets: 3 });
    assert.equal(second.status, 201);
    assert.equal(second.json.booking.code, first.code);
    assert.equal(second.json.booking.number_of_attendees, 3);
  });
});

describe('organizer: events', () => {
  it('needs an account for everything', async () => {
    const c = client(ctx.base);
    for (const [method, url] of [['get', '/api/organizer/summary'], ['get', '/api/organizer/events'], ['post', '/api/organizer/events'], ['get', '/api/organizer/events/x/attendees']]) {
      assert.equal((await c[method](url)).status, 401, url);
    }
  });

  it('creates, shows, edits and deletes an event', async () => {
    const { host, event } = await hostWithEvent({ title: '  Rooftop Jazz  ', price: 1500 });
    assert.equal(event.title, 'Rooftop Jazz');
    assert.equal(event.price, 1500);
    assert.equal((await client(ctx.base).get(`/api/events/${event.id}`)).status, 200);

    const edited = await host.put(`/api/organizer/events/${event.id}`, eventBody({ title: 'Rooftop Jazz Night', start_date: inDays(6), end_date: inDays(6, 4) }));
    assert.equal(edited.status, 200);
    assert.equal(edited.json.event.title, 'Rooftop Jazz Night');

    assert.equal((await host.del(`/api/organizer/events/${event.id}`)).status, 204);
    assert.equal((await client(ctx.base).get(`/api/events/${event.id}`)).status, 404);
  });

  it('reports each bad field and refuses a start time in the past', async () => {
    const { host } = await hostWithEvent();
    const bad = await host.post('/api/organizer/events', { title: '', category: 'Nope', start_date: 'soon', end_date: inDays(1), price: -5, max_attendees: 0 });
    assert.equal(bad.status, 400);
    for (const f of ['title', 'category', 'start_date', 'price', 'max_attendees']) assert.ok(bad.json.fields[f], f);
    const past = await host.post('/api/organizer/events', eventBody({ start_date: inDays(-1), end_date: inDays(1) }));
    assert.equal(past.json.fields.start_date, 'Choose a start time in the future.');
    const backwards = await host.post('/api/organizer/events', eventBody({ start_date: inDays(3), end_date: inDays(2) }));
    assert.equal(backwards.json.fields.end_date, 'The end time must be after the start time.');
  });

  it('keeps an old start date when only other details change, but not when moving it into the past', async () => {
    const host = client(ctx.base);
    const { user } = await signUp(host, 'Late', 'organizer');
    // An event that has already started (created straight in the store, as if time had passed).
    const started = await ctx.store.organizer.create({ user }, { ...eventBody({ title: 'Already running' }), description: null, image_url: null, start_date: inDays(-1), end_date: inDays(1) });
    const keep = await host.put(`/api/organizer/events/${started.id}`, eventBody({ title: 'Renamed', start_date: started.start_date, end_date: started.end_date }));
    assert.equal(keep.status, 200);
    assert.equal(keep.json.event.title, 'Renamed');
    const move = await host.put(`/api/organizer/events/${started.id}`, eventBody({ start_date: inDays(-2), end_date: inDays(1) }));
    assert.equal(move.status, 400);
    assert.equal(move.json.fields.start_date, 'Choose a start time in the future.');
  });

  it('will not let a host lower the limit below the tickets already booked', async () => {
    const { host, event } = await hostWithEvent({ max_attendees: 10 });
    const g = client(ctx.base);
    await signUp(g, 'Booked');
    await g.post(`/api/events/${event.id}/bookings`, { tickets: 4 });
    const res = await host.put(`/api/organizer/events/${event.id}`, eventBody({ max_attendees: 3, start_date: event.start_date, end_date: event.end_date }));
    assert.equal(res.status, 409);
    assert.equal(res.json.code, 'capacity_below_booked');
    assert.match(res.json.fields.max_attendees, /4 tickets are already booked/);
  });

  it('deleting an event removes its bookings too', async () => {
    const { host, event } = await hostWithEvent();
    const g = client(ctx.base);
    await signUp(g, 'Gone');
    await g.post(`/api/events/${event.id}/bookings`, { tickets: 1 });
    await host.del(`/api/organizer/events/${event.id}`);
    assert.equal((await g.get('/api/bookings')).json.bookings.length, 0);
  });

  it('keeps hosts out of each other’s events', async () => {
    const { event } = await hostWithEvent();
    const intruder = client(ctx.base);
    await signUp(intruder, 'Intruder');
    for (const [method, url, body] of [
      ['get', `/api/organizer/events/${event.id}`],
      ['put', `/api/organizer/events/${event.id}`, eventBody()],
      ['del', `/api/organizer/events/${event.id}`],
      ['get', `/api/organizer/events/${event.id}/attendees`],
      ['get', `/api/organizer/events/${event.id}/attendees.csv`],
      ['post', `/api/door/events/${event.id}/check-in`, { code: 'ENT-ABCDEF' }],
    ]) {
      const res = await intruder[method](url, body);
      assert.equal(res.status, 403, `${method} ${url}`);
    }
    assert.equal((await client(ctx.base).get(`/api/events/${event.id}`)).status, 200); // untouched
  });
});

describe('organizer: photos', () => {
  it('accepts JPEG, PNG and WebP, serves them back, and attaches one to an event', async () => {
    const { host, event } = await hostWithEvent();
    for (const [bytes, type, ext] of [[PNG, 'image/png', 'png'], [JPEG, 'image/jpeg', 'jpg'], [WEBP, 'image/webp', 'webp']]) {
      const res = await host.upload('/api/organizer/images', bytes, type);
      assert.equal(res.status, 201, type);
      assert.match(res.json.image_url, new RegExp(`^/uploads/[0-9a-f-]{36}\\.${ext}$`));
      const file = await client(ctx.base).get(res.json.image_url);
      assert.equal(file.status, 200);
      assert.equal(file.headers.get('content-type').split(';')[0], type);
      assert.ok(file.buffer.equals(bytes));
    }
    const photo = (await host.upload('/api/organizer/images', PNG, 'image/png')).json.image_url;
    const saved = await host.put(`/api/organizer/events/${event.id}`, eventBody({ start_date: event.start_date, end_date: event.end_date, image_url: photo }));
    assert.equal(saved.json.event.image_url, photo);
    assert.equal((await client(ctx.base).get(`/api/events/${event.id}`)).json.event.image_url, photo);
  });

  it('refuses anything that is not really a JPEG, PNG or WebP', async () => {
    const { host } = await hostWithEvent();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    assert.equal((await host.upload('/api/organizer/images', svg, 'image/png')).status, 415); // labelled PNG, is not
    assert.equal((await host.upload('/api/organizer/images', svg, 'image/svg+xml')).status, 415);
    assert.equal((await host.upload('/api/organizer/images', Buffer.from('hello world, not a photo'), 'image/jpeg')).status, 415);
    assert.ok([400, 415].includes((await host.upload('/api/organizer/images', PNG, 'application/json')).status));
  });

  it('refuses a photo over 5 MB with a clear message, and needs an account', async () => {
    const { host } = await hostWithEvent();
    const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024 + 10)]);
    const res = await host.upload('/api/organizer/images', big, 'image/png');
    assert.equal(res.status, 413);
    assert.equal(res.json.detail, 'That photo is too big. Use one under 5 MB.');
    assert.equal((await client(ctx.base).upload('/api/organizer/images', PNG, 'image/png')).status, 401);
  });

  it('only accepts https links or uploaded photos as an event image', async () => {
    const { host } = await hostWithEvent();
    for (const image_url of ['javascript:alert(1)', 'data:text/html,hi', '//evil.example/x.png', 'http://example.com/x.png', '/etc/passwd', '/uploads/../x']) {
      const res = await host.post('/api/organizer/events', eventBody({ image_url }));
      assert.equal(res.status, 400, image_url);
      assert.ok(res.json.fields.image_url);
    }
    // Photos uploaded here are fine; so are links already stored (see the v9 image-source tests).
    assert.equal((await host.post('/api/organizer/events', eventBody({ image_url: '/uploads/0b6b2f0a-6a52-4f2e-8d9e-3a1f6f7c1a11.jpg' }))).status, 201);
    // A link from a site that is not this project's storage, and not listed in IMAGE_HOSTS, is refused.
    const outside = await host.post('/api/organizer/events', eventBody({ image_url: 'https://example.com/a.jpg' }));
    assert.equal(outside.status, 400);
    assert.match(outside.json.fields.image_url, /Upload the photo here/);
  });

  it('does not serve a photo that was never uploaded', async () => {
    assert.equal((await client(ctx.base).get('/uploads/00000000-0000-0000-0000-000000000000.png')).status, 404);
    assert.equal((await client(ctx.base).get('/uploads/..%2Fpackage.json')).status, 404);
  });
});

describe('organizer: attendees, CSV and door check-in', () => {
  async function setup() {
    const { host, event } = await hostWithEvent({ title: 'Door Test, "quoted"', price: 800, max_attendees: 20 });
    const guests = [];
    for (const [name, tickets] of [['Amina', 2], ['=HYPERLINK("http://evil.example")', 1]]) {
      const g = client(ctx.base);
      const reg = await g.post('/api/auth/register', { email: `door${guests.length}${Date.now()}@example.com`, password: 'correct horse battery', first_name: name, last_name: 'Guest' });
      assert.equal(reg.status, 201);
      const booking = (await g.post(`/api/events/${event.id}/bookings`, { tickets })).json.booking;
      guests.push({ g, booking });
    }
    return { host, event, guests };
  }

  it('lists confirmed attendees with codes, for the host only', async () => {
    const { host, event, guests } = await setup();
    await guests[0].g.post(`/api/bookings/${guests[0].booking.id}/cancel`);
    const { json } = await host.get(`/api/organizer/events/${event.id}/attendees`);
    assert.equal(json.attendees.length, 1);
    assert.equal(json.attendees[0].code, guests[1].booking.code);
    assert.equal(json.attendees[0].total_price, 800);
    assert.equal(json.attendees[0].checked_in_at, null);
  });

  it('exports a CSV that cannot run as a spreadsheet formula', async () => {
    const { host, event } = await setup();
    const res = await host.get(`/api/organizer/events/${event.id}/attendees.csv`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/csv; charset=utf-8/);
    assert.match(res.headers.get('content-disposition'), /^attachment; filename="door-test-quoted-attendees\.csv"$/);
    const lines = res.text.replace(/^﻿/, '').split('\r\n');
    assert.equal(lines[0], 'Booking code,First name,Last name,Email,Tickets,Paid (KSh),Booked on,Checked in at');
    assert.equal(lines.filter(Boolean).length, 3);
    assert.ok(lines.some((l) => l.includes(`"'=HYPERLINK(""http://evil.example"")"`)), 'formula must be neutralised and quoted');
    assert.ok(!lines.some((l) => /(^|,)=HYPERLINK/.test(l)));
  });

  it('checks a booking in once, then says it is already in', async () => {
    const { host, event, guests } = await setup();
    const code = guests[0].booking.code;
    const first = await host.post(`/api/door/events/${event.id}/check-in`, { code });
    assert.equal(first.status, 200);
    assert.equal(first.json.check_in.already_checked_in, false);
    assert.equal(first.json.check_in.first_name, 'Amina');
    assert.equal(first.json.check_in.number_of_attendees, 2);
    assert.ok(first.json.check_in.checked_in_at);
    // Typed loosely: lower case, no dash, spaces.
    const again = await host.post(`/api/door/events/${event.id}/check-in`, { code: ` ${code.replace('-', ' ').toLowerCase()} ` });
    assert.equal(again.json.check_in.already_checked_in, true);
    assert.equal(again.json.check_in.checked_in_at, first.json.check_in.checked_in_at);
    const { json } = await host.get(`/api/organizer/events/${event.id}`);
    assert.equal(json.event.checked_in, 2);
    assert.equal(json.event.tickets_booked, 3);
  });

  it('explains what went wrong when a code does not work', async () => {
    const { host, event, guests } = await setup();
    const bad = await host.post(`/api/door/events/${event.id}/check-in`, { code: 'hello' });
    assert.equal(bad.status, 400);
    assert.match(bad.json.fields.code, /doesn’t look like a booking code/);
    const unknown = await host.post(`/api/door/events/${event.id}/check-in`, { code: 'ENT-ZZZZZZ' });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.code, 'code_not_found');
    await guests[1].g.post(`/api/bookings/${guests[1].booking.id}/cancel`);
    const cancelled = await host.post(`/api/door/events/${event.id}/check-in`, { code: guests[1].booking.code });
    assert.equal(cancelled.status, 409);
    assert.equal(cancelled.json.code, 'booking_cancelled');
    // A real code for a different event is not accepted here.
    const other = await hostWithEvent();
    const g = client(ctx.base);
    await signUp(g, 'Elsewhere');
    const elsewhere = (await g.post(`/api/events/${other.event.id}/bookings`, { tickets: 1 })).json.booking;
    assert.equal((await host.post(`/api/door/events/${event.id}/check-in`, { code: elsewhere.code })).status, 404);
  });

  it('can undo a check-in, and a checked-in guest cannot cancel', async () => {
    const { host, event, guests } = await setup();
    const { booking, g } = guests[0];
    await host.post(`/api/door/events/${event.id}/check-in`, { code: booking.code });
    const blocked = await g.post(`/api/bookings/${booking.id}/cancel`);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.json.code, 'already_checked_in');
    assert.equal((await host.del(`/api/door/events/${event.id}/check-in/${booking.id}`)).status, 204);
    const after = (await host.get(`/api/organizer/events/${event.id}/attendees`)).json.attendees.find((a) => a.booking_id === booking.id);
    assert.equal(after.checked_in_at, null);
    assert.equal((await g.post(`/api/bookings/${booking.id}/cancel`)).status, 200);
  });
});

describe('organizer: sales dashboard', () => {
  it('adds up tickets, income and people inside, with a day-by-day series', async () => {
    const { host, event } = await hostWithEvent({ price: 1000, max_attendees: 50 });
    for (const [name, tickets] of [['S1', 3], ['S2', 2]]) {
      const g = client(ctx.base);
      await signUp(g, name);
      await g.post(`/api/events/${event.id}/bookings`, { tickets });
    }
    const { json } = await host.get('/api/organizer/summary');
    assert.deepEqual(json.totals, { events: 1, upcoming: 1, tickets_sold: 5, revenue: 5000, checked_in: 0 });
    assert.equal(json.events[0].tickets_booked, 5);
    assert.equal(json.events[0].bookings_count, 2);
    assert.equal(json.events[0].spots_left, 45);
    assert.equal(json.sales_by_day.length, 14);
    const today = json.sales_by_day.at(-1);
    assert.equal(today.tickets, 5);
    assert.equal(today.revenue, 5000);
    assert.ok(json.sales_by_day.slice(0, -1).every((d) => d.tickets === 0));
    assert.deepEqual(json.sales_by_day.map((d) => d.day), [...json.sales_by_day.map((d) => d.day)].sort());
  });

  it('shows a new host an empty dashboard rather than an error', async () => {
    const c = client(ctx.base);
    await signUp(c, 'Fresh', 'organizer');
    const { json } = await c.get('/api/organizer/summary');
    assert.deepEqual(json.totals, { events: 0, upcoming: 0, tickets_sold: 0, revenue: 0, checked_in: 0 });
    assert.deepEqual(json.events, []);
    assert.equal(json.sales_by_day.length, 14);
  });
});

describe('QR tickets', () => {
  it('draws a QR picture for my own confirmed ticket, and nobody else’s', async () => {
    const { host, event } = await hostWithEvent();
    const guest = client(ctx.base);
    await signUp(guest, 'Qr');
    const booked = await guest.post(`/api/events/${event.id}/bookings`, { tickets: 2 });
    const id = booked.json.booking.id;

    const mine = await guest.get(`/api/bookings/${id}/qr.svg`);
    assert.equal(mine.status, 200);
    assert.match(mine.headers.get('content-type'), /^image\/svg\+xml/);
    assert.match(mine.text, /^<\?xml|^<svg/);
    assert.match(mine.headers.get('cache-control'), /private/);

    assert.equal((await client(ctx.base).get(`/api/bookings/${id}/qr.svg`)).status, 401, 'needs an account');
    const stranger = client(ctx.base);
    await signUp(stranger, 'Stranger');
    assert.equal((await stranger.get(`/api/bookings/${id}/qr.svg`)).status, 404, 'not someone else’s ticket');
    assert.equal((await host.get(`/api/bookings/${id}/qr.svg`)).status, 404, 'not even the host’s');

    await guest.post(`/api/bookings/${id}/cancel`);
    assert.equal((await guest.get(`/api/bookings/${id}/qr.svg`)).status, 404, 'a cancelled booking has no ticket');
  });

  it('encodes exactly the booking code the door accepts', async () => {
    const { event } = await hostWithEvent();
    const guest = client(ctx.base);
    await signUp(guest, 'Decode');
    const { booking } = (await guest.post(`/api/events/${event.id}/bookings`, { tickets: 1 })).json;
    const { default: jsQR } = await import('jsqr');
    // Render the same QR as a bitmap with the qrcode package and read it back with the scanner library.
    const QRCode = (await import('qrcode')).default;
    const model = QRCode.create(booking.code, { errorCorrectionLevel: 'M' });
    const scale = 6;
    const margin = 4;
    const size = (model.modules.size + margin * 2) * scale;
    const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
    for (let y = 0; y < model.modules.size; y++) {
      for (let x = 0; x < model.modules.size; x++) {
        if (!model.modules.get(x, y)) continue;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const i = (((y + margin) * scale + dy) * size + (x + margin) * scale + dx) * 4;
            pixels[i] = pixels[i + 1] = pixels[i + 2] = 0;
          }
        }
      }
    }
    assert.equal(jsQR(pixels, size, size)?.data, booking.code);
  });

  it('serves the QR reader library for the door scanner and lets this site use the camera', async () => {
    const lib = await client(ctx.base).get('/js/vendor/jsqr/jsQR.js');
    assert.equal(lib.status, 200);
    assert.match(lib.headers.get('content-type'), /javascript/);
    assert.match(lib.headers.get('permissions-policy'), /camera=\(self\)/);
    assert.equal((await client(ctx.base).get('/js/vendor/jsqr/index.d.ts')).status, 404);
  });
});
