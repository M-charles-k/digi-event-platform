import { Router } from 'express';
import { eventSlots, homeSlots, hostSlots, infoSlots, renderSitemap } from '../pages.js';
import { idParam } from '../validation.js';

/** The HTML pages. They are static files; the server fills in the shared header/footer and SEO tags. */
export function pagesRouter({ store, pages, config, sendNotFound }) {
  const r = Router();
  const origin = (req) => config.publicUrl || `${req.protocol}://${req.get('host')}`;
  const send = (res, html) => res.type('html').send(html);
  const validId = (value) => idParam.safeParse(value).success;

  r.get('/', async (req, res, next) => {
    try {
      send(res, await pages.render('index.html', homeSlots(await store.events.list({}), origin(req))));
    } catch (error) {
      next(error);
    }
  });

  r.get('/events/:id', async (req, res, next) => {
    try {
      if (!validId(req.params.id)) return sendNotFound(res);
      const event = await store.events.get(req.params.id);
      if (!event) return sendNotFound(res);
      send(res, await pages.render('event.html', eventSlots(event, origin(req))));
    } catch (error) {
      next(error);
    }
  });

  r.get('/hosts/:id', async (req, res, next) => {
    try {
      if (!validId(req.params.id)) return sendNotFound(res);
      const found = await store.hosts.get(req.params.id);
      if (!found) return sendNotFound(res);
      send(res, await pages.render('host.html', hostSlots(found.host, origin(req))));
    } catch (error) {
      next(error);
    }
  });

  const plain = (route, file) =>
    r.get(route, async (_req, res, next) => {
      try {
        send(res, await pages.render(file));
      } catch (error) {
        next(error);
      }
    });
  const info = (route, file, title, description) =>
    r.get(route, async (req, res, next) => {
      try {
        send(res, await pages.render(file, infoSlots({ title, description, path: route, origin: origin(req), supportEmail: config.supportEmail })));
      } catch (error) {
        next(error);
      }
    });
  info('/about', 'about.html', 'About', 'digi is where local events and the people who host them meet: find something on near you, book a place, and show up.');
  info('/help', 'help.html', 'Help', 'Answers about booking, paying, your tickets, hosting events and your account on digi.');

  plain('/login', 'login.html');
  plain('/register', 'register.html');
  plain('/forgot', 'forgot.html');
  plain('/reset-password', 'reset-password.html');
  plain('/auth/callback', 'auth-callback.html');
  plain('/bookings', 'bookings.html');
  plain('/notifications', 'notifications.html');
  plain('/plan', 'plan.html');
  plain('/become-organizer', 'become-organizer.html');
  plain('/admin', 'admin.html');
  plain('/profile', 'profile.html');
  plain('/organize', 'organize.html');
  plain('/organize/new', 'organize-form.html');
  plain('/organize/profile', 'organize-profile.html');
  plain('/door', 'door.html');
  plain('/payment/return', 'payment-return.html');
  plain('/pay/demo', 'pay-demo.html');
  plain('/staff/accept', 'staff-accept.html');

  for (const [route, file] of [
    ['/organize/events/:id', 'organize-event.html'],
    ['/organize/events/:id/edit', 'organize-form.html'],
    ['/door/events/:id', 'door-event.html'],
  ]) {
    r.get(route, async (req, res, next) => {
      try {
        if (!validId(req.params.id)) return sendNotFound(res);
        send(res, await pages.render(file));
      } catch (error) {
        next(error);
      }
    });
  }

  r.get('/sitemap.xml', async (req, res, next) => {
    try {
      res.type('application/xml').send(renderSitemap(origin(req), await store.events.list({}), await store.hosts.list(40)));
    } catch (error) {
      next(error);
    }
  });

  r.get('/robots.txt', (req, res) => {
    res.type('text').send(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /bookings\nDisallow: /notifications\nDisallow: /plan\nDisallow: /organize\nDisallow: /become-organizer\nDisallow: /admin\nDisallow: /profile\nDisallow: /reset-password\nDisallow: /auth/\nDisallow: /door\nDisallow: /staff/\nDisallow: /payment/\nDisallow: /pay/\nSitemap: ${origin(req)}/sitemap.xml\n`);
  });

  return r;
}
