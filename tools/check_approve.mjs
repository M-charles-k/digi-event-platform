#!/usr/bin/env node
/* Browser check for "Mark approved": a host who was hosting before approvals existed has no Approved host badge until an
   admin approves them in People. The demo server has no such host, so this script starts its own in-memory server and makes one.
       cd backend && npm install && cd .. && node tools/check_approve.mjs        (needs: npm i -g playwright) */
import { createRequire } from 'node:module';
import { client, eventBody, signUp, startServer } from '../backend/test/helpers.js';
const { chromium } = createRequire(import.meta.url)('playwright');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

const ctx = await startServer({ demo: true });
const BASE = ctx.base;
const api = client(BASE);
const old = await signUp(api, 'Oldhost', 'organizer'); // like a host from before roles: not approved
await api.put('/api/organizer/profile', { display_name: 'Old Hand Events' });
await api.post('/api/organizer/events', eventBody({ title: 'Old Hand Night' }));
const hostId = old.user.id;
const badge = async () => (await client(BASE).get(`/api/hosts/${hostId}`)).json.host.approved;
ok((await badge()) === false, 'a host from before approvals starts without the badge');

const b = await chromium.launch();
const c = await b.newContext({ viewport: { width: 1280, height: 900 } });
const pg = await c.newPage();
const errors = [];
pg.on('pageerror', (e) => errors.push(String(e)));
pg.on('console', (m) => { if (m.type() === 'error' && !/status of 40[0139]/.test(m.text())) errors.push(m.text()); });
await pg.goto(BASE + '/login'); await pg.fill('#email', 'admin@demo.test'); await pg.fill('#password', 'demo-admin-pass');
await pg.click('#auth-form button[type=submit]'); await pg.waitForURL((u) => !String(u).includes('/login'));

await pg.goto(BASE + '/admin#people'); await pg.waitForSelector('.peoplerow');
await pg.fill('#people-q', old.email); await pg.waitForTimeout(700);
const row = pg.locator('.peoplerow');
ok((await row.count()) === 1 && (await row.locator('.approved').count()) === 0, 'People shows the old host without an Approved mark');
ok((await row.getByRole('button', { name: 'Mark approved' }).count()) === 1 && (await row.getByRole('button', { name: 'Remove host access' }).count()) === 1, 'and offers Mark approved next to Remove host access');
await row.getByRole('button', { name: 'Mark approved' }).click();
ok((await pg.locator('dialog').innerText()).includes('Nothing else changes'), 'the confirmation says nothing else changes');
await pg.click('dialog [data-act="yes"]');
await pg.waitForSelector('.peoplerow .approved');
ok((await pg.locator('.peoplerow').getByRole('button', { name: 'Mark approved' }).count()) === 0, 'once approved the button goes away and an Approved mark shows');
ok((await badge()) === true, 'the host page now says the host is approved');
await pg.goto(BASE + `/hosts/${hostId}`); await pg.waitForSelector('.host .approved');
ok((await pg.locator('.host .approved').innerText()).includes('Approved host'), 'and the host page shows the Approved host badge');
ok((await client(BASE).get(`/api/events`)).json.events.some((e) => e.title === 'Old Hand Night'), 'the host’s events were not touched');
await pg.goto(BASE + '/admin#activity'); await pg.waitForSelector('.activity li');
ok((await pg.locator('.activity').innerText()).includes('made'), 'the approval is in the activity list');
ok(errors.length === 0, 'no console errors ' + JSON.stringify(errors));

await b.close(); ctx.server.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
