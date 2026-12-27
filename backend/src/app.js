import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { HttpError } from './errors.js';
import { requireRole } from './middleware/roles.js';
import { originCheck, sessionMiddleware } from './middleware/session.js';
import { createPages } from './pages.js';
import { createPayments } from './payments.js';
import { adminRouter } from './routes/admin.js';
import { applicationRouter } from './routes/application.js';
import { authRouter } from './routes/auth.js';
import { bookingsRouter } from './routes/bookings.js';
import { doorRouter } from './routes/door.js';
import { eventsRouter } from './routes/events.js';
import { followsRouter } from './routes/follows.js';
import { homeRouter } from './routes/home.js';
import { hostsRouter } from './routes/hosts.js';
import { imageSources } from './images.js';
import { createNotifier } from './notify/index.js';
import { notificationsRouter } from './routes/notifications.js';
import { organizerRouter } from './routes/organizer.js';
import { pagesRouter } from './routes/pages.js';
import { profileRouter } from './routes/profile.js';
import { savedRouter } from './routes/saved.js';
import { paymentsRouter } from './routes/payments.js';
import { staffRouter } from './routes/staff.js';

export function createApp({ store, config, payments = createPayments({ config, store }), notifier = createNotifier({ config, store }) }) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  // Only this site may use the camera (door scanner); nothing may use the microphone or location.
  app.use((_req, res, next) => {
    res.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=(self)');
    next();
  });

  const connectSources = ["'self'"];
  try {
    if (config.supabase?.url) connectSources.push(new URL(config.supabase.url).origin);
  } catch { /* Invalid optional Supabase URL must not prevent the app from starting. */ }

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'"],
          'style-src-attr': ["'unsafe-inline'"], // the animations set inline styles
          'font-src': ["'self'"],
          'img-src': imageSources(config), // this site, your Supabase Storage, and any hosts you list in IMAGE_HOSTS
          'connect-src': connectSources,
          'base-uri': ["'self'"],
          'form-action': ["'self'"],
          'frame-ancestors': ["'none'"],
          'object-src': ["'none'"],
          ...(config.isProd ? { 'upgrade-insecure-requests': [] } : {}),
        },
      },
    }),
  );

  const limiterOptions = (rule) => ({
    ...rule,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { detail: 'Too many requests. Please wait a moment and try again.', code: 'rate_limited' },
  });

  // ---------- JSON API ----------
  let setupCache = { at: 0, value: null };
  const api = express.Router();
  api.use(rateLimit(limiterOptions(config.limits.api)));
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  // The webhook's signature is computed over the exact bytes Paystack sent, so keep them.
  api.use(express.json({ limit: '50kb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
  api.use(cookieParser());
  api.use(originCheck);
  api.get('/health', async (_req, res) => {
    const body = { ok: true, store: store.kind };
    if (store.checkSetup) {
      if (Date.now() - setupCache.at > 30_000) setupCache = { at: Date.now(), value: await store.checkSetup().catch(() => ({ ok: false })) };
      body.database = setupCache.value.ok ? 'ready' : 'needs-setup';
    }
    res.json(body);
  });
  // Sign-in, sign-up and reset share one stricter budget per address.
  api.post(['/auth/login', '/auth/register', '/auth/reset', '/auth/reset/confirm', '/auth/session', '/auth/passkeys/registration/options', '/auth/passkeys/registration/verify', '/staff/preview', '/staff/accept', '/profile/password', '/profile/email'], rateLimit(limiterOptions(config.limits.auth)));
  api.use(sessionMiddleware(store, config));
  api.use('/auth', authRouter(store, config));
  api.use('/events', eventsRouter(store, payments, config));
  api.use('/bookings', bookingsRouter(store, payments, config));
  api.use('/payments', paymentsRouter({ payments, store, config }));
  api.use('/saved', savedRouter(store));
  api.use('/follows', followsRouter(store));
  api.use('/notifications', notificationsRouter(store, notifier));
  api.use('/home', homeRouter(store, payments));
  api.use('/hosts', hostsRouter(store, payments));
  // Hosting is for approved organizers and admins; the role is looked up on every call.
  api.use('/organizer', requireRole(store, 'organizer', 'admin'), organizerRouter(store, config, notifier));
  api.use('/application', applicationRouter(store));
  api.use('/admin', adminRouter(store, notifier));
  api.use('/profile', profileRouter(store));
  api.use('/door', doorRouter(store));
  api.use('/staff', staffRouter(store));
  api.use((_req, _res, next) => next(new HttpError(404, 'That API route does not exist.', 'not_found')));
  app.use('/api', api);

  // ---------- Pages and files ----------
  const pages = createPages({ frontendDir: config.frontendDir, cache: config.isProd });

  async function sendNotFound(res) {
    try {
      res.status(404).type('html').send(await pages.render('404.html'));
    } catch {
      res.status(404).type('text').send('Page not found');
    }
  }

  // Photos uploaded in demo mode (with Supabase, photos are served from Supabase Storage instead).
  app.get('/uploads/:name', (req, res) => {
    const image = /^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(req.params.name) ? store.images?.get(req.params.name) : null;
    if (!image) return sendNotFound(res);
    res.set('Cache-Control', 'public, max-age=3600').type(image.type).send(image.buffer);
  });

  // The service worker that shows push messages. It must be served from the site root and never cached for long.
  app.get('/sw.js', (_req, res) => res.set('Cache-Control', 'no-cache').type('application/javascript').sendFile(path.join(config.frontendDir, 'sw.js'), { dotfiles: 'deny' }, (error) => (error ? sendNotFound(res) : undefined)));

  app.use(pagesRouter({ store, pages, config, sendNotFound }));

  // Libraries and fonts come from npm packages, so none of those files need to live in the project.
  const modules = (...parts) => path.join(config.backendRoot, 'node_modules', ...parts);
  const forever = config.isProd ? { maxAge: '365d', immutable: true } : { maxAge: 0 };
  const staticOptions = { index: false, dotfiles: 'ignore' };
  app.use('/js/vendor/gsap', express.static(modules('gsap', 'dist'), { ...staticOptions, ...forever }));
  // The QR reader is only fetched when someone opens the camera scanner.
  app.get('/js/vendor/jsqr/jsQR.js', (_req, res) => res.sendFile(modules('jsqr', 'dist', 'jsQR.js'), { maxAge: config.isProd ? '365d' : 0, immutable: config.isProd, dotfiles: 'deny' }));
  app.use('/assets/fonts', express.static(modules('@fontsource-variable', 'unbounded', 'files'), { ...staticOptions, ...forever }));
  app.use('/assets/fonts', express.static(modules('@fontsource-variable', 'manrope', 'files'), { ...staticOptions, ...forever }));

  // Raw .html files hold unfilled markers, so they are never served directly.
  app.use((req, res, next) => (/\.html?$/i.test(req.path) ? sendNotFound(res) : next()));
  app.use(express.static(config.frontendDir, { ...staticOptions, maxAge: config.isProd ? '1h' : 0 }));
  app.use((req, res, next) => (req.method === 'GET' || req.method === 'HEAD' ? sendNotFound(res) : next()));

  // ---------- Errors ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    let status = 500;
    let body = { detail: 'Something went wrong on our side. Please try again.', code: 'server_error' };
    if (err instanceof HttpError) {
      status = err.status;
      body = { detail: err.message, code: err.code, ...(err.fields ? { fields: err.fields } : {}) };
    } else if (err?.type === 'entity.too.large') {
      status = 413;
      body = {
        detail: req.path.endsWith('/organizer/images') ? 'That photo is too big. Use one under 5 MB.' : 'That request is too large.',
        code: 'too_large',
      };
    } else if (err?.type === 'entity.parse.failed') {
      status = 400;
      body = { detail: 'That request could not be understood.', code: 'bad_request' };
    } else {
      console.error(err);
    }
    if (req.originalUrl.startsWith('/api')) return res.status(status).json(body);
    res.status(status).type('text').send(body.detail);
  });

  return app;
}
