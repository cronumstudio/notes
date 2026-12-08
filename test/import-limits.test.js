/**
 * Importing a copy can't take someone past their plan's storage (storage.mb) nor past the files a
 * note may have (files.per_note), as uploading can't.
 *
 *   npm test (node --test test/import-limits.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-import-limits-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false',
  PLANS: JSON.stringify({
    free: { name: 'Free', 'storage.mb': 0, 'files.per_note': 1 },
    tight: { name: 'Tight', 'files.per_note': 1 },   // and no cap on storage
    pro: { name: 'Pro' },
  }),
});
const { accounts, suite, get, run } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { NOTES_DATA } = await import('../server/portable.js');
await import('../server/module.js');

const portability = suite.portabilityFor(NOTES_DATA, { version: '1.0.0' });
let counter = 0;
const person = (name, plan = null) => {
  counter += 1;
  const user = accounts.create({ username: `${name}${counter}`, password: `${name}-secret-1`, email: `${name}${counter}@example.com` });
  if (plan) suite.entitlements.grant({ subjectId: user.id, plan });
  return accounts.byId(user.id);
};
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);

/** A file as uploads keeps it, with its row: one the plan of then let in. */
function fileIn(note, user, name) {
  counter += 1;
  const relative = `${user.id}/${counter}-${name}`;
  const absolute = suite.uploads.resolve(relative);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, JPEG);
  run(`INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at)
    VALUES (?, ?, ?, 'image/jpeg', ?, ?, datetime('now'))`, note.id, relative, name, JPEG.length, user.id);
}

async function copyOf(user) {
  const file = path.join(DATA_DIR, `copy-${user.id}-${counter}.zip`);
  const job = portability.prepareExport({ scope: 'account', userId: user.id });
  await job.write(fs.createWriteStream(file));
  return file;
}

/** Every file under the uploads, to see that a refused import leaves none behind. */
function filesOnDisk() {
  const root = path.join(DATA_DIR, 'uploads');
  return fs.readdirSync(root, { recursive: true }).filter((name) => fs.statSync(path.join(root, name)).isFile()).length;
}

/** A copy of a note with two pictures, from someone whose plan let them in, imported by `who`. */
async function importTwoPictures(who) {
  const maker = person('maker', 'pro');
  const book = store.createNotebook(maker.id, { name: 'Trip' });
  const note = store.createNote(maker.id, { notebookId: book.id, body: '# Trip' });
  fileIn(note, maker, 'beach.jpg');
  fileIn(note, maker, 'sea.jpg');
  const copy = await copyOf(maker);
  const disk = filesOnDisk();
  const notesBefore = get('SELECT COUNT(*) AS n FROM notes').n;
  const outcome = await portability.applyFile(copy, { mode: 'account', user: who }).then(() => null, (err) => err);
  return { outcome, disk, notesBefore };
}

test('a copy over the plan\'s storage is refused, and leaves nothing on disk or in the database', async () => {
  const ana = person('ana');   // Free: 0 MB here
  const { outcome, disk, notesBefore } = await importTwoPictures(ana);
  assert.equal(outcome?.status, 402);
  assert.equal(outcome.code, 'plan_limit');
  assert.equal(outcome.extra.feature, 'storage.mb');
  assert.equal(filesOnDisk(), disk, 'nothing left on disk');
  assert.equal(get('SELECT COUNT(*) AS n FROM notes').n, notesBefore, 'nor in the database');
});

test('a note with more files than the plan allows is refused; one within it comes in', async () => {
  const eva = person('eva', 'tight');   // one file a note
  const { outcome, disk } = await importTwoPictures(eva);
  assert.equal(outcome?.status, 400);
  assert.equal(outcome.code, 'too_many_files');
  assert.deepEqual(outcome.extra, { max: 1 });
  assert.equal(filesOnDisk(), disk);

  const bob = person('bob', 'pro');
  const { outcome: fine } = await importTwoPictures(bob);
  assert.equal(fine, null, 'Pro has no cap a note');
  const here = get(`SELECT COUNT(*) AS n FROM note_files f JOIN notes n ON n.id = f.note_id
    JOIN notebooks nb ON nb.id = n.notebook_id WHERE nb.owner_id = ?`, bob.id).n;
  assert.equal(here, 2);
});

test('a note of theirs already over the cap doesn\'t stop a copy of something else', async () => {
  const ivo = person('ivo', 'pro');
  const book = store.createNotebook(ivo.id, { name: 'From Pro days' });
  const crowded = store.createNote(ivo.id, { notebookId: book.id, body: '# Crowded' });
  fileIn(crowded, ivo, 'one.jpg');
  fileIn(crowded, ivo, 'two.jpg');
  suite.entitlements.grant({ subjectId: ivo.id, plan: 'tight' });
  run("UPDATE entitlement_grants SET revoked_at = datetime('now') WHERE subject_id = ? AND plan = 'pro'", ivo.id);
  assert.equal(suite.entitlements.of(accounts.byId(ivo.id)).plan.id, 'tight');
  const maker = person('maker', 'pro');
  const other = store.createNotebook(maker.id, { name: 'Words' });
  store.createNote(maker.id, { notebookId: other.id, body: '# Only words' });
  const copy = await copyOf(maker);
  await portability.applyFile(copy, { mode: 'account', user: accounts.byId(ivo.id) });
  assert.ok(get("SELECT 1 FROM notebooks WHERE owner_id = ? AND name = 'Words'", ivo.id));
});
