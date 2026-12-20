import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { JPEG, PNG, client, eventBody, signUp, startServer } from './helpers.js';

let ctx;
before(async () => {
  ctx = await startServer();
});
after(() => ctx.server.close());

const ORIGIN = () => ({ origin: ctx.base });
const person = async (name, role = 'attendee') => {
  const c = client(ctx.base);
  const me = await signUp(c, name, role);
  return { c, ...me };
};
const application = (over = {}) => ({
  brand_name: 'Amani Collective',
  about: 'We run small, friendly workshops and food walks around Nairobi.',
  event_types: 'Workshops',
  instagram_url: '@amanicollective',
  ...over,
});

describe('who can do what', () => {
  it('tells the page the role: attendee by default, and nothing for a signed-out visitor', async () => {
    const a = await person('Plain');
    assert.equal((await a.c.get('/api/auth/me')).json.user.role, 'attendee');
    const h = await person('Hosty', 'organizer');
    assert.equal((await h.c.get('/api/auth/me')).json.user.role, 'organizer');
    assert.equal((await client(ctx.base).get('/api/auth/me')).json.user, null);
  });

  it('puts the role in the sign-in answer too, so the header is right without a reload', async () => {
    const h = await person('Signin', 'organizer');
    const res = await client(ctx.base).post('/api/auth/login', { email: h.email, password: 'correct horse battery' }, ORIGIN());
    assert.equal(res.json.user.role, 'organizer');
  });

  it('keeps attendees out of everything a host does, with a message that says what to do', async () => {
    const a = await person('Guesty');
    for (const [method, url, body] of [
      ['post', '/api/organizer/events', eventBody()],
      ['get', '/api/organizer/summary'],
      ['get', '/api/organizer/events'],
      ['get', '/api/organizer/profile'],
      ['put', '/api/organizer/profile', { display_name: 'Sneaky Events' }],
    ]) {
      const res = await a.c[method](url, body, ORIGIN());
      assert.equal(res.status, 403, `${method} ${url}`);
      assert.equal(res.json.code, 'role_required');
      assert.match(res.json.detail, /Apply to host events/);
    }
    const photo = await a.c.upload('/api/organizer/images', PNG, 'image/png');
    assert.equal(photo.status, 403);
  });

  it('asks signed-out visitors to sign in, not to apply', async () => {
    const res = await client(ctx.base).post('/api/organizer/events', eventBody(), ORIGIN());
    assert.equal(res.status, 401);
  });

  it('lets organizers and admins host', async () => {
    for (const role of ['organizer', 'admin']) {
      const h = await person(`Host${role}`, role);
      const res = await h.c.post('/api/organizer/events', eventBody(), ORIGIN());
      assert.equal(res.status, 201, role);
    }
  });

  it('never takes a role from what the browser sends', async () => {
    const c = client(ctx.base);
    const reg = await c.post('/api/auth/register', { email: 'sneaky@example.com', password: 'correct horse battery', first_name: 'Sneaky', role: 'admin', is_admin: true }, ORIGIN());
    assert.equal(reg.status, 201);
    assert.equal(reg.json.user.role, 'attendee');
    const put = await c.put('/api/profile', { first_name: 'Sneaky', role: 'admin' }, ORIGIN());
    assert.equal(put.status, 200);
    assert.equal((await c.get('/api/auth/me')).json.user.role, 'attendee');
    assert.equal((await c.get('/api/admin/overview')).status, 403);
  });
});

describe('asking to become a host', () => {
  it('needs an account', async () => {
    assert.equal((await client(ctx.base).get('/api/application')).status, 401);
    assert.equal((await client(ctx.base).post('/api/application', application(), ORIGIN())).status, 401);
  });

  it('starts with nothing, then keeps one request waiting', async () => {
    const a = await person('Hopeful');
    const first = await a.c.get('/api/application');
    assert.deepEqual(first.json, { role: 'attendee', application: null });
    const sent = await a.c.post('/api/application', application(), ORIGIN());
    assert.equal(sent.status, 201);
    assert.equal(sent.json.application.status, 'pending');
    assert.equal(sent.json.application.instagram_url, 'https://instagram.com/amanicollective');
    assert.equal((await a.c.get('/api/application')).json.application.status, 'pending');
    const again = await a.c.post('/api/application', application(), ORIGIN());
    assert.equal(again.status, 409);
    assert.equal(again.json.code, 'application_pending');
    assert.equal((await a.c.post('/api/organizer/events', eventBody(), ORIGIN())).status, 403); // still waiting
  });

  it('shows what is wrong next to each field', async () => {
    const a = await person('Careless');
    const res = await a.c.post('/api/application', { brand_name: 'A', about: 'Short', website_url: 'http://not-secure.example', phone: 'abc' }, ORIGIN());
    assert.equal(res.status, 400);
    assert.deepEqual(Object.keys(res.json.fields).sort(), ['about', 'brand_name', 'phone', 'website_url']);
  });

  it('turns away someone who can already host', async () => {
    const h = await person('Already', 'organizer');
    const res = await h.c.post('/api/application', application(), ORIGIN());
    assert.equal(res.status, 409);
    assert.equal(res.json.code, 'already_organizer');
  });
});

