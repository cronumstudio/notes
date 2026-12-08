/**
 * Notes' page: a save that met a 502 or 503 waited for the next key, the tab's name one note
 * behind in Cronum Work, a slow answer drawn over the note or list opened after it, a refused save
 * said "Saved", and drawings left open.
 *
 * state.js runs here as in the browser, on the kit's memoryLocal and a fake network (browser-state.js).
 *
 *   npm test (node --test test/audit-web.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { page, freshState, newDevice } from './browser-state.js';
import { cut } from '../public/js/ink.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const uncommented = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** The app started on this device for user 1, Notes on the page, with the signal. */
async function started() {
  page.online = true;
  const local = await newDevice();
  await local.put('meta', 'owner', 1);
  const app = await freshState();
  app.openState();
  app.state.user = { id: 1, prefs: {} };
  // The copy claimed for them (main.js start): the queue sends.
  app.adoptQueue(app.state.user);
  return { app, local };
}

test.afterEach(() => page.reset());

test('a save that met a 503 is sent again by itself, and the page is told it went', async () => {
  const { app } = await started();
  let up = false;
  page.serve('PATCH /api/notes/12', () => (up ? { id: 12, version: 4 } : { status: 503, data: { error: 'unavailable' } }));
  let told = 0;
  app.setOutboxHandlers({ onSent: () => { told += 1; } });
  const note = { id: 12, version: 3, body: 'old', notebook_id: 1 };
  assert.equal(await app.saveBody(note, 'the last words'), false, 'still waiting');
  assert.equal(app.state.offline, false, 'the network never went: no probe, no `online` to come');
  up = true;
  await sleep(3400);
  const sends = page.sent.filter((s) => s.route === 'PATCH /api/notes/12');
  assert.equal(sends.length, 2, 'tried again, with nobody typing');
  assert.equal(sends[1].body.body, 'the last words');
  assert.equal(told, 1);
  app.closeState();
});

test('the live channel back sends what waits, as in Projects', () => {
  const main = uncommented(read('public', 'js', 'main.js'));
  const resync = main.slice(main.indexOf('onResync: () => {'), main.indexOf('onAccount:'));
  assert.match(resync, /flush\(\)/);
});

test('a list answered late, after another was opened, is not drawn under it', async () => {
  const { app } = await started();
  let release = null;
  page.serve('GET /api/notes', async ({ url }) => {
    if (url.includes('notebook=1')) await new Promise((resolve) => { release = resolve; });
    return { notes: [{ id: url.includes('notebook=1') ? 101 : 202, notebook_id: url.includes('notebook=1') ? 1 : 2, title: 'x', tags: [] }], has_more: false };
  });
  app.state.route = { view: 'notebook', id: 1 };
  const first = app.loadList();
  while (!release) await sleep(5);
  app.state.route = { view: 'notebook', id: 2 };
  await app.loadList();
  assert.deepEqual(app.state.notes.map((n) => n.id), [202]);
  release();
  await first;
  assert.deepEqual(app.state.notes.map((n) => n.id), [202], 'the first notebook’s list stays out');
  app.closeState();
});

test('a note answered late isn’t drawn over the one opened after it; the tab’s name follows the note on screen', async () => {
  const main = uncommented(read('public', 'js', 'main.js'));
  const show = main.slice(main.indexOf('async function showNote(id) {'), main.indexOf('async function offerHeldDrawings'));
  const guard = show.indexOf("const asked = String(state.route.note ?? '');");
  assert.ok(guard > show.indexOf('await Promise.all(') && guard < show.indexOf('renderNote('), 'checked after the wait, before drawing');
  assert.match(show, /retitle\(\);\n/);
  assert.match(main.slice(main.indexOf('async function leaveNote() {')), /current = null;\n\s+retitle\(\);/);
  // place.retitle() asks the shell to name the tab again; a shell from before it, or none, hears nothing and nothing breaks.
  const { place, placeIn } = await import('../public/js/place.js');
  let asked = 0;
  placeIn({ route: () => '', navigate() {}, onRoute() {}, active: () => true, retitle: () => { asked += 1; } }, {}, null);
  place.retitle();
  assert.equal(asked, 1);
  placeIn({ route: () => '', navigate() {}, onRoute() {}, active: () => true }, {}, null);
  assert.doesNotThrow(() => place.retitle());
  placeIn(null, null, null);
  assert.doesNotThrow(() => place.retitle());
  assert.equal(asked, 1);
});

test('a text refused for good is kept in a note of the Inbox, and its note doesn’t say "Saved"', () => {
  const main = uncommented(read('public', 'js', 'main.js'));
  const dropped = main.slice(main.indexOf('async onDropped({ op, error }) {'), main.indexOf('isOpen: (noteId)'));
  assert.match(dropped, /refusedSaves\.add/);
  assert.match(dropped, /setSaving\('error'\)/);
  assert.match(dropped, /droppedCopies\.keep\(/);
  assert.match(main, /make: \(notebookId, body\) => newNote\(\{ body \}\)/, 'in the Inbox');
  assert.match(main, /current\.setSaving\(refused \? 'error' : sent \? 'saved'/);
  for (const lang of ['en', 'es', 'fr', 'de', 'it']) {
    const texts = JSON.parse(read('public', 'i18n', `${lang}.json`));
    assert.ok(texts['dropped.copy'].includes('{when}') && texts['dropped.copied'].includes('{reason}'), lang);
  }
});

test('the editor’s own function no longer hides the imported place: the confetti goes in Notes’ root', () => {
  const editor = uncommented(read('public', 'js', 'editor.js'));
  assert.doesNotMatch(editor, /const place = /);
  assert.match(editor, /celebrate\(box, \{ root: place\.root \}\)/);
  assert.match(editor, /import \{ place \} from '\.\/place\.js';/);
  assert.equal((read('public', 'js', 'drawing.js').match(/function crc32/g) || []).length, 0, 'one crc32, export.js’s');
});

/* ----------------------- the eraser on close points ----------------------- */

test('the eraser cuts into close points only the part of a stroke it comes near', () => {
  // A long stroke of three segments; the eraser on the first.
  const stroke = { tool: 'pen', color: '#000', size: 4, points: [[0, 50, 0.5], [200, 50, 0.5], [200, 250, 0.5], [400, 250, 0.5]] };
  const pieces = cut(stroke, 20, 50, 10);
  const right = pieces.at(-1).points;
  assert.deepEqual(right.slice(-2), [[200, 250, 0.5], [400, 250, 0.5]], 'the far segments keep their own points');
  assert.ok(right.length < 40, `the piece after the eraser has ${right.length} points`);
});

test('a drawing’s strokes are inflated no further than their cap', async () => {
  globalThis.window ??= {};
  const { inflate, STROKES_MAX_BYTES } = await import('../public/js/drawing.js');
  const small = new TextEncoder().encode(JSON.stringify({ v: 1, strokes: [] }));
  assert.deepEqual(await inflate(deflateSync(small)), small);
  await assert.rejects(inflate(deflateSync(Buffer.alloc(4096, 32)), 1024), RangeError);
  assert.ok(STROKES_MAX_BYTES >= 8 * 1024 * 1024, 'hours of handwriting fit');
});
