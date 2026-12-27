import { Router } from 'express';
import { HttpError, notFound } from '../errors.js';
import { requireAuth } from '../middleware/session.js';
import { bookingInput, idParam, listQuery, parse } from '../validation.js';

/** Public browsing, plus booking a place (which needs an account). */
export function eventsRouter(store, payments, config) {
  const r = Router();
  const origin = (req) => config.publicUrl || `${req.protocol}://${req.get('host')}`;
  const shown = (event) => ({ ...event, requires_payment: payments.needsPayment(event) });

  r.get('/', async (req, res) => {
    res.json({ events: (await store.events.list(parse(listQuery, req.query))).map(shown) });
  });

  r.get('/:id', async (req, res) => {
    const id = parse(idParam, req.params.id);
    const event = await store.events.get(id);
    if (!event) throw notFound('That event');
    // The host's public profile, when they have set one up (null otherwise; the page then shows no host card).
    // Dates, times and places that moved, and the cancellation, are public: anyone with a link to the event can see what changed.
    const [host, changes] = await Promise.all([store.hosts.ofEvent(id), store.events.changes(id)]);
    res.json({ event: { ...shown(event), host, changes } });
  });

  r.post('/:id/bookings', requireAuth, async (req, res) => {
    const id = parse(idParam, req.params.id);
    const { tickets } = parse(bookingInput, req.body);
    const event = await store.events.get(id);
    if (!event) throw notFound('That event');

    // Free events (or payments switched off): booked straight away.
    if (!payments.needsPayment(event)) return res.status(201).json({ booking: await store.bookings.book(req.ctx, id, tickets) });

    // Paid events: keep the seats for 15 minutes, then send the person to pay.
    const booking = await store.bookings.hold(req.ctx, id, tickets);
    try {
      const checkout = await payments.checkout(req.ctx, booking, origin(req));
      res.status(201).json({ booking, payment: { url: checkout.url } });
    } catch (error) {
      if (!(error instanceof HttpError) || error.status < 500) throw error;
      // The payment service hiccuped. The seats stay held, so the person can use "Pay now" in My bookings.
      res.status(201).json({ booking, payment: null, message: error.message });
    }
  });

  return r;
}
