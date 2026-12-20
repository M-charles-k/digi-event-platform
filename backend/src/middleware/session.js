import { HttpError, unauthorized } from '../errors.js';

export const COOKIE_ACCESS = 'ent_at';
export const COOKIE_REFRESH = 'ent_rt';

const cookieBase = (config) => ({ httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' });

export function setSessionCookies(res, session, config) {
  res.cookie(COOKIE_ACCESS, session.accessToken, { ...cookieBase(config), maxAge: session.expiresIn * 1000 });
  if (session.refreshToken) res.cookie(COOKIE_REFRESH, session.refreshToken, { ...cookieBase(config), maxAge: 30 * 24 * 3600 * 1000 });
}

export function clearSessionCookies(res, config) {
  res.clearCookie(COOKIE_ACCESS, cookieBase(config));
  res.clearCookie(COOKIE_REFRESH, cookieBase(config));
}

/** Work out who is calling. Sets req.ctx = { user, token }. A failed lookup simply means "signed out". */
export function sessionMiddleware(store, config) {
  return async (req, res, next) => {
    req.ctx = { user: null, token: null };
    try {
      const at = req.cookies?.[COOKIE_ACCESS];
      if (at) {
        const user = await store.auth.getUser(at);
        if (user) {
          req.ctx = { user, token: at };
          return next();
        }
      }
      const rt = req.cookies?.[COOKIE_REFRESH];
      if (rt && store.auth.refresh) {
        const session = await store.auth.refresh(rt);
        if (session) {
          setSessionCookies(res, session, config);
          req.ctx = { user: session.user, token: session.accessToken };
        } else {
          clearSessionCookies(res, config);
        }
      }
    } catch (error) {
      console.warn('[session]', error.message);
    }
    next();
  };
}

export function requireAuth(req, _res, next) {
  next(req.ctx?.user ? undefined : unauthorized());
}

/**
 * CSRF defence for cookie sessions, on top of SameSite=Lax: a browser form or fetch from another
 * site carries its own Origin, so state-changing requests from a different origin are refused.
 */
export function originCheck(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin) {
    let host = '';
    try {
      host = new URL(origin).host;
    } catch {
      /* malformed Origin is rejected below */
    }
    if (host !== req.get('host')) return next(new HttpError(403, 'That request came from a different site.', 'bad_origin'));
  }
  next();
}
