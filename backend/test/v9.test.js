// v9: following hosts, the host directory and page (past events, approved badge), Featured / Trending / For you / Near you,
// and where images may come from. Uses the in-memory store; the same rules are checked in the database by test/sql.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { client, eventBody, inDays, signUp, startServer } from './helpers.js';
import { buildHome, placeWords } from '../src/home.js';
import { imageAllowed, imageSources } from '../src/images.js';
import { createMemoryStore } from '../src/store/memory.js';

const ev = (id, over = {}) => ({ id, title: id, category: 'Music', location: 'Westlands, Nairobi', start_date: inDays(3), end_date: inDays(3, 2), sold_out: false, ...over });
const up = (id, over = {}, host_id = null) => ({ event: ev(id, over), host_id });
const noSignals = { signed_in: false, saved: [], booked: [], follows: [], location: null };

describe('home lists (pure)', () => {
  it('keeps place words and drops filler', () => {
    assert.deepEqual(placeWords('Westlands, Nairobi Kenya'), ['westlands', 'nairobi']);
    assert.deepEqual(placeWords(null), []);
  });

  it('Featured follows the admin’s order and skips events that are gone', () => {
    const home = buildHome({ upcoming: [up('a'), up('b'), up('c')], featured: ['c', 'gone', 'a'], signals: noSignals });
    assert.deepEqual(home.featured.map((x) => x.event.id), ['c', 'a']);
  });

  it('Trending is ranked by tickets this week and leaves out sold-out events', () => {
    const home = buildHome({ upcoming: [up('a'), up('b'), up('c', { sold_out: true })], trending: [{ event_id: 'a', tickets: 2 }, { event_id: 'b', tickets: 9 }, { event_id: 'c', tickets: 50 }, { event_id: 'x', tickets: 5 }], signals: noSignals });
    assert.deepEqual(home.trending.map((x) => [x.event.id, x.booked_this_week]), [['b', 9], ['a', 2]]);
  });

  it('For you is empty when signed out, and says the person is signed in when they are', () => {
    assert.deepEqual(buildHome({ upcoming: [up('a')], signals: noSignals }).for_you, { signed_in: false, items: [] });
    assert.equal(buildHome({ upcoming: [up('a')], signals: { ...noSignals, signed_in: true } }).for_you.signed_in, true);
  });

  it('For you puts followed hosts first, then categories the person has booked, and never repeats booked or saved events', () => {
    const upcoming = [up('music1', { category: 'Music' }), up('art1', { category: 'Art' }, 'h1'), up('art2', { category: 'Art' }), up('food1', { category: 'Food' }), up('booked', { category: 'Music' }), up('saved', { category: 'Food' })];
    const home = buildHome({ upcoming, signals: { signed_in: true, saved: ['saved'], booked: [{ event_id: 'booked', category: 'Music' }], follows: ['h1'], location: null } });
    assert.deepEqual(home.for_you.items.map((i) => i.event.id), ['art1', 'music1', 'food1']);
    assert.equal(home.for_you.items[0].reason, 'From a host you follow');
    assert.equal(home.for_you.items[1].reason, 'More Music');
  });

  it('Near you matches the town in the profile against the place written on the event', () => {
    const upcoming = [up('a', { location: 'Westlands, Nairobi' }), up('b', { location: 'Diani Beach, Kwale' }), up('c', { location: 'Karen, Nairobi' }), up('d', { location: 'Kilimani, Nairobi', sold_out: true })];
    const home = buildHome({ upcoming, signals: { ...noSignals, signed_in: true, location: 'Karen, Nairobi' } });
    assert.deepEqual(home.near_you.items.map((i) => i.event.id), ['c', 'a']);
    assert.equal(home.near_you.location, 'Karen, Nairobi');
    assert.deepEqual(buildHome({ upcoming, signals: { ...noSignals, signed_in: true, location: null } }).near_you.items, []);
  });

  it('shows at most eight in each list', () => {
    const upcoming = Array.from({ length: 12 }, (_, i) => up(`e${i}`));
    const trending = upcoming.map((u, i) => ({ event_id: u.event.id, tickets: i + 1 }));
    assert.equal(buildHome({ upcoming, trending, signals: noSignals }).trending.length, 8);
  });
});

