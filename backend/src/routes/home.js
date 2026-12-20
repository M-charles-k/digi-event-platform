import { Router } from 'express';
import { buildHome } from '../home.js';

/**
 * The home page's extra lists: Featured, Trending, For you and Near you. Public, but "For you" and "Near you"
 * only fill in for a signed-in person. The lists are worked out in src/home.js from real bookings, saves and follows.
 */
export function homeRouter(store, payments) {
  const r = Router();
  const shown = (event) => ({ ...event, requires_payment: payments.needsPayment(event) });

  r.get('/', async (req, res) => {
    const [upcoming, trending, featured, signals] = await Promise.all([store.home.upcoming(), store.home.trending(7), store.home.featured(), store.home.signals(req.ctx)]);
    const home = buildHome({ upcoming, trending, featured, signals });
    const open = (item) => ({ ...item, event: shown(item.event) });
    res.json({
      featured: home.featured.map(open),
      trending: home.trending.map(open),
      for_you: { signed_in: home.for_you.signed_in, items: home.for_you.items.map(open) },
      near_you: { location: home.near_you.location, items: home.near_you.items.map(open) },
    });
  });

  return r;
}