describe('the admin area', () => {
  it('is closed to attendees and organizers, and to anyone signed out', async () => {
    const a = await person('Nosy');
    const h = await person('Nosyhost', 'organizer');
    const id = '00000000-0000-4000-8000-000000000000';
    for (const who of [a, h]) {
      for (const [method, url, body] of [
        ['get', '/api/admin/overview'],
        ['get', '/api/admin/applications'],
        ['post', `/api/admin/applications/${id}/review`, { decision: 'approved' }],
        ['get', '/api/admin/users'],
        ['post', `/api/admin/users/${id}/role`, { role: 'organizer' }],
        ['get', '/api/admin/activity'],
      ]) {
        const res = await who.c[method](url, body, ORIGIN());
        assert.equal(res.status, 403, `${method} ${url}`);
        assert.equal(res.json.code, 'role_required');
      }
    }
    assert.equal((await client(ctx.base).get('/api/admin/overview')).status, 401);
  });

  it('reviews a request: a reason is needed to reject, and the applicant sees it', async () => {
    const admin = await person('Boss', 'admin');
    const a = await person('Applicant');
    const { json } = await a.c.post('/api/application', application({ brand_name: 'Rejected Rooftops' }), ORIGIN());
    const id = json.application.id;

    const waiting = await admin.c.get('/api/admin/applications');
    const mine = waiting.json.applications.find((x) => x.id === id);
    assert.equal(mine.email, a.email);
    assert.equal(mine.first_name, 'Applicant');

    const noNote = await admin.c.post(`/api/admin/applications/${id}/review`, { decision: 'rejected' }, ORIGIN());
    assert.equal(noNote.status, 400);
    assert.ok(noNote.json.fields.note);

    const bad = await admin.c.post(`/api/admin/applications/${id}/review`, { decision: 'maybe' }, ORIGIN());
    assert.equal(bad.status, 400);

    const done = await admin.c.post(`/api/admin/applications/${id}/review`, { decision: 'rejected', note: 'Add a link to past events.' }, ORIGIN());
    assert.equal(done.json.application.status, 'rejected');
    const seen = (await a.c.get('/api/application')).json.application;
    assert.equal(seen.status, 'rejected');
    assert.equal(seen.admin_note, 'Add a link to past events.');
    assert.equal((await a.c.get('/api/auth/me')).json.user.role, 'attendee');

    const twice = await admin.c.post(`/api/admin/applications/${id}/review`, { decision: 'approved' }, ORIGIN());
    assert.equal(twice.status, 409);
    assert.equal(twice.json.code, 'already_reviewed');

    const retry = await a.c.post('/api/application', application({ brand_name: 'Better Rooftops' }), ORIGIN());
    assert.equal(retry.status, 201); // a new request after a rejection
  });

  it('approving makes an organizer with a host page, who can then publish an event', async () => {
    const admin = await person('Approver', 'admin');
    const a = await person('Chosen');
    const id = (await a.c.post('/api/application', application({ brand_name: 'Chosen Nights' }), ORIGIN())).json.application.id;
    const done = await admin.c.post(`/api/admin/applications/${id}/review`, { decision: 'approved', note: 'Welcome!' }, ORIGIN());
    assert.equal(done.json.application.status, 'approved');

    assert.equal((await a.c.get('/api/auth/me')).json.user.role, 'organizer');
    const profile = (await a.c.get('/api/organizer/profile')).json.profile;
    assert.equal(profile.display_name, 'Chosen Nights');
    assert.equal((await client(ctx.base).get(`/api/hosts/${profile.id}`)).status, 200); // the host page is live
    assert.equal((await a.c.post('/api/organizer/events', eventBody(), ORIGIN())).status, 201);
    assert.equal((await a.c.post('/api/application', application(), ORIGIN())).json.code, 'already_organizer');
  });

  it('finds people, and makes or removes organizers, but never an admin and never yourself', async () => {
    const admin = await person('Roler', 'admin');
    const other = await person('Otheradmin', 'admin');
    const a = await person('Promoted');
    const found = await admin.c.get('/api/admin/users?q=promoted');
    assert.deepEqual(found.json.users.map((u) => [u.email, u.role]), [[a.email, 'attendee']]);

    assert.equal((await admin.c.post(`/api/admin/users/${a.user.id}/role`, { role: 'organizer' }, ORIGIN())).json.role, 'organizer');
    assert.equal((await a.c.post('/api/organizer/events', eventBody(), ORIGIN())).status, 201);

    assert.equal((await admin.c.post(`/api/admin/users/${admin.user.id}/role`, { role: 'attendee' }, ORIGIN())).json.code, 'cannot_change_self');
    assert.equal((await admin.c.post(`/api/admin/users/${other.user.id}/role`, { role: 'attendee' }, ORIGIN())).json.code, 'cannot_change_admin');
    assert.equal((await admin.c.post(`/api/admin/users/${a.user.id}/role`, { role: 'admin' }, ORIGIN())).status, 400);
    assert.equal((await admin.c.post('/api/admin/users/nobody-here/role', { role: 'organizer' }, ORIGIN())).status, 404);

    // Taking it away stops them hosting, but their event stays on the site.
    const eventId = (await a.c.get('/api/organizer/events')).json.events[0].id;
    assert.equal((await admin.c.post(`/api/admin/users/${a.user.id}/role`, { role: 'attendee' }, ORIGIN())).json.role, 'attendee');
    assert.equal((await a.c.post('/api/organizer/events', eventBody(), ORIGIN())).status, 403);
    assert.equal((await a.c.get(`/api/organizer/events/${eventId}`)).status, 403);
    assert.equal((await client(ctx.base).get(`/api/events/${eventId}`)).status, 200);
  });

  it('shows the numbers and keeps a log of what admins did', async () => {
    const admin = await person('Counter', 'admin');
    const a = await person('Logged');
    const id = (await a.c.post('/api/application', application(), ORIGIN())).json.application.id;
    await admin.c.post(`/api/admin/applications/${id}/review`, { decision: 'approved' }, ORIGIN());
    const { overview } = (await admin.c.get('/api/admin/overview')).json;
    for (const key of ['users', 'organizers', 'admins', 'pending_applications', 'events', 'upcoming_events', 'confirmed_bookings', 'tickets']) assert.equal(typeof overview[key], 'number', key);
    assert.ok(overview.users >= 2);
    const { activity } = (await admin.c.get('/api/admin/activity')).json;
    const entry = activity.find((x) => x.action === 'application_approved' && x.target_email === a.email);
    assert.equal(entry.admin_email, admin.email);
    const filtered = await admin.c.get('/api/admin/applications?status=approved');
    assert.ok(filtered.json.applications.every((x) => x.status === 'approved'));
    assert.equal((await admin.c.get('/api/admin/applications?status=bogus')).status, 400);
  });
});

