import { Router } from 'express';
import { clearSessionCookies, setSessionCookies } from '../middleware/session.js';
import { HttpError } from '../errors.js';
import { loginInput, newPasswordInput, parse, registerInput, resetInput, sessionInput } from '../validation.js';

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
