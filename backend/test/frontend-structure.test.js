// Guards for the shape of the front end: nothing imports a file that is not there, every page gets the living
// backdrop, no page title carries an eyebrow line, and no leftover files from earlier work are shipped.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend');
const ROOT = path.resolve(FRONTEND, '..');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const pages = fs.readdirSync(FRONTEND).filter((f) => f.endsWith('.html'));
const scripts = walk(path.join(FRONTEND, 'js')).filter((f) => f.endsWith('.js') && !f.includes(`${path.sep}vendor${path.sep}`));

test('every relative import in the front end points at a file that exists', () => {
  const missing = [];
  for (const file of scripts) {
    const source = fs.readFileSync(file, 'utf8');
    for (const m of source.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
      if (!fs.existsSync(path.resolve(path.dirname(file), m[1]))) missing.push(`${path.relative(FRONTEND, file)} -> ${m[1]}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('every script a page loads exists, and every module is reachable from some page', () => {
  const entries = new Set();
  for (const page of pages) {
    const html = fs.readFileSync(path.join(FRONTEND, page), 'utf8') + fs.readFileSync(path.join(FRONTEND, 'partials/head.html'), 'utf8');
    for (const m of html.matchAll(/<script[^>]+src="([^"]+)"/g)) {
      const file = path.join(FRONTEND, m[1]);
      assert.ok(fs.existsSync(file), `${page} loads ${m[1]}, which is missing`);
      entries.add(file);
    }
  }
  const seen = new Set();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file) || !fs.existsSync(file)) continue;
    seen.add(file);
    for (const m of fs.readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) queue.push(path.resolve(path.dirname(file), m[1]));
  }
  const orphans = scripts.filter((f) => !seen.has(f)).map((f) => path.relative(FRONTEND, f));
  assert.deepEqual(orphans, [], 'unused script files should be deleted');
});

test('every page except the landing page asks for the living backdrop, and the landing hero mounts its own', () => {
  const kinds = new Set(['band', 'soft', 'fill']);
  for (const page of pages) {
    const html = fs.readFileSync(path.join(FRONTEND, page), 'utf8');
    if (page === 'index.html') {
      assert.doesNotMatch(html, /data-atmos/, 'the landing page mounts its hero in script');
      assert.match(fs.readFileSync(path.join(FRONTEND, 'js/pages/home.js'), 'utf8'), /mountAtmosphere\(\$\("\.hero"\), \{ variant: "hero" \}\)/);
      continue;
    }
    const kind = html.match(/<main[^>]*data-atmos="(\w+)"/)?.[1];
    assert.ok(kinds.has(kind), `${page} needs data-atmos="band|soft|fill" on <main> (found ${kind})`);
  }
});

test('page titles stand on their own: no eyebrow line sits above a page heading', () => {
  for (const page of pages) {
    const html = fs.readFileSync(path.join(FRONTEND, page), 'utf8');
    assert.doesNotMatch(html, /<p class="eyebrow">[^<]*<\/p>\s*<h1/, `${page} has an eyebrow above its h1`);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(FRONTEND, 'js/pages/host.js'), 'utf8'), /class: "eyebrow"/);
});

test('the header is the same on every page: no divider, and the logo leans out of it', () => {
  const css = fs.readFileSync(path.join(FRONTEND, 'css/app.css'), 'utf8');
  const header = css.slice(css.indexOf('.site-header {'), css.indexOf('}', css.indexOf('.site-header {')));
  assert.doesNotMatch(header, /border-bottom/);
  assert.match(css, /\.site-header \.brand__logo\s*\{[^}]*rotate\(-5deg\)/);
  assert.doesNotMatch(css, /\.page-home/, 'the landing-only header rules were made global');
  for (const page of pages) assert.doesNotMatch(fs.readFileSync(path.join(FRONTEND, page), 'utf8'), /<body class=/, `${page} should not need a body class`);
});

test('the style sheets are whole: balanced braces, no half-written rules, no duplicated portal block', () => {
  for (const file of walk(path.join(FRONTEND, 'css')).filter((f) => f.endsWith('.css'))) {
    const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(css.split('{').length, css.split('}').length, `${path.basename(file)} has unbalanced braces`);
    assert.doesNotMatch(css, /-webkit-mask-imag(?!e)/, `${path.basename(file)} has a cut-off property`);
  }
  const all = walk(path.join(FRONTEND, 'css')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.equal((all.match(/Atmosphere: the living backdrop/g) || []).length, 1);
  assert.equal((all.match(/\.atmos__image\.is-visible \{ opacity/g) || []).length, 2); // desktop and the narrow override
});

test('no backup, patch or note files are shipped', () => {
  const stray = walk(ROOT)
    .map((f) => path.relative(ROOT, f))
    .filter((f) => !f.startsWith(`backend${path.sep}node_modules`))
    .filter((f) => /\.(backup|bak|orig|rej)$|(^|\/)UPDATE-|-patch(\/|$)|PATCH-INSTRUCTIONS/i.test(f));
  assert.deepEqual(stray, []);
});

test('session lookup retries a busy server and never remembers a failure as "signed out"', async () => {
  const realFetch = globalThis.fetch;
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const load = async () => (await import(`../../frontend/js/core/session.js?${Math.random()}`)).getUser;
  try {
    // 429 once, then the real answer.
    let calls = 0;
    globalThis.fetch = async () => (++calls === 1 ? json(429, { detail: 'slow down' }) : json(200, { user: { id: 'u1' } }));
    assert.deepEqual(await (await load())(), { id: 'u1' });
    assert.equal(calls, 2);

    // Down for good: signed out for this call only; the next call asks again.
    calls = 0;
    globalThis.fetch = async () => { calls++; return json(503, { detail: 'down' }); };
    const getUser = await load();
    assert.equal(await getUser(), null);
    assert.equal(calls, 3);
    globalThis.fetch = async () => json(200, { user: { id: 'u2' } });
    assert.deepEqual(await getUser(), { id: 'u2' });

    // A clear "not signed in" is final and is asked once.
    calls = 0;
    globalThis.fetch = async () => { calls++; return json(200, { user: null }); };
    const again = await load();
    assert.equal(await again(), null);
    assert.equal(await again(), null);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