describe('my profile', () => {
  it('needs an account', async () => {
    for (const [method, url] of [['get', '/api/profile'], ['put', '/api/profile'], ['post', '/api/profile/password'], ['post', '/api/profile/email'], ['del', '/api/profile/picture']]) {
      assert.equal((await client(ctx.base)[method](url, {}, ORIGIN())).status, 401, url);
    }
  });

  it('shows my details, and saves a changed name, phone and town or area', async () => {
    const a = await person('Profiler');
    const first = (await a.c.get('/api/profile')).json;
    assert.equal(first.profile.email, a.email);
    assert.equal(first.profile.location, null);
    assert.equal(first.capabilities.email_change, false); // the demo has no email service

    const saved = await a.c.put('/api/profile', { first_name: 'Prof', last_name: 'Iler', phone_number: '0712 345 678', location: ' Kilimani, Nairobi ' }, ORIGIN());
    assert.equal(saved.status, 200);
    assert.equal(saved.json.profile.location, 'Kilimani, Nairobi');
    assert.equal(saved.json.profile.phone_number, '0712 345 678');
    const me = (await a.c.get('/api/auth/me')).json.user;
    assert.equal(me.first_name, 'Prof'); // the header shows the new name
    assert.equal((await a.c.put('/api/profile', { first_name: 'Prof' }, ORIGIN())).json.profile.location, null); // leaving it empty clears it
  });

  it('shows what is wrong next to the field', async () => {
    const a = await person('Fieldy');
    const res = await a.c.put('/api/profile', { first_name: '', phone_number: 'call me', location: 'x'.repeat(81) }, ORIGIN());
    assert.equal(res.status, 400);
    assert.deepEqual(Object.keys(res.json.fields).sort(), ['first_name', 'location', 'phone_number']);
  });

  it('keeps one person’s details apart from another’s', async () => {
    const a = await person('Alpha');
    const b = await person('Bravo');
    await a.c.put('/api/profile', { first_name: 'Alpha', location: 'Mombasa' }, ORIGIN());
    assert.equal((await b.c.get('/api/profile')).json.profile.location, null);
  });

  it('takes a real JPEG or PNG as a picture, serves it, forgets the old one and can remove it', async () => {
    const a = await person('Picture');
    const one = await a.c.upload('/api/profile/picture', PNG, 'image/png');
    assert.equal(one.status, 200);
    const url1 = one.json.profile.profile_picture_url;
    assert.match(url1, /^\/uploads\/[0-9a-f-]{36}\.png$/);
    assert.equal((await client(ctx.base).get(url1)).status, 200);

    const two = await a.c.upload('/api/profile/picture', JPEG, 'image/jpeg');
    assert.match(two.json.profile.profile_picture_url, /\.jpg$/);
    assert.equal((await client(ctx.base).get(url1)).status, 404); // the old picture is gone

    assert.equal((await a.c.del('/api/profile/picture', ORIGIN())).status, 204);
    assert.equal((await a.c.get('/api/profile')).json.profile.profile_picture_url, null);
    assert.equal((await client(ctx.base).get(two.json.profile.profile_picture_url)).status, 404);
  });

  it('refuses a file that only says it is a picture', async () => {
    const a = await person('Liar');
    const res = await a.c.upload('/api/profile/picture', Buffer.from('<svg onload=alert(1)></svg>'.padEnd(40, ' ')), 'image/png');
    assert.equal(res.status, 400);
  });

  it('changes the password only for someone who knows the current one, and signs out other devices', async () => {
    const a = await person('Pass');
    const other = client(ctx.base);
    await other.post('/api/auth/login', { email: a.email, password: 'correct horse battery' }, ORIGIN());
    assert.ok((await other.get('/api/auth/me')).json.user);

    const wrong = await a.c.post('/api/profile/password', { current_password: 'not it at all', new_password: 'a brand new password' }, ORIGIN());
    assert.equal(wrong.status, 400);
    assert.ok(wrong.json.fields.current_password);
    const weak = await a.c.post('/api/profile/password', { current_password: 'correct horse battery', new_password: 'short' }, ORIGIN());
    assert.ok(weak.json.fields.new_password);

    assert.equal((await a.c.post('/api/profile/password', { current_password: 'correct horse battery', new_password: 'a brand new password' }, ORIGIN())).status, 204);
    assert.ok((await a.c.get('/api/auth/me')).json.user, 'this device stays signed in');
    assert.equal((await other.get('/api/auth/me')).json.user, null, 'the other device is signed out');
    assert.equal((await client(ctx.base).post('/api/auth/login', { email: a.email, password: 'correct horse battery' }, ORIGIN())).status, 401);
    assert.equal((await client(ctx.base).post('/api/auth/login', { email: a.email, password: 'a brand new password' }, ORIGIN())).status, 200);
  });

  it('says plainly that the demo cannot change an email address, instead of pretending', async () => {
    const a = await person('Mailer');
    const res = await a.c.post('/api/profile/email', { email: 'new@example.com', password: 'correct horse battery' }, ORIGIN());
    assert.equal(res.status, 409);
    assert.equal(res.json.code, 'email_change_unavailable');
    assert.equal((await a.c.get('/api/auth/me')).json.user.email, a.email);
  });
});

describe('the demo', () => {
  it('has an admin to sign in as, a host, and one request already waiting', async () => {
    const demo = await startServer({ demo: true });
    try {
      const admin = client(demo.base);
      const login = await admin.post('/api/auth/login', { email: 'admin@demo.test', password: 'demo-admin-pass' }, { origin: demo.base });
      assert.equal(login.json.user.role, 'admin');
      const waiting = (await admin.get('/api/admin/applications')).json.applications;
      assert.equal(waiting.length, 1);
      assert.equal(waiting[0].brand_name, 'Wanjiru Bakes');
      const host = client(demo.base);
      assert.equal((await host.post('/api/auth/login', { email: 'host@demo.test', password: 'demo-host-pass' }, { origin: demo.base })).json.user.role, 'organizer');
    } finally {
      demo.server.close();
    }
  });
});
