/**
 * What was lost without a word: a note shared on its own when its owner goes,
 *the pictures of an imported note, and what is shared when
 * someone imports with "Replace".
 *
 *   npm test (node --test test/losing-work.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-losing-work-'));
Object.assign(process.env, { DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts, suite, get, all, run } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { NOTES_DATA } = await import('../server/portable.js');
await import('../server/module.js');

const portability = suite.portabilityFor(NOTES_DATA, { version: '1.0.0' });
let counter = 0;
const person = (name) => {
  counter += 1;
  return accounts.create({ username: `${name}${counter}`, password: `${name}-secret-1`, email: `${name}${counter}@example.com`, displayName: name, emailVerified: true });
};
const inboxIdOf = (user) => store.inboxOf(user.id).id;
function share(owner, note, to, permission = 'edit') {
  store.shareNote(owner.id, note.id, { email: to.email, permission });
  store.acceptNoteShare(to.id, note.id);
}
const noteRow = (id) => get('SELECT * FROM notes WHERE id = ?', id);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);

/** A file as uploads keeps it, with its row: what the text names. */
function fileIn(note, user, name = 'a.jpg') {
  const relative = `${user.id}/${counter}-${name}`;
  const absolute = suite.uploads.resolve(relative);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, JPEG);
  return Number(run(`INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at)
    VALUES (?, ?, ?, 'image/jpeg', ?, ?, datetime('now'))`, note.id, relative, name, JPEG.length, user.id).lastInsertRowid);
}

test('a note shared on its own passes to its heir’s Inbox when its owner’s account goes, with its versions and files', () => {
  const ana = person('ana');
  const luis = person('luis');
  const eva = person('eva');
  const book = store.createNotebook(ana.id, { name: 'Private' });
  const note = store.createNote(ana.id, { notebookId: book.id, body: '# Plan\n\nours' });
  const alone = store.createNote(ana.id, { notebookId: book.id, body: '# Only mine' });
  const file = fileIn(note, ana);
  run("INSERT INTO note_versions (note_id, version, body, edited_by, created_at) VALUES (?, 1, '# Before', ?, datetime('now'))", note.id, ana.id);
  share(ana, note, luis);
  share(ana, note, eva, 'view');
  run("UPDATE notes SET public_token = 'tok-of-ana-12345678901', public_since = datetime('now') WHERE id = ?", note.id);

  accounts.remove(ana.id);

  const after = noteRow(note.id);
  assert.ok(after, 'Luis still has it');
  assert.equal(after.notebook_id, inboxIdOf(luis), 'in his Inbox');
  assert.equal(after.body, '# Plan\n\nours');
  assert.equal(after.public_token, null, 'he didn’t publish it');
  assert.equal(get('SELECT COUNT(*) AS n FROM note_versions WHERE note_id = ?', note.id).n, 1, 'with its versions');
  assert.ok(get('SELECT id FROM note_files WHERE id = ?', file), 'and its file');
  assert.ok(fs.existsSync(suite.uploads.resolve(get('SELECT path FROM note_files WHERE id = ?', file).path)));
  assert.equal(get('SELECT COUNT(*) AS n FROM notes_note_shares WHERE note_id = ? AND user_id = ?', note.id, luis.id).n, 0, 'his share goes: it’s his');
  assert.equal(get('SELECT permission FROM notes_note_shares WHERE note_id = ? AND user_id = ?', note.id, eva.id).permission, 'view', 'Eva keeps hers');
  assert.equal(noteRow(alone.id), undefined, 'what nobody used goes with Ana');
  assert.equal(store.getNote(luis.id, note.id).id, note.id, 'and he opens it as its owner');
});

test('the same from «Erase my data», and a note in the Inbox too', () => {
  const ana = person('ana');
  const luis = person('luis');
  const inbox = inboxIdOf(ana);
  const note = store.createNote(ana.id, { notebookId: inbox, body: '# In the Inbox' });
  share(ana, note, luis);
  portability.erase(accounts.byId(ana.id));
  assert.equal(noteRow(note.id).notebook_id, inboxIdOf(luis));
});

