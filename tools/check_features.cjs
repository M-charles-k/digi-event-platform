#!/usr/bin/env node
/* Browser checks for the night-of features: the ticket that opens, the door's arrivals chart, Plan my week,
   Surprise me, and the doors intro. Run against a freshly started demo server:
       cd backend && PORT=3111 node src/server.js        (in one terminal)
       BASE=http://localhost:3111 node tools/check_features.cjs     (in another; needs: npm i -g playwright)
   It creates its own demo events and guests, so it needs the demo (in-memory) store and leaves nothing behind. */
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:3111';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const H = { origin: BASE, 'content-type': 'application/json' };
const call = async (ctx, method, url, data) => { const r = await ctx.request.fetch(BASE + url, { method, headers: H, data }); return { status: r.status(), json: await r.json().catch(() => ({})) }; };
// A page that redirects (like /door when signed out) can replace the document between two steps; try once more after it settles.
const evalSafe = async (pg, fn) => { try { return await pg.evaluate(fn); } catch (e) { if (!/context was destroyed|navigation/i.test(String(e))) throw e; await pg.waitForLoadState('domcontentloaded'); return pg.evaluate(fn); } };
const skipIntro = (ctx) => ctx.addInitScript(() => { try { sessionStorage.setItem('end-intro', '1'); } catch {} });
(async () => {
  const b = await chromium.launch();

  console.log('\n== digi intro ==');
  {

    const fresh = await b.newContext({ viewport: { width: 1280, height: 720 } });
    const p = await fresh.newPage();
    await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    ok(await p.evaluate(() => document.documentElement.classList.contains('is-intro')), 'the digi intro plays on the first visit');
    await p.waitForTimeout(3000);
    ok(await p.evaluate(() => !document.documentElement.classList.contains('is-intro') && getComputedStyle(document.querySelector('.intro')).display === 'none'), 'and is gone by itself after about two and a half seconds');
    await p.reload({ waitUntil: 'domcontentloaded' });
    ok(await p.evaluate(() => !document.documentElement.classList.contains('is-intro')), 'it does not play again in the same visit');
    await p.goto(BASE + '/door', { waitUntil: 'domcontentloaded' });
    const fresh2 = await b.newContext({ viewport: { width: 1280, height: 720 } });
    await fresh2.addInitScript(() => { // note, per page, whether the intro class was ever switched on (a signed-out /door then redirects to /login)
      new MutationObserver(() => { if (document.documentElement.classList.contains('is-intro')) try { sessionStorage.setItem('intro-on:' + location.pathname, '1'); } catch {} })
        .observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
      if (document.documentElement.classList.contains('is-intro')) try { sessionStorage.setItem('intro-on:' + location.pathname, '1'); } catch {}
    });
    const p2 = await fresh2.newPage(); await p2.goto(BASE + '/door', { waitUntil: 'load' }); await p2.waitForTimeout(800);
    ok(await evalSafe(p2, () => sessionStorage.getItem('intro-on:/door') === null), 'door staff pages never get the intro');
    const reduced = await b.newContext({ reducedMotion: 'reduce' }); const p3 = await reduced.newPage(); await p3.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    ok(await p3.evaluate(() => !document.documentElement.classList.contains('is-intro') && getComputedStyle(document.querySelector('.intro')).display === 'none'), 'reduced motion: no intro');
    const calm = await b.newContext(); await calm.addInitScript(() => { try { localStorage.setItem('end-motion', 'calm'); } catch {} });
    const p4 = await calm.newPage(); await p4.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    ok(await p4.evaluate(() => !document.documentElement.classList.contains('is-intro')), 'Calm motion: no intro');
    for (const c of [fresh, fresh2, reduced, calm]) await c.close();

  }

  console.log('\n== the ticket that opens ==');
  {

  const hostCtx = await b.newContext(); const guestCtx = await b.newContext({ viewport: { width: 390, height: 844 } });
  const post = async (ctx, url, data) => { const r = await ctx.request.post(BASE + url, { headers: H, data }); return { status: r.status(), json: await r.json().catch(() => ({})) }; };
  ok((await post(hostCtx, '/api/auth/login', { email: 'host@demo.test', password: 'demo-host-pass' })).status === 200, 'host signs in');
  const start = new Date(Date.now() + 15 * 60e3).toISOString(), end = new Date(Date.now() + 3 * 3600e3).toISOString();
  const ev = await post(hostCtx, '/api/organizer/events', { title: 'Live Ticket Night', category: 'Music', description: 'x', start_date: start, end_date: end, location: 'Nairobi', price: 0, max_attendees: 20 });
  ok(ev.status === 201, 'host creates an event starting soon');
  const evId = ev.json.event.id;
  const reg = await post(guestCtx, '/api/auth/register', { email: `live${Date.now()}@example.com`, password: 'correct horse battery', first_name: 'Live', last_name: 'Guest' });
  ok(reg.status === 201 || reg.status === 200, 'guest registers');
  const bk = await post(guestCtx, `/api/events/${evId}/bookings`, { tickets: 1 });
  ok(bk.status === 201, 'guest books a free ticket (' + bk.status + ')');
  const booking = bk.json.booking || bk.json; const code = booking.code;
  const page = await guestCtx.newPage(); const errs = []; page.on('pageerror', e => errs.push(String(e))); page.on('console', m => m.type() === 'error' && errs.push(m.text()));
  await page.goto(BASE + '/bookings'); await page.waitForSelector('.booking-row');
  ok(await page.locator('.in-tile').count() === 0 && await page.locator('.qr').count() === 1, 'ticket shows the QR before check-in');
  // open the big QR so we can see it react as well
  await page.click('.qr'); await page.waitForSelector('dialog.dlg--qr[open]');
  const t0 = Date.now();
  const ci = await post(hostCtx, `/api/door/events/${evId}/check-in`, { code });
  ok(ci.status === 200, 'host scans the ticket (' + ci.status + ')');
  await page.waitForSelector('dialog .in-tile', { timeout: 15000 });
  ok(true, 'the open QR dialog turned into "You’re in" after ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
  await page.click('dialog .btn'); await page.waitForTimeout(300);
  ok(await page.locator('.booking-row .in-tile').count() === 1, 'the ticket row now shows the "You’re in" tile');
  ok(await page.locator('.booking-row .qr').count() === 0, 'the QR code is gone');
  ok((await page.locator('.in-tile').innerText()).includes('Checked in at'), 'it says when');
  ok(await page.locator('.toast').filter({ hasText: 'checked in' }).count() >= 1, 'a toast says so');

  // reload: the tile is still there, no animation class
  await page.reload(); await page.waitForSelector('.booking-row .in-tile');
  ok(await page.locator('.in-tile.is-new').count() === 0, 'after a reload it is the plain tile (no replay)');
  ok(errs.length === 0, 'no console errors ' + JSON.stringify(errs));

  }

  console.log('\n== door arrivals chart ==');
  {

  const hostCtx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const post = async (ctx, url, data) => { const r = await ctx.request.post(BASE + url, { headers: H, data }); return { status: r.status(), json: await r.json().catch(() => ({})) }; };
  await post(hostCtx, '/api/auth/login', { email: 'host@demo.test', password: 'demo-host-pass' });
  const ev = await post(hostCtx, '/api/organizer/events', { title: 'Arrivals Night', category: 'Music', description: 'x', start_date: new Date(Date.now() + 5 * 60e3).toISOString(), end_date: new Date(Date.now() + 3 * 3600e3).toISOString(), location: 'Nairobi', price: 0, max_attendees: 40 });
  const id = ev.json.event.id;
  // six guests book and get scanned
  for (let i = 0; i < 6; i++) {
    const g = await b.newContext();
    await post(g, '/api/auth/register', { email: `arr${Date.now()}${i}@example.com`, password: 'correct horse battery', first_name: 'Guest' + i, last_name: 'T' });
    const bk = await post(g, `/api/events/${id}/bookings`, { tickets: i === 0 ? 3 : 1 });
    const ci = await post(hostCtx, `/api/door/events/${id}/check-in`, { code: bk.json.booking.code });
    if (ci.status !== 200) console.log('check-in failed', ci.status);
    await g.close();
  }
  const page = await hostCtx.newPage(); const errs = []; page.on('pageerror', e => errs.push(String(e))); page.on('console', m => m.type() === 'error' && errs.push(m.text()));
  await page.goto(`${BASE}/organize/events/${id}#door`); await page.waitForSelector('.arrivals:not([hidden])');
  ok(true, 'arrivals chart appears once people are in');
  const bars = await page.locator('.arrivals__bar').count();
  ok(bars >= 8 && bars <= 16, 'between 8 and 16 bars (' + bars + ')');
  ok(await page.locator('.arrivals__bar.is-peak').count() === 1, 'one bar is marked busiest');
  const text = await page.locator('.arrivals__text').innerText();
  ok(/^Busiest 15 minutes: \d{1,2}:\d\d to \d{1,2}:\d\d, \d+ people?\. 8 people in so far\.$/.test(text) && !text.includes('[object'), 'text names the busiest block and the total: ' + text);
  ok((await page.locator('.door__progress').innerText()).includes('8 of 8'), 'matches the "N of M are in" count');
  await page.waitForTimeout(2300); await page.locator('.door__progress').scrollIntoViewIfNeeded();
  ok(errs.length === 0, 'no console errors ' + JSON.stringify(errs));

  }

  console.log('\n== plan my week and surprise me ==');
  {

  const item = (pg, t) => pg.locator('.plan-item').filter({ has: pg.locator('.plan-item__title', { hasText: t }) });
  const hostCtx = await b.newContext();
  const guestCtx = await b.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  for (const c of [hostCtx, guestCtx]) await c.addInitScript(() => { try { sessionStorage.setItem('end-intro', '1'); } catch {} });
  await call(hostCtx, 'POST', '/api/auth/login', { email: 'host@demo.test', password: 'demo-host-pass' });
  const hr = (h) => new Date(Date.now() + h * 3600e3).toISOString();
  const mk = async (title, from, len) => (await call(hostCtx, 'POST', '/api/organizer/events', { title, category: 'Music', description: 'x', start_date: hr(from), end_date: hr(from + len), location: 'Kilimani', price: 0, max_attendees: 50 })).json.event;
  const e1 = await mk('Clash One', 26, 3), e2 = await mk('Clash Two', 27, 2), e3 = await mk('Booked Three', 40, 2);
  await call(guestCtx, 'POST', '/api/auth/register', { email: `plan${Date.now()}@example.com`, password: 'correct horse battery', first_name: 'Plan', last_name: 'Guest' });
  ok((await call(guestCtx, 'PUT', `/api/saved/${e1.id}`)).status < 300, 'guest saves Clash One');
  ok((await call(guestCtx, 'PUT', `/api/saved/${e2.id}`)).status < 300, 'guest saves Clash Two');
  ok((await call(guestCtx, 'POST', `/api/events/${e3.id}/bookings`, { tickets: 1 })).status === 201, 'guest books Booked Three');
  const page = await guestCtx.newPage(); const errs = []; page.on('pageerror', e => errs.push(String(e))); page.on('console', m => m.type() === 'error' && errs.push(m.text()));
  await page.goto(BASE + '/plan'); await page.waitForSelector('.plan__days');
  // find the week holding the clash (this week or next)
  if (await page.locator('.plan-item').count() === 0) { await page.click('[aria-label="Next week"]'); }
  ok(await item(page, 'Clash One').count() === 1 && await item(page, 'Clash Two').count() === 1, 'both saved events appear on their day');
  ok(await page.locator('.plan__clash').count() === 1 && (await page.locator('.plan__clash').innerText()).includes('Clash One and Clash Two'), 'the overlap is called out at the top');
  ok((await item(page, 'Clash One').innerText()).includes('Overlaps with Clash Two'), 'and on each event, in words');
  const booked = item(page, 'Booked Three');
  if (await booked.count() === 0) await page.click('[aria-label="Next week"]');
  ok((await item(page, 'Booked Three').innerText()).includes('Booked'), 'the booked ticket is marked Booked');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=Add this week to my calendar')]);
  const text = require('fs').readFileSync(await dl.path(), 'utf8');
  ok(/BEGIN:VCALENDAR/.test(text) && /SUMMARY:Clash One/.test(text), 'the calendar file downloads and holds the week’s events');
  // phone: no sideways scroll
  await page.setViewportSize({ width: 390, height: 844 });
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll on a phone');

  await page.setViewportSize({ width: 1280, height: 900 });
  // un-save Clash Two from the plan: clash disappears
  if (await item(page, 'Clash Two').count() === 0) await page.click('[aria-label="Previous week"]');
  await item(page, 'Clash Two').locator('.save-inline').click();
  await page.waitForTimeout(400);
  ok(await item(page, 'Clash Two').count() === 0 && await page.locator('.plan__clash').count() === 0, 'removing a saved event takes it off the plan and clears the clash');

  ok(errs.length === 0, 'plan page: no console errors ' + JSON.stringify(errs));

  // ---- Surprise me ----
  const home = await guestCtx.newPage(); const herrs = []; home.on('pageerror', e => herrs.push(String(e))); home.on('console', m => m.type() === 'error' && herrs.push(m.text()));
  await home.goto(BASE + '/'); await home.waitForSelector('#surprise:not([hidden])');
  await home.click('#surprise'); await home.waitForSelector('dialog.dlg--deck[open]');
  const total = parseInt((await home.locator('.deck__count').innerText()).split(' of ')[1]);
  ok(total >= 2, 'the deck opens with cards (' + total + ')');
  const first = await home.locator('.deck__card:not(.deck__card--peek) h3').innerText();
  await home.keyboard.press('ArrowRight'); await home.waitForTimeout(600);
  ok(!(await home.locator('.deck__card:not(.deck__card--peek) h3').innerText()).includes(first), 'ArrowRight saves and shows the next card');
  const savedList = (await call(guestCtx, 'GET', '/api/saved')).json.event_ids;
  ok(savedList.length >= 2, 'the server really has the saved event (' + savedList.length + ' saved)');
  // drag left to skip
  const card = home.locator('.deck__card:not(.deck__card--peek)'); const box = await card.boundingBox();
  await home.mouse.move(box.x + box.width / 2, box.y + 120); await home.mouse.down(); await home.mouse.move(box.x + box.width / 2 - 200, box.y + 130, { steps: 8 }); await home.mouse.up(); await home.waitForTimeout(600);
  ok(parseInt((await home.locator('.deck__count').innerText()).split(' ')[0]) === 3, 'dragging a card left skips it');
  // a short drag settles back
  const box2 = await home.locator('.deck__card:not(.deck__card--peek)').boundingBox();
  await home.mouse.move(box2.x + 100, box2.y + 120); await home.mouse.down(); await home.mouse.move(box2.x + 140, box2.y + 120, { steps: 4 }); await home.mouse.up(); await home.waitForTimeout(500);
  ok(parseInt((await home.locator('.deck__count').innerText()).split(' ')[0]) === 3, 'a short drag settles back without deciding');

  // run to the end
  for (let i = 0; i < total; i++) { if (await home.locator('.deck__done').count()) break; await home.keyboard.press('ArrowLeft'); await home.waitForTimeout(330); }
  ok(await home.locator('.deck__done').count() === 1, 'the deck ends with a summary');
  ok(await home.locator('a[href="/plan"]').filter({ hasText: 'See my week' }).count() === 1, '"See my week" is offered after saving');
  await home.keyboard.press('Escape'); await home.waitForTimeout(200);
  ok(await home.locator('dialog.dlg--deck').count() === 0, 'Escape closes the deck');
  ok(herrs.length === 0, 'home: no console errors ' + JSON.stringify(herrs));

  // signed out: saving asks to sign in and the card stays
  const anon = await b.newContext({ viewport: { width: 390, height: 844 } }); await anon.addInitScript(() => { try { sessionStorage.setItem('end-intro', '1'); } catch {} });
  const ap = await anon.newPage(); await ap.goto(BASE + '/'); await ap.waitForSelector('#surprise:not([hidden])'); await ap.click('#surprise'); await ap.waitForSelector('dialog.dlg--deck[open]');
  const before = await ap.locator('.deck__count').innerText();
  await ap.click('.deck__actions .btn--primary'); await ap.waitForTimeout(500);
  ok((await ap.locator('.deck__note').innerText()).includes('Sign in to save') && (await ap.locator('.deck__count').innerText()) === before, 'signed out: Save asks them to sign in and keeps the card');


  }

  console.log('\n== digi brand, two themes, glow cards ==');
  {
    const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } }); await skipIntro(ctx);
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    await p.goto(BASE + '/'); await p.waitForSelector('#grid .event-card'); await p.waitForTimeout(1500);
    ok(await p.evaluate(() => document.title.includes('digi') && !/next door/i.test(document.body.innerText)), 'the page and its text say digi, not Event Next Door');
    ok(await p.locator('.site-header svg.digi-logo').count() === 1 && await p.locator('.site-header .dg-d').count() === 1 && await p.locator('.site-header .dg-spark').count() === 1 && await p.locator('.site-header .dg-l').count() === 3, 'the header shows the digi logo: the d, its spark and the letters i-g-i');
    ok(await p.evaluate(() => getComputedStyle(document.querySelector('.site-header .dg-d')).fill.startsWith('url') && getComputedStyle(document.querySelector('.site-header .dg-l')).fill !== 'none' && document.querySelector('.site-header .brand').getAttribute('aria-label') === 'digi, home'), 'the logo is painted (gradient d, solid letters) and the link is named "digi, home"');
    // the spark is a hole: its colour is the page colour, in both themes
    for (const theme of ['zerog', 'daylight']) {
      await p.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      ok(await p.evaluate(() => getComputedStyle(document.querySelector('.site-header .dg-spark')).fill === getComputedStyle(document.body).backgroundColor), 'the spark is cut out of the d in ' + theme);
    }
    // two themes only
    const seen = new Set();
    for (let i = 0; i < 4; i++) { seen.add(await p.evaluate(() => document.documentElement.dataset.theme)); await p.click('[data-theme-btn]'); await p.waitForTimeout(150); }
    ok(seen.size === 2 && !seen.has('pixel'), 'the theme button cycles through exactly two themes: ' + [...seen].join(', '));
    await p.evaluate(() => { localStorage.setItem('end-theme', 'pixel'); }); await p.reload(); await p.waitForSelector('#grid .event-card');
    ok(await p.evaluate(() => document.documentElement.dataset.theme !== 'pixel'), 'a saved "pixel" choice falls back to a current theme');
    ok(await p.evaluate(() => !document.querySelector('canvas.fx-pixels')), 'no pixel-card canvas is drawn any more');
    // glow
    const glow = await p.evaluate(() => [...document.querySelectorAll('#grid .event-card')].slice(0, 8).map((c) => ({ a: c.style.getPropertyValue('--glow-a'), ready: c.classList.contains('has-glow'), layer: !!c.querySelector(':scope > .glow'), photoUntouched: c.querySelector('.event-card__media img') && !c.querySelector('.event-card__media img').crossOrigin })));
    ok(glow.length >= 6 && glow.every((g) => g.layer && g.ready), 'every card has a glow layer with colours ready');
    ok(new Set(glow.map((g) => g.a)).size >= 4, 'different events glow in different colours: ' + glow.map((g) => g.a).join(' '));
    ok(glow.every((g) => g.photoUntouched), 'the visible photo is separate and left alone');
    const hov = await p.locator('#grid .event-card').nth(1); await hov.scrollIntoViewIfNeeded(); const op0 = await hov.locator('.glow').evaluate((e) => +getComputedStyle(e).opacity);
    await hov.hover(); await p.waitForTimeout(900); const op1 = await hov.locator('.glow').evaluate((e) => +getComputedStyle(e).opacity);
    ok(op1 > op0 + 0.2, `hover strengthens the glow (${op0.toFixed(2)} to ${op1.toFixed(2)})`);
    ok(await hov.locator('.glow img').evaluate((e) => getComputedStyle(e).opacity) !== '0', 'desktop: the blurred copy of the photo is shown');
    ok(errs.length === 0, 'no console errors ' + JSON.stringify(errs));
    await ctx.close();
    // phone: lighter version
    const m = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); await skipIntro(m);
    const mp = await m.newPage(); await mp.goto(BASE + '/'); await mp.waitForSelector('#grid .event-card'); await mp.evaluate(() => document.querySelector('#discover').scrollIntoView()); await mp.waitForTimeout(1500);
    const mob = await mp.evaluate(() => { const c = document.querySelector('#grid .event-card'); const g = c.querySelector('.glow'); return { filter: getComputedStyle(g).filter, img: getComputedStyle(g.querySelector('img')).opacity, ready: c.classList.contains('has-glow') }; });
    ok(mob.filter === 'none' && mob.img === '0' && mob.ready, 'phone: no blur filter and no blurred photo, only the soft colours');
    ok(await mp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'phone: the glow does not cause sideways scrolling');
    await m.close();
    // reduced motion: static
    const r = await b.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' }); await skipIntro(r);
    const rp = await r.newPage(); await rp.goto(BASE + '/'); await rp.waitForSelector('#grid .event-card'); await rp.waitForTimeout(1200);
    ok(await rp.evaluate(() => { const g = document.querySelector('#grid .event-card .glow'); return getComputedStyle(g).transitionDuration.split(',').every((d) => parseFloat(d) < 0.001); }), 'reduced motion: the glow does not animate');
    await r.close();
  }


  console.log('\n== roles, host requests, admin and profile ==');
  {
    const stamp = Date.now();
    const visible = (pg, sel) => pg.evaluate((q) => [...document.querySelectorAll(q)].some((e) => getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0), sel);
    const mk = async (email, password, first = 'Role') => {
      const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } }); await skipIntro(ctx);
      const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', (e) => errs.push(String(e))); pg.on('console', (m) => m.type() === 'error' && !/status of 40[0139]/.test(m.text()) && errs.push(m.text()));
      return { ctx, pg, errs };
    };
    // a brand-new guest and a second one for the "not approved" path
    const A = await mk(), B = await mk();
    const emails = { A: `ra${stamp}@example.com`, B: `rb${stamp}@example.com` };
    for (const [k, who] of [['A', A], ['B', B]]) {
      const r = await call(who.ctx, 'POST', '/api/auth/register', { email: emails[k], password: 'correct horse battery', first_name: 'Guest' + k, last_name: 'Role' });
      ok(r.status === 201 || r.status === 200, `new guest ${k} registers`);
      ok(r.json.user?.role === 'attendee', `new guest ${k} starts as an attendee`);
    }
    await A.pg.goto(BASE + '/'); await A.pg.waitForSelector('[data-signout]', { state: 'attached' }); await A.pg.waitForTimeout(400);
    ok(await visible(A.pg, '[data-for="attendee"]') && !(await visible(A.pg, '[data-for="host"]')) && !(await visible(A.pg, '[data-for="admin"]')), 'menu for a guest: "Become a host" shown, Organize and Admin hidden');
    await A.pg.goto(BASE + '/organize'); await A.pg.waitForURL('**/become-organizer', { timeout: 5000 });
    ok(true, 'a guest who opens /organize is sent to the host request page');
    await A.pg.goto(BASE + '/admin'); await A.pg.waitForSelector('.state');
    ok((await A.pg.textContent('.state')).includes('for digi admins'), 'a guest who opens /admin is told it is for admins');
    ok((await call(A.ctx, 'GET', '/api/admin/overview')).status === 403, 'the admin API answers a guest with 403');
    ok((await call(A.ctx, 'POST', '/api/organizer/images', {})).status === 403, 'the host API answers a guest with 403');

    // the request form
    await A.pg.goto(BASE + '/become-organizer'); await A.pg.waitForSelector('#brand_name');
    await A.pg.click('button[type=submit]'); await A.pg.waitForTimeout(300);
    ok(await A.pg.evaluate(() => document.activeElement && document.activeElement.id === 'brand_name' && document.activeElement.getAttribute('aria-invalid') === 'true') || (await A.pg.locator('[aria-invalid="true"], .alert--error').count()) > 0, 'sending an empty request shows what is missing');
    await A.pg.fill('#brand_name', `Role Test ${stamp}`); await A.pg.fill('#about', 'We run small food markets on Saturdays in Nairobi.');
    await A.pg.click('button[type=submit]'); await A.pg.waitForSelector('#pending-h');
    ok((await A.pg.textContent('.account__status')).includes('Waiting for review'), 'after sending, the page says the request is waiting');
    await A.pg.reload(); await A.pg.waitForSelector('#pending-h');
    ok(true, 'the waiting state is still there after a reload');
    ok((await call(A.ctx, 'POST', '/api/application', { brand_name: 'Again', about: 'A second request while one is waiting.' })).status === 409, 'a second request while one is waiting is refused');

    await B.pg.goto(BASE + '/become-organizer'); await B.pg.waitForSelector('#brand_name');
    await B.pg.fill('#brand_name', `Role Reject ${stamp}`); await B.pg.fill('#about', 'A pop-up event about nothing in particular, honestly.');
    await B.pg.click('button[type=submit]'); await B.pg.waitForSelector('#pending-h');

    // admin
    const AD = await mk(); await call(AD.ctx, 'POST', '/api/auth/login', { email: 'admin@demo.test', password: 'demo-admin-pass' });
    await AD.pg.goto(BASE + '/admin'); await AD.pg.waitForSelector('.kpis');
    ok((await AD.pg.locator('.kpis .kpi').count()) === 8, 'admin overview shows eight number tiles');
    ok(await visible(AD.pg, '[data-for="admin"]') && await visible(AD.pg, '[data-for="host"]') && !(await visible(AD.pg, '[data-for="attendee"]')), 'menu for an admin: Admin and Organize shown, "Become a host" hidden');
    await AD.pg.click('#tab-requests'); await AD.pg.waitForSelector('.reqcard');
    const card = (name) => AD.pg.locator('.reqcard', { hasText: name });
    ok(await card(`Role Test ${stamp}`).count() === 1 && await card(`Role Reject ${stamp}`).count() === 1, 'both new requests are listed for the admin');
    // keyboard on tabs
    await AD.pg.focus('#tab-requests'); await AD.pg.keyboard.press('ArrowRight');
    ok((await AD.pg.getAttribute('#tab-people', 'aria-selected')) === 'true', 'arrow keys move between the admin tabs');
    await AD.pg.click('#tab-requests');
    // reject without a note, then with one
    await card(`Role Reject ${stamp}`).getByRole('button', { name: 'Do not approve' }).click();
    await card(`Role Reject ${stamp}`).getByRole('button', { name: 'Send answer' }).click(); await AD.pg.waitForTimeout(200);
    ok(await card(`Role Reject ${stamp}`).count() === 1 && (await card(`Role Reject ${stamp}`).locator('[aria-invalid="true"]').count()) === 1, 'not approving without a reason is blocked and says why');
    await card(`Role Reject ${stamp}`).locator('textarea').fill('Please add a website or a past event so we can see your work.');
    await card(`Role Reject ${stamp}`).getByRole('button', { name: 'Send answer' }).click(); await AD.pg.waitForTimeout(600);
    ok(await card(`Role Reject ${stamp}`).count() === 0, 'once answered, the request leaves the waiting list');
    // approve with the confirmation dialog
    await card(`Role Test ${stamp}`).getByRole('button', { name: 'Approve', exact: true }).click();
    await AD.pg.waitForSelector('dialog[open]');
    ok((await AD.pg.textContent('dialog[open]')).includes(`Approve Role Test ${stamp}?`), 'approving asks for confirmation first');
    await AD.pg.click('dialog [data-act="yes"]'); await AD.pg.waitForTimeout(700);
    ok(await card(`Role Test ${stamp}`).count() === 0, 'approved request leaves the waiting list');

    // the guests now see the result
    const me = await call(A.ctx, 'GET', '/api/auth/me');
    ok(me.json.user?.role === 'organizer', 'the approved guest is now a host');
    await A.pg.goto(BASE + '/organize'); await A.pg.waitForSelector('h1'); await A.pg.waitForTimeout(500);
    ok(new URL(A.pg.url()).pathname === '/organize' && await visible(A.pg, '[data-for="host"]') && !(await visible(A.pg, '[data-for="attendee"]')), 'the approved guest can open Organize and the menu changed');
    await B.pg.goto(BASE + '/become-organizer'); await B.pg.waitForSelector('.alert--error.account__note');
    ok((await B.pg.textContent('.account__note')).includes('Please add a website'), 'the guest who was not approved reads the reason and can ask again');

    // people tab and activity
    await AD.pg.goto(BASE + '/admin#people'); await AD.pg.waitForSelector('.peoplerow');
    await AD.pg.fill('#people-q', emails.B); await AD.pg.waitForTimeout(700);
    ok(await AD.pg.locator('.peoplerow').count() === 1, 'searching people by email finds one person');
    await AD.pg.locator('.peoplerow').getByRole('button', { name: 'Make a host' }).click(); await AD.pg.click('dialog [data-act="yes"]'); await AD.pg.waitForTimeout(700);
    ok((await call(B.ctx, 'GET', '/api/auth/me')).json.user?.role === 'organizer', 'an admin can make someone a host from the People tab');
    await AD.pg.click('#tab-activity'); await AD.pg.waitForSelector('.activity li');
    ok((await AD.pg.textContent('.activity')).includes('approved'), 'the activity list records the approval');

    // profile
    await A.pg.goto(BASE + '/profile'); await A.pg.waitForSelector('#first_name');
    await A.pg.fill('#location', 'Westlands, Nairobi'); await A.pg.getByRole('button', { name: 'Save details' }).click(); await A.pg.waitForSelector('.alert--success');
    await A.pg.reload(); await A.pg.waitForSelector('#location');
    ok((await A.pg.inputValue('#location')) === 'Westlands, Nairobi', 'the town or area is saved and comes back');
    await A.pg.fill('#current_password', 'not my password'); await A.pg.fill('#new_password', 'another long password 1');
    await A.pg.getByRole('button', { name: 'Change password' }).click(); await A.pg.waitForSelector('#current_password[aria-invalid="true"]');
    ok((await A.pg.textContent('.field__error')).includes('current password'), 'a wrong current password is refused, with the message next to that field');
    await A.pg.fill('#current_password', 'correct horse battery');
    await A.pg.getByRole('button', { name: 'Change password' }).click(); await A.pg.waitForSelector('.alert--success');
    ok(true, 'the right current password changes the password');

    // phone width: menu, no sideways scroll
    for (const [name, who, path] of [['guest', A, '/profile'], ['admin', AD, '/admin'], ['guest', B, '/become-organizer']]) {
      await who.pg.setViewportSize({ width: 390, height: 844 }); await who.pg.goto(BASE + path); await who.pg.waitForTimeout(900);
      ok(await who.pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `phone: ${path} does not scroll sideways (${name})`);
    }
    ok(A.errs.length + B.errs.length + AD.errs.length === 0, 'no console errors on these pages ' + JSON.stringify([...A.errs, ...B.errs, ...AD.errs]));
    for (const w of [A, B, AD]) await w.ctx.close();
  }

  console.log('\n== v9: following hosts, the host directory, Featured, home lists, image sources, About and Help ==');
  {
    const anon = await b.newContext(); const fan = await b.newContext(); const admin = await b.newContext(); const host = await b.newContext();
    const login = (c, email, password) => call(c, 'POST', '/api/auth/login', { email, password });
    ok((await login(admin, 'admin@demo.test', 'demo-admin-pass')).status === 200 && (await login(host, 'host@demo.test', 'demo-host-pass')).status === 200, 'the demo admin and host can sign in');
    const email = `v9-fan-${Date.now()}@example.com`;
    ok((await call(fan, 'POST', '/api/auth/register', { email, password: 'correct horse battery', first_name: 'Fan', last_name: 'Nine' })).status === 201, 'a new fan can register');

    const dir = await call(anon, 'GET', '/api/hosts');
    const hostRow = dir.json.hosts?.[0];
    ok(dir.status === 200 && hostRow && hostRow.approved === true && Object.keys(hostRow).sort().join() === 'approved,display_name,followers,id,logo_url,upcoming', 'the host directory lists the demo host with only public fields');
    const page = await call(anon, 'GET', `/api/hosts/${hostRow.id}`);
    ok(page.json.past_events?.length === 2 && page.json.host.approved === true && page.json.host.following === false, 'the host page has two past events, the badge and following:false for a visitor');
    ok((await call(anon, 'GET', '/api/events')).json.events.every((e) => new Date(e.end_date) > new Date()), 'finished events are not on the public list');

    ok((await call(anon, 'PUT', `/api/follows/${hostRow.id}`)).status === 401, 'following needs an account');
    ok((await call(fan, 'PUT', `/api/follows/${hostRow.id}`)).status === 200 && (await call(fan, 'PUT', `/api/follows/${hostRow.id}`)).status === 200, 'following works, and twice is fine');
    ok((await call(anon, 'GET', `/api/hosts/${hostRow.id}`)).json.host.follower_count === 1 && (await call(fan, 'GET', `/api/hosts/${hostRow.id}`)).json.host.following === true, 'the follower count is public and "following" is personal');
    ok((await call(host, 'PUT', `/api/follows/${hostRow.id}`)).json.code === 'cannot_follow_self', 'a host cannot follow themselves');
    ok((await call(fan, 'PUT', '/api/follows/00000000-0000-4000-8000-000000000000')).status === 404, 'following someone with no host page is refused');
    ok((await call(host, 'GET', '/api/follows')).json.host_ids?.length === 0, 'following is private: the host cannot see their followers, only the count');

    const home = await call(fan, 'GET', '/api/home');
    ok(home.status === 200 && home.json.for_you.items.some((i) => i.reason === 'From a host you follow'), 'For you uses the hosts the fan follows');
    ok(Array.isArray(home.json.trending) && home.json.featured.length === 0 && home.json.near_you.location === null, 'Trending and Featured are lists, and Near you has no town until the fan adds one');
    ok((await call(fan, 'PUT', '/api/profile', { first_name: 'Fan', last_name: 'Nine', phone_number: null, location: 'Diani Beach, Kwale' })).status === 200, 'the fan adds a town');
    ok((await call(fan, 'GET', '/api/home')).json.near_you.items.some((i) => i.event.title.includes('Coastline')), 'Near you finds the event held in that town');

    ok((await call(fan, 'GET', '/api/admin/featured')).status === 403 && (await call(fan, 'POST', '/api/admin/events/nairobi-afterglow/featured', { featured: true })).status === 403, 'only admins can use Featured');
    ok((await call(admin, 'POST', '/api/admin/events/nairobi-afterglow/featured', { featured: true })).status === 200 && (await call(anon, 'GET', '/api/home')).json.featured[0]?.event.id === 'nairobi-afterglow', 'an admin can feature an event and it shows on the home lists');
    await call(admin, 'POST', '/api/admin/events/nairobi-afterglow/featured', { featured: false });
    ok((await call(admin, 'POST', '/api/admin/events/lakeside-poetry-evening/featured', { featured: true })).json.code === 'event_ended', 'a finished event cannot be featured');

    const photo = await call(host, 'POST', '/api/organizer/events', { title: 'Tracker photo', category: 'Music', description: 'x', start_date: new Date(Date.now() + 5 * 864e5).toISOString(), end_date: new Date(Date.now() + 5 * 864e5 + 36e5).toISOString(), location: 'Nairobi', price: 0, max_attendees: 5, image_url: 'https://tracker.example.net/p.gif' });
    ok(photo.status === 400 && photo.json.fields?.image_url, 'an image link from an unlisted site is refused');

    const csp = (await anon.request.get(BASE + '/')).headers()['content-security-policy'];
    ok(/img-src 'self' data:(;| )/.test(csp) && !/img-src[^;]*\shttps:(\s|;)/.test(csp), 'the page may no longer load images from any https site');
    for (const [path, title] of [['/about', 'About | digi'], ['/help', 'Help | digi']]) {
      const r = await anon.request.get(BASE + path); const html = await r.text();
      ok(r.status() === 200 && html.includes(`<title>${title}</title>`) && !html.includes('<!--SEO:'), `${path} is served with its own title and no unfilled markers`);
    }
    const map = await (await anon.request.get(BASE + '/sitemap.xml')).text();
    ok(map.includes('/about') && map.includes('/help') && map.includes(`/hosts/${hostRow.id}`), 'the sitemap lists About, Help and host pages');
    for (const c of [anon, fan, admin, host]) await c.close();
  }

  console.log('\n== v10: cancelling an event, notifications, push and WhatsApp (both off in demo mode) ==');
  {
    const anon = await b.newContext(); const guest = await b.newContext(); const host = await b.newContext(); const other = await b.newContext();
    await call(host, 'POST', '/api/auth/login', { email: 'host@demo.test', password: 'demo-host-pass' });
    const reg = (c, tag) => call(c, 'POST', '/api/auth/register', { email: `v10-${tag}-${Date.now()}@example.com`, password: 'correct horse battery', first_name: 'Ten', last_name: tag });
    ok((await reg(guest, 'guest')).status === 201 && (await reg(other, 'other')).status === 201, 'two new guests can register');
    const when = (days) => new Date(Date.now() + days * 864e5);
    const body = (title, days = 6, location = 'Nairobi') => ({ title, category: 'Music', description: 'Made by check_features.', start_date: when(days).toISOString(), end_date: new Date(when(days).getTime() + 72e5).toISOString(), location, price: 0, max_attendees: 10 });
    const mk = async (title, days = 6) => (await call(host, 'POST', '/api/organizer/events', body(title, days))).json.event;
    const ev = await mk('v10 cancel me');
    ok(Boolean(ev?.id), 'the host creates an event to cancel');
    ok((await call(guest, 'POST', `/api/events/${ev.id}/bookings`, { tickets: 2 })).status === 201, 'a guest books two tickets');

    ok((await call(guest, 'POST', `/api/organizer/events/${ev.id}/cancel`, { reason: 'I am not the host' })).status === 403, 'a guest cannot cancel someone else’s event');
    ok((await call(host, 'POST', `/api/organizer/events/${ev.id}/cancel`, { reason: '' })).status === 400, 'cancelling needs a reason');
    const done = await call(host, 'POST', `/api/organizer/events/${ev.id}/cancel`, { reason: 'The venue flooded.' });
    ok(done.status === 200 && done.json.cancelled_bookings === 1 && done.json.refunds_due === 0, 'the host cancels it: one booking cancelled, no refund because it was free');
    ok((await call(host, 'POST', `/api/organizer/events/${ev.id}/cancel`, { reason: 'Again' })).json.code === 'already_cancelled', 'it cannot be cancelled twice');

    const page = (await call(anon, 'GET', `/api/events/${ev.id}`)).json.event;
    ok(page.cancelled === true && page.cancel_reason === 'The venue flooded.', 'the event page data says cancelled, with the host’s reason');
    ok(!(await call(anon, 'GET', '/api/events')).json.events.some((e) => e.id === ev.id), 'a cancelled event leaves the public list');
    ok((await call(other, 'POST', `/api/events/${ev.id}/bookings`, { tickets: 1 })).json.code === 'event_cancelled', 'nobody can book a cancelled event');
    ok((await call(host, 'PUT', `/api/organizer/events/${ev.id}`, { ...body('Edited after'), start_date: ev.start_date, end_date: ev.end_date })).status === 409, 'a cancelled event cannot be edited');
    const mine = (await call(guest, 'GET', '/api/bookings')).json.bookings.find((x) => x.event.id === ev.id);
    ok(mine?.booking_status === 'cancelled' && mine.event.cancelled === true, 'the guest’s booking is cancelled and says why');

    const inbox = (await call(guest, 'GET', '/api/notifications')).json;
    const note = inbox.notifications.find((n) => n.kind === 'event_cancelled');
    ok(note && note.read === false && note.url === `/events/${ev.id}` && note.body.includes('The venue flooded.'), 'the guest is told in Notifications, with the reason and a link');
    ok((await call(guest, 'GET', '/api/notifications/unread')).json.unread >= 1 && (await call(other, 'GET', '/api/notifications')).json.notifications.every((n) => n.kind !== 'event_cancelled'), 'only the booked guest is told, and the bell has a count');
    ok((await call(other, 'POST', '/api/notifications/read', { ids: [note.id] })).json.marked === 0 && (await call(guest, 'GET', '/api/notifications')).json.notifications.find((n) => n.id === note.id).read === false, 'one person cannot mark another’s messages as read');
    ok((await call(guest, 'POST', '/api/notifications/read', { ids: [note.id] })).status === 200 && (await call(guest, 'GET', '/api/notifications')).json.notifications.find((n) => n.id === note.id).read === true, 'a message can be marked as read');
    ok((await call(anon, 'GET', '/api/notifications')).status === 401, 'notifications need an account');

    const moved = await mk('v10 move me', 7);
    await call(guest, 'POST', `/api/events/${moved.id}/bookings`, { tickets: 1 });
    ok((await call(host, 'PUT', `/api/organizer/events/${moved.id}`, { ...body('v10 move me', 7, 'Mombasa Road, Nairobi'), start_date: moved.start_date, end_date: moved.end_date })).status === 200, 'the host moves the event to another place');
    const log = (await call(anon, 'GET', `/api/events/${moved.id}`)).json.event.changes.filter((c) => c.kind === 'updated');
    ok(log?.length === 1 && log[0].changes.location?.to === 'Mombasa Road, Nairobi' && log[0].changes.location?.from === 'Nairobi', 'the change is logged for everyone: what it was and what it is now');
    ok((await call(guest, 'GET', '/api/notifications')).json.notifications.some((n) => n.kind === 'event_changed'), 'the booked guest is told about the move');

    const prefs = (await call(guest, 'GET', '/api/notifications/preferences')).json;
    ok(prefs.preferences.news_in_app === true && prefs.preferences.tickets_whatsapp === false && prefs.channels.whatsapp.enabled === false, 'preferences start with new-event news on and WhatsApp off');
    ok((await call(guest, 'PUT', '/api/notifications/preferences', { news_in_app: false })).json.preferences.news_in_app === false, 'a preference can be changed');
    const wa = await call(guest, 'PUT', '/api/notifications/preferences', { tickets_whatsapp: true, whatsapp_number: '+254712345678', whatsapp_consent: true });
    ok(wa.status === 409 && wa.json.code === 'whatsapp_unavailable', 'WhatsApp cannot be turned on while the site has it switched off');
    ok((await call(guest, 'POST', '/api/notifications/push', { endpoint: 'https://push.example.com/x', keys: { p256dh: 'p'.repeat(30), auth: 'a'.repeat(16) } })).json.code === 'push_unavailable', 'browser push says so when the server has no keys');
    const cfg = (await call(anon, 'GET', '/api/notifications/config')).json;
    ok(cfg.push.enabled === false && cfg.push.public_key === null && cfg.whatsapp.enabled === false, 'the public config shows both channels off and exposes no key');

    const sw = await anon.request.get(BASE + '/sw.js');
    ok(sw.status() === 200 && /javascript/.test(sw.headers()['content-type']) && sw.headers()['cache-control'] === 'no-cache', 'the service worker is served as JavaScript and is never cached');
    const nPage = await anon.request.get(BASE + '/notifications');
    ok(nPage.status() === 200 && (await nPage.text()).includes('<title>Notifications | digi</title>'), 'the Notifications page is served');
    ok((await (await anon.request.get(BASE + '/robots.txt')).text()).includes('Disallow: /notifications'), 'robots.txt keeps Notifications out of search');
    const jsonLd = (await (await anon.request.get(`${BASE}/events/${ev.id}`)).text());
    ok(jsonLd.includes('EventCancelled') && jsonLd.includes('Cancelled:'), 'search engines are told the event is cancelled');
    for (const c of [anon, guest, host, other]) await c.close();
  }

  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
