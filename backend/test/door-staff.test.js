import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { client, eventBody, signUp, startServer } from './helpers.js';
import { createMemoryStore } from '../src/store/memory.js';

let clock = Date.now();
let ctx;
before(async () => {
  ctx = await startServer({ store: createMemoryStore({ now: () => new Date(clock) }) });
});
after(() => ctx.server.close());

/** A host with an event and two guests who have booked, plus a signed-up person who is not yet on the door team. */
async function setup() {
  const host = client(ctx.base);
  await signUp(host, 'Host', 'organizer');
  const { event } = (await host.post('/api/organizer/events', eventBody({ max_attendees: 50 }))).json;
  const guests = [];
  for (const name of ['Amina', 'Brian']) {
    const c = client(ctx.base);
    const { email } = await signUp(c, name);
    const { booking } = (await c.post(`/api/events/${event.id}/bookings`, { tickets: 2 })).json;
    guests.push({ c, email, booking });
  }
  const staff = client(ctx.base);
  const { email: staffEmail } = await signUp(staff, 'Dana');
  return { host, event, guests, staff, staffEmail };
}

async function invited(s, label = 'Main gate') {
  const res = await s.host.post(`/api/organizer/events/${s.event.id}/staff/invites`, { email: s.staffEmail, label });
  assert.equal(res.status, 201, res.text);
  return res.json;
}

describe('door staff: invites', () => {
  it('lets the host invite by email and gives back the secret once', async () => {
    const s = await setup();
    const { invite, token } = await invited(s);
    assert.equal(invite.email, s.staffEmail);
    assert.equal(invite.label, 'Main gate');
    assert.match(token, /^[0-9a-f]{64}$/);
    const list = (await s.host.get(`/api/organizer/events/${s.event.id}/staff`)).json;
    assert.equal(list.invites.length, 1);
    assert.equal(list.staff.length, 0);
    assert.ok(!JSON.stringify(list).includes(token), 'the secret is never listed again');
  });

  it('checks the address and the note', async () => {
    const s = await setup();
    const url = `/api/organizer/events/${s.event.id}/staff/invites`;
    const bad = await s.host.post(url, { email: 'nope' });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.fields.email, 'Enter a valid email address.');
    const long = await s.host.post(url, { email: 'a@b.co', label: 'x'.repeat(61) });
    assert.equal(long.json.fields.label, 'Keep the note under 60 characters.');
  });

  it('is for the host only, and needs an account', async () => {
    const s = await setup();
    const url = `/api/organizer/events/${s.event.id}`;
    assert.equal((await client(ctx.base).get(`${url}/staff`)).status, 401);
    for (const who of [s.staff, s.guests[0].c]) {
      assert.equal((await who.get(`${url}/staff`)).status, 403);
      assert.equal((await who.post(`${url}/staff/invites`, { email: 'x@example.com' })).status, 403);
    }
  });

  it('a new invite for the same address replaces the old one', async () => {
    const s = await setup();
    const first = await invited(s);
    const second = await invited(s, 'Back door');
    assert.equal((await s.host.get(`/api/organizer/events/${s.event.id}/staff`)).json.invites.length, 1);
    assert.equal((await client(ctx.base).post('/api/staff/preview', { token: first.token })).status, 404);
    assert.equal((await client(ctx.base).post('/api/staff/preview', { token: second.token })).status, 200);
  });

  it('shows the event and a hint of the address before sign-in, and nothing else', async () => {
    const s = await setup();
    const { token } = await invited(s);
    const res = await client(ctx.base).post('/api/staff/preview', { token });
    assert.equal(res.json.invite.event_title, s.event.title);
    assert.match(res.json.invite.email_hint, /^d\*\*\*@example\.com$/);
    assert.deepEqual(Object.keys(res.json.invite).sort(), ['email_hint', 'event_location', 'event_start', 'event_title']);
    for (const bad of ['', 'nope', 'x'.repeat(300)]) {
      const r = await client(ctx.base).post('/api/staff/preview', { token: bad });
      assert.ok([404, 400].includes(r.status));
    }
    assert.equal((await client(ctx.base).post('/api/staff/preview', {})).json.code, 'invite_invalid');
  });

  it('is accepted only by the person it was sent to, and only once', async () => {
    const s = await setup();
    const { token } = await invited(s);
    assert.equal((await client(ctx.base).post('/api/staff/accept', { token })).status, 401);
    const wrong = await s.guests[0].c.post('/api/staff/accept', { token });
    assert.equal(wrong.status, 403);
    assert.equal(wrong.json.code, 'invite_wrong_account');
    const ok = await s.staff.post('/api/staff/accept', { token });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.event.id, s.event.id);
    const again = await s.staff.post('/api/staff/accept', { token });
    assert.equal(again.status, 404);
    assert.equal(again.json.code, 'invite_invalid');
    const list = (await s.host.get(`/api/organizer/events/${s.event.id}/staff`)).json;
    assert.deepEqual([list.staff.length, list.invites.length], [1, 0]);
    assert.equal(list.staff[0].email, s.staffEmail);
    assert.equal(list.staff[0].label, 'Main gate');
  });

  it('stops working after a week, or when the host revokes it', async () => {
    const s = await setup();
    const old = await invited(s);
    clock += 8 * 86_400_000;
    try {
      const again = await client(ctx.base).post('/api/auth/login', { email: s.staffEmail, password: 'correct horse battery' });
      assert.equal(again.status, 200); // sessions last a week too, so sign in again
      assert.equal((await client(ctx.base).post('/api/staff/preview', { token: old.token })).status, 404);
    } finally {
      clock = Date.now();
    }

    const fresh = await invited(s);
    const revoke = await s.host.del(`/api/organizer/events/${s.event.id}/staff/invites/${fresh.invite.id}`);
    assert.equal(revoke.status, 204);
    assert.equal((await s.staff.post('/api/staff/accept', { token: fresh.token })).status, 404);
    assert.equal((await s.host.del(`/api/organizer/events/${s.event.id}/staff/invites/${fresh.invite.id}`)).status, 404);
  });
});

