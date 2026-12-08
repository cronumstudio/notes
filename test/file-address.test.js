/**
 * file-address.js: a note's files, named in its text relative to Notes, are read from Notes'
 * base. In Cronum Work's one-document shell the page is at `/` and Notes at `/notes/`, and a
 * picture read from the page's address was Work's own /api, a 404: it showed broken.
 *
 *   npm test (node --test "test/*.test.js" for these alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileAt, fileIn } from '../public/js/file-address.js';

const WORK = 'https://work.example/';

test('in Cronum Work a note\'s file is read from Notes\' base, not the page\'s', () => {
  assert.equal(fileAt('api/note-files/12', '/notes/'), '/notes/api/note-files/12');
  assert.equal(fileAt('api/note-files/12?download=1', '/notes/'), '/notes/api/note-files/12?download=1');
  // Notes on its own page: the same address the page read it at before.
  assert.equal(new URL(fileAt('api/note-files/12', '/'), 'https://notes.example/').pathname, '/api/note-files/12');
});

test('anything that isn\'t a note\'s file stays as it is', () => {
  for (const url of ['https://example.com/a.png', '/icons/favicon.svg', 'api/note-files/', 'api/note-files/12/replaced', 'xapi/note-files/1', '', null]) {
    assert.equal(fileAt(url, '/notes/'), url);
  }
});

test('what the editor drew is read back as the text names it, also as a whole address', () => {
  assert.equal(fileIn('/notes/api/note-files/12', '/notes/', WORK), 'api/note-files/12');
  assert.equal(fileIn('https://work.example/notes/api/note-files/12', '/notes/', WORK), 'api/note-files/12');
  assert.equal(fileIn('api/note-files/12', '/notes/', WORK), 'api/note-files/12');
  // On its own page, at `/`.
  assert.equal(fileIn('/api/note-files/12', '/', 'https://notes.example/'), 'api/note-files/12');
  // Each way and back is the same text.
  assert.equal(fileIn(fileAt('api/note-files/7', '/notes/'), '/notes/', WORK), 'api/note-files/7');
});

test('another site\'s or another module\'s address is not taken for a note\'s file', () => {
  assert.equal(fileIn('https://elsewhere.example/notes/api/note-files/12', '/notes/', WORK), 'https://elsewhere.example/notes/api/note-files/12');
  assert.equal(fileIn('/tasks/api/note-files/12', '/notes/', WORK), '/tasks/api/note-files/12');
  assert.equal(fileIn('/api/note-files/12', '/notes/', WORK), '/api/note-files/12');
  assert.equal(fileIn('https://example.com/photo.png', '/notes/', WORK), 'https://example.com/photo.png');
  assert.equal(fileIn(null, '/notes/', WORK), null);
});
