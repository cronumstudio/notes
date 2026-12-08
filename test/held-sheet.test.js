/**
 * A drawing isn't lost when its sheet goes with nobody answering: the tab closed, a phone letting go
 * of an app it had put away, Notes' window closed in Cronum Work. Nothing knew of the strokes until
 * "Done". Now they are held on the device while the sheet is
 * open, and the note offers them back until they are done or left.
 *
 *   npm test (node --test test/held-sheet.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKeptDrawings, createSheetHold, DRAWINGS } from '../public/js/kept-drawings.js';
import { memoryLocal } from '../server/suite/web/local.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const uncommented = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');

const STROKES = { v: 1, width: 300, height: 200, strokes: [{ tool: 'pen', color: '#000', size: 2, points: [1, 2, 0.5] }] };
const MORE = { ...STROKES, strokes: [...STROKES.strokes, { tool: 'pen', color: '#000', size: 2, points: [3, 4, 0.5] }] };
const WAS = { src: 'api/note-files/3', pos: 7 };

function device() {
  const local = memoryLocal();
  const drawings = createKeptDrawings({
    local,
    add: async () => { throw new Error('a sheet is no change of the queue'); },
    upload: async () => { throw new Error('nothing goes up from a sheet'); },
    place: async () => false,
  });
  return { local, drawings };
}

/* ------------------------------ on the device ------------------------------ */

test('each sheet holds its own strokes, and a newer state takes the place of the older', async () => {
  const { drawings } = device();
  const first = drawings.newSheet();
  const second = drawings.newSheet();
  assert.notEqual(first, second);
  await drawings.hold(first, 5, STROKES, WAS);
  await drawings.hold(second, 5, STROKES);
  await drawings.hold(drawings.newSheet(), 6, STROKES);
  await drawings.hold(first, 5, MORE, WAS);

  const held = new Map(await drawings.heldIn(5));
  assert.equal(held.size, 2, 'two sheets of the same note: a second one takes nothing of the first');
  assert.deepEqual(held.get(first).data, MORE);
  assert.deepEqual(held.get(first).was, WAS, 'in the place of the picture it was drawn over');
  assert.equal(held.get(second).was, null);

  await drawings.forget(first);
  assert.deepEqual((await drawings.heldIn(5)).map(([key]) => key), [second], 'done or left, only that one goes');
});

test('what a sheet holds is no change of the queue and no refused drawing', async () => {
  const { local, drawings } = device();
  await drawings.hold(drawings.newSheet(), 5, STROKES);
  await local.put(DRAWINGS, 'refused-one', { note: '5', refused: 'plan_limit', data: STROKES });
  assert.deepEqual(await local.entries('outbox'), [], 'nothing to send: `add` would have thrown');
  assert.deepEqual((await drawings.refusedIn(5)).map(([key]) => key), ['refused-one']);
  assert.equal((await drawings.heldIn(5)).length, 1, 'and a refused one is not offered as half done');
});

test('a note made offline takes what its sheet holds with it', async () => {
  const { drawings } = device();
  const key = drawings.newSheet();
  const other = drawings.newSheet();
  await drawings.hold(key, 'tmp-1', STROKES);
  await drawings.hold(other, 9, STROKES);
  await drawings.created('tmp-1', 44);
  assert.deepEqual(await drawings.heldIn('tmp-1'), []);
  assert.deepEqual((await drawings.heldIn(44)).map(([k]) => k), [key]);
  assert.deepEqual((await drawings.heldIn(9)).map(([k]) => k), [other], 'another note\'s stays where it was');
});

/* ------------------------------- when it is written ------------------------------ */

function sheet({ strokes = () => STROKES, unsaved = false } = {}) {
  const log = [];
  const holder = createSheetHold({
    strokes, unsaved, wait: 400,
    hold: (drawn) => log.push(['hold', drawn]),
    letGo: () => log.push(['letGo']),
  });
  return { log, holder };
}

test('written a moment after the hand stops, once, with what is there by then', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = STROKES;
  const { log, holder } = sheet({ strokes: () => now });
  holder.soon();
  t.mock.timers.tick(200);
  now = MORE;
  holder.soon();
  t.mock.timers.tick(399);
  assert.deepEqual(log, [], 'still drawing');
  t.mock.timers.tick(1);
  assert.deepEqual(log, [['hold', MORE]]);
});

test('written at once when the page may go, and not again after', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { log, holder } = sheet();
  holder.soon();
  holder.now();
  assert.deepEqual(log, [['hold', STROKES]], 'the last stroke too: the page may not give it another moment');
  t.mock.timers.tick(1000);
  assert.equal(log.length, 1);
});

