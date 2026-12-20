// Categories (current names, older names) and saved events, over HTTP against the in-memory store.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CATEGORIES, canonicalCategory, sameCategory } from '../src/categories.js';
import { client, eventBody, inDays, signUp, startServer } from './helpers.js';

describe('categories: names', () => {
  it('maps older names onto the current ones and leaves unknown text alone', () => {
    assert.equal(canonicalCategory('Art & culture'), 'Arts & Culture');
    assert.equal(canonicalCategory('outdoors'), 'Sports & Outdoors');
    assert.equal(canonicalCategory('  music '), 'Music');
    assert.equal(canonicalCategory('Something else'), 'Something else');
    assert.equal(canonicalCategory(''), null);
    assert.equal(canonicalCategory(null), null);
    assert.ok(sameCategory('Art & culture', 'arts & culture'));
    assert.ok(!sameCategory('Music', 'Nightlife'));
    assert.ok(!sameCategory(null, 'Music'));
  });

  it('every current category maps to itself', () => {
    for (const c of CATEGORIES) assert.equal(canonicalCategory(c), c);
  });
});

let ctx;
let host;
let guest;
let other;
before(async () => {
  ctx = await startServer();
  host = client(ctx.base);
  guest = client(ctx.base);
  other = client(ctx.base);
  await signUp(host, 'Host', 'organizer');
  await signUp(guest, 'Guest');
  await signUp(other, 'Other', 'organizer');
});
after(() => ctx.server.close());

describe('categories: through the API', () => {
  it('saves an older category name under its current name', async () => {
    const res = await host.post('/api/organizer/events', eventBody({ category: 'Art & culture', title: 'Old name' }));
    assert.equal(res.status, 201);
    assert.equal(res.json.event.category, 'Arts & Culture');
  });

  it('accepts every current category and refuses an unknown one with a field message', async () => {
    for (const category of CATEGORIES) {
      assert.equal((await host.post('/api/organizer/events', eventBody({ category }))).status, 201, category);
    }
    const bad = await host.post('/api/organizer/events', eventBody({ category: 'Parties' }));
    assert.equal(bad.status, 400);
    assert.ok(bad.json.fields.category);
    const { category, ...noCategory } = eventBody();
    const missing = await host.post('/api/organizer/events', noCategory);
    assert.equal(missing.status, 400);
    assert.ok(missing.json.fields.category);
  });

  it('finds an event by either spelling of its category, and reports when it was added', async () => {
    const a = await guest.get('/api/events?category=' + encodeURIComponent('Arts & Culture'));
    const b = await guest.get('/api/events?category=' + encodeURIComponent('Art & culture'));
    assert.ok(a.json.events.length >= 1);
    assert.deepEqual(a.json.events.map((e) => e.id).sort(), b.json.events.map((e) => e.id).sort());
    assert.ok(a.json.events.every((e) => e.category === 'Arts & Culture'));
    assert.ok(a.json.events.every((e) => !Number.isNaN(Date.parse(e.created_at))));
  });
});

describe('saved events', () => {
  let a;
  let b;
  before(async () => {
    a = (await host.post('/api/organizer/events', eventBody({ title: 'Save me A' }))).json.event;
    b = (await host.post('/api/organizer/events', eventBody({ title: 'Save me B' }))).json.event;
  });

  it('needs a signed-in person for every call', async () => {
    const anon = client(ctx.base);
    assert.equal((await anon.get('/api/saved')).status, 401);
    assert.equal((await anon.put(`/api/saved/${a.id}`)).status, 401);
    assert.equal((await anon.del(`/api/saved/${a.id}`)).status, 401);
  });

  it('saves, lists newest first, ignores repeats and removes', async () => {
    assert.deepEqual((await guest.get('/api/saved')).json.event_ids, []);
    assert.equal((await guest.put(`/api/saved/${a.id}`)).status, 200);
    assert.equal((await guest.put(`/api/saved/${a.id}`)).status, 200); // again: still fine
    await new Promise((r) => setTimeout(r, 5));
    assert.equal((await guest.put(`/api/saved/${b.id}`)).json.saved, true);
    assert.deepEqual((await guest.get('/api/saved')).json.event_ids, [b.id, a.id]);
    assert.equal((await guest.del(`/api/saved/${a.id}`)).status, 204);
    assert.equal((await guest.del(`/api/saved/${a.id}`)).status, 204); // nothing left to remove: still fine
    assert.deepEqual((await guest.get('/api/saved')).json.event_ids, [b.id]);
  });

  it('keeps each person’s list to themselves', async () => {
    assert.deepEqual((await other.get('/api/saved')).json.event_ids, []);
    assert.deepEqual((await host.get('/api/saved')).json.event_ids, []);
  });

  it('says so for an event that does not exist or an id that is not an id', async () => {
    assert.equal((await guest.put('/api/saved/00000000-0000-4000-8000-000000000000')).status, 404);
    assert.equal((await guest.put('/api/saved/%20')).status, 400);
  });

  it('drops an event from the list when the event is deleted', async () => {
    const made = (await host.post('/api/organizer/events', eventBody({ title: 'Temporary', price: 0, max_attendees: null, start_date: inDays(2), end_date: inDays(2, 2) }))).json.event;
    assert.equal((await other.put(`/api/saved/${made.id}`)).status, 200);
    assert.ok((await other.get('/api/saved')).json.event_ids.includes(made.id));
    assert.equal((await host.del(`/api/organizer/events/${made.id}`)).status, 204);
    assert.ok(!(await other.get('/api/saved')).json.event_ids.includes(made.id));
  });
});
