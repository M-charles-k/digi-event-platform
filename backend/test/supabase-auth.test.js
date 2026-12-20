import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseStore } from '../src/store/supabase.js';

// A fake Supabase Auth, so the password-reset and Google code paths run for real without a network.
// It proves the requests the store sends and how it maps the answers. It does not prove your live project
// is configured the same way (redirect URLs, the Google provider): see the README checklist for that.
const URL_ = 'https://demo-project.supabase.co';
const KEY = 'sb_publishable_test_key';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (offsetSeconds = 3600) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + offsetSeconds })}.sig`;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const PERSON = { id: 'user-1', email: 'wanjiru@example.com', user_metadata: { first_name: 'Wanjiru', last_name: 'Kamau' } };

function fake({ user = () => json(200, PERSON), update = () => json(200, PERSON), settings = () => json(200, { external: { google: true } }) } = {}) {
  const calls = [];
  async function fetchImpl(input, init = {}) {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, query: url.searchParams, authorization: headers.get('authorization'), apikey: headers.get('apikey'), body });
    if (url.pathname === '/auth/v1/user' && method === 'GET') return user(headers);
    if (url.pathname === '/auth/v1/user' && method === 'PUT') return update(body, headers);
    if (url.pathname === '/auth/v1/settings') return settings();
    if (url.pathname === '/auth/v1/recover') return json(200, {});
    return json(404, { message: `unhandled ${method} ${url.pathname}` });
  }
  return { fetchImpl, calls };
}
const make = (f) => createSupabaseStore({ url: URL_, key: KEY, fetchImpl: f.fetchImpl });

describe('supabase store: forgot password', () => {
  it('asks Supabase to email a link that returns to our reset page', async () => {
    const f = fake();
    await make(f).auth.resetPassword({ email: 'wanjiru@example.com', redirectTo: 'https://events.example/reset-password' });
    const call = f.calls.find((c) => c.path === '/auth/v1/recover');
    assert.equal(call.body.email, 'wanjiru@example.com');
    assert.equal(call.query.get('redirect_to'), 'https://events.example/reset-password');
    assert.equal(call.apikey, KEY);
  });

  it('never tells the visitor when the email could not be sent', async () => {
    const f = { fetchImpl: async () => json(500, { message: 'smtp down' }), calls: [] };
    await assert.doesNotReject(make(f).auth.resetPassword({ email: 'a@b.co', redirectTo: 'https://x/reset-password' }));
  });

  it('saves the new password with the link’s own token and returns a signed-in session', async () => {
    const access = jwt();
    const f = fake();
    const { user, session } = await make(f).auth.updatePassword({ accessToken: access, refreshToken: 'refresh-1', password: 'a brand new passphrase' });
    const put = f.calls.find((c) => c.method === 'PUT');
    assert.equal(put.authorization, `Bearer ${access}`);
    assert.equal(put.body.password, 'a brand new passphrase');
    assert.equal(user.first_name, 'Wanjiru');
    assert.equal(session.accessToken, access);
    assert.equal(session.refreshToken, 'refresh-1');
  });

  it('treats a rejected or expired link as an invalid link', async () => {
    const f = fake({ user: () => json(401, { message: 'invalid JWT' }) });
    await assert.rejects(make(f).auth.updatePassword({ accessToken: jwt(), refreshToken: 'r', password: 'a brand new passphrase' }), (e) => e.status === 400 && e.code === 'invalid_reset_link');
    const expired = fake({ user: () => json(401, { message: 'invalid JWT' }) });
    await assert.rejects(make(expired).auth.updatePassword({ accessToken: jwt(-60), refreshToken: 'r', password: 'a brand new passphrase' }), (e) => e.code === 'invalid_reset_link');
  });

  it('says so when the new password is the same as the old one', async () => {
    const f = fake({ update: () => json(422, { code: 'same_password', message: 'New password should be different from the old password.' }) });
    await assert.rejects(make(f).auth.updatePassword({ accessToken: jwt(), refreshToken: 'r', password: 'the same passphrase' }), (e) => e.status === 400 && /haven’t used before/.test(e.fields.password));
  });
});

describe('supabase store: Google sign-in', () => {
  it('builds the address that starts Google sign-in and returns to our callback', () => {
    const address = new URL(make(fake()).auth.oauthUrl({ provider: 'google', redirectTo: 'https://events.example/auth/callback' }));
    assert.equal(address.origin + address.pathname, `${URL_}/auth/v1/authorize`);
    assert.equal(address.searchParams.get('provider'), 'google');
    assert.equal(address.searchParams.get('redirect_to'), 'https://events.example/auth/callback');
  });

  it('checks the tokens with Supabase before starting a session, and reads the name from Google’s profile', async () => {
    const access = jwt();
    const google = { id: 'g-1', email: 'amina@example.com', user_metadata: { full_name: 'Amina Wanjiku Otieno', avatar_url: 'https://lh3.example/a.png' } };
    const f = fake({ user: () => json(200, google) });
    const { user, session } = await make(f).auth.sessionFromTokens({ accessToken: access, refreshToken: 'r-1', expiresIn: 1800 });
    assert.equal(f.calls.find((c) => c.path === '/auth/v1/user').authorization, `Bearer ${access}`);
    assert.deepEqual(user, { id: 'g-1', email: 'amina@example.com', first_name: 'Amina', last_name: 'Wanjiku Otieno' });
    assert.equal(session.accessToken, access);
    assert.equal(session.expiresIn, 1800);
  });

  it('prefers Google’s given and family names when they are present', async () => {
    const f = fake({ user: () => json(200, { id: 'g-2', email: 'k@example.com', user_metadata: { given_name: 'Kip', family_name: 'Rono', name: 'Something Else' } }) });
    const { user } = await make(f).auth.sessionFromTokens({ accessToken: jwt() });
    assert.equal(user.first_name, 'Kip');
    assert.equal(user.last_name, 'Rono');
  });

  it('refuses a token Supabase does not recognise', async () => {
    const f = fake({ user: () => json(401, { message: 'bad jwt' }) });
    await assert.rejects(make(f).auth.sessionFromTokens({ accessToken: 'forged-token-value' }), (e) => e.status === 401 && e.code === 'invalid_session');
  });

  it('shows the Google button only when the project has Google switched on, and remembers the answer', async () => {
    const on = fake();
    const store = make(on);
    assert.deepEqual(await store.auth.providers(), { google: true });
    await store.auth.providers();
    assert.equal(on.calls.filter((c) => c.path === '/auth/v1/settings').length, 1, 'cached for a few minutes');
    assert.deepEqual(await make(fake({ settings: () => json(200, { external: { google: false } }) })).auth.providers(), { google: false });
    assert.deepEqual(await make(fake({ settings: () => json(500, {}) })).auth.providers(), { google: false });
  });
});
