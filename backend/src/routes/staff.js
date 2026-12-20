import { Router } from 'express';
import { requireAuth } from '../middleware/session.js';
import { inviteTokenInput, parse } from '../validation.js';

/** Invite links for door staff. Looking at an invite needs no account; accepting one does. */
export function staffRouter(store) {
  const r = Router();

  r.post('/preview', async (req, res) => {
    const { token } = parse(inviteTokenInput, req.body);
    res.json({ invite: await store.staff.preview(token) });
  });

  r.post('/accept', requireAuth, async (req, res) => {
    const { token } = parse(inviteTokenInput, req.body);
    res.json({ event: await store.staff.accept(req.ctx, token) });
  });

  return r;
}
