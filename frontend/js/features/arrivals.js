/* Who came in, and when: the door's arrivals chart. Pure functions over the guest list (checked_in_at), so what the
   chart shows always agrees with the "N of M are in" count and the table. */

/**
 * People checked in, counted in blocks of `minutes` (default 15).
 * Returns { buckets: [{ start, end, count }], total, peak, minutes }.
 * `peak` is the busiest block (the earliest one on a tie), or null when nobody is in yet.
 * The chart ends at the block holding `now` while arrivals are recent, so a quiet spell shows as a quiet spell.
 */
export function bucketArrivals(guests, { minutes = 15, now = Date.now(), maxBuckets = 16, minBuckets = 8 } = {}) {
  const size = minutes * 60_000;
  const ins = guests
    .filter((g) => g.checked_in_at)
    .map((g) => ({ t: Date.parse(g.checked_in_at), n: Number(g.number_of_attendees) || 1 }))
    .filter((x) => !Number.isNaN(x.t));
  if (!ins.length) return { buckets: [], total: 0, peak: null, minutes };

  const slot = (t) => Math.floor(t / size) * size;
  const times = ins.map((x) => x.t);
  const first = slot(Math.min(...times)), last = slot(Math.max(...times));
  const end = now - Math.max(...times) < 3_600_000 && slot(now) > last ? slot(now) : last;
  const from = Math.max(first, end - (maxBuckets - 1) * size);
  const start = Math.min(from, end - (minBuckets - 1) * size);

  const buckets = [];
  for (let s = start; s <= end; s += size) buckets.push({ start: s, end: s + size, count: 0 });
  for (const { t, n } of ins) {
    const b = buckets[Math.floor((slot(t) - start) / size)];
    if (b) b.count += n; // arrivals older than the chart still count in `total`
  }
  const total = ins.reduce((n, x) => n + x.n, 0);
  let peak = null;
  for (const b of buckets) if (b.count > 0 && (!peak || b.count > peak.count)) peak = b;
  return { buckets, total, peak, minutes };
}
