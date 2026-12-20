import { Router } from 'express';
import { notFound } from '../errors.js';
import { hostCardView } from '../views.js';
import { idParam, parse } from '../validation.js';

/** Hosts' public pages, and the "Hosts on digi" strip. Anyone can read them. */
export function hostsRouter(store, payments) {
  const r = Router();
  const shown = (event) => ({ ...event, requires_payment: payments.needsPayment(event) });

  // Hosts with a public page and something coming up. Empty until a host has both.
  r.get('/', async (_req, res) => {
    res.json({ hosts: (await store.hosts.list(12)).map(hostCardView) });
  });

  r.get('/:id', async (req, res) => {
    const found = await store.hosts.get(parse(idParam, req.params.id), req.ctx);
    if (!found) throw notFound('That host');
    res.json({ host: found.host, events: found.events.map(shown), past_events: found.past_events.map(shown) });
  });

  return r;
}