test('with nothing to keep there is nothing held; strokes that live only here stay', () => {
  const blank = sheet({ strokes: () => null });
  blank.holder.now();
  assert.deepEqual(blank.log, [['letGo']], 'everything undone: nothing is offered back');
  const again = sheet({ strokes: () => null, unsaved: true });
  again.holder.now();
  assert.deepEqual(again.log, [], 'taken up again and not touched: what was held is still the drawing');
});

test('once answered nothing stays, and what was waiting to be written is not', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { log, holder } = sheet({ unsaved: true });
  holder.soon();
  holder.settled();
  t.mock.timers.tick(1000);
  assert.deepEqual(log, [['letGo']], 'done or left on purpose: it isn\'t offered back');
});

/* ---------------------------------- in the app --------------------------------- */

test('the sheet holds as it changes, as the page may go, as it is put away; answered, it lets go', () => {
  const code = uncommented(read('public', 'js', 'drawing.js'));
  assert.match(code, /onChange: \(\) => \{\s*paint\(\);\s*holder\.soon\(\);/, 'after every stroke, erasing, undo or redo');
  assert.match(code, /addEventListener\('visibilitychange', goingAway, \{ signal: listening\.signal \}\)/, 'a phone hiding the app: the last moment it can count on');
  assert.match(code, /addEventListener\('pagehide', holder\.now, \{ signal: listening\.signal \}\)/, 'a browser that says only this');
  assert.match(code, /listening\.abort\(\);\s*if \(unanswered\)/, 'and they go with the sheet');
  assert.match(code, /pause: \(\) => \{[\s\S]{0,120}holder\.now\(\);/, 'its window hidden in Cronum Work, which may not come back');
  assert.match(code, /close: \(\) => close\(null, \{ unanswered: true \}\)/, 'Notes taken off the page: what is on it stays');
  assert.match(code, /if \(unanswered\) holder\.now\(\);\s*else holder\.settled\(\);/, '«Done» and leaving on purpose let go of it');
  assert.ok(code.indexOf('holder.settled()') < code.indexOf('ink?.destroy()'), 'read before the page goes');
});

test('a new drawing with everything erased is nothing; one made before and erased is a change', () => {
  const code = uncommented(read('public', 'js', 'drawing.js'));
  assert.match(code, /strokes: \(\) => \(ink\?\.canUndo && !\(ink\.isEmpty && !data\) \? ink\.toJSON\(\) : null\)/);
});

test('its note says so when it opens, and goes on with the same strokes', () => {
  const main = uncommented(read('public', 'js', 'main.js'));
  assert.match(main, /await drawings\.heldIn\(current\.note\.id\)\.catch\(\(\) => \[\]\)\) offerHeld\(key, kept\)/);
  const showNote = main.slice(main.indexOf('async function showNote('), main.indexOf('async function offerHeldDrawings('));
  assert.match(showNote, /await offerHeldDrawings\(\);/, 'a note opened from the list');
  assert.match(main, /reloadCurrent\(\{ start: true \}\)\.then\(offerHeldDrawings\)/, 'and the one the page starts on, drawn from the device\'s copy: a page closed over a drawing comes back here');
  assert.match(main, /if \(!current\?\.editing \|\| drawingOpen\(\)\) return;/, 'not for whoever can\'t write, nor over a sheet still open');
  assert.match(main, /current\.editor\.drawAgain\(kept, null, key\)/, 'under its key: taken up again it is not a second drawing');
  // A note made offline: whichever queue sends it, with Notes on the page or away (state.js madeReal).
  assert.match(uncommented(read('public', 'js', 'state.js')), /drawings\.created\(provisional, id\)/, 'a note made offline');
  const editor = uncommented(read('public', 'js', 'editor.js'));
  assert.match(editor, /holding: onSheet\?\.\(\{ key: held, was \}\) \?\? null/);
  assert.match(uncommented(read('public', 'js', 'views.js')), /onSheet: canEdit \? \(sheet\) => app\.holderOf\(note, sheet\) : null/);
});

test('the words are there in every language', () => {
  for (const lang of ['en', 'es', 'fr', 'de', 'it']) {
    const catalog = JSON.parse(read('public', 'i18n', `${lang}.json`));
    assert.ok(catalog['drawing.held'], `${lang}: drawing.held`);
    assert.ok(catalog['drawing.goOn'], `${lang}: drawing.goOn`);
  }
});
