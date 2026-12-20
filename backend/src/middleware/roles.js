import { HttpError, unauthorized } from '../errors.js';

export const HOST_MESSAGE = 'Only approved organizers can do that. Apply to host events from your account.';
export const ADMIN_MESSAGE = 'That area is for administrators.';

/**
 * Let a request through only when the signed-in person has one of these roles ("attendee", "organizer", "admin").
 * The role comes from the store on every call, never from the browser. The database checks the same thing again
 * (row-level security and the functions it exposes), so this is the friendly front door, not the only lock.
 */
export function requireRole(store, ...allowed) {
  const message = allowed.length === 1 && allowed[0] === 'admin' ? ADMIN_MESSAGE : HOST_MESSAGE;
  return async (req, _res, next) => {
    try {
      if (!req.ctx?.user) return next(unauthorized());
      const role = await store.roles.mine(req.ctx);
      if (!allowed.includes(role)) return next(new HttpError(403, message, 'role_required'));
      req.ctx.role = role;
      next();
    } catch (error) {
      next(error);
    }
  };
}
