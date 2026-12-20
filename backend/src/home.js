// What the home page shows beyond the plain list: Featured, Trending, For you and Near you.
// Everything here is worked out from real data (bookings, saves, follows, the person's town); nothing is made up.
// It is a pure function, so it behaves the same with the demo store and with Supabase.

const MAX = 8;
// Words that say nothing about where an event is.
const FILLER = new Set(['kenya', 'county', 'town', 'area', 'road', 'street', 'the', 'and', 'near', 'estate']);

export const placeWords = (text) =>
  [...new Set(String(text ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !FILLER.has(w)))];

const byStart = (a, b) => a.start_date.localeCompare(b.start_date);

/**
 * @param upcoming  [{ event, host_id }]   events that have not finished; host_id only when the host has a public page
 * @param trending  [{ event_id, tickets }] tickets booked in the last week
 * @param featured  [event_id]              chosen by an admin, in order
 * @param signals   { signed_in, saved, booked: [{event_id, category}], follows, location }
 */
export function buildHome({ upcoming, trending = [], featured = [], signals }) {
  const byId = new Map(upcoming.map((u) => [u.event.id, u]));
  const open = (u) => !u.event.sold_out;

  const featuredItems = featured.map((id) => byId.get(id)).filter(Boolean).map((u) => ({ event: u.event }));

  const trendingItems = trending
    .filter((t) => t.tickets > 0 && byId.has(t.event_id) && open(byId.get(t.event_id)))
    .sort((a, b) => b.tickets - a.tickets || byStart(byId.get(a.event_id).event, byId.get(b.event_id).event))
    .slice(0, MAX)
    .map((t) => ({ event: byId.get(t.event_id).event, booked_this_week: t.tickets }));

  // For you: events from hosts the person follows, and events in categories they have booked or saved.
  const booked = new Set(signals.booked.map((b) => b.event_id));
  const saved = new Set(signals.saved);
  const follows = new Set(signals.follows);
  const likes = new Map(); // category -> how many of their bookings and saves are in it
  for (const b of signals.booked) likes.set(b.category, (likes.get(b.category) ?? 0) + 2);
  for (const id of signals.saved) {
    const u = byId.get(id);
    if (u) likes.set(u.event.category, (likes.get(u.event.category) ?? 0) + 1);
  }
  const forYouItems = !signals.signed_in
    ? []
    : upcoming
        .filter((u) => open(u) && !booked.has(u.event.id) && !saved.has(u.event.id))
        .map((u) => {
          const followed = u.host_id && follows.has(u.host_id);
          const liked = likes.get(u.event.category) ?? 0;
          return { event: u.event, score: (followed ? 10 : 0) + Math.min(liked, 6), reason: followed ? 'From a host you follow' : `More ${u.event.category}` };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || byStart(a.event, b.event))
        .slice(0, MAX)
        .map(({ event, reason }) => ({ event, reason }));

  // Near you: events whose place mentions the person's town or area. The match is on words, so it is honest about
  // being a match on the place written on the event, not a map distance.
  const words = placeWords(signals.location);
  const nearItems = !words.length
    ? []
    : upcoming
        .map((u) => {
          const there = placeWords(u.event.location);
          return { event: u.event, hits: words.filter((w) => there.includes(w)).length };
        })
        .filter((x) => x.hits > 0 && !x.event.sold_out)
        .sort((a, b) => b.hits - a.hits || byStart(a.event, b.event))
        .slice(0, MAX)
        .map(({ event }) => ({ event }));

  return {
    featured: featuredItems,
    trending: trendingItems,
    for_you: { signed_in: signals.signed_in, items: forYouItems },
    near_you: { location: signals.location ?? null, items: nearItems },
  };
}
