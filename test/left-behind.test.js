/**
 * What Notes leaves in its queue on a device when it is taken off the page in Cronum Work (its
 * window closed, or put away by the shell to open another) goes as soon as there is a signal, also
 * while Notes isn't open: the shell asks Notes to bring its copy up to date (fresh.js →
 * state.js refreshCopy), and that sends it first. It waited in IndexedDB until Notes was opened
 * again on that device, and then often became a conflict copy.
 *
 *   npm test (node --test test/left-behind.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendLeftBehind as leftBehind } from '../public/js/left-behind.js';
import { sendWhileAway } from '../server/suite/web/outbox.js';
import { memoryLocal } from '../server/suite/web/local.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');

/** As state.js calls it: the kit's sendWhileAway, for whoever is signed in. */
const sendLeftBehind = (options) => leftBehind({ sendAway: sendWhileAway, owner: 7, ...options });

/** A device's store as the kit's local.js keeps it: entries by key, in order. */
function device(ops) {
  const rows = new Map(ops.map((op, i) => [`k${String(i).padStart(3, '0')}`, op]));
  return {
    rows,
    entries: async (store) => (store === 'outbox' ? [...rows.entries()] : []),
    delete: async (store, key) => { if (store === 'outbox') rows.delete(key); },
  };
}

const patch = (id, version) => ({ id: `op-${id}-${version}`, method: 'PATCH', path: `/api/notes/${id}`, body: { body: `text ${version}`, version } });

test('What waits goes, in order, each with its own key; then nothing is left', async () => {
  const local = device([patch(12, 3), patch(12, 4), patch(30, 1)]);
  const sent = [];
  const done = await sendLeftBehind({ local, write: async (method, at, body, { key }) => { sent.push([method, at, body.version, key]); return {}; }, locks: null, online: () => true });
  assert.equal(done, true);
  assert.deepEqual(sent, [['PATCH', '/api/notes/12', 3, 'op-12-3'], ['PATCH', '/api/notes/12', 4, 'op-12-4'], ['PATCH', '/api/notes/30', 1, 'op-30-1']]);
  assert.equal(local.rows.size, 0);
});

test('A conflict, or anything refused, stops there and stays for Notes to settle when it opens (its conflict copy)', async () => {
  const local = device([patch(12, 3), patch(40, 7), patch(12, 4)]);
  const sent = [];
  const done = await sendLeftBehind({
    local, locks: null, online: () => true,
    write: async (method, at, body) => {
      sent.push(at);
      if (at === '/api/notes/40') throw Object.assign(new Error('note_conflict'), { status: 409 });
      return {};
    },
  });
  assert.equal(done, false);
  assert.deepEqual(sent, ['/api/notes/12', '/api/notes/40'], 'nothing after it is sent: the order is kept');
  assert.deepEqual([...local.rows.values()].map((op) => op.path), ['/api/notes/40', '/api/notes/12']);
});

test('a note made offline goes too, and what was done to it after goes to its real id; without a signal nothing is tried', async () => {
  const local = memoryLocal();
  const ops = [
    patch(12, 3),
    { id: 'op-new', method: 'POST', path: '/api/notes', body: { body: '# New', client_ref: 'tmp-abc' }, tempId: 'tmp-abc' },
    { ...patch('tmp-abc', 1), path: '/api/notes/tmp-abc' },
    { id: 'op-pin', method: 'PATCH', path: '/api/notes/tmp-abc', body: { pinned: true } },
  ];
  for (const [i, op] of ops.entries()) await local.put('outbox', `k${i}`, op);
  const sent = [];
  const write = async (method, at, body, { key }) => {
    sent.push([method, at, key]);
    return method === 'POST' ? { id: 88, number: 4, version: 1 } : {};
  };
  const created = [];
  const onCreated = (event) => { created.push([event.tempId, event.id, event.answer.number]); };
  assert.equal(await sendLeftBehind({ local, write, onCreated, locks: null, online: () => false }), false);
  assert.deepEqual(sent, []);
  assert.equal(await sendLeftBehind({ local, write, onCreated, locks: null, online: () => true }), true);
  assert.deepEqual(sent, [
    ['PATCH', '/api/notes/12', 'op-12-3'],
    ['POST', '/api/notes', 'op-new'],
    ['PATCH', '/api/notes/88', 'op-tmp-abc-1'],
    ['PATCH', '/api/notes/88', 'op-pin'],
  ], 'in order, each with its own key, the provisional id swapped in the stored queue');
  assert.deepEqual(created, [['tmp-abc', 88, 4]], 'and Notes hears it, for what it keeps of the note (state.js madeReal)');
  assert.equal((await local.entries('outbox')).length, 0);
});

test('nothing goes without knowing who is signed in, and a change of someone else’s stops it', async () => {
  const local = device([patch(12, 3)]);
  let sent = 0;
  const write = async () => { sent += 1; return {}; };
  assert.equal(await sendLeftBehind({ local, write, owner: null, locks: null, online: () => true }), false);
  const theirs = device([{ ...patch(12, 3), owner: 9 }]);
  assert.equal(await sendLeftBehind({ local: theirs, write, locks: null, online: () => true }), false);
  assert.equal(sent, 0);
});

test('Another tab sending the same queue (the kit’s lock held) means nothing is sent twice', async () => {
  const local = device([patch(12, 3)]);
  let sent = 0;
  const locks = { request: async (name, options, fn) => fn(null) };
  assert.equal(await sendLeftBehind({ local, write: async () => { sent++; }, locks, online: () => true }), false);
  assert.equal(local.rows.size, 1);
  assert.equal(sent, 0);
});

test('Notes off the page sends what is saved after it (the editor’s last save on closing), and its copy’s refresh sends first', () => {
  const state = read('public', 'js', 'state.js');
  const flushFn = state.slice(state.indexOf('export async function flush('), state.indexOf('export async function flush(') + 600);
  assert.match(flushFn, /if \(!onPage\) return leftBehind\(\)/);
  const refresh = state.slice(state.indexOf('export async function refreshCopy('));
  assert.ok(refresh.indexOf('leftBehind(') > 0 && refresh.indexOf('leftBehind(') < refresh.indexOf("local.entries('outbox')"),
    'what waits goes before the copy reads which notes still wait');
  // The editor's save on leaving is a promise the window's flush (Cronum Work signing out) waits for.
  assert.match(read('public', 'js', 'editor.js'), /return onChange\(now\);/);
  assert.match(read('public', 'js', 'views.js'), /return app\.saveBody\(note, text\);/);
  const main = read('public', 'js', 'main.js');
  assert.match(main, /async flush\(\) \{\s*await current\?\.flush\(\);\s*return flush\(\);/);
  assert.match(read('public', 'sw.js'), /'js\/left-behind\.js'/);
  // The kit's sendWhileAway, a drawing left for Notes' own queue, and who is signed in given.
  assert.match(read('public', 'js', 'left-behind.js'), /skip: isDrawing/);
  assert.match(state, /sendAway: sendWhileAway, local, owner: who,/);
  assert.match(refresh, /if \(!onPage\) await leftBehind\(user\.id\);/);
});
