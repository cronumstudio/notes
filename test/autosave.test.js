/**
 * Typing in a note costs what it must, and no more: a save made here reads nothing back from the
 * server (its live notice coming back is known, and the list puts its row right by itself), a
 * text saved elsewhere reads the note and the list but not the sidebar, and the editor writes the
 * note out as Markdown once per pause in typing, not on every key.
 *
 *   npm test (node --test "test/*.test.js" for these alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAgain, placeSaved } from '../public/js/notices.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const uncommented = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');

/** What the tab asks the server for after a batch of notices: one GET each, as main.js does. */
function getsFor(again) {
  return (again.note ? 1 : 0) + (again.nav ? 3 : again.list ? 1 : 0);
}

test('a save of this tab coming back as a notice reads nothing (0 GET per pause in typing, it was 4)', () => {
  const saved = new Map([['12', 7]]);
  const mine = (id, version) => version <= (saved.get(id) ?? -Infinity);
  const again = readAgain([{ data: { notebook_id: 3, note_id: 12, version: 7, ts: 1 } }], { open: '12', mine });
  assert.deepEqual(again, { note: false, nav: false, list: false });
  assert.equal(getsFor(again), 0);
  // Saves chained while offline come back one by one: all of them are this tab's.
  saved.set('12', 9);
  assert.equal(getsFor(readAgain([8, 9].map((version) => ({ data: { note_id: 12, version } })), { open: '12', mine })), 0);
});

test('a text saved elsewhere reads the open note once and the list, not the sidebar (2 GET, it was 4)', () => {
  const mine = () => false;
  const events = [7, 8, 9].map((version) => ({ data: { notebook_id: 3, note_id: 12, version } }));
  const again = readAgain(events, { open: '12', mine });
  assert.deepEqual(again, { note: true, nav: false, list: true });
  assert.equal(getsFor(again), 2);
  // A newer version than this tab saved is someone else's.
  assert.equal(readAgain([{ data: { note_id: 12, version: 8 } }], { open: '12', mine: (id, v) => v <= 7 }).note, true);
  // Another note's text: only the list.
  assert.deepEqual(readAgain([{ data: { note_id: 40, version: 2 } }], { open: '12', mine }), { note: false, nav: false, list: true });
});

test('anything but a text (pinned, moved, a notebook, a share, tags) reads the sidebar and the list again, as before', () => {
  const mine = () => true;
  assert.deepEqual(readAgain([{ data: { notebook_id: 3, note_id: 12 } }], { open: '12', mine }), { note: true, nav: true, list: true });
  assert.deepEqual(readAgain([{ data: { notebook_id: 3, note_id: null } }], { open: '12', mine }), { note: false, nav: true, list: true });
  assert.deepEqual(readAgain([{ data: { tags: true } }], { open: null, mine }), { note: false, nav: true, list: true });
  assert.deepEqual(readAgain([], { open: '12', mine }), { note: false, nav: false, list: false });
});

const row = (id, extra = {}) => ({ id, title: `Note ${id}`, excerpt: '', version: 1, updated_at: '2026-10-01T00:00:00Z', pinned: false, ...extra });

test('a note saved here goes first in a list by time, after the pinned ones, with its new title and words', () => {
  const notes = [row(1, { pinned: true }), row(2), row(3), row(4)];
  const out = placeSaved(notes, { id: 4, title: 'New', excerpt: 'words', version: 2, updated_at: '2026-10-25T10:00:00Z' }, { sort: 'updated' });
  assert.deepEqual(out.map((n) => n.id), [1, 4, 2, 3]);
  assert.deepEqual([out[1].title, out[1].excerpt, out[1].version], ['New', 'words', 2]);
  // A pinned one goes first of all.
  const pinned = placeSaved([row(1, { pinned: true }), row(2, { pinned: true }), row(3)], { ...row(2), version: 2 }, { sort: 'updated' });
  assert.deepEqual(pinned.map((n) => n.id), [2, 1, 3]);
  // By creation, it stays where it is.
  assert.deepEqual(placeSaved(notes, { ...row(4), title: 'New' }, { sort: 'created' }).map((n) => n.id), [1, 2, 3, 4]);
  // The list shown is left as it was: a new one is made.
  assert.deepEqual(notes.map((n) => n.id), [1, 2, 3, 4]);
});

test('…and the list is asked for only when the server alone can say where it goes', () => {
  const notes = [row(1), row(2)];
  // By title, a new title may move it anywhere.
  assert.equal(placeSaved(notes, { ...row(2), title: 'Another' }, { sort: 'title' }), null);
  assert.deepEqual(placeSaved(notes, { ...row(2), version: 2 }, { sort: 'title' }).map((n) => n.id), [1, 2]);
  // Not loaded yet in a list by time with more pages: it may now come first.
  assert.equal(placeSaved(notes, row(9), { sort: 'updated', hasMore: true }), null);
  // All of the list is here and it isn't in it: nothing to change.
  assert.equal(placeSaved(notes, row(9), { sort: 'updated', hasMore: false }), notes);
});

test('the editor writes the note out as Markdown in one place, and nothing asked on every key does it', () => {
  const editor = uncommented(read('public', 'js', 'editor.js'));
  const views = uncommented(read('public', 'js', 'views.js'));
  // One serializer, which keeps its answer for the same document.
  assert.equal(editor.match(/getMarkdown\(\)/g).length, 1);
  assert.match(editor, /if \(written\.doc !== doc\) written = \{ doc, markdown: editor\.getMarkdown\(\) \};/);
  // Whether someone is writing, read off the document.
  assert.match(editor, /get pending\(\) \{ return timer !== null \|\| editor\.state\.doc !== clean; \}/);
  // The templates to start from follow the document, not its Markdown.
  const paint = /function paintStarters\(\) \{([\s\S]*?)\n {2}\}/.exec(views)[1];
  assert.match(paint, /editor\.blank/);
  assert.doesNotMatch(paint, /editor\.value/);
});

test('main.js reads the notices through readAgain, and a save puts its row right by itself', () => {
  const main = uncommented(read('public', 'js', 'main.js'));
  assert.match(main, /readAgain\(events, \{ open: current \? String\(current\.note\.id\) : null, mine: savedHere \}\)/);
  assert.match(main, /if \(!\(sent && showSaved\(note\)\)\) refreshSoon\(\{ listOnly: true \}\);/);
  const state = uncommented(read('public', 'js', 'state.js'));
  // Known before it is sent: the notice may come back before the server's answer.
  assert.match(state, /note\.version = base \+ 1;\n\s+ownVersions\.set\(String\(note\.id\), note\.version\);/);
});
