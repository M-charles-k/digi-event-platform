import { Router } from 'express';
import { requireAuth } from '../middleware/session.js';
import { applicationInput, parse } from '../validation.js';

/** Asking to become a host. Open to every signed-in account; an admin decides. */
export function applicationRouter(store) {
  const r = Router();
  r.use(requireAuth);

  // The person's role and their latest request (if any), so the page knows which state to show.
  r.get('/', async (req, res) => {
    const [role, application] = await Promise.all([store.roles.mine(req.ctx), store.application.mine(req.ctx)]);
    res.json({ role, application });
  });

  r.post('/', async (req, res) => {
    const application = await store.application.apply(req.ctx, parse(applicationInput, req.body));
    res.status(201).json({ application });
  });

  return r;
}
