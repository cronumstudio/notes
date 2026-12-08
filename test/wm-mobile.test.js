/**
 * Notes on the phone and inside Cronum Work: the question «is there a signal
 * again?» asked through the kit's one watcher, nothing imported late once newer code
 * took over Work's page, opening it again from the icon reaching the open window,
 *and the two narrow heads (their widths measured in a browser).
 *
 *   npm test (node --test test/wm-mobile.test.js for this alone)
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { page, freshState, newDevice } from './browser-state.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

test.afterEach(() => page.reset());

test('offline: /version after 3 s, then twice as long; an HTTP error is an answer, and Notes is back', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  await newDevice();
  const app = await freshState();
  t.after(() => { mock.timers.reset(); app.closeState(); });
  app.openState();
  page.online = false;
  const asked = [];
  page.serve('GET /version', () => { asked.push('/version'); return { status: 503, data: { error: 'unavailable' } }; });
  // A read finds no signal: Notes is offline, and the server is asked now and then.
  await app.flush();
  assert.equal(app.state.offline, true);
  mock.timers.tick(2999);
  await settle();
  assert.equal(page.sent.filter((s) => s.route === 'GET /version').length, 0);
  mock.timers.tick(1);
  await settle();
  assert.equal(page.sent.filter((s) => s.route === 'GET /version').length, 0, 'no signal: the question found none');
  page.online = true;
  mock.timers.tick(6000);
  await settle();
  assert.deepEqual(asked, ['/version'], 'twice as long, then answered');
  assert.equal(app.state.offline, false, 'a 503 is a server that can be reached');
});

test('taken off the page, nothing more is asked', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  await newDevice();
  const app = await freshState();
  t.after(() => mock.timers.reset());
  app.openState();
  page.online = false;
  await app.flush();
  app.closeState();
  page.online = true;
  page.serve('GET /version', () => ({ ok: true }));
  mock.timers.tick(60000);
  await settle();
  assert.equal(page.sent.length, 0);
});

test('newer code at the helm of Work\'s page: the editor is not imported, the note waits for the reload', async () => {
  globalThis.document ??= { querySelector: () => null };
  const { placeIn, placeGone, place } = await import('../public/js/place.js');
  const { loadEditor } = await import('../public/js/views.js');
  let late = true;
  placeIn({ route: () => '#/all', navigate() {}, onRoute() {}, active: () => true, lateCode: () => late });
  assert.equal(place.lateCode(), true);
  const outcome = await Promise.race([loadEditor().then(() => 'loaded', () => 'failed'), new Promise((resolve) => { setTimeout(() => resolve('waiting'), 50); })]);
  assert.equal(outcome, 'waiting');
  // A shell from before it said so, and Notes on its own page: never late.
  placeIn({ route: () => '#/all', navigate() {}, onRoute() {}, active: () => true });
  assert.equal(place.lateCode(), false);
  placeIn(null);
  assert.equal(place.lateCode(), false);
  placeGone();
  late = false;
});

test('Settings is not imported late either: the guard comes before its import()', () => {
  const main = read('public', 'js', 'main.js');
  const body = main.slice(main.indexOf('async function settings('), main.indexOf("await import('./settings.js')"));
  assert.match(body, /if \(place\.lateCode\(\)\) return;/);
});

test('opened again from the icon with Notes open: the open window comes to the front with its route', () => {
  const manifest = JSON.parse(read('public', 'manifest.webmanifest'));
  assert.deepEqual(manifest.launch_handler, { client_mode: ['focus-existing', 'auto'] });
  // What a live app never changes (suite-core CONVENTIONS §9).
  assert.equal(manifest.start_url, '/?app');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.id, undefined);
  const boot = read('public', 'js', 'boot.js');
  assert.match(boot, /window\.launchQueue\?\.setConsumer\(/);
});

test('the narrow heads: the drawing sheet\'s within 320 px, and the note\'s notebook before «saved»', () => {
  const css = read('public', 'css', 'app.css');
  const small = /@media \(max-width: 400px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] || '';
  assert.match(small, /\.ink-sheet__head \{ padding-inline: 8px; gap: 4px; \}/);
  assert.match(small, /\.ink-sheet__head \.ink-btn \{ width: 36px; \}/);
  const narrow = /@container notes \(max-width: 420px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] || '';
  assert.match(narrow, /\.kit-saved:not\(\[class\*="kit-saved--"\]\) > span:last-child/);
  assert.match(narrow, /position: absolute;/, 'the word hidden from sight only');
});
