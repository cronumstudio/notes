/**
 * Copies made by an earlier version still come in: one from before migration 14 has each
 * notebook's `settings`, which is no column any more (portable.js `dropped`).
 *
 *   npm test (node --test test/old-copies.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-old-copies-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts, suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { NOTES_DATA } = await import('../server/portable.js');
const { openZip, createZipWriter } = await import('../server/suite/zip.js');
await import('../server/module.js');

const portability = suite.portabilityFor(NOTES_DATA, { version: '1.0.0' });
const person = (name) => accounts.byId(accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.com` }).id);

/** Someone's copy as a version from before migration 14 wrote it: its notebooks with `settings`. */
async function copyFromBefore(user) {
  const made = path.join(DATA_DIR, `copy-${user.id}.zip`);
  await portability.prepareExport({ scope: 'account', userId: user.id }).write(fs.createWriteStream(made));
  const zip = await openZip(made);
  const old = path.join(DATA_DIR, `copy-${user.id}-before.zip`);
  const writer = createZipWriter(fs.createWriteStream(old));
  try {
    for (const { name } of zip.entries) {
      let bytes = await zip.read(name);
      if (name === 'data/notebooks.json') bytes = Buffer.from(JSON.stringify(JSON.parse(bytes).map((row) => ({ ...row, settings: '{}' }))));
      if (name === 'manifest.json') {
        const manifest = JSON.parse(bytes);
        manifest.schema.app = 13;
        bytes = Buffer.from(JSON.stringify(manifest));
      }
      await writer.add(name, bytes);
    }
    await writer.finish();
  } finally {
    zip.close();
  }
  return old;
}

test('A copy whose notebooks still have `settings` comes in whole, without it', async () => {
  const eva = person('eva');
  const trip = store.createNotebook(eva.id, { name: 'Trip', color: '#2563EB' });
  store.createNote(eva.id, { notebookId: trip.id, body: '# Flights\n\nOn Monday', tags: ['travel'] });
  const copy = await copyFromBefore(eva);
  const ana = person('ana');
  await portability.applyFile(copy, { mode: 'account', user: ana });
  const brought = store.listNotebooks(ana.id).find((nb) => nb.name === 'Trip');
  assert.equal(brought?.color, '#2563EB');
  const notes = store.listNotes(ana.id, { notebookId: brought.id });
  assert.deepEqual(notes.map((note) => [note.title, note.tags.map((tag) => tag.name)]), [['Flights', ['travel']]]);
  assert.ok(!suite.database.columnsOf('notebooks').includes('settings'));
});