test('an editor before a reader; a note of a notebook that passes stays in it; offered and not accepted goes with its owner', () => {
  const ana = person('ana');
  const reader = person('reader');
  const editor = person('editor');
  const book = store.createNotebook(ana.id, { name: 'Loose' });
  const picked = store.createNote(ana.id, { notebookId: book.id, body: '# Picked' });
  share(ana, picked, reader, 'view');
  share(ana, picked, editor, 'edit');
  const shared = store.createNotebook(ana.id, { name: 'Team book' });
  store.shareNotebook(ana.id, shared.id, { email: reader.email, permission: 'edit' });
  store.acceptShare(reader.id, shared.id);
  const inside = store.createNote(ana.id, { notebookId: shared.id, body: '# Inside' });
  share(ana, inside, editor, 'edit');
  const offered = store.createNote(ana.id, { notebookId: book.id, body: '# Offered' });
  store.shareNote(ana.id, offered.id, { email: reader.email, permission: 'edit' });

  assert.deepEqual(store.passingOn(ana.id), ['Team book', 'Picked'], 'what a plan names: the note inside the notebook goes with it');

  accounts.remove(ana.id);
  assert.equal(noteRow(picked.id).notebook_id, inboxIdOf(editor), 'the editor');
  assert.equal(noteRow(inside.id).notebook_id, shared.id, 'it stays in its notebook, the reader’s now');
  assert.equal(get('SELECT owner_id FROM notebooks WHERE id = ?', shared.id).owner_id, reader.id);
  assert.equal(noteRow(offered.id), undefined);
});

test('numbers don’t clash in the heir’s Inbox', () => {
  const ana = person('ana');
  const luis = person('luis');
  const first = store.createNote(luis.id, { notebookId: inboxIdOf(luis), body: '# His first' });
  const note = store.createNote(ana.id, { notebookId: inboxIdOf(ana), body: '# Hers' });
  share(ana, note, luis);
  accounts.remove(ana.id);
  assert.notEqual(noteRow(note.id).number, noteRow(first.id).number);
});

async function copyOf(user) {
  const file = path.join(DATA_DIR, `copy-${user.id}-${Date.now()}.zip`);
  const job = portability.prepareExport({ scope: 'account', userId: user.id });
  await job.write(fs.createWriteStream(file));
  return file;
}

test('a copy imported keeps every picture its texts name, also in versions and templates', async () => {
  const ana = person('ana');
  const book = store.createNotebook(ana.id, { name: 'Trip' });
  const note = store.createNote(ana.id, { notebookId: book.id, body: 'x' });
  const beach = fileIn(note, ana, 'beach.jpg');
  const report = fileIn(note, ana, 'report.jpg');
  const body = `# Trip\n\n![beach](api/note-files/${beach})\n\n[report](api/note-files/${report})\n\nkeep: x/api/note-files/${beach}`;
  run('UPDATE notes SET body = ? WHERE id = ?', body, note.id);
  run("INSERT INTO note_versions (note_id, version, body, edited_by, created_at) VALUES (?, 1, ?, ?, datetime('now'))", note.id, `old ![b](api/note-files/${beach})`, ana.id);
  run("INSERT INTO notes_templates (user_id, name, body, created_at) VALUES (?, 'T', ?, datetime('now'))", ana.id, `![b](api/note-files/${report})`);
  const file = await copyOf(ana);

  await portability.applyFile(file, { mode: 'account', user: ana, replace: true });

  const here = get("SELECT n.* FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE nb.owner_id = ? AND nb.name = 'Trip'", ana.id);
  const files = new Map(all('SELECT id, name FROM note_files WHERE note_id = ?', here.id).map((f) => [f.name, f.id]));
  assert.equal(files.size, 2);
  assert.notEqual(files.get('beach.jpg'), beach, 'new ids, or this proves nothing');
  assert.equal(here.body, `# Trip\n\n![beach](api/note-files/${files.get('beach.jpg')})\n\n[report](api/note-files/${files.get('report.jpg')})\n\nkeep: x/api/note-files/${beach}`,
    'each by its new id; what only looks like one stays');
  assert.equal(get('SELECT body FROM note_versions WHERE note_id = ?', here.id).body, `old ![b](api/note-files/${files.get('beach.jpg')})`);
  assert.equal(get('SELECT body FROM notes_templates WHERE user_id = ?', ana.id).body, `![b](api/note-files/${files.get('report.jpg')})`);
});

