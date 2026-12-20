import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth } from '../middleware/session.js';
import { doorCheckInInput, idParam, parse } from '../validation.js';

/**
 * The door screen, for the host and for people the host invited. Guests are shown by name and ticket count
 * only: emails, prices and booking codes stay on the host's own guest list.
 */
export function doorRouter(store) {
  const r = Router();
  const d = store.door;
  r.use(requireAuth);

  r.get('/events', async (req, res) => {
    res.json({ events: await d.events(req.ctx) });
  });

  r.get('/events/:id', async (req, res) => {
    const id = parse(idParam, req.params.id);
    const event = await d.event(req.ctx, id);
    res.json({ event, role: event.role, guests: await d.guests(req.ctx, id) });
  });

  r.get('/events/:id/guests', async (req, res) => {
    res.json({ guests: await d.guests(req.ctx, parse(idParam, req.params.id)) });
  });

  // A code is the only thing between a guess and a "checked in", so this is rate limited.
  const checkInLimiter = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { detail: 'You’re scanning very quickly. Please wait a moment and try again.', code: 'rate_limited' },
  });

  r.post('/events/:id/check-in', checkInLimiter, async (req, res) => {
    const id = parse(idParam, req.params.id);
    const { code, booking_id: bookingId } = parse(doorCheckInInput, req.body);
    res.json({ check_in: await d.checkIn(req.ctx, id, { code, bookingId }) });
  });

  r.delete('/events/:id/check-in/:bookingId', async (req, res) => {
    await d.undoCheckIn(req.ctx, parse(idParam, req.params.id), parse(idParam, req.params.bookingId));
    res.status(204).end();
  });

  return r;
}
