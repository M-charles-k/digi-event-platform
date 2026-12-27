import { Router } from 'express';
import { clearSessionCookies, requireAuth, setSessionCookies } from '../middleware/session.js';
import { HttpError } from '../errors.js';
import { loginInput, newPasswordInput, parse, passkeyRegistrationVerifyInput, registerInput, resetInput, sessionInput } from '../validation.js';

function publicPasskeySettings(config) {
  const key = String(config.supabase?.key ?? '');
  let publicKey = key.startsWith('sb_publishable_');
  if (!publicKey && key.split('.').length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'));
      publicKey = payload.role === 'anon';
    } catch { /* not a readable legacy anon JWT */ }
  }
  let validUrl = false;
  try {
    const parsed = new URL(config.supabase?.url ?? '');
    validUrl = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname));
  } catch { /* missing or invalid project URL */ }
  if (config.store !== 'supabase' || config.passkeys?.enabled !== true || !publicKey || !validUrl) return null;
  return { url: config.supabase.url.replace(/\/+$/, ''), key };
}

async function supabasePasskeyRequest(settings, token, endpoint, body = {}) {
  let response;
  try {
    response = await fetch(`${settings.url}/auth/v1/passkeys/${endpoint}`, {
      method: 'POST',
      headers: { apikey: settings.key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new HttpError(503, 'Passkey setup is temporarily unavailable. Please try again.', 'passkey_unavailable');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const code = data?.code || data?.error_code || data?.error;
    if (response.status === 401 || response.status === 403) throw new HttpError(401, 'Your session has expired. Sign in again and retry.', 'session_expired');
    if (response.status === 429) throw new HttpError(429, 'Too many passkey attempts. Wait a moment and try again.', 'rate_limited');
    if (code === 'passkey_disabled') throw new HttpError(503, 'Passkeys are not enabled in the Supabase project yet.', 'passkey_disabled');
    throw new HttpError(400, 'We could not complete passkey setup. Please try again.', 'passkey_setup_failed');
  }
  return data;
}

export function authRouter(store, config) {
  const r = Router();

  // The page needs to know the role (which links to show), so every answer that carries the user carries it too.
  // If the database can't say (setup not finished), the person is treated as an attendee rather than failing the page.
  const withRole = async (user, token) => {
    if (!user) return user;
    try {
      return { ...user, role: await store.roles.mine({ user, token }) };
    } catch (error) {
      console.warn('[auth] could not look up the role:', error.message);
      return { ...user, role: 'attendee' };
    }
  };

  r.post('/register', async (req, res) => {
    const input = parse(registerInput, req.body);
    const { user, session } = await store.auth.signUp(input);
    if (!session) {
      // The project asks people to confirm their email before they can sign in.
      return res.status(202).json({ user: null, needs_confirmation: true, message: 'Account created. Check your email to confirm your address, then sign in.' });
    }
    setSessionCookies(res, session, config);
    res.status(201).json({ user: await withRole(user, session.accessToken) });
  });

  r.post('/login', async (req, res) => {
    const input = parse(loginInput, req.body);
    const { user, session } = await store.auth.signIn(input);
    setSessionCookies(res, session, config);
    res.json({ user: await withRole(user, session.accessToken) });
  });

  r.post('/logout', async (req, res) => {
    if (req.ctx.token) await store.auth.signOut(req.ctx.token);
    clearSessionCookies(res, config);
    res.status(204).end();
  });

  // 200 with null (not 401) so a signed-out visitor doesn't produce an error in the browser console.
  r.get('/me', async (req, res) => {
    res.json({ user: await withRole(req.ctx.user, req.ctx.token) });
  });

  const origin = (req) => config.publicUrl || `${req.protocol}://${req.get('host')}`;

  r.post('/reset', async (req, res) => {
    const { email } = parse(resetInput, req.body);
    await store.auth.resetPassword({ email, redirectTo: `${origin(req)}/reset-password` });
    // Same answer whether or not the address has an account.
    res.status(202).json({
      ok: true,
      message: 'If an account exists for that address, a password reset email is on its way.',
      demo: store.kind === 'memory' && config.demo, // lets the page say where the demo "email" went
    });
  });

  // The page behind the link in the reset email sends the tokens from the address plus the new password.
  r.post('/reset/confirm', async (req, res) => {
    const input = parse(newPasswordInput, req.body);
    const { user, session } = await store.auth.updatePassword({ accessToken: input.access_token, refreshToken: input.refresh_token, password: input.password });
    setSessionCookies(res, session, config);
    res.json({ user: await withRole(user, session.accessToken) });
  });

  // "Continue with Google". The button only shows when the provider is switched on in Supabase (or GOOGLE_SIGNIN=1).
  const googleOn = async () => (config.googleSignin ?? (await store.auth.providers()).google) === true;

  r.get('/providers', async (_req, res) => {
    res.json({ google: await googleOn() });
  });

  // Only publish a Supabase URL and publishable/anon key. Secret/service-role keys are never exposed.
  r.get('/passkey-config', (_req, res) => {
    const settings = publicPasskeySettings(config);
    res.set('Cache-Control', 'no-store');
    if (!settings) return res.json({ enabled: false });
    res.json({ enabled: true, url: settings.url, key: settings.key });
  });

  // Enrollment is proxied through the server; Supabase tokens remain in HttpOnly cookies.
  r.post('/passkeys/registration/options', requireAuth, async (req, res) => {
    const settings = publicPasskeySettings(config);
    if (!settings) throw new HttpError(503, 'Passkey setup is not enabled for this site.', 'passkey_disabled');
    const data = await supabasePasskeyRequest(settings, req.ctx.token, 'registration/options');
    res.set('Cache-Control', 'no-store').json(data);
  });

  r.post('/passkeys/registration/verify', requireAuth, async (req, res) => {
    const settings = publicPasskeySettings(config);
    if (!settings) throw new HttpError(503, 'Passkey setup is not enabled for this site.', 'passkey_disabled');
    const input = parse(passkeyRegistrationVerifyInput, req.body);
    const data = await supabasePasskeyRequest(settings, req.ctx.token, 'registration/verify', input);
    res.set('Cache-Control', 'no-store').json(data);
  });

  r.get('/google', async (req, res) => {
    if (!(await googleOn())) throw new HttpError(404, 'Google sign-in is not turned on for this site.', 'provider_disabled');
    res.redirect(302, await store.auth.oauthUrl({ provider: 'google', redirectTo: `${origin(req)}/auth/callback` }));
  });

  // Google sends people back to /auth/callback with tokens in the address; that page hands them here to start a session.
  r.post('/session', async (req, res) => {
    const input = parse(sessionInput, req.body);
    const { user, session } = await store.auth.sessionFromTokens({ accessToken: input.access_token, refreshToken: input.refresh_token, expiresIn: input.expires_in });
    setSessionCookies(res, session, config);
    res.json({ user: await withRole(user, session.accessToken) });
  });

  return r;
}