describe('where images may come from', () => {
  const config = { supabase: { url: 'https://abc.supabase.co' }, imageHosts: ['images.example.com', '*.cdn.example.org'] };

  it('accepts nothing, uploads here, this project’s public storage and listed hosts', () => {
    for (const ok of [null, '', '/uploads/0b6b2f0a-6a52-4f2e-8d9e-3a1f6f7c1a11.png', 'https://abc.supabase.co/storage/v1/object/public/event-images/u/1.jpg', 'https://images.example.com/a.jpg', 'https://x.cdn.example.org/a.jpg']) assert.equal(imageAllowed(ok, config), true, String(ok));
  });

  it('refuses everything else', () => {
    for (const bad of ['https://tracker.example.net/p.gif', 'http://images.example.com/a.jpg', 'https://abc.supabase.co/rest/v1/events', 'https://other.supabase.co/storage/v1/object/public/x/1.jpg', 'https://cdn.example.org/a.jpg', 'https://evil.com/?https://images.example.com/a.jpg', 'https://images.example.com.evil.com/a.jpg', '/uploads/../x', 'javascript:alert(1)', 'not a url']) assert.equal(imageAllowed(bad, config), false, bad);
    assert.equal(imageAllowed('https://abc.supabase.co/storage/v1/object/public/x.jpg', { supabase: { url: '' }, imageHosts: [] }), false);
  });

  it('turns the same rules into the page’s image-source list', () => {
    assert.deepEqual(imageSources(config), ["'self'", 'data:', 'https://abc.supabase.co', 'https://images.example.com', 'https://*.cdn.example.org']);
    assert.deepEqual(imageSources({ supabase: { url: '' }, imageHosts: [] }), ["'self'", 'data:']);
  });
});

