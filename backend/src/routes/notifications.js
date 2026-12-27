import { Router } from 'express';
import { HttpError } from '../errors.js';
import { requireAuth } from '../middleware/session.js';
import { markReadInput, notificationPrefsInput, notificationsQuery, parse, pushEndpointInput, pushSubscriptionInput } from '../validation.js';

/**
 * A person's notification centre: the list, what they have read, what they want to hear about, and the browsers they allowed.
 * /config is public (the browser needs the push key before anyone signs in); everything else is for the signed-in person only.
 */
export function notificationsRouter(store, notifier) {
  const r = Router();
  const n = store.notifications;

  r.get('/config', (_req, res) => {
    res.json(notifier.publicConfig());
  });

  r.use(requireAuth);

  r.get('/', async (req, res) => {
    const { limit } = parse(notificationsQuery, req.query);
    res.json(await n.list(req.ctx, limit));
  });

  // A small call the header bell makes now and then.
  r.get('/unread', async (req, res) => {
    res.json({ unread: await n.unread(req.ctx) });
  });

  r.post('/read', async (req, res) => {
    const { ids, all } = parse(markReadInput, req.body);
    res.json({ marked: await n.markRead(req.ctx, { ids, all }) });
  });

  r.get('/preferences', async (req, res) => {
    res.json({ preferences: await n.getPrefs(req.ctx), channels: notifier.publicConfig() });
  });

  r.put('/preferences', async (req, res) => {
    const input = parse(notificationPrefsInput, req.body);
    if (input.tickets_whatsapp === true && !notifier.whatsappEnabled) {
      throw new HttpError(409, 'WhatsApp messages are not switched on for this site, so they can’t be turned on yet.', 'whatsapp_unavailable');
    }
    await n.setPrefs(req.ctx, input);
    res.json({ preferences: await n.getPrefs(req.ctx), channels: notifier.publicConfig() });
  });

  // The browser's PushSubscription (from pushManager.subscribe), sent as PushSubscription.toJSON() gives it.
  r.post('/push', async (req, res) => {
    if (!notifier.pushEnabled) throw new HttpError(409, 'Browser notifications are not switched on for this site yet.', 'push_unavailable');
    const subscription = parse(pushSubscriptionInput, req.body);
    await n.subscribe(req.ctx, subscription, String(req.get('user-agent') ?? '').slice(0, 300) || null);
    res.status(204).end();
  });

  r.delete('/push', async (req, res) => {
    const { endpoint } = parse(pushEndpointInput, req.body);
    await n.unsubscribe(req.ctx, endpoint);
    res.status(204).end();
  });

  return r;
}
