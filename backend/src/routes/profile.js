import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { HttpError } from '../errors.js';
import { requireAuth } from '../middleware/session.js';
import { IMAGE_TYPES, MAX_IMAGE_BYTES, sniffImage } from '../images.js';
import { emailChangeInput, parse, passwordChangeInput, profileInput } from '../validation.js';

/** The signed-in person's own details: names, phone, town or area, picture, password and email. Open to every account. */
export function profileRouter(store) {
  const r = Router();
  const p = store.profile;
  r.use(requireAuth);

  // What this site can do for the account (the demo has no email service, so it cannot change an address).
  const capabilities = { email_change: store.kind !== 'memory' };

  r.get('/', async (req, res) => {
    res.json({ profile: await p.get(req.ctx), capabilities });
  });

  r.put('/', async (req, res) => {
    res.json({ profile: await p.update(req.ctx, parse(profileInput, req.body)), capabilities });
  });

  const uploadLimiter = rateLimit({
    windowMs: 10 * 60_000,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { detail: 'Too many uploads. Please wait a few minutes and try again.', code: 'rate_limited' },
  });
  r.post('/picture', uploadLimiter, express.raw({ type: IMAGE_TYPES, limit: MAX_IMAGE_BYTES }), async (req, res) => {
    const image = sniffImage(req.body);
    if (!image) throw new HttpError(400, 'Choose a JPEG, PNG or WebP picture.', 'validation_error');
    res.json({ profile: await p.uploadPicture(req.ctx, { buffer: req.body, ...image }), capabilities });
  });

  r.delete('/picture', async (req, res) => {
    await p.removePicture(req.ctx);
    res.status(204).end();
  });

  r.post('/password', async (req, res) => {
    await p.changePassword(req.ctx, parse(passwordChangeInput, req.body));
    res.status(204).end();
  });

  r.post('/email', async (req, res) => {
    const { pending, email } = await p.changeEmail(req.ctx, parse(emailChangeInput, req.body));
    res.json({
      pending,
      email,
      message: pending ? `We sent a confirmation link to ${email}. Your email changes after you open it.` : 'Your email address was updated.',
    });
  });

  return r;
}
