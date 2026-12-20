// Host profiles: what a host publishes about themselves, shown on their events and on their own page.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { client, eventBody, PNG, signUp, startServer } from './helpers.js';
import { hostProfileInput } from '../src/validation.js';

let ctx;
let host;
let guest;
let other;
let anon;
before(async () => {
  ctx = await startServer();
  host = client(ctx.base);
  guest = client(ctx.base);
  other = client(ctx.base);
  anon = client(ctx.base);
  await signUp(host, 'Host', 'organizer');
  await signUp(guest, 'Guest');
  await signUp(other, 'Other', 'organizer');
});
after(() => ctx.server.close());

describe('host profile: validation', () => {
  const parse = (v) => hostProfileInput.safeParse({ display_name: 'Amani', ...v });

  it('turns a handle into a link on that site and keeps real links on the right site', () => {
    const ok = parse({ instagram_url: '@amani.events', facebook_url: 'https://www.facebook.com/amani', x_url: 'https://twitter.com/amani' });
    assert.ok(ok.success);
    assert.equal(ok.data.instagram_url, 'https://instagram.com/amani.events');
    assert.equal(ok.data.facebook_url, 'https://www.facebook.com/amani');
    assert.equal(ok.data.x_url, 'https://twitter.com/amani');
  });

  it('refuses links to other sites, plain http, script links and odd handles', () => {
    for (const bad of [
      { instagram_url: 'https://evil.example/x' },
      { instagram_url: 'https://instagram.com.evil.example/x' },
      { instagram_url: 'http://instagram.com/x' },
      { facebook_url: 'javascript:alert(1)' },
      { x_url: 'two words' },
      { website_url: 'http://example.com' },
      { website_url: 'example.com' },
      { logo_url: 'javascript:alert(1)' },
      { cover_url: 'http://example.com/a.png' },
      { contact_email: 'nope' },
      { contact_phone: 'call me' },
      { display_name: 'A' },
      { bio: 'x'.repeat(1001) },
    ]) assert.equal(parse(bad).success, false, JSON.stringify(bad));
  });

  it('treats empty fields as not set', () => {
    const r = parse({ bio: '  ', instagram_url: '', website_url: '', contact_email: '', contact_phone: '' });
    assert.ok(r.success);
    assert.equal(r.data.bio, null);
    assert.equal(r.data.instagram_url, null);
    assert.equal(r.data.website_url, null);
    assert.equal(r.data.contact_email, null);
  });
});

