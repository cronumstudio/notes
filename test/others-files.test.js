/**
 * What isn't one's own: a file of someone else's marked as a drawing given up,
 *the files a note holds counted when its text still shows them,
 *`copy` that copies whoever asks, and the files of an account
 * that goes, off the disk. In process, against a fresh database.
 *
 *   npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-others-files-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts, db, suite, entitlements } = await import('../server/platform.js');
const store = await import('../server/store.js');
const files = await import('../server/files.js');
await import('../server/module.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const upload = (userId, noteId, name, options = {}) => files.saveFile(Readable.from([PNG]), { userId, noteId, name, ...options });
const replacedAt = (id) => db.prepare('SELECT replaced_at FROM note_files WHERE id = ?').get(id)?.replaced_at ?? null;

const ana = accounts.create({ username: 'ana', password: 'ana-secret-1', email: 'ana@example.com' });
const bea = accounts.create({ username: 'bea', password: 'bea-secret-1', email: 'bea@example.com' });

/** A notebook of Ana's that Bea edits. */
function sharedNotebook(name) {
  const notebook = store.createNotebook(ana.id, { name });
  db.prepare("INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'edit', 1, ?)")
    .run(notebook.id, bea.id, new Date().toISOString());
  return notebook;
}

async function withCap(max, work) {
  const original = entitlements.limit;
  entitlements.limit = (user, feature) => (feature === 'files.per_note' ? max : original.call(entitlements, user, feature));
  try { return await work(); } finally { entitlements.limit = original; }
}

test('whoever edits can’t mark the owner’s file as a drawing given up: nothing is marked, and the sweep keeps it', async () => {
  const plans = sharedNotebook('Plans');
  const note = store.createNote(ana.id, { notebookId: plans.id, body: '# Plans' });
  const hers = await upload(ana.id, note.id, 'hers.png');
  const his = await upload(bea.id, note.id, 'bea.png');

  files.replacedFile(bea.id, hers.id);
  assert.equal(replacedAt(hers.id), null, 'answered as done, nothing marked');
  assert.ok(files.filesOf(ana.id, note.id).some((f) => f.id === hers.id), 'still in her Files');
  store.sweepReplacedFiles();
  assert.ok(db.prepare('SELECT 1 FROM note_files WHERE id = ?').get(hers.id), 'and on the disk');

  files.replacedFile(bea.id, his.id);
  assert.ok(replacedAt(his.id), 'her own drawing redrawn is given up as before');
  files.replacedFile(ana.id, hers.id);
  assert.ok(replacedAt(hers.id), 'the owner gives up any of her notebook');
});

test('a drawing of someone else’s redrawn makes no room in a full note, and stays', async () => {
  await withCap(1, async () => {
    const plans = sharedNotebook('Full');
    const note = store.createNote(ana.id, { notebookId: plans.id, body: '# Full' });
    const hers = await upload(ana.id, note.id, 'hers.png');
    await assert.rejects(upload(bea.id, note.id, 'again.png', { replaces: hers.id }), /too_many_files/);
    assert.equal(replacedAt(hers.id), null);
  });
});

test('a file marked by hand still counts while the note’s text shows it', async () => {
  await withCap(2, async () => {
    const note = store.createNote(ana.id, { body: '# Cap' });
    const one = await upload(ana.id, note.id, 'one.png');
    const two = await upload(ana.id, note.id, 'two.png');
    store.updateNote(ana.id, note.id, { body: `# Cap\n\n![](api/note-files/${one.id})\n![](api/note-files/${two.id})` });
    files.replacedFile(ana.id, one.id);
    files.replacedFile(ana.id, two.id);
    await assert.rejects(upload(ana.id, note.id, 'three.png'), /too_many_files/, 'shown in the text: still the note’s');
    store.updateNote(ana.id, note.id, { body: `# Cap\n\n![](api/note-files/${two.id})` });
    const three = await upload(ana.id, note.id, 'three.png');
    assert.equal(three.note_files.count, 2, 'the one the text no longer shows makes way');
    // A drawing drawn again still fits, its earlier copy shown by the text until the new one replaces it.
    const again = await upload(ana.id, note.id, 'two again.png', { replaces: three.id });
    assert.ok(again.id);
  });
});

