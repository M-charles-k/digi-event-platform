import { Router } from 'express';
import { HttpError, notFound } from '../errors.js';
import { requireAuth } from '../middleware/session.js';
import { demoOutcomeInput, parse, referenceParam, verifyInput } from '../validation.js';

/**
 * Paying for a booking. The browser only ever *asks* what happened to a payment; whether money arrived is decided
 * from Paystack's own answer (or, in the practice checkout, from this server), never from anything the page says.
 */
export function paymentsRouter({ payments, store, config }) {
  const r = Router();

  // Paystack calls this itself when a charge succeeds. No cookies, no Origin: the signature is the proof.
  r.post('/paystack/webhook', async (req, res) => {
    await payments.handleWebhook(req.rawBody, req.get('x-paystack-signature'));
    res.json({ ok: true });
  });

  // The page Paystack sends people back to asks this. Safe to repeat, so the page can poll while M-Pesa is still pending.
  r.post('/verify', requireAuth, async (req, res) => {
    const { reference } = parse(verifyInput, req.body);
    res.json(await payments.settle(req.ctx, reference));
  });

  // ---- The practice checkout (PAYMENTS=demo): looks like a payment page, moves no money ----
  r.use('/demo', (_req, _res, next) => (payments.mode === 'demo' ? next() : next(new HttpError(404, 'That page does not exist.', 'not_found'))));

  r.get('/demo/:reference', requireAuth, async (req, res) => {
    const p = await store.payments.lookup(req.ctx, parse(referenceParam, req.params.reference));
    if (!p) throw notFound('That payment');
    res.json({ payment: { reference: p.reference, amount: p.amount_subunits / 100, currency: p.currency, status: p.status, event_title: p.event_title } });
  });

  r.post('/demo/:reference', requireAuth, async (req, res) => {
    const reference = parse(referenceParam, req.params.reference);
    const { outcome } = parse(demoOutcomeInput, req.body);
    if (!(await store.payments.lookup(req.ctx, reference))) throw notFound('That payment');
    res.json(await payments.demoComplete(req.ctx, reference, outcome));
  });

  return r;
}