describe('v9 API', () => {
  let ctx;
  let admin;
  let host;
  let fan;
  let anon;
  let hostId;
  before(async () => {
    ctx = await startServer({ imageHosts: ['images.example.com'] });
    anon = client(ctx.base);
    admin = client(ctx.base);
    host = client(ctx.base);
    fan = client(ctx.base);
    await signUp(admin, 'Admin', 'admin');
    hostId = (await signUp(host, 'Host', 'organizer')).user.id;
    await signUp(fan, 'Fan');
    assert.equal((await host.put('/api/organizer/profile', { display_name: 'Amani Events' })).status, 200);
    assert.equal((await host.post('/api/organizer/events', eventBody({ title: 'Garden Party', location: 'Karen, Nairobi', price: 0, max_attendees: 10 }))).status, 201);
  });
  after(() => ctx.server.close());

  it('images: the page may only load images from this site, the project’s storage and listed hosts', async () => {
    const csp = (await anon.get('/')).headers.get('content-security-policy');
    assert.match(csp, /img-src 'self' data: https:\/\/images\.example\.com;/);
    assert.ok(!/img-src[^;]*https:(;| )/.test(csp.replace('https://images.example.com', '')));
  });

  it('images: a link from a site that is not allowed is refused on events and host pages, but one from IMAGE_HOSTS works', async () => {
    const bad = await host.post('/api/organizer/events', eventBody({ image_url: 'https://tracker.example.net/p.png' }));
    assert.equal(bad.status, 400);
    assert.ok(bad.json.fields.image_url);
    assert.equal((await host.post('/api/organizer/events', eventBody({ title: 'Listed host photo', image_url: 'https://images.example.com/p.png' }))).status, 201);
    for (const field of ['logo_url', 'cover_url']) {
      const res = await host.put('/api/organizer/profile', { display_name: 'Amani Events', [field]: 'https://tracker.example.net/p.png' });
      assert.equal(res.status, 400, field);
      assert.ok(res.json.fields[field]);
    }
  });

  it('images: a link that was already saved can stay when the event is edited, but cannot be swapped for another disallowed one', async () => {
    // Server A allows images.example.com and saves the event; server B (same data) no longer lists that host.
    const shared = createMemoryStore({ demo: false });
    const a = await startServer({ store: shared, imageHosts: ['images.example.com'] });
    const b = await startServer({ store: shared });
    try {
      const hostA = client(a.base);
      const { email } = await signUp(hostA, 'Keeper', 'organizer');
      const made = await hostA.post('/api/organizer/events', eventBody({ title: 'Keeps its photo', image_url: 'https://images.example.com/p.png' }));
      assert.equal(made.status, 201);
      const hostB = client(b.base);
      assert.equal((await hostB.post('/api/auth/login', { email, password: 'correct horse battery' }, { origin: b.base })).status, 200);
      const same = await hostB.put(`/api/organizer/events/${made.json.event.id}`, eventBody({ title: 'Renamed', image_url: 'https://images.example.com/p.png' }));
      assert.equal(same.status, 200);
      assert.equal(same.json.event.image_url, 'https://images.example.com/p.png');
      const swapped = await hostB.put(`/api/organizer/events/${made.json.event.id}`, eventBody({ title: 'Renamed', image_url: 'https://images.example.com/other.png' }));
      assert.equal(swapped.status, 400);
      assert.ok(swapped.json.fields.image_url);
    } finally {
      a.server.close();
      b.server.close();
    }
  });

  it('follow: needs an account, is idempotent, and lists who you follow', async () => {
    assert.equal((await anon.put(`/api/follows/${hostId}`)).status, 401);
    assert.equal((await anon.get('/api/follows')).status, 401);
    assert.equal((await fan.put(`/api/follows/${hostId}`)).status, 200);
    assert.equal((await fan.put(`/api/follows/${hostId}`)).status, 200);
    assert.deepEqual((await fan.get('/api/follows')).json.host_ids, [hostId]);
  });

  it('follow: not yourself, not someone with no host page, not nonsense', async () => {
    const self = await host.put(`/api/follows/${hostId}`);
    assert.equal(self.status, 409);
    assert.equal(self.json.code, 'cannot_follow_self');
    assert.equal((await fan.put('/api/follows/00000000-0000-4000-8000-000000000000')).status, 404);
    assert.equal((await fan.put('/api/follows/not-an-id')).status, 404);
  });

  it('host page: shows the follower count and whether you follow, and the badge only once an admin approves', async () => {
    const asFan = (await fan.get(`/api/hosts/${hostId}`)).json;
    assert.equal(asFan.host.follower_count, 1);
    assert.equal(asFan.host.following, true);
    assert.equal(asFan.host.approved, false); // made by the test hook: like a host from before roles existed
    const asAnon = (await anon.get(`/api/hosts/${hostId}`)).json;
    assert.equal(asAnon.host.following, false);
    assert.ok(asAnon.events.length >= 1);
    assert.deepEqual(asAnon.past_events, []);
    assert.equal((await admin.post(`/api/admin/users/${hostId}/role`, { role: 'organizer' })).status, 200);
    assert.equal((await anon.get(`/api/hosts/${hostId}`)).json.host.approved, true);
  });

  it('follow: unfollowing removes it, and unfollowing again is fine', async () => {
    assert.equal((await fan.del(`/api/follows/${hostId}`)).status, 204);
    assert.equal((await fan.del(`/api/follows/${hostId}`)).status, 204);
    assert.deepEqual((await fan.get('/api/follows')).json.host_ids, []);
    assert.equal((await anon.get(`/api/hosts/${hostId}`)).json.host.follower_count, 0);
  });

  it('directory: lists hosts with a page and something coming up', async () => {
    const { hosts } = (await anon.get('/api/hosts')).json;
    const mine = hosts.find((h) => h.id === hostId);
    assert.ok(mine);
    assert.equal(mine.display_name, 'Amani Events');
    assert.equal(mine.approved, true);
    assert.ok(mine.upcoming >= 2);
    assert.deepEqual(Object.keys(mine).sort(), ['approved', 'display_name', 'followers', 'id', 'logo_url', 'upcoming']);
  });

  it('featured: only admins manage it, up to six, and it shows on the home lists', async () => {
    const events = (await anon.get('/api/events')).json.events;
    assert.ok(events.length >= 1);
    const id = events[0].id;
    for (const who of [anon, fan, host]) assert.ok([401, 403].includes((await who.post(`/api/admin/events/${id}/featured`, { featured: true })).status));
    assert.equal((await admin.post(`/api/admin/events/${id}/featured`, { featured: 'yes' })).status, 400);
    assert.equal((await admin.post('/api/admin/events/00000000-0000-4000-8000-000000000000/featured', { featured: true })).status, 404);
    assert.equal((await admin.post(`/api/admin/events/${id}/featured`, { featured: true })).json.featured, true);
    const list = (await admin.get('/api/admin/featured')).json.events;
    assert.equal(list[0].event.id, id);
    assert.equal(list[0].featured, true);
    assert.equal((await anon.get('/api/home')).json.featured[0].event.id, id);
    // Six at a time.
    const more = events.slice(1, 7);
    for (const e of more.slice(0, 5)) assert.equal((await admin.post(`/api/admin/events/${e.id}/featured`, { featured: true })).status, 200);
    if (more.length === 6) {
      const over = await admin.post(`/api/admin/events/${more[5].id}/featured`, { featured: true });
      assert.equal(over.status, 409);
      assert.equal(over.json.code, 'too_many_featured');
    }
    assert.equal((await admin.post(`/api/admin/events/${id}/featured`, { featured: false })).json.featured, false);
  });

  it('featured: the admin’s activity list records it', async () => {
    const { activity } = (await admin.get('/api/admin/activity')).json;
    assert.ok(activity.some((a) => a.action === 'event_featured'));
    assert.ok(activity.some((a) => a.action === 'event_unfeatured'));
  });

  it('home: public, with empty personal lists for a signed-out visitor', async () => {
    const res = await anon.get('/api/home');
    assert.equal(res.status, 200);
    assert.equal(res.json.for_you.signed_in, false);
    assert.deepEqual(res.json.for_you.items, []);
    assert.equal(res.json.near_you.location, null);
    assert.ok(Array.isArray(res.json.trending));
  });

  it('home: For you and Near you fill in from follows, bookings and the town in the profile', async () => {
    const f = client(ctx.base);
    await signUp(f, 'Local');
    assert.equal((await f.put(`/api/follows/${hostId}`)).status, 200);
    assert.equal((await f.put('/api/profile', { first_name: 'Local', last_name: 'Person', phone_number: null, location: 'Karen, Nairobi' })).status, 200);
    const home = (await f.get('/api/home')).json;
    assert.equal(home.for_you.signed_in, true);
    assert.ok(home.for_you.items.some((i) => i.event.title === 'Garden Party' && i.reason === 'From a host you follow'));
    assert.equal(home.near_you.location, 'Karen, Nairobi');
    assert.ok(home.near_you.items.some((i) => i.event.title === 'Garden Party'));
    assert.ok(home.near_you.items.every((i) => typeof i.event.requires_payment === 'boolean'));
  });

  it('home: Trending counts confirmed tickets and never shows who booked', async () => {
    const events = (await anon.get('/api/events')).json.events;
    const free = events.find((e) => e.title === 'Garden Party');
    const b = await fan.post(`/api/events/${free.id}/bookings`, { tickets: 2 });
    assert.equal(b.status, 201);
    const { trending } = (await anon.get('/api/home')).json;
    const hit = trending.find((t) => t.event.id === free.id);
    assert.ok(hit);
    assert.equal(hit.booked_this_week, 2);
    assert.deepEqual(Object.keys(hit).sort(), ['booked_this_week', 'event']);
  });
});

describe('v9 demo data', () => {
  let ctx;
  before(async () => {
    ctx = await startServer({ demo: true });
  });
  after(() => ctx.server.close());

  it('the demo host has an approved badge and past events on their page, and the past events are not on the home list', async () => {
    const c = client(ctx.base);
    const { hosts } = (await c.get('/api/hosts')).json;
    assert.equal(hosts.length, 1);
    assert.equal(hosts[0].approved, true);
    const page = (await c.get(`/api/hosts/${hosts[0].id}`)).json;
    assert.deepEqual(page.past_events.map((e) => e.id), ['sunday-bread-class', 'lakeside-poetry-evening']);
    assert.ok(page.events.every((e) => new Date(e.end_date) > new Date()));
    const listed = (await c.get('/api/events')).json.events.map((e) => e.id);
    assert.ok(!listed.includes('sunday-bread-class'));
  });
});
