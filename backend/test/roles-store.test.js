import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseStore } from '../src/store/supabase.js';

// The Supabase store's roles, applications, admin and profile code, run against a fake Supabase (no network).
// It proves the requests we send and how errors are turned into messages. The rules themselves
// (who may do what) are proved against a real Postgres in test/sql/roles.test.js.
const URL_ = 'https://demo-project.supabase.co';
const KEY = 'sb_publishable_test_key';
const TOKEN = 'user-access-token';
const ctx = { user: { id: 'user-1', email: 'me@example.com', first_name: 'Me', last_name: 'Person' }, token: TOKEN };

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const dbRaise = (message, code = 'P0001') => json(400, { code, message });
const SESSION = { access_token: 'x', token_type: 'bearer', expires_in: 3600, expires_at: 9999999999, refresh_token: 'r', user: { id: 'user-1', aud: 'authenticated', email: 'me@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const safeParse = (text) => { try { return JSON.parse(text); } catch { return text; } };

function fake({ rpc = {}, profiles = () => json(200, []), authUser = () => json(200, { id: 'user-1', email: 'me@example.com' }), token = () => json(200, SESSION), storage = () => json(200, { Key: 'ok' }) } = {}) {
  const calls = [];
  async function fetchImpl(input, init = {}) {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers);
    const body = typeof init.body === 'string' ? safeParse(init.body) : init.body;
    calls.push({ method, path: url.pathname, query: url.search, authorization: headers.get('authorization'), prefer: headers.get('prefer'), body });
    const p = url.pathname;
    if (p.startsWith('/rest/v1/rpc/')) {
      const name = p.slice('/rest/v1/rpc/'.length);
      return rpc[name] ? rpc[name](body ?? {}) : json(404, { code: 'PGRST202', message: `Could not find the function public.${name} in the schema cache` });
    }
    if (p === '/rest/v1/profiles') return profiles(method, url, body);
    if (p === '/auth/v1/token') return token(body);
    if (p === '/auth/v1/user' && method === 'PUT') return authUser(body);
    if (p.startsWith('/storage/v1/object/')) return storage(method, p);
    return json(404, { message: `unhandled ${method} ${p}` });
  }
  return { fetchImpl, calls };
}
const make = (f) => createSupabaseStore({ url: URL_, key: KEY, fetchImpl: f.fetchImpl });
const failsWith = (promise, status, code) => assert.rejects(promise, (e) => (e.status === status && e.code === code ? true : assert.fail(`expected ${status} ${code}, got ${e.status} ${e.code}: ${e.message}`)));

const APP = { id: 'a1', user_id: 'user-1', brand_name: 'Amani', about: 'We run workshops around Nairobi.', event_types: null, website_url: null, instagram_url: null, phone: null, status: 'pending', admin_note: null, created_at: '2026-12-01T10:00:00Z', reviewed_at: null };

describe('supabase store: roles and applications', () => {
  it('asks the database for the role with the person’s own token, and fails clearly when setup is incomplete', async () => {
    const f = fake({ rpc: { my_role: () => json(200, 'organizer') } });
    assert.equal(await make(f).roles.mine(ctx), 'organizer');
    assert.equal(f.calls[0].authorization, `Bearer ${TOKEN}`);
    await failsWith(make(fake()).roles.mine(ctx), 503, 'setup_required');
  });

  it('reads my latest request: none yet, or the row', async () => {
    assert.equal(await make(fake({ rpc: { my_application: () => json(200, []) } })).application.mine(ctx), null);
    const got = await make(fake({ rpc: { my_application: () => json(200, [APP]) } })).application.mine(ctx);
    assert.equal(got.status, 'pending');
    assert.equal(got.brand_name, 'Amani');
    assert.equal('user_id' in got, false); // the applicant's own view carries no ids of other people
  });

  it('sends a request with the arguments the database function expects', async () => {
    const f = fake({ rpc: { apply_organizer: () => json(200, [APP]) } });
    const got = await make(f).application.apply(ctx, { brand_name: 'Amani', about: 'We run workshops around Nairobi.', event_types: 'Workshops', website_url: null, instagram_url: null, phone: null });
    assert.equal(got.id, 'a1');
    assert.deepEqual(f.calls[0].body, { _brand_name: 'Amani', _about: 'We run workshops around Nairobi.', _event_types: 'Workshops', _website_url: null, _instagram_url: null, _phone: null });
  });

  it('turns the database’s answers into messages a person can act on', async () => {
    const apply = (message) => make(fake({ rpc: { apply_organizer: () => dbRaise(message) } })).application.apply(ctx, { brand_name: 'Amani', about: 'x'.repeat(30) });
    await failsWith(apply('APPLICATION_PENDING'), 409, 'application_pending');
    await failsWith(apply('ALREADY_ORGANIZER'), 409, 'already_organizer');
    await failsWith(apply('TOO_MANY_APPLICATIONS'), 429, 'too_many_applications');
    await failsWith(apply('BAD_ABOUT'), 400, 'validation_error');
  });
});

describe('supabase store: admin', () => {
  it('refuses anyone the database says is not an admin', async () => {
    const f = fake({ rpc: { admin_overview: () => dbRaise('NOT_ADMIN', '42501'), admin_list_applications: () => dbRaise('NOT_ADMIN', '42501'), admin_set_role: () => dbRaise('NOT_ADMIN', '42501') } });
    const s = make(f);
    await failsWith(s.admin.overview(ctx), 403, 'role_required');
    await failsWith(s.admin.applications(ctx, {}), 403, 'role_required');
    await failsWith(s.admin.setRole(ctx, 'u2', 'organizer'), 403, 'role_required');
  });

  it('lists requests with the applicant, reviews them, and passes the note on', async () => {
    const row = { ...APP, email: 'a@example.com', first_name: 'Ann', last_name: 'Bee' };
    const f = fake({ rpc: { admin_list_applications: () => json(200, [row]), admin_review_application: () => json(200, [{ ...APP, status: 'rejected', admin_note: 'Add links.' }]) } });
    const s = make(f);
    const [one] = await s.admin.applications(ctx, { status: 'pending' });
    assert.deepEqual([one.email, one.first_name, one.user_id], ['a@example.com', 'Ann', 'user-1']);
    assert.deepEqual(f.calls[0].body, { _status: 'pending', _limit: 200 });
    const done = await s.admin.review(ctx, 'a1', { decision: 'rejected', note: 'Add links.' });
    assert.equal(done.admin_note, 'Add links.');
    assert.deepEqual(f.calls[1].body, { _id: 'a1', _decision: 'rejected', _note: 'Add links.' });
  });

  it('maps review and role errors', async () => {
    const review = (message) => make(fake({ rpc: { admin_review_application: () => dbRaise(message) } })).admin.review(ctx, 'a1', { decision: 'approved', note: null });
    await failsWith(review('ALREADY_REVIEWED'), 409, 'already_reviewed');
    await failsWith(review('APPLICATION_NOT_FOUND'), 404, 'not_found');
    await failsWith(review('NOTE_REQUIRED'), 400, 'validation_error');
    const role = (message) => make(fake({ rpc: { admin_set_role: () => dbRaise(message) } })).admin.setRole(ctx, 'u2', 'organizer');
    await failsWith(role('CANNOT_CHANGE_SELF'), 409, 'cannot_change_self');
    await failsWith(role('CANNOT_CHANGE_ADMIN'), 409, 'cannot_change_admin');
    await failsWith(role('USER_NOT_FOUND'), 404, 'not_found');
  });

  it('reads people, the overview and the activity log into plain numbers and rows', async () => {
    const f = fake({
      rpc: {
        admin_list_users: () => json(200, [{ id: 'u1', email: 'a@example.com', first_name: 'A', last_name: '', role: 'organizer' }]),
        admin_overview: () => json(200, [{ users: '12', organizers: 3, admins: 1, pending_applications: 2, events: 9, upcoming_events: 4, confirmed_bookings: 30, tickets: 41 }]),
        admin_activity: () => json(200, [{ id: 7, action: 'role_organizer', admin_email: 'x@example.com', target_email: 'a@example.com', detail: {}, created_at: '2026-12-02T10:00:00Z' }]),
      },
    });
    const s = make(f);
    assert.equal((await s.admin.users(ctx, { q: 'a' }))[0].role, 'organizer');
    assert.deepEqual(f.calls[0].body, { _q: 'a', _limit: 100 });
    assert.deepEqual(await s.admin.overview(ctx), { users: 12, organizers: 3, admins: 1, pending_applications: 2, events: 9, upcoming_events: 4, confirmed_bookings: 30, tickets: 41 });
    assert.equal((await s.admin.activity(ctx))[0].target_email, 'a@example.com');
  });
});

describe('supabase store: my profile', () => {
  it('falls back to the name kept with the account when there is no profile row yet', async () => {
    const got = await make(fake({ profiles: () => json(200, null) })).profile.get(ctx);
    assert.deepEqual(got, { email: 'me@example.com', first_name: 'Me', last_name: 'Person', phone_number: null, location: null, profile_picture_url: null });
  });

  it('saves to the profiles table and to the account, with the person’s own token', async () => {
    const f = fake({ profiles: () => json(200, { first_name: 'New', last_name: 'Name', phone_number: null, location: 'Kilimani', profile_picture_url: null }) });
    const got = await make(f).profile.update(ctx, { first_name: 'New', last_name: 'Name', phone_number: null, location: 'Kilimani' });
    assert.equal(got.location, 'Kilimani');
    const write = f.calls.find((c) => c.path === '/rest/v1/profiles');
    assert.equal(write.method, 'POST');
    assert.match(write.prefer, /resolution=merge-duplicates/);
    assert.equal(write.authorization, `Bearer ${TOKEN}`);
    assert.equal(write.body.id, 'user-1');
    assert.equal('role' in write.body, false);
    const kept = f.calls.find((c) => c.path === '/auth/v1/user');
    assert.equal(kept.authorization, `Bearer ${TOKEN}`);
    assert.deepEqual(kept.body, { data: { first_name: 'New', last_name: 'Name', phone_number: '' } });
  });

  it('says the database needs setting up when the location column is missing', async () => {
    const f = fake({ profiles: () => json(400, { code: '42703', message: 'column profiles.location does not exist' }) });
    await failsWith(make(f).profile.update(ctx, { first_name: 'New', last_name: null, phone_number: null, location: 'x' }), 503, 'setup_required');
  });

  it('puts a new picture in my own folder, then removes the old one', async () => {
    const old = `${URL_}/storage/v1/object/public/event-images/user-1/avatar-old.png`;
    const f = fake({
      profiles: (method) => (method === 'GET' ? json(200, { profile_picture_url: old }) : json(200, { first_name: 'Me', last_name: '', phone_number: null, location: null, profile_picture_url: 'new' })),
    });
    await make(f).profile.uploadPicture(ctx, { buffer: Buffer.from('x'), type: 'image/png', ext: 'png' });
    const up = f.calls.find((c) => c.method === 'POST' && c.path.startsWith('/storage/v1/object/event-images/user-1/avatar-'));
    assert.ok(up, 'uploaded into the person’s own folder');
    assert.ok(f.calls.some((c) => c.method === 'DELETE' && c.path.startsWith('/storage/v1/object/event-images')), 'the old picture is removed');
  });

  describe('password', () => {
    const rightPassword = () => json(200, SESSION);
    const wrongPassword = () => json(400, { error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials' });
    const change = (f) => make(f).profile.changePassword(ctx, { current_password: 'old password', new_password: 'a brand new password' });

    it('needs the current password first, and sends nothing if it is wrong', async () => {
      const f = fake({ token: wrongPassword });
      await assert.rejects(change(f), (e) => e.status === 400 && typeof e.fields?.current_password === 'string');
      assert.equal(f.calls.some((c) => c.path === '/auth/v1/user'), false);
    });

    it('then changes it for the signed-in account', async () => {
      const f = fake({ token: rightPassword });
      await change(f);
      const put = f.calls.find((c) => c.path === '/auth/v1/user');
      assert.deepEqual(put.body, { password: 'a brand new password' });
      assert.equal(put.authorization, `Bearer ${TOKEN}`);
    });

    it('explains an unchanged, a weak and a code-protected password', async () => {
      await assert.rejects(change(fake({ token: rightPassword, authUser: () => json(422, { msg: 'New password should be different from the old password.' }) })), (e) => typeof e.fields?.new_password === 'string');
      await assert.rejects(change(fake({ token: rightPassword, authUser: () => json(422, { msg: 'Password should be at least 8 characters.' }) })), (e) => typeof e.fields?.new_password === 'string');
      await failsWith(change(fake({ token: rightPassword, authUser: () => json(400, { msg: 'Password update requires reauthentication' }) })), 409, 'reauthentication_needed');
    });
  });

  describe('email', () => {
    const rightPassword = () => json(200, SESSION);
    const change = (f, email = 'new@example.com') => make(f).profile.changeEmail(ctx, { email, password: 'old password' });

    it('asks Supabase to send a confirmation link, and reports that the change is waiting', async () => {
      const f = fake({ token: rightPassword, authUser: () => json(200, { id: 'user-1', email: 'me@example.com', new_email: 'new@example.com' }) });
      assert.deepEqual(await change(f), { pending: true, email: 'new@example.com' });
      assert.deepEqual(f.calls.find((c) => c.path === '/auth/v1/user').body, { email: 'new@example.com' });
    });

    it('reports an immediate change as done, not pending', async () => {
      const f = fake({ token: rightPassword, authUser: () => json(200, { id: 'user-1', email: 'new@example.com' }) });
      assert.deepEqual(await change(f), { pending: false, email: 'new@example.com' });
    });

    it('checks the password first, rejects the same address, and does not reveal who has an account', async () => {
      await assert.rejects(change(fake({ token: () => json(400, { msg: 'Invalid login credentials' }) })), (e) => e.status === 400 && typeof e.fields?.password === 'string');
      await assert.rejects(change(fake({ token: rightPassword }), 'me@example.com'), (e) => typeof e.fields?.email === 'string');
      await failsWith(change(fake({ token: rightPassword, authUser: () => json(422, { msg: 'A user with this email address has already been registered' }) })), 409, 'email_unavailable');
    });
  });
});