describe('door staff: at the door', () => {
  async function onTheTeam() {
    const s = await setup();
    const { token } = await invited(s);
    await s.staff.post('/api/staff/accept', { token });
    return s;
  }

  it('lists the events I can work, with my role', async () => {
    const s = await onTheTeam();
    const mine = (await s.staff.get('/api/door/events')).json.events;
    assert.deepEqual(mine.map((e) => [e.id, e.role]), [[s.event.id, 'staff']]);
    const hosts = (await s.host.get('/api/door/events')).json.events;
    assert.deepEqual(hosts.map((e) => [e.id, e.role]), [[s.event.id, 'host']]);
    assert.deepEqual((await s.guests[0].c.get('/api/door/events')).json.events, []);
  });

  it('shows staff names and ticket counts only, never emails, prices or codes', async () => {
    const s = await onTheTeam();
    const { json } = await s.staff.get(`/api/door/events/${s.event.id}`);
    assert.equal(json.role, 'staff');
    assert.equal(json.guests.length, 2);
    for (const g of json.guests) assert.deepEqual(Object.keys(g).sort(), ['booking_id', 'checked_in_at', 'first_name', 'last_name', 'number_of_attendees']);
    const text = JSON.stringify(json);
    for (const g of s.guests) {
      assert.ok(!text.includes(g.email));
      assert.ok(!text.includes(g.booking.code));
    }
  });

  it('checks guests in by scanned code or by name, tells you when they are already in, and can undo', async () => {
    const s = await onTheTeam();
    const url = `/api/door/events/${s.event.id}/check-in`;
    const [amina, brian] = s.guests;
    const byCode = await s.staff.post(url, { code: amina.booking.code });
    assert.equal(byCode.status, 200);
    assert.equal(byCode.json.check_in.first_name, 'Amina');
    assert.equal(byCode.json.check_in.already_checked_in, false);
    assert.equal((await s.staff.post(url, { code: amina.booking.code })).json.check_in.already_checked_in, true);

    const byName = await s.staff.post(url, { booking_id: brian.booking.id });
    assert.equal(byName.status, 200);
    assert.equal(byName.json.check_in.first_name, 'Brian');
    assert.equal((await s.staff.post(url, { booking_id: 'no-such-booking' })).status, 404);
    assert.equal((await s.staff.post(url, {})).json.fields.code, 'Enter the booking code.');

    const progress = (await s.staff.get(`/api/door/events/${s.event.id}`)).json.guests;
    assert.equal(progress.filter((g) => g.checked_in_at).length, 2);
    assert.equal((await s.staff.del(`${url}/${amina.booking.id}`)).status, 204);
    assert.equal((await s.host.get(`/api/organizer/events/${s.event.id}/attendees`)).json.attendees.filter((a) => a.checked_in_at).length, 1);
  });

  it('keeps staff out of everything else about the event, and out of other events', async () => {
    const s = await onTheTeam();
    const base = `/api/organizer/events/${s.event.id}`;
    for (const [method, url, body] of [
      ['get', base],
      ['put', base, eventBody()],
      ['del', base],
      ['get', `${base}/attendees`],
      ['get', `${base}/attendees.csv`],
      ['get', `${base}/staff`],
      ['post', `${base}/staff/invites`, { email: 'x@example.com' }],
    ]) {
      assert.equal((await s.staff[method](url, body)).status, 403, `${method} ${url}`);
    }
    const other = (await s.host.post('/api/organizer/events', eventBody({ title: 'Another one' }))).json.event;
    for (const [method, url, body] of [['get', `/api/door/events/${other.id}`], ['post', `/api/door/events/${other.id}/check-in`, { code: 'ENT-ABCDEF' }]]) {
      assert.equal((await s.staff[method](url, body)).status, 403, url);
    }
    assert.equal((await client(ctx.base).get(`/api/door/events/${s.event.id}`)).status, 401);
    assert.equal((await s.guests[0].c.get(`/api/door/events/${s.event.id}`)).status, 403);
  });

  it('ends access the moment the host removes someone', async () => {
    const s = await onTheTeam();
    const who = (await s.host.get(`/api/organizer/events/${s.event.id}/staff`)).json.staff[0];
    assert.equal((await s.host.del(`/api/organizer/events/${s.event.id}/staff/${who.id}`)).status, 204);
    assert.equal((await s.staff.get(`/api/door/events/${s.event.id}`)).status, 403);
    assert.deepEqual((await s.staff.get('/api/door/events')).json.events, []);
    assert.equal((await s.host.del(`/api/organizer/events/${s.event.id}/staff/${who.id}`)).status, 404);
  });

  it('ends access when the event is deleted', async () => {
    const s = await onTheTeam();
    await s.host.del(`/api/organizer/events/${s.event.id}`);
    assert.deepEqual((await s.staff.get('/api/door/events')).json.events, []);
  });

  it('the host works the door through the same endpoints', async () => {
    const s = await onTheTeam();
    const res = await s.host.post(`/api/door/events/${s.event.id}/check-in`, { code: s.guests[1].booking.code });
    assert.equal(res.status, 200);
    assert.equal((await s.host.get(`/api/door/events/${s.event.id}`)).json.role, 'host');
  });

  it('serves the staff pages', async () => {
    for (const [route, script] of [['/door', 'door.js'], ['/door/events/abc', 'door-event.js'], ['/staff/accept', 'staff-accept.js']]) {
      const res = await client(ctx.base).get(route);
      assert.equal(res.status, 200, route);
      assert.match(res.text, new RegExp(`/js/pages/${script}`));
    }
    assert.equal((await client(ctx.base).get('/door/events/bad%20id!')).status, 404);
  });
});
