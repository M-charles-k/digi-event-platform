import { Router } from 'express';
import { requireAuth } from '../middleware/session.js';
import { idParam, parse } from '../validation.js';

/** The events a signed-in person has saved to come back to. */
export function savedRouter(store) {
  const r = Router();

  r.get('/', requireAuth, async (req, res) => {
    res.json({ event_ids: await store.saved.list(req.ctx) });
  });

  // Saving twice, or removing something that isn't saved, is fine: the end result is what was asked for.
  r.put('/:id', requireAuth, async (req, res) => {
    await store.saved.add(req.ctx, parse(idParam, req.params.id));
    res.json({ saved: true });
  });

  r.delete('/:id', requireAuth, async (req, res) => {
    await store.saved.remove(req.ctx, parse(idParam, req.params.id));
    res.status(204).end();
  });

  return r;
}
