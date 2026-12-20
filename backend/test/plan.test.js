// Plan my week and Surprise me: the logic behind them, without a browser.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startOfWeek, weekDays, planItems, placeInWeek, findClashes, clashesWith, nextAfter } from '../../frontend/js/features/plan.js';
import { surpriseDeck } from '../../frontend/js/features/collections.js';
import { icsForMany, icsFor } from '../../frontend/js/features/calendar.js';

const at = (d, h = 12, m = 0) => new Date(2026, 11, d, h, m); // December 2026, visitor's own time
const ev = (id, start, hours = 2, over = {}) => ({ id, title: 'Event ' + id, start_date: start.toISOString(), end_date: new Date(start.getTime() + hours * 3_600_000).toISOString(), sold_out: false, ...over });

describe('the week', () => {
  it('starts on Monday, whatever day it is', () => {
    for (const d of [14, 15, 18, 20]) assert.equal(startOfWeek(at(d)).getDate(), 14); // Mon 14 Dec 2026 .. Sun 20 Dec
    assert.equal(startOfWeek(at(21)).getDate(), 21);
    assert.equal(startOfWeek(at(14)).getDay(), 1);
  });
  it('has seven days, each one calendar day long, even across a month end', () => {
    const days = weekDays(at(30));
    assert.equal(days.length, 7);
    assert.deepEqual(days.map((d) => d.date.getDate()), [28, 29, 30, 31, 1, 2, 3]);
    for (const d of days) assert.ok(d.end > d.start);
  });
  it('moves by whole weeks', () => {
    assert.equal(weekDays(at(14), 1)[0].date.getDate(), 21);
    assert.equal(weekDays(at(14), -1)[0].date.getDate(), 7);
  });
});

describe('what is planned', () => {
  const events = [ev('a', at(15, 18)), ev('b', at(16, 10)), ev('c', at(18, 20))];
  const booking = (e, status = 'confirmed') => ({ id: 'bk' + e.id, booking_status: status, event: e });

  it('combines saved events and confirmed bookings, one entry per event', () => {
    const items = planItems({ events, savedIds: ['a', 'b'], bookings: [booking(events[1])] });
    assert.deepEqual(items.map((i) => [i.event.id, i.saved, i.booked]), [['a', true, false], ['b', true, true]]);
  });
  it('ignores cancelled and held bookings, and events that are neither saved nor booked', () => {
    const items = planItems({ events, savedIds: [], bookings: [booking(events[0], 'cancelled'), booking(events[2], 'pending')] });
    assert.deepEqual(items, []);
  });
  it('shows a booked event even when the public list no longer has it', () => {
    const gone = ev('z', at(17, 9));
    const items = planItems({ events: [], savedIds: [], bookings: [booking(gone)] });
    assert.equal(items[0].event.id, 'z');
    assert.equal(items[0].booked, true);
  });
  it('sorts by start time', () => {
    const items = planItems({ events, savedIds: ['c', 'a', 'b'] });
    assert.deepEqual(items.map((i) => i.event.id), ['a', 'b', 'c']);
  });
  it('puts each item on the day it starts', () => {
    const items = planItems({ events, savedIds: ['a', 'b', 'c'] });
    const placed = placeInWeek(items, weekDays(at(14)));
    assert.deepEqual(placed.map((d) => d.map((i) => i.event.id)), [[], ['a'], ['b'], [], ['c'], [], []]);
    assert.deepEqual(placeInWeek(items, weekDays(at(14), 1)).flat(), []);
  });
});

describe('clashes', () => {
  const mk = (id, s, hrs) => ({ event: ev(id, s, hrs) });
  it('finds events whose times overlap', () => {
    const a = mk('a', at(15, 18), 3), b = mk('b', at(15, 20), 2), c = mk('c', at(15, 21), 1);
    const clashes = findClashes([a, b, c]);
    assert.deepEqual(clashes.map(([x, y]) => x.event.id + y.event.id), ['ab', 'bc']);
    assert.deepEqual(clashesWith(clashes, b).map((i) => i.event.id), ['a', 'c']);
    assert.deepEqual(clashesWith(clashes, a).map((i) => i.event.id), ['b']);
  });
  it('treats back-to-back events as fine', () => {
    assert.deepEqual(findClashes([mk('a', at(15, 18), 2), mk('b', at(15, 20), 1)]), []);
  });
  it('skips events with unreadable times', () => {
    assert.deepEqual(findClashes([{ event: { id: 'x', start_date: 'soon', end_date: 'later' } }, mk('b', at(15, 20), 1)]), []);
  });
  it('finds the next plan after a moment', () => {
    const items = [mk('a', at(15, 18), 1), mk('b', at(22, 9), 1)];
    assert.equal(nextAfter(items, at(20).getTime()).event.id, 'b');
    assert.equal(nextAfter(items, at(30).getTime()), null);
  });
});

describe('Surprise me deck', () => {
  const now = at(14, 9).getTime();
  const pool = [ev('a', at(15)), ev('b', at(16)), ev('c', at(17), 2, { sold_out: true }), ev('d', at(10), 2), ev('e', at(18)), ev('f', at(19))];
  const seeded = (seed = 1) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

  it('leaves out sold-out, finished and already-saved events', () => {
    const ids = surpriseDeck(pool, { now, saved: ['e'], rng: seeded() }).map((e) => e.id).sort();
    assert.deepEqual(ids, ['a', 'b', 'f']);
  });
  it('is shuffled, but the same seed gives the same order', () => {
    const one = surpriseDeck(pool, { now, rng: seeded(7) }).map((e) => e.id);
    assert.deepEqual(surpriseDeck(pool, { now, rng: seeded(7) }).map((e) => e.id), one);
    const orders = new Set(Array.from({ length: 12 }, (_, s) => surpriseDeck(pool, { now, rng: seeded(s + 1) }).map((e) => e.id).join('')));
    assert.ok(orders.size > 1, 'different seeds give different orders');
  });
  it('stops at the limit and never changes the list it was given', () => {
    const copy = pool.map((e) => e.id).join();
    assert.equal(surpriseDeck(pool, { now, limit: 2 }).length, 2);
    assert.equal(pool.map((e) => e.id).join(), copy);
  });
  it('gives an empty deck when nothing is left', () => {
    assert.deepEqual(surpriseDeck([ev('c', at(17), 2, { sold_out: true })], { now }), []);
  });
});

describe('calendar file for the week', () => {
  it('holds every event once, in one calendar', () => {
    const text = icsForMany([ev('a', at(15)), ev('b', at(16))], 'https://example.test');
    assert.equal((text.match(/BEGIN:VCALENDAR/g) || []).length, 1);
    assert.equal((text.match(/BEGIN:VEVENT/g) || []).length, 2);
    assert.ok(text.includes('UID:a@eventnextdoor') && text.includes('UID:b@eventnextdoor'));
    assert.ok(text.includes('https://example.test/events/b'));
  });
  it('the single-event file is unchanged in shape', () => {
    const text = icsFor(ev('a', at(15)), 'https://example.test');
    assert.equal((text.match(/BEGIN:VEVENT/g) || []).length, 1);
    assert.ok(text.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0'));
  });
});
