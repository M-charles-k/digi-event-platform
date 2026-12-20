import { Router } from 'express';
import { requireRole } from '../middleware/roles.js';
import { applicationStatusQuery, featuredInput, idParam, parse, reviewInput, roleInput, userSearchQuery } from '../validation.js';

/** The admin area: requests to host, people and roles, and what admins have done. Admins only. */
export function adminRouter(store) {
  const r = Router();
  const a = store.admin;
  r.use(requireRole(store, 'admin'));

  r.get('/overview', async (req, res) => {
    res.json({ overview: await a.overview(req.ctx) });
  });

  r.get('/applications', async (req, res) => {
    const { status } = parse(applicationStatusQuery, req.query);
    res.json({ applications: await a.applications(req.ctx, { status }) });
  });

  r.post('/applications/:id/review', async (req, res) => {
    const id = parse(idParam, req.params.id);
    res.json({ application: await a.review(req.ctx, id, parse(reviewInput, req.body)) });
  });

  r.get('/users', async (req, res) => {
    const { q } = parse(userSearchQuery, req.query);
    res.json({ users: await a.users(req.ctx, { q }) });
  });

  r.post('/users/:id/role', async (req, res) => {
    const id = parse(idParam, req.params.id);
    const { role } = parse(roleInput, req.body);
    res.json({ id, role: await a.setRole(req.ctx, id, role) });
  });

  // Upcoming events and which of them are on the home page's Featured list.
  r.get('/featured', async (req, res) => {
    res.json({ events: await a.featured(req.ctx) });
  });

  r.post('/events/:id/featured', async (req, res) => {
    const id = parse(idParam, req.params.id);
    const { featured } = parse(featuredInput, req.body);
    res.json({ id, featured: await a.setFeatured(req.ctx, id, featured) });
  });

  r.get('/activity', async (req, res) => {
    res.json({ activity: await a.activity(req.ctx) });
  });

  return r;
}