test('without «Replace» the imported note names its own files; ids that swap stay right; a file not in the copy is left as it was', async () => {
  const ana = person('ana');
  const book = store.createNotebook(ana.id, { name: 'Twice' });
  const note = store.createNote(ana.id, { notebookId: book.id, body: 'x' });
  const one = fileIn(note, ana, 'one.jpg');
  const two = fileIn(note, ana, 'two.jpg');
  const gone = 987654;
  run('UPDATE notes SET body = ? WHERE id = ?', `[a](api/note-files/${one}) [b](api/note-files/${two}) [c](api/note-files/${gone})`, note.id);
  const file = await copyOf(ana);

  await portability.applyFile(file, { mode: 'account', user: ana });

  const rows = all("SELECT n.* FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE nb.owner_id = ? AND nb.name = 'Twice' ORDER BY n.id", ana.id);
  assert.equal(rows.length, 2, 'the original and the copy');
  assert.match(rows[0].body, new RegExp(`\\[a\\]\\(api/note-files/${one}\\)`), 'the original is left alone');
  const files = new Map(all('SELECT id, name FROM note_files WHERE note_id = ?', rows[1].id).map((f) => [f.name, f.id]));
  assert.equal(rows[1].body, `[a](api/note-files/${files.get('one.jpg')}) [b](api/note-files/${files.get('two.jpg')}) [c](api/note-files/${gone})`);
});

test('«Replace» with Notes: the plan names what passes on, and it stays with whoever uses it', async () => {
  const ana = person('ana');
  const luis = person('luis');
  const book = store.createNotebook(ana.id, { name: 'Shared book' });
  store.shareNotebook(ana.id, book.id, { email: luis.email, permission: 'edit' });
  store.acceptShare(luis.id, book.id);
  const inBook = store.createNote(ana.id, { notebookId: book.id, body: '# Ours' });
  const loose = store.createNote(ana.id, { notebookId: inboxIdOf(ana), body: '# Loose one' });
  share(ana, loose, luis);
  const file = await copyOf(ana);
  run('UPDATE notes SET body = ? WHERE id = ?', '# Ours, later', inBook.id);

  const plan = await portability.planFile(file, { mode: 'account', user: ana });
  assert.deepEqual(plan.shared, ['Shared book', 'Loose one']);

  await portability.applyFile(file, { mode: 'account', user: ana, replace: true });

  assert.equal(get('SELECT owner_id FROM notebooks WHERE id = ?', book.id).owner_id, luis.id);
  assert.equal(noteRow(inBook.id).body, '# Ours, later', 'with what came after the copy');
  assert.equal(noteRow(loose.id).notebook_id, inboxIdOf(luis));
  const hers = get("SELECT id FROM notebooks WHERE owner_id = ? AND name = 'Shared book'", ana.id);
  assert.ok(hers && hers.id !== book.id, 'she has her copy');
  assert.equal(get('SELECT COUNT(*) AS n FROM notebook_shares WHERE notebook_id = ?', hers.id).n, 0, 'not shared');
});

test('signing out asks once in Work (the shell’s way out counts every module) and nothing of the device goes before the server has heard', () => {
  const main = fs.readFileSync(path.join(import.meta.dirname, '../public/js/main.js'), 'utf8');
  const leave = main.slice(main.indexOf('async function leave()'), main.indexOf('async function refreshUser()'));
  assert.match(leave, /if \(!place\.embedded && \(await outbox\.count\(\)\)/, 'on its own it asks about its queue; in Work the shell asks');
  assert.match(leave, /await signOut\(\{\s*local,\s*ask: place\.embedded,\s*before: \(\) => \{\s*live\?\.stop\(\);\s*forgetDrafts\(\);/);
  assert.ok(leave.indexOf('forgetDrafts()') > leave.indexOf('signOut('), 'the drafts go inside `before`');
});
