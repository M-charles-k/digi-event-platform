import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateCode, normalizeCode } from '../src/codes.js';
import { fileStem, toCsv } from '../src/csv.js';
import { sniffImage } from '../src/images.js';
import { buildSummary, dayKey, lastDays } from '../src/summary.js';
import { createMemoryStore } from '../src/store/memory.js';
import { demoHost } from '../src/store/seed.js';
import { JPEG, PNG, WEBP } from './helpers.js';

describe('door codes', () => {
  it('generates codes from the readable alphabet and accepts them back', () => {
    for (let i = 0; i < 200; i += 1) {
      const code = generateCode();
      assert.match(code, /^ENT-[A-HJ-KM-NP-Z2-9]{6}$/);
      assert.equal(normalizeCode(code), code);
    }
  });

  it('understands loosely typed codes and rejects things that cannot be codes', () => {
    assert.equal(normalizeCode('ent-7k2m9q'), 'ENT-7K2M9Q');
    assert.equal(normalizeCode(' 7K2M9Q '), 'ENT-7K2M9Q');
    assert.equal(normalizeCode('ENT 7K2 M9Q'), 'ENT-7K2M9Q');
    for (const bad of ['', 'ENT-', 'ENT-7K2M9', 'ENT-7K2M9QQ', 'ENT-0OIL11', 'hello', null, undefined, '<script>']) assert.equal(normalizeCode(bad), null, String(bad));
  });
});

describe('csv', () => {
  it('quotes commas, quotes and line breaks, and neutralises formulas', () => {
    const csv = toCsv([{ header: 'Name', value: (r) => r.name }, { header: 'Note', value: (r) => r.note }], [
      { name: 'Ada, Countess', note: 'says "hi"\nthere' },
      { name: '=SUM(A1)', note: '+254700000000' },
      { name: '@cmd', note: '-5' },
      { name: 'plain', note: null },
    ]);
    assert.equal(csv.startsWith('﻿'), true);
    const body = csv.slice(1);
    assert.ok(body.includes('"Ada, Countess","says ""hi""\nthere"'));
    assert.ok(body.includes("'=SUM(A1),'+254700000000"));
    assert.ok(body.includes("'@cmd,'-5"));
    assert.ok(body.endsWith('plain,\r\n'));
  });

  it('makes safe file names', () => {
    assert.equal(fileStem('Nairobi Afterglow!'), 'nairobi-afterglow');
    assert.equal(fileStem('../../etc/passwd'), 'etc-passwd');
    assert.equal(fileStem('Café “Ñandú”'), 'cafe-nandu');
    assert.equal(fileStem('日本語'), 'event');
  });
});

describe('photo check', () => {
  it('recognises the three allowed types by their first bytes', () => {
    assert.equal(sniffImage(JPEG).type, 'image/jpeg');
    assert.equal(sniffImage(PNG).type, 'image/png');
    assert.equal(sniffImage(WEBP).type, 'image/webp');
  });
  it('rejects everything else', () => {
    for (const bytes of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.from('GIF89a......'), Buffer.from('%PDF-1.7 .....'), Buffer.alloc(3), Buffer.alloc(40), 'text', null]) {
      assert.equal(sniffImage(bytes), null);
    }
  });
});

describe('sales summary', () => {
  it('fills missing days with zero and keeps the days in order', () => {
    const now = new Date('2026-12-03T10:00:00Z');
    const days = lastDays(14, now);
    assert.equal(days.length, 14);
    assert.equal(days.at(-1), '2026-12-03');
    assert.equal(days[0], '2026-11-20');
    const s = buildSummary({ events: [], stats: new Map(), daily: [{ day: '2026-12-01', tickets: 3, revenue: 900 }], now });
    assert.equal(s.sales_by_day.find((d) => d.day === '2026-12-01').tickets, 3);
    assert.equal(s.sales_by_day.filter((d) => d.tickets === 0).length, 13);
  });

  it('counts days in Nairobi time, not UTC', () => {
    assert.equal(dayKey(new Date('2026-12-03T21:30:00Z')), '2026-12-04'); // 00:30 the next day in Nairobi
    assert.equal(dayKey(new Date('2026-12-03T20:59:00Z')), '2026-12-03');
  });
});

describe('demo store', () => {
  it('comes with a demo host whose dashboard already has two weeks of sales', async () => {
    const store = createMemoryStore({ demo: true });
    await store.ready;
    const { user, session } = await store.auth.signIn({ email: demoHost.email, password: demoHost.password });
    const ctx = { user, token: session.accessToken };
    const s = await store.organizer.summary(ctx);
    assert.ok(s.totals.events >= 8);
    assert.ok(s.totals.tickets_sold > 10);
    assert.ok(s.totals.revenue > 0);
    assert.ok(s.totals.checked_in >= 1);
    assert.ok(s.sales_by_day.filter((d) => d.tickets > 0).length >= 8, 'a believable chart, not one lonely bar');
    const first = s.events.find((e) => e.tickets_booked > 0);
    const people = await store.organizer.attendees(ctx, first.id);
    assert.ok(people.length > 0);
    assert.ok(people.every((p) => /^ENT-/.test(p.code)));
  });

  it('is empty of accounts when demo is off (tests and Supabase never see the demo host)', async () => {
    const store = createMemoryStore({ demo: false });
    await store.ready;
    await assert.rejects(store.auth.signIn({ email: demoHost.email, password: demoHost.password }));
  });
});
