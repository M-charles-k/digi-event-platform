import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { client, signUp, startServer } from './helpers.js';

let enabled;
let disabled;
let secretKey;
let legacyAnon;
let legacyServiceRole;
let proxyServer;
let proxy;
const proxiedRequests = [];
before(async () => {
  enabled = await startServer({
    storeMode: 'supabase',
    supabase: { url: 'https://digi-example.supabase.co', key: 'sb_publishable_test_public_key' },
    passkeys: { enabled: true },
  });
  disabled = await startServer({
    storeMode: 'memory',
    supabase: { url: 'https://digi-example.supabase.co', key: 'sb_publishable_test_public_key' },
    passkeys: { enabled: true },
  });
  secretKey = await startServer({
    storeMode: 'supabase',
    supabase: { url: 'https://digi-example.supabase.co', key: 'sb_secret_never_expose_this' },
    passkeys: { enabled: true },
  });
  const jwt = (role) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.signature`;
  legacyAnon = await startServer({ storeMode: 'supabase', supabase: { url: 'https://digi-example.supabase.co', key: jwt('anon') }, passkeys: { enabled: true } });
  legacyServiceRole = await startServer({ storeMode: 'supabase', supabase: { url: 'https://digi-example.supabase.co', key: jwt('service_role') }, passkeys: { enabled: true } });
  proxyServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    proxiedRequests.push({ url: req.url, authorization: req.headers.authorization, apikey: req.headers.apikey, body: body ? JSON.parse(body) : {} });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url.endsWith('/registration/options')
      ? { challenge_id: 'challenge-123', options: { challenge: 'Y2hhbGxlbmdl' } }
      : { id: 'registered-passkey-123', friendly_name: 'Test authenticator' }));
  });
  await new Promise((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
  proxy = await startServer({
    storeMode: 'supabase',
    supabase: { url: `http://127.0.0.1:${proxyServer.address().port}`, key: 'sb_publishable_proxy_test' },
    passkeys: { enabled: true },
  });
});
after(() => {
  enabled.server.close(); disabled.server.close(); secretKey.server.close(); legacyAnon.server.close(); legacyServiceRole.server.close(); proxy.server.close(); proxyServer.close();
});

describe('passkey configuration exposure', () => {
  it('publishes only the Supabase URL and publishable key when explicitly enabled', async () => {
    const response = await client(enabled.base).get('/api/auth/passkey-config');
    assert.deepEqual(response.json, {
      enabled: true,
      url: 'https://digi-example.supabase.co',
      key: 'sb_publishable_test_public_key',
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
  });

  it('keeps passkeys disabled in memory/demo mode', async () => {
    const response = await client(disabled.base).get('/api/auth/passkey-config');
    assert.deepEqual(response.json, { enabled: false });
  });

  it('never exposes a Supabase secret key to the browser', async () => {
    const response = await client(secretKey.base).get('/api/auth/passkey-config');
    assert.deepEqual(response.json, { enabled: false });
    assert.doesNotMatch(response.text, /sb_secret/);
  });

  it('allows a legacy anon JWT but never a legacy service-role JWT', async () => {
    const anon = await client(legacyAnon.base).get('/api/auth/passkey-config');
    assert.equal(anon.json.enabled, true);
    const serviceRole = await client(legacyServiceRole.base).get('/api/auth/passkey-config');
    assert.deepEqual(serviceRole.json, { enabled: false });
    assert.doesNotMatch(serviceRole.text, /service_role/);
  });

  it('requires a signed-in account before starting passkey enrollment', async () => {
    const response = await client(enabled.base).post('/api/auth/passkeys/registration/options');
    assert.equal(response.status, 401);
  });

  it('does not proxy passkey enrollment to Supabase when the feature is disabled for the current store', async () => {
    const c = client(disabled.base);
    await signUp(c, 'PasskeyDisabled');
    const response = await c.post('/api/auth/passkeys/registration/options');
    assert.equal(response.status, 503);
    assert.equal(response.json.code, 'passkey_disabled');
  });

  it('proxies enrollment with the signed-in server session and forwards only the verified credential payload', async () => {
    proxiedRequests.length = 0;
    const c = client(proxy.base);
    await signUp(c, 'PasskeyProxy');
    const options = await c.post('/api/auth/passkeys/registration/options');
    assert.equal(options.status, 200);
    assert.equal(options.json.challenge_id, 'challenge-123');
    assert.equal(proxiedRequests[0].url, '/auth/v1/passkeys/registration/options');
    assert.match(proxiedRequests[0].authorization, /^Bearer /);
    assert.equal(proxiedRequests[0].apikey, 'sb_publishable_proxy_test');

    const verify = await c.post('/api/auth/passkeys/registration/verify', {
      challenge_id: 'challenge-123',
      credential: {
        id: 'credential-id', rawId: 'credential-id', type: 'public-key',
        response: { clientDataJSON: 'Y2xpZW50', attestationObject: 'YXR0ZXN0' },
        clientExtensionResults: {},
      },
    });
    assert.equal(verify.status, 200);
    assert.equal(verify.json.id, 'registered-passkey-123');
    assert.equal(proxiedRequests[1].url, '/auth/v1/passkeys/registration/verify');
    assert.equal(proxiedRequests[1].body.challenge_id, 'challenge-123');
    assert.equal(proxiedRequests[1].body.credential.id, 'credential-id');
  });

  it('does not put passkey UI or SDK scripts on the public landing page', async () => {
    const home = await client(enabled.base).get('/');
    assert.doesNotMatch(home.text, /passkey-auth|vendor\/supabase/);
    const login = await client(enabled.base).get('/login');
    assert.match(login.text, /id="passkey-auth"/);
    assert.match(login.text, /vendor\/supabase\/supabase\.js/);
    const sdk = await client(enabled.base).get('/js/vendor/supabase/supabase.js');
    assert.equal(sdk.status, 200);
    assert.match(sdk.text, /signInWithPasskey/);
    assert.match(sdk.text, /registerPasskey/);
    assert.match(home.headers.get('content-security-policy'), /https:\/\/digi-example\.supabase\.co/);
    const profile = await client(enabled.base).get('/profile');
    assert.match(profile.text, /profile\.js/);
  });
});
