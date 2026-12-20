// The home page's quick-pick shelves are plain functions over the event list, so they are checked here without a browser.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildPicks, fillRatio, relatedEvents, freeEvents, justAdded, savedEvents, sellingFast, thisWeekend, weekendWindow } from '../../frontend/js/features/collections.js';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h, 0, 0, 0);
const ev = (id, start, over = {}) => ({ id, start_date: start.toISOString(), end_date: new Date(start.getTime() + 3_600_000).toISOString(), price: 500, max_attendees: null, spots_left: null, sold_out: false, created_at: null, ...over });

describe('weekend window (visitor’s own time)', () => {
  it('on a Wednesday it is the coming Friday 5 pm to the end of Sunday', () => {
    const w = weekendWindow(at(2026, 12, 9)); // Wed 9 Dec 2026
    assert.deepEqual([w.start.getDay(), w.start.getDate(), w.start.getHours()], [5, 11, 17]);
    assert.deepEqual([w.end.getDay(), w.end.getDate(), w.end.getHours()], [0, 13, 23]);
  });
  it('on Friday morning it is still tonight at 5 pm, on Friday evening it starts now', () => {
    assert.equal(weekendWindow(at(2026, 12, 11, 9)).start.getHours(), 17);
    const evening = at(2026, 12, 11, 19);
    assert.equal(weekendWindow(evening).start.getTime(), evening.getTime());
  });
  it('on Saturday and Sunday it runs from now to the end of Sunday', () => {
    const sat = at(2026, 12, 12, 10);
    const w = weekendWindow(sat);
    assert.equal(w.start.getTime(), sat.getTime());
    assert.equal(w.end.getDate(), 13);
    assert.equal(weekendWindow(at(2026, 12, 13, 15)).end.getDate(), 13);
  });
  it('on Monday it is the weekend six days on', () => {
    assert.equal(weekendWindow(at(2026, 12, 7)).start.getDate(), 11);
  });
});

describe('collections', () => {
  const now = at(2026, 12, 9); // Wednesday
  it('this weekend keeps events that start inside the window only', () => {
    const list = [ev('thu', at(2026, 12, 10, 19)), ev('sat', at(2026, 12, 12, 20)), ev('sun', at(2026, 12, 13, 23)), ev('mon', at(2026, 12, 14, 9)), ev('fri-early', at(2026, 12, 11, 10))];
    assert.deepEqual(thisWeekend(list, now).map((e) => e.id), ['sat', 'sun']);
  });
  it('free means a price of zero', () => {
    assert.deepEqual(freeEvents([ev('a', now, { price: 0 }), ev('b', now, { price: 1 })]).map((e) => e.id), ['a']);
  });
  it('selling fast needs a seat limit, half or more taken, and seats left; fullest first', () => {
    const list = [
      ev('half', now, { max_attendees: 40, spots_left: 20 }),
      ev('most', now, { max_attendees: 40, spots_left: 4 }),
      ev('quiet', now, { max_attendees: 40, spots_left: 30 }),
      ev('open', now), // no limit
      ev('full', now, { max_attendees: 40, spots_left: 0, sold_out: true }),
    ];
    assert.deepEqual(sellingFast(list).map((e) => e.id), ['most', 'half']);
    assert.equal(fillRatio(list[3]), null);
    assert.equal(fillRatio(list[0]), 0.5);
  });
  it('just added means the last two weeks, newest first, and ignores events with no date', () => {
    const day = 86_400_000;
    const list = [ev('old', now, { created_at: new Date(now - 20 * day).toISOString() }), ev('new1', now, { created_at: new Date(now - 2 * day).toISOString() }), ev('new2', now, { created_at: new Date(now - 1 * day).toISOString() }), ev('none', now)];
    assert.deepEqual(justAdded(list, now).map((e) => e.id), ['new2', 'new1']);
  });
  it('saved keeps the saved order and drops anything no longer listed', () => {
    const list = [ev('a', now), ev('b', now), ev('c', now)];
    assert.deepEqual(savedEvents(list, ['c', 'gone', 'a']).map((e) => e.id), ['c', 'a']);
  });
  it('only shelves with something in them are returned, saved first', () => {
    assert.deepEqual(buildPicks([ev('a', at(2026, 12, 20), { price: 100 })], { now }), []);
    const picks = buildPicks([ev('a', at(2026, 12, 12, 20), { price: 0 })], { now, saved: ['a'] });
    assert.deepEqual(picks.map((p) => p.key), ['saved', 'weekend', 'free']);
  });
});

describe('related events', () => {
  const now = at(2026, 12, 9);
  const cat = (id, day, category, over = {}) => ev(id, at(2026, 12, day), { category, ...over });
  const current = cat('me', 15, 'Music');

  it('prefers the same category when at least two others share it, soonest first, never the event itself', () => {
    const list = [current, cat('m3', 22, 'Music'), cat('f1', 11, 'Food & Lifestyle'), cat('m1', 17, 'Music'), cat('m2', 20, 'Music'), cat('m4', 25, 'Music')];
    const r = relatedEvents(current, list, { now });
    assert.equal(r.kind, 'category');
    assert.deepEqual(r.items.map((e) => e.id), ['m1', 'm2', 'm3']);
  });

  it('falls back to what is coming up soonest, with same-category events first, when fewer than two share it', () => {
    const list = [current, cat('f1', 11, 'Food & Lifestyle'), cat('m1', 19, 'Music'), cat('a1', 13, 'Arts & Culture'), cat('n1', 30, 'Nightlife'), cat('c1', 12, 'Community')];
    const r = relatedEvents(current, list, { now });
    assert.equal(r.kind, 'upcoming');
    assert.deepEqual(r.items.map((e) => e.id), ['m1', 'f1', 'c1']);
  });

  it('leaves out events that have already finished', () => {
    const past = cat('old', 1, 'Music');
    const r = relatedEvents(current, [current, past, cat('f1', 11, 'Food & Lifestyle')], { now });
    assert.deepEqual(r.items.map((e) => e.id), ['f1']);
  });

  it('is empty when there is nothing else, and handles an event with no category', () => {
    assert.deepEqual(relatedEvents(current, [current], { now }).items, []);
    const bare = ev('bare', at(2026, 12, 15));
    assert.deepEqual(relatedEvents(bare, [bare, cat('x', 12, 'Music')], { now }).items.map((e) => e.id), ['x']);
  });

  it('respects the limit', () => {
    const list = [current, ...['a', 'b', 'c', 'd'].map((id, i) => cat(id, 10 + i, 'Music'))];
    assert.equal(relatedEvents(current, list, { now, limit: 2 }).items.length, 2);
  });
});