test('copy: true copies whoever asks, the owner too, and never gives the note away', () => {
  const mine = store.createNotebook(ana.id, { name: 'Mine' });
  const other = store.createNotebook(ana.id, { name: 'Other mine' });
  const note = store.createNote(ana.id, { notebookId: mine.id, body: '# Bread' });
  const copied = store.updateNote(ana.id, note.id, { notebookId: other.id, copy: true });
  assert.equal(copied.copied_from, note.id);
  assert.equal(copied.notebook_id, other.id);
  assert.equal(store.getNote?.(ana.id, note.id)?.notebook_id ?? db.prepare('SELECT notebook_id FROM notes WHERE id = ?').get(note.id).notebook_id, mine.id, 'the original stays');

  // Into a notebook of someone else's she writes in: a copy, hers; the original still hers too.
  const beas = store.createNotebook(bea.id, { name: 'Bea’s' });
  db.prepare("INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'edit', 1, ?)")
    .run(beas.id, ana.id, new Date().toISOString());
  const there = store.updateNote(ana.id, note.id, { notebookId: beas.id, copy: true });
  assert.equal(there.copied_from, note.id);
  const original = db.prepare('SELECT n.notebook_id, nb.owner_id FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE n.id = ?').get(note.id);
  assert.deepEqual({ ...original }, { notebook_id: mine.id, owner_id: ana.id }, 'not given to Bea');

  // Without copy, a move between her own notebooks is still a move.
  const moved = store.updateNote(ana.id, note.id, { notebookId: other.id });
  assert.equal(moved.id, note.id);
  assert.equal(moved.notebook_id, other.id);
});

test('an account that goes takes the files of its notes off the disk, not those it sent to someone else’s', async () => {
  const cal = accounts.create({ username: 'cal', password: 'cal-secret-1', email: 'cal@example.com' });
  const own = store.createNotebook(cal.id, { name: 'Cal’s' });
  const note = store.createNote(cal.id, { notebookId: own.id, body: '# Private' });
  const file = await upload(cal.id, note.id, 'private.png');
  const anas = sharedNotebook('With Cal');
  db.prepare("INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'edit', 1, ?)")
    .run(anas.id, cal.id, new Date().toISOString());
  const anaNote = store.createNote(ana.id, { notebookId: anas.id, body: '# Shared' });
  const sent = await upload(cal.id, anaNote.id, 'sent.png');
  const pathOf = (id) => suite.uploads.resolve(db.prepare('SELECT path FROM note_files WHERE id = ?').get(id).path);
  const privatePath = pathOf(file.id);
  const sentPath = pathOf(sent.id);
  assert.ok(fs.existsSync(privatePath) && fs.existsSync(sentPath));

  accounts.remove(cal.id);
  assert.equal(fs.existsSync(privatePath), false, 'its own note’s file, gone');
  assert.equal(fs.existsSync(sentPath), true, 'what it put in Ana’s note is hers');
});

test('a note or a notebook read only gives no say over its links; one written in does', async () => {
  const { cards } = await import('../server/cards.js');
  const plans = sharedNotebook('Links');
  const note = store.createNote(ana.id, { notebookId: plans.id, body: '# Linked' });
  assert.equal(cards.note.editable(bea, note.id), true, 'Bea edits the notebook');
  assert.equal(cards.notebook.editable(bea, plans.id), true);
  db.prepare("UPDATE notebook_shares SET permission = 'view' WHERE notebook_id = ? AND user_id = ?").run(plans.id, bea.id);
  assert.equal(cards.note.editable(bea, note.id), false, 'to view only: no');
  assert.equal(cards.notebook.editable(bea, plans.id), false);
  assert.equal(cards.note.editable(ana, note.id), true, 'the owner always');
  const stranger = accounts.create({ username: 'dan', password: 'dan-secret-1', email: 'dan@example.com' });
  assert.equal(cards.note.editable(stranger, note.id), false);
});
