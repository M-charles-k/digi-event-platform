import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { client, signUp, startServer } from './helpers.js';
import { createMemoryStore } from '../src/store/memory.js';

const PASSWORD = 'correct horse battery';
const mails = [];
let clock = Date.now();
let ctx;

before(async () => {
  const store = createMemoryStore({ now: () => new Date(clock), onMail: (m) => mails.push(m) });
  ctx = await startServer({ store });
});
after(() => ctx.server.close());

/** The tokens inside the link from a reset email. */
function tokensIn(mail) {
  const [path, hash] = mail.link.split('#');
  const p = new URLSearchParams(hash);
  return { path, access_token: p.get('access_token'), refresh_token: p.get('refresh_token') };
}

describe('forgot password', () => {
  it('gives the same answer for a known and an unknown address, and only emails the known one', async () => {
    const c = client(ctx.base);
    const { email } = await signUp(c, 'Forgot');
    mails.length = 0;
    const known = await client(ctx.base).post('/api/auth/reset', { email });
    const unknown = await client(ctx.base).post('/api/auth/reset', { email: 'nobody@example.com' });
    assert.equal(known.status, 202);
    assert.equal(unknown.status, 202);
    assert.equal(known.json.message, unknown.json.message);
    assert.equal(mails.length, 1);
    assert.equal(mails[0].to, email);
    assert.match(mails[0].link, /\/reset-password#access_token=/);
  });

  it('rejects a malformed address with a field message', async () => {
    const res = await client(ctx.base).post('/api/auth/reset', { email: 'nope' });
    assert.equal(res.status, 400);
    assert.equal(res.json.fields.email, 'Enter a valid email address.');
  });

  it('sets a new password, signs the person in, and ends their other sessions', async () => {
    const other = client(ctx.base);
    const { email } = await signUp(other, 'Reset');
    assert.equal((await other.get('/api/auth/me')).json.user.email, email);
    mails.length = 0;
    await client(ctx.base).post('/api/auth/reset', { email });
    const t = tokensIn(mails[0]);

    const c = client(ctx.base);
    const done = await c.post('/api/auth/reset/confirm', { access_token: t.access_token, refresh_token: t.refresh_token, password: 'a brand new passphrase' });
    assert.equal(done.status, 200);
    assert.equal(done.json.user.email, email);
    assert.equal((await c.get('/api/auth/me')).json.user.email, email, 'signed in after resetting');
    assert.equal((await other.get('/api/auth/me')).json.user, null, 'the old session is gone');

    const fresh = client(ctx.base);
    assert.equal((await fresh.post('/api/auth/login', { email, password: PASSWORD })).status, 401);
    assert.equal((await fresh.post('/api/auth/login', { email, password: 'a brand new passphrase' })).status, 200);
  });

  it('works only once', async () => {
    const { email } = await signUp(client(ctx.base), 'Once');
    mails.length = 0;
    await client(ctx.base).post('/api/auth/reset', { email });
    const t = tokensIn(mails[0]);
    const body = { access_token: t.access_token, refresh_token: t.refresh_token, password: 'another good passphrase' };
    assert.equal((await client(ctx.base).post('/api/auth/reset/confirm', body)).status, 200);
    const again = await client(ctx.base).post('/api/auth/reset/confirm', body);
    assert.equal(again.status, 400);
    assert.equal(again.json.code, 'invalid_reset_link');
  });

  it('refuses a wrong token, a mismatched second token and a short password', async () => {
    const { email } = await signUp(client(ctx.base), 'Wrong');
    mails.length = 0;
    await client(ctx.base).post('/api/auth/reset', { email });
    const t = tokensIn(mails[0]);
    const c = client(ctx.base);
    const guess = await c.post('/api/auth/reset/confirm', { access_token: 'x'.repeat(64), refresh_token: 'y'.repeat(32), password: 'a brand new passphrase' });
    assert.equal(guess.json.code, 'invalid_reset_link');
    const mismatch = await c.post('/api/auth/reset/confirm', { access_token: t.access_token, refresh_token: 'z'.repeat(32), password: 'a brand new passphrase' });
    assert.equal(mismatch.json.code, 'invalid_reset_link');
    // a failed try burns the link, so a stolen access token alone is not enough to try again
    const retry = await c.post('/api/auth/reset/confirm', { access_token: t.access_token, refresh_token: t.refresh_token, password: 'a brand new passphrase' });
    assert.equal(retry.json.code, 'invalid_reset_link');

    mails.length = 0;
    await client(ctx.base).post('/api/auth/reset', { email });
    const t2 = tokensIn(mails[0]);
    const short = await c.post('/api/auth/reset/confirm', { access_token: t2.access_token, refresh_token: t2.refresh_token, password: 'short' });
    assert.equal(short.status, 400);
    assert.equal(short.json.fields.password, 'Use at least 8 characters.');
  });

  it('expires after an hour', async () => {
    const { email } = await signUp(client(ctx.base), 'Late');
    mails.length = 0;
    await client(ctx.base).post('/api/auth/reset', { email });
    const t = tokensIn(mails[0]);
    clock += 61 * 60_000;
    const res = await client(ctx.base).post('/api/auth/reset/confirm', { access_token: t.access_token, refresh_token: t.refresh_token, password: 'a brand new passphrase' });
    assert.equal(res.json.code, 'invalid_reset_link');
    clock = Date.now();
  });

  it('refuses a cross-site request', async () => {
    const res = await client(ctx.base).post('/api/auth/reset/confirm', { access_token: 'a'.repeat(20), refresh_token: 'b'.repeat(20), password: 'a brand new passphrase' }, { origin: 'https://evil.example' });
    assert.equal(res.status, 403);
  });
});

describe('Google sign-in (demo version)', () => {
  let demo;
  before(async () => {
    demo = await startServer({ demo: true });
  });
  after(() => demo.server.close());

  it('says Google is available in demo mode, and not when the site is not in demo mode', async () => {
    assert.deepEqual((await client(demo.base).get('/api/auth/providers')).json, { google: true });
    assert.deepEqual((await client(ctx.base).get('/api/auth/providers')).json, { google: false });
    assert.equal((await client(ctx.base).get('/api/auth/google')).status, 404);
  });

  it('can be switched off with GOOGLE_SIGNIN=0', async () => {
    const off = await startServer({ demo: true, googleSignin: false });
    try {
      assert.deepEqual((await client(off.base).get('/api/auth/providers')).json, { google: false });
      assert.equal((await client(off.base).get('/api/auth/google')).status, 404);
    } finally {
      off.server.close();
    }
  });

  it('goes out to Google and back, then signs the person in', async () => {
    const c = client(demo.base);
    const out = await c.get('/api/auth/google');
    assert.equal(out.status, 302);
    const back = out.headers.get('location');
    assert.match(back, /\/auth\/callback#access_token=/);
    const p = new URLSearchParams(back.split('#')[1]);
    const done = await c.post('/api/auth/session', { access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_in: 3600 });
    assert.equal(done.status, 200);
    assert.equal(done.json.user.first_name, 'Gina');
    assert.equal((await c.get('/api/auth/me')).json.user.email, 'gina.google@example.com');
    const again = await client(demo.base).post('/api/auth/session', { access_token: p.get('access_token') });
    assert.equal(again.status, 401, 'the return token works once');
  });

  it('refuses a made-up token and a malformed body', async () => {
    const c = client(demo.base);
    assert.equal((await c.post('/api/auth/session', { access_token: 'g'.repeat(40) })).json.code, 'invalid_session');
    assert.equal((await c.post('/api/auth/session', {})).status, 400);
    assert.equal((await c.get('/api/auth/me')).json.user, null);
  });
});

describe('the pages', () => {
  it('serves the forgot, reset and callback pages with their own scripts', async () => {
    for (const [route, script] of [['/forgot', 'forgot.js'], ['/reset-password', 'reset-password.js'], ['/auth/callback', 'auth-callback.js']]) {
      const res = await client(ctx.base).get(route);
      assert.equal(res.status, 200, route);
      assert.match(res.text, new RegExp(`/js/pages/${script}`));
      assert.doesNotMatch(res.text, /<!--PARTIAL/);
      assert.match(res.text, /noindex/);
    }
  });

  it('links to forgot-password from sign-in and has the Google block on both forms', async () => {
    const login = (await client(ctx.base).get('/login')).text;
    assert.match(login, /href="\/forgot"/);
    assert.match(login, /id="google-btn"/);
    assert.match((await client(ctx.base).get('/register')).text, /id="google-btn"/);
  });

  it('keeps the token pages out of search results', async () => {
    const robots = (await client(ctx.base).get('/robots.txt')).text;
    assert.match(robots, /Disallow: \/reset-password/);
    assert.match(robots, /Disallow: \/auth\//);
  });
});
