/**
 * What this device keeps of the notes (0.102.0): the notes opened last,
 * KEPT_NOTES of them, never one whose change still waits; and the copy brought up to date while
 * Notes is away (state.js refreshCopy, on every batch of notices) reads its keys and the notes it
 * compares, not every note it keeps with its text.
 *
 *   npm test (node --test test/kept-notes.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { page, freshState, newDevice } from './browser-state.js';

test.afterEach(() => page.reset());

/** The app started on this device for user 1; `onPage`: Notes on the page, its outbox sending. */
async function started({ onPage = true } = {}) {
  const local = await newDevice();
  await local.put('meta', 'owner', 1);
  const app = await freshState();
  if (onPage) app.openState();
  app.state.user = { id: 1, prefs: {} };
  // The copy claimed for them (main.js start): the queue sends.
  if (onPage) app.adoptQueue(app.state.user);
  return { app, local };
}

const keptIds = async (local) => (await local.entries('notes')).map(([key]) => String(key))
  .filter((key) => key.startsWith('note:')).map((key) => Number(key.slice(5))).sort((a, b) => a - b);

test('The device keeps the notes opened last, KEPT_NOTES of them, and one with a change waiting', async () => {
  // Off the page: the change kept below stays waiting, as without a signal.
  const { app, local } = await started({ onPage: false });
  const max = app.KEPT_NOTES;
  // Kept by a version before the list: they join it as opened longest ago.
  await local.put('notes', 'note:9001', { id: 9001, version: 1, body: 'old' });
  // One with its change still to send: its copy is the person's own text.
  await local.put('notes', 'note:9002', { id: 9002, version: 1, body: 'mine' });
  await local.put('outbox', 'k1', { id: 'a', method: 'PATCH', path: '/api/notes/9002', body: { body: 'mine', version: 1 }, ts: 1 });
  const open = async (id) => {
    page.serve(`GET /api/notes/${id}`, () => ({ id, version: 1, body: `# ${id}`, notebook_id: 3 }));
    await app.loadNote(id);
    await app.keptNow(id);   // what loadNote started, done
  };
  for (let id = 1; id <= max; id++) await open(id);
  // The first one opened again: now one of the last opened.
  await open(1);
  for (let id = max + 1; id <= max + 5; id++) await open(id);
  const kept = await keptIds(local);
  assert.equal(kept.includes(9001), false, 'the oldest kept went');
  assert.equal(kept.includes(9002), true, 'not one whose change waits');
  for (const id of [2, 3, 4, 5]) assert.equal(kept.includes(id), false, `${id}, opened longest ago`);
  assert.equal(kept.includes(1), true);
  assert.equal(kept.includes(max + 5), true);
  assert.equal(kept.length, max + 1);
});

test('Notices while Notes is away read the copy’s keys and the notes they compare, not the whole copy', async () => {
  const { app, local } = await started();
  await local.put('notes', 'list:all:', { notes: [{ id: 1, version: 2 }, { id: 2, version: 1 }, { id: 3, version: 7 }] });
  await local.put('notes', 'note:1', { id: 1, version: 1, body: 'old text' });
  await local.put('notes', 'note:2', { id: 2, version: 1, body: 'same' });
  for (let i = 10; i < 60; i++) await local.put('notes', `note:${i}`, { id: i, version: 1, body: 'x'.repeat(1000) });
  app.closeState();
  page.serve('GET /api/notes', () => ({ notes: [{ id: 1, version: 2 }, { id: 2, version: 1 }, { id: 3, version: 7 }] }));
  page.serve('GET /api/notes/1', () => ({ id: 1, version: 2, body: 'new text', notebook_id: 3 }));
  const read = { entries: [], get: [] };
  const { entries, get } = local;
  local.entries = (store) => { read.entries.push(store); return entries(store); };
  local.get = (store, key) => { read.get.push(`${store}/${key}`); return get(store, key); };
  try {
    await app.refreshCopy({ user: { id: 1, prefs: {} }, events: [{ type: 'note.updated', data: { notebook_id: 3, note_id: 9, version: 5 } }] });
  } finally {
    Object.assign(local, { entries, get });
  }
  assert.equal((await local.get('notes', 'note:1')).body, 'new text', 'the note whose row says it is newer is read again');
  assert.equal(page.sent.some((r) => r.route === 'GET /api/notes/2'), false, 'not one already as new');
  // In Node there is no IndexedDB: the keys come from memoryLocal's entries; in the browser, getAllKeys.
  const valuesRead = read.get.filter((key) => key.startsWith('notes/note:'));
  assert.ok(valuesRead.length <= 2, `only the notes compared: ${valuesRead}`);
});
