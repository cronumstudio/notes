/**
 * A link clicked in a note being edited opens in a tab that can't reach back into this one: no
 * `window.opener`, so the page it opens can't send Notes (or all of Cronum Work, the same
 * document) to a sign-in page of its own. Tiptap's own openOnClick calls `window.open(href, target)` without noopener, so the
 * editor opens links itself. Read as the source says it: there is no browser in these tests.
 *
 *   npm test (node --test test/links.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const editor = readFileSync(path.join(ROOT, 'public', 'js', 'editor.js'), 'utf8');

test('The editor opens a note’s links itself, with noopener and noreferrer, and not Tiptap', () => {
  // The StarterKit's link, taken from it to draw a note's files at Notes' base (NotesLink).
  assert.ok(/link: false,/.test(editor) && /NotesLink\.configure\(\{[^}]*openOnClick: false,/.test(editor), 'Tiptap does not open links');
  const opens = [...editor.matchAll(/window\.open\(([^)]*)\)/g)].map((m) => m[1]);
  assert.ok(opens.length >= 1, 'the editor opens them');
  for (const args of opens) assert.match(args, /'noopener,noreferrer'$/, `window.open(${args})`);
});
