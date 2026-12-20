// The ticket that opens: which bookings are watched, what counts as "just arrived", and the polling loop itself
// (timers are injected, so nothing here waits).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isWatched, newlyCheckedIn, watchTickets } from '../../frontend/js/features/liveticket.js';

const H = 3_600_000;
const NOW = Date.parse('2026-12-19T18:00:00+03:00');
const booking = (id, over = {}, event = {}) => ({
  id, booking_status: 'confirmed', checked_in_at: null,
  event: { start_date: new Date(NOW - 0.5 * H).toISOString(), end_date: new Date(NOW + 3 * H).toISOString(), ...event }, ...over,
});

describe('which tickets are watched', () => {
  it('a confirmed ticket for an event that is on now', () => assert.equal(isWatched(booking('a'), NOW), true));
  it('starts two hours before the doors open, not earlier', () => {
    const later = booking('a', {}, { start_date: new Date(NOW + 1.9 * H).toISOString(), end_date: new Date(NOW + 5 * H).toISOString() });
    assert.equal(isWatched(later, NOW), true);
    const far = booking('a', {}, { start_date: new Date(NOW + 2.1 * H).toISOString(), end_date: new Date(NOW + 5 * H).toISOString() });
    assert.equal(isWatched(far, NOW), false);
  });
  it('stops when the event is over', () => {
    const over = booking('a', {}, { start_date: new Date(NOW - 5 * H).toISOString(), end_date: new Date(NOW - 1 * H).toISOString() });
    assert.equal(isWatched(over, NOW), false);
  });
  it('ignores tickets that are already in, held, or cancelled', () => {
    assert.equal(isWatched(booking('a', { checked_in_at: new Date(NOW).toISOString() }), NOW), false);
    assert.equal(isWatched(booking('a', { booking_status: 'pending' }), NOW), false);
    assert.equal(isWatched(booking('a', { booking_status: 'cancelled' }), NOW), false);
  });
  it('ignores bad data', () => {
    assert.equal(isWatched(null, NOW), false);
    assert.equal(isWatched(booking('a', {}, { start_date: 'nonsense' }), NOW), false);
  });
});

describe('who just arrived', () => {
  it('lists only tickets that were not in before and are now', () => {
    const before = [booking('a'), booking('b', { checked_in_at: '2026-12-19T17:00:00Z' }), booking('c')];
    const after = [booking('a', { checked_in_at: '2026-12-19T17:30:00Z' }), booking('b', { checked_in_at: '2026-12-19T17:00:00Z' }), booking('c')];
    assert.deepEqual(newlyCheckedIn(before, after).map((b) => b.id), ['a']);
  });
  it('does not announce a booking it has never seen', () => {
    assert.deepEqual(newlyCheckedIn([], [booking('x', { checked_in_at: '2026-12-19T17:30:00Z' })]), []);
  });
});

describe('the polling loop', () => {
  function rig(responses) {
    const timers = [];
    const calls = { change: [], fetch: 0 };
    const w = watchTickets({
      fetchAll: async () => { calls.fetch += 1; const r = responses.shift(); if (r instanceof Error) throw r; return r; },
      onChange: (all, arrived) => calls.change.push(arrived.map((b) => b.id)),
      now: () => NOW,
      setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
      clearTimer: () => {},
    });
    return { w, timers, calls };
  }
  it('asks every few seconds, announces the arrival once, then stops asking', async () => {
    const r = rig([[booking('a')], [booking('a', { checked_in_at: '2026-12-19T17:00:00Z' })]]);
    r.w.set([booking('a')]);
    assert.equal(r.timers.length, 1);
    assert.equal(r.timers[0].ms, 6000);
    await r.timers[0].fn();               // first check: nothing new
    assert.deepEqual(r.calls.change, [[]]);
    assert.equal(r.timers.length, 2);
    await r.timers[1].fn();               // second check: the door staff have scanned it
    assert.deepEqual(r.calls.change, [[], ['a']]);
    assert.equal(r.timers.length, 2, 'nothing left to watch, so no new timer');
  });
  it('does not ask at all when no event is on', () => {
    const r = rig([]);
    r.w.set([booking('a', {}, { start_date: new Date(NOW + 48 * H).toISOString(), end_date: new Date(NOW + 50 * H).toISOString() })]);
    assert.equal(r.timers.length, 0);
  });
  it('backs off after a failed check and keeps going', async () => {
    const r = rig([new Error('offline'), [booking('a')]]);
    r.w.set([booking('a')]);
    await r.timers[0].fn();
    assert.equal(r.timers[1].ms, 20000);
    await r.timers[1].fn();
    assert.equal(r.timers[2].ms, 6000, 'back to the normal pace once it works again');
    assert.deepEqual(r.calls.change, [[]], 'a failed check never reports a change');
  });
  it('stop() ends it', async () => {
    const r = rig([[booking('a')]]);
    r.w.set([booking('a')]);
    r.w.stop();
    await r.timers[0].fn();
    assert.equal(r.calls.fetch, 0);
  });
});

// ---- the arrivals chart on the door screen ----
import { bucketArrivals } from '../../frontend/js/features/arrivals.js';
describe('arrivals in 15-minute blocks', () => {
  const T = (hh, mm) => new Date(Date.UTC(2026, 11, 19, hh, mm)).toISOString();
  const g = (when, n = 1) => ({ checked_in_at: when, number_of_attendees: n });
  const now = Date.UTC(2026, 11, 19, 19, 50);

  it('says nothing when nobody is in', () => {
    const r = bucketArrivals([{ checked_in_at: null, number_of_attendees: 2 }], { now });
    assert.deepEqual([r.buckets.length, r.total, r.peak], [0, 0, null]);
  });
  it('counts people, not bookings, and finds the busiest block', () => {
    const r = bucketArrivals([g(T(19, 2), 2), g(T(19, 10)), g(T(19, 20), 3), g(T(19, 29)), g(T(19, 35))], { now });
    assert.equal(r.total, 8);
    assert.deepEqual(r.buckets.map((b) => b.count), [0, 0, 0, 0, 3, 4, 1, 0]); // two hours ending 19:45: 19:00 is the fifth block
    assert.equal(r.peak.count, 4);
    assert.equal(new Date(r.peak.start).toISOString(), T(19, 15));
  });
  it('ties go to the earlier block', () => {
    const r = bucketArrivals([g(T(19, 5), 2), g(T(19, 20), 2)], { now: Date.UTC(2026, 11, 19, 19, 40) });
    assert.equal(new Date(r.peak.start).toISOString(), T(19, 0));
  });
  it('ends at the current block while arrivals are recent, so a quiet spell shows', () => {
    const r = bucketArrivals([g(T(19, 2))], { now });
    assert.equal(new Date(r.buckets.at(-1).start).toISOString(), T(19, 45));
    assert.equal(r.buckets.at(-1).count, 0);
  });
  it('never shows fewer than eight blocks (two hours) and at most sixteen', () => {
    assert.equal(bucketArrivals([g(T(19, 2))], { now: Date.UTC(2026, 11, 19, 19, 3) }).buckets.length, 8);
    const many = Array.from({ length: 40 }, (_, i) => g(new Date(Date.UTC(2026, 11, 19, 12, 0) + i * 15 * 60_000).toISOString()));
    const r = bucketArrivals(many, { now: Date.UTC(2026, 11, 19, 22, 0) });
    assert.equal(r.buckets.length, 16);
    assert.equal(r.total, 40, 'older arrivals still count in the total');
  });
});
