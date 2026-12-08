/**
 * A drawing drawn again goes up as a new picture that takes the old one's place in the text. The
 * old copy stays while the note's text or one of its versions names it, so going back in the
 * history, or the text of a conflict copy, still shows the drawing; once nothing names it, the
 * sweep takes it. Before, the browser deleted it at once.
 *
 *   npm test (node --test test/drawings.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// A database of its own, made when the server's modules are imported.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-drawings-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts, db } = await import('../server/platform.js');
const store = await import('../server/store.js');
const files = await import('../server/files.js');
const { createModule } = await import('../server/module.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const eva = accounts.create({ username: 'eva', password: 'eva-secret-1', email: 'eva@example.com' });
const upload = (noteId, name) => files.saveFile(Readable.from([PNG]), { userId: eva.id, noteId, name });
/** Whether a stored file is still on the disk. */
const onDisk = (fileId) => {
  const row = db.prepare('SELECT path FROM note_files WHERE id = ?').get(fileId);
  const name = row ? path.basename(row.path) : null;
  return Boolean(name) && readdirSync(DATA_DIR, { recursive: true }).some((entry) => path.basename(String(entry)) === name);
};
const exists = (fileId) => Boolean(db.prepare('SELECT 1 FROM note_files WHERE id = ?').get(fileId));
const { sweep } = createModule();

test('A drawing drawn again keeps its old copy while a version names it, and the sweep takes it once nothing does', async () => {
  const note = store.createNote(eva.id, { body: '# Sketch' });
  const first = await upload(note.id, 'Drawing 1.png');
  store.updateNote(eva.id, note.id, { body: `# Sketch\n\n![Drawing 1.png](${first.url})` });
  // An hour later, a new editing session: its first save keeps the text before it as a version.
  db.prepare('UPDATE notes SET updated_at = ? WHERE id = ?').run(new Date(Date.now() - 3_600_000).toISOString(), note.id);
  const second = await upload(note.id, 'Drawing 2.png');
  // What the browser does: the old copy given up first, then the text with the new one saved.
  files.replacedFile(eva.id, first.id);
  assert.ok(exists(first.id) && onDisk(first.id), 'given up, it isn’t deleted while the text still shows it');
  store.updateNote(eva.id, note.id, { body: `# Sketch\n\n![Drawing 2.png](${second.url})` });
  sweep();
  assert.ok(exists(first.id) && onDisk(first.id), 'a version names it: it stays, for the history to show it');
  assert.deepEqual(files.filesOf(eva.id, note.id).map((f) => f.id), [second.id], 'out of the note’s Files, as it is out of its text');
  const [version] = store.listVersions(eva.id, note.id);
  assert.match(store.getVersion(eva.id, version.id).body, new RegExp(first.url));

  // Its version swept (a plan's days, or the one-a-day), nothing names it: the next sweep takes it.
  db.prepare('DELETE FROM note_versions WHERE note_id = ?').run(note.id);
  sweep();
  assert.ok(!exists(first.id), 'its row goes');
  assert.ok(exists(second.id) && onDisk(second.id), 'the one the text shows stays');
});

test('Brought back by restoring a version, the old copy is named again and stays', async () => {
  const note = store.createNote(eva.id, { body: '# Map' });
  const first = await upload(note.id, 'Drawing 1.png');
  store.updateNote(eva.id, note.id, { body: `# Map\n\n![d](${first.url})` });
  db.prepare('UPDATE notes SET updated_at = ? WHERE id = ?').run(new Date(Date.now() - 3_600_000).toISOString(), note.id);
  const second = await upload(note.id, 'Drawing 2.png');
  files.replacedFile(eva.id, first.id);
  store.updateNote(eva.id, note.id, { body: `# Map\n\n![d](${second.url})` });
  const [version] = store.listVersions(eva.id, note.id);
  store.restoreVersion(eva.id, version.id);
  db.prepare('DELETE FROM note_versions WHERE note_id = ?').run(note.id);
  sweep();
  assert.ok(exists(first.id) && onDisk(first.id), 'the text shows it again');
});

test('Another file’s address that starts like it (…/12 in …/120) doesn’t keep a drawing given up', async () => {
  const note = store.createNote(eva.id, { body: '# Plan' });
  const first = await upload(note.id, 'Drawing 1.png');
  files.replacedFile(eva.id, first.id);
  store.updateNote(eva.id, note.id, { body: `# Plan\n\n![d](${first.url}0)` });
  sweep();
  assert.ok(!exists(first.id));
});

test('The browser gives a drawing’s earlier copy up instead of deleting it', () => {
  const main = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  const drop = main.slice(main.indexOf('async dropNoteFile('), main.indexOf('async dropNoteFile(') + 1500);
  assert.match(drop, /api\.post\(`\/api\/note-files\/\$\{[^}]+\}\/replaced`\)/);
});
