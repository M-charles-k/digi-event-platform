import { Router } from 'express';
import { notFound } from '../errors.js';
import { requireAuth } from '../middleware/session.js';
import { ticketSvg } from '../qr.js';
import { idParam, parse } from '../validation.js';

export function bookingsRouter(store, payments, config) {
  const r = Router();

  r.get('/', requireAuth, async (req, res) => {
    res.json({ bookings: await store.bookings.listMine(req.ctx) });
  });

  // The QR picture for one of my own tickets. Cancelled bookings have none.
  r.get('/:id/qr.svg', requireAuth, async (req, res) => {
    const id = parse(idParam, req.params.id);
    const booking = (await store.bookings.listMine(req.ctx)).find((b) => b.id === id && b.booking_status === 'confirmed' && b.code);
    if (!booking) throw notFound('That ticket');
    res.set('Cache-Control', 'private, max-age=3600').type('image/svg+xml').send(await ticketSvg(booking.code));
  });

  // "Pay now" for a booking whose seats are being held. The store says why not when it can't be paid
  // (already paid, the 15 minutes ran out, or it isn't yours).
  r.post('/:id/pay', requireAuth, async (req, res) => {
    const origin = config.publicUrl || `${req.protocol}://${req.get('host')}`;
    res.json({ payment: { url: (await payments.checkout(req.ctx, { id: parse(idParam, req.params.id) }, origin)).url } });
  });

  r.post('/:id/cancel', requireAuth, async (req, res) => {
    res.json({ booking: await store.bookings.cancel(req.ctx, parse(idParam, req.params.id)) });
  });

  return r;
}