describe('host profile: API', () => {
  it('needs a signed-in person to read or change your own profile', async () => {
    assert.equal((await anon.get('/api/organizer/profile')).status, 401);
    assert.equal((await anon.put('/api/organizer/profile', { display_name: 'Nope' })).status, 401);
    assert.equal((await anon.del('/api/organizer/profile')).status, 401);
  });

  it('starts empty, saves, reads back and updates', async () => {
    assert.equal((await host.get('/api/organizer/profile')).json.profile, null);
    const saved = await host.put('/api/organizer/profile', {
      display_name: '  Amani Events ',
      bio: 'Small events in Nairobi.',
      instagram_url: '@amani',
      website_url: 'https://amani.example',
      contact_email: 'hello@amani.example',
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.profile.display_name, 'Amani Events');
    assert.equal(saved.json.profile.instagram_url, 'https://instagram.com/amani');
    assert.equal(saved.json.profile.facebook_url, null);
    assert.equal((await host.get('/api/organizer/profile')).json.profile.id, saved.json.profile.id);

    const again = await host.put('/api/organizer/profile', { display_name: 'Amani Events KE', bio: null });
    assert.equal(again.json.profile.display_name, 'Amani Events KE');
    assert.equal(again.json.profile.bio, null);
    assert.equal(again.json.profile.instagram_url, null, 'saving replaces the whole profile');
  });

  it('reports field problems next to the field', async () => {
    const res = await host.put('/api/organizer/profile', { display_name: 'A', instagram_url: 'https://evil.example', contact_email: 'x' });
    assert.equal(res.status, 400);
    assert.ok(res.json.fields.display_name);
    assert.ok(res.json.fields.instagram_url);
    assert.ok(res.json.fields.contact_email);
  });

  it('keeps one person’s profile separate from another’s', async () => {
    assert.equal((await other.get('/api/organizer/profile')).json.profile, null);
    await other.put('/api/organizer/profile', { display_name: 'Other Hosts' });
    assert.equal((await host.get('/api/organizer/profile')).json.profile.display_name, 'Amani Events KE');
  });

  it('removes the profile', async () => {
    assert.equal((await other.del('/api/organizer/profile')).status, 204);
    assert.equal((await other.del('/api/organizer/profile')).status, 204); // nothing left: still fine
    assert.equal((await other.get('/api/organizer/profile')).json.profile, null);
  });
});

describe('host profile: images', () => {
  it('forgets a replaced or removed picture', async () => {
    const first = (await host.upload('/api/organizer/images', PNG, 'image/png')).json.image_url;
    const second = (await host.upload('/api/organizer/images', PNG, 'image/png')).json.image_url;
    await host.put('/api/organizer/profile', { display_name: 'Pics', logo_url: first });
    assert.equal((await anon.get(first)).status, 200);
    await host.put('/api/organizer/profile', { display_name: 'Pics', logo_url: second });
    assert.equal((await anon.get(first)).status, 404, 'the replaced picture is gone');
    assert.equal((await anon.get(second)).status, 200);
    await host.del('/api/organizer/profile');
    assert.equal((await anon.get(second)).status, 404);
  });
});

describe('host page and event page', () => {
  let event;
  let hostId;
  before(async () => {
    await host.put('/api/organizer/profile', {
      display_name: 'Amani Events', bio: 'Small events.', instagram_url: '@amani', contact_email: 'hello@amani.example', cover_url: null,
    });
    hostId = (await host.get('/api/organizer/profile')).json.profile.id;
    event = (await host.post('/api/organizer/events', eventBody({ title: 'Hosted event' }))).json.event;
  });

  it('is public and lists the host’s coming events', async () => {
    const res = await anon.get(`/api/hosts/${hostId}`);
    assert.equal(res.status, 200);
    assert.equal(res.json.host.display_name, 'Amani Events');
    assert.equal(res.json.host.contact_email, 'hello@amani.example');
    assert.ok(res.json.events.some((e) => e.id === event.id));
    assert.ok(res.json.events.every((e) => typeof e.requires_payment === 'boolean'));
    assert.ok(!('organizer_id' in res.json.events[0]));
  });

  it('is a 404 for a host with no profile, an unknown id or a bad id', async () => {
    const guestId = (await guest.get('/api/auth/me')).json.user.id;
    assert.equal((await anon.get(`/api/hosts/${guestId}`)).status, 404);
    assert.equal((await anon.get('/api/hosts/00000000-0000-4000-8000-000000000000')).status, 404);
    assert.equal((await anon.get('/api/hosts/%20')).status, 400);
  });

  it('shows the host on their event, and nothing when there is no profile', async () => {
    const withHost = (await anon.get(`/api/events/${event.id}`)).json.event;
    assert.deepEqual(withHost.host, { id: hostId, name: 'Amani Events', logo_url: null });
    assert.ok(!('organizer_id' in withHost));

    const bare = (await other.post('/api/organizer/events', eventBody({ title: 'No profile' }))).json.event;
    assert.equal((await anon.get(`/api/events/${bare.id}`)).json.event.host, null);
  });

  it('does not add the host to the event list (the list stays light)', async () => {
    const list = (await anon.get('/api/events')).json.events;
    assert.ok(list.length > 0);
    assert.ok(list.every((e) => !('host' in e)));
  });

  it('drops the host card once the profile is removed, but keeps the event', async () => {
    await host.del('/api/organizer/profile');
    const after = await anon.get(`/api/events/${event.id}`);
    assert.equal(after.status, 200);
    assert.equal(after.json.event.host, null);
    assert.equal((await anon.get(`/api/hosts/${hostId}`)).status, 404);
  });
});

describe('host and event pages (HTML)', () => {
  let hostId;
  let eventId;
  before(async () => {
    await host.put('/api/organizer/profile', { display_name: 'Pages & "Quotes" <Hosts>', bio: 'We run <b>events</b>.', cover_url: null });
    hostId = (await host.get('/api/organizer/profile')).json.profile.id;
    eventId = (await host.post('/api/organizer/events', eventBody({ title: 'Page test event' }))).json.event.id;
  });
  const page = async (path) => {
    const res = await fetch(ctx.base + path);
    return { status: res.status, html: await res.text() };
  };

  it('serves the host page with its name and description in the page head, escaped', async () => {
    const { status, html } = await page(`/hosts/${hostId}`);
    assert.equal(status, 200);
    assert.match(html, /<title>Pages &amp; &quot;Quotes&quot; &lt;Hosts&gt; \| digi<\/title>/);
    assert.match(html, /property="og:description" content="We run &lt;b&gt;events&lt;\/b&gt;\."/);
    assert.match(html, /"@type":"Organization"/);
    assert.ok(!html.includes('<b>events</b>'));
  });

  it('shares the brand picture when a host or event has no photo of its own', async () => {
    const hostPage = (await page(`/hosts/${hostId}`)).html;
    assert.match(hostPage, /property="og:image" content="[^"]+\/assets\/brand\/app-icon-512\.png"/);
    assert.match(hostPage, /name="twitter:card" content="summary"/);
    const eventPage = (await page(`/events/${eventId}`)).html;
    assert.match(eventPage, /property="og:image" content="[^"]+\/assets\/brand\/app-icon-512\.png"/);
    assert.ok(!/"image":/.test(eventPage), 'structured data only names a real photo');
  });

  it('is a 404 page for a host without a profile or a bad id', async () => {
    assert.equal((await page('/hosts/00000000-0000-4000-8000-000000000000')).status, 404);
    assert.equal((await page('/hosts/a b')).status, 404);
    assert.equal((await page('/host.html')).status, 404);
  });
});
