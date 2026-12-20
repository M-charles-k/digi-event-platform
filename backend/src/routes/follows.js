import { Router } from 'express';
import { requireAuth } from '../middleware/session.js';
import { idParam, parse } from '../validation.js';

/** The hosts a signed-in person follows. Following twice, or unfollowing someone not followed, is fine. */
export function followsRouter(store) {
  const r = Router();
  r.use(requireAuth);

  r.get('/', async (req, res) => {
    res.json({ host_ids: await store.follows.list(req.ctx) });
  });

  r.put('/:hostId', async (req, res) => {
    await store.follows.add(req.ctx, parse(idParam, req.params.hostId));
    res.json({ following: true });
  });

  r.delete('/:hostId', async (req, res) => {
    await store.follows.remove(req.ctx, parse(idParam, req.params.hostId));
    res.status(204).end();
  });

  return r;
}
