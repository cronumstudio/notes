/**
 * What Notes shows of its notes and notebooks to the other modules of Cronum Work (server
 * cards.js): `readMany` says of many ids what `read` says of each, in a fixed number of queries
 * (suite-core links.js asks it for a page of links at once, instead of one `read` per link).
 *
 *   npm test (node --test "test/*.test.js" for these alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A database of its own, made when the server's modules are imported.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-cards-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { db, accounts } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { cards } = await import('../server/cards.js');

/** How many queries `fn` makes. */
function queries(fn) {
  const prepare = db.prepare;
  let n = 0;
  db.prepare = function counted(sql) {
    n++;
    return prepare.call(this, sql);
  };
  try {
    return { result: fn(), n };
  } finally {
    db.prepare = prepare;
  }
}

const eva = accounts.create({ username: 'eva', password: 'eva-secret-1', email: 'eva@example.com', emailVerified: true });
const leo = accounts.create({ username: 'leo', password: 'leo-secret-1', email: 'leo@example.com', emailVerified: true });
const ana = accounts.create({ username: 'ana', password: 'ana-secret-1', email: 'ana@example.com', emailVerified: true });

// Eva's notebook, shared with Leo; another of hers no one else sees; one note of it shared with Ana alone.
const work = store.createNotebook(eva.id, { name: 'Work' });
const own = store.createNotebook(eva.id, { name: 'Private' });
store.shareNotebook(eva.id, work.id, { email: 'leo@example.com', permission: 'view' });
store.acceptShare(leo.id, work.id);
const notes = [];
for (let i = 0; i < 30; i++) notes.push(store.createNote(eva.id, { notebookId: i % 2 ? work.id : own.id, body: `# Note ${i}\n\nwords` }));
const inbox = store.createNote(eva.id, { body: '# In the inbox' });
store.shareNote(eva.id, notes[2].id, { email: 'ana@example.com', permission: 'view' });
store.acceptNoteShare(ana.id, notes[2].id);
// One in the trash, and a notebook in the trash with its notes.
store.deleteNote(eva.id, notes[4].id);
const gone = store.createNotebook(eva.id, { name: 'Old' });
const inGone = store.createNote(eva.id, { notebookId: gone.id, body: '# In the old one' });
store.deleteNotebook(eva.id, gone.id);

const noteIds = [...notes.map((n) => String(n.id)), String(inbox.id), String(inGone.id), '999999', 'nope', String(notes[1].id)];
const notebookIds = [String(work.id), String(own.id), String(gone.id), '424242'];

test('readMany says of every note what read says of it: for its owner, someone it is shared with, a note shared alone, the host', () => {
  for (const user of [eva, leo, ana, null]) {
    const many = cards.note.readMany(user, noteIds);
    assert.deepEqual([...many.keys()].sort(), [...new Set(noteIds)].sort());
    for (const id of noteIds) assert.deepEqual(many.get(id), cards.note.read(user, id), `note ${id} for ${user?.username ?? 'the host'}`);
  }
  // What it says, to be sure: Leo sees Work's notes and not the private ones; the trash is gone.
  const leos = cards.note.readMany(leo, noteIds);
  assert.equal(leos.get(String(notes[1].id)).where, 'Work · #1');
  assert.equal(leos.get(String(notes[0].id)), null);
  assert.equal(leos.get(String(notes[4].id)), 'gone');
  assert.equal(leos.get(String(inGone.id)), 'gone');
  assert.equal(leos.get('999999'), 'gone');
  assert.equal(cards.note.readMany(ana, noteIds).get(String(notes[2].id)).title, 'Note 2');
});

test('…and of every notebook', () => {
  for (const user of [eva, leo, ana, null]) {
    const many = cards.notebook.readMany(user, notebookIds);
    for (const id of notebookIds) assert.deepEqual(many.get(id), cards.notebook.read(user, id), `notebook ${id} for ${user?.username ?? 'the host'}`);
  }
});

test('30 note cards are 1 query (read asks 3 or more per note), and 600 ids 2 (batches of 500)', () => {
  const ids = notes.map((n) => n.id);
  const one = queries(() => ids.map((id) => cards.note.read(leo, id)));
  const many = queries(() => cards.note.readMany(leo, ids));
  assert.equal(many.n, 1);
  assert.ok(one.n >= 3 * ids.length, `read made ${one.n}`);
  const lots = Array.from({ length: 600 }, (_, i) => String(i + 1));
  assert.equal(queries(() => cards.note.readMany(eva, lots)).n, 2);
  assert.equal(queries(() => cards.notebook.readMany(leo, notebookIds)).n, 1);
  assert.equal(queries(() => cards.note.readMany(leo, [])).n, 0);
});

// "Add to Notes…" and "Link existing…" open with nothing typed: the latest notes the person sees, found
// from their side, not by reading every note of the installation.
test('An empty search lists the person’s latest notes without scanning every note of the installation', () => {
  const titles = (user) => cards.note.search(user, '').map((c) => c.title);
  assert.ok(titles(leo).length > 0);
  assert.ok(titles(leo).every((t) => /^Note \d*[13579]$/.test(t)), 'only Work’s, the notebook shared with Leo');
  assert.deepEqual(titles(ana), ['Note 2'], 'the note shared with Ana alone');
  assert.ok(titles(eva).includes('In the inbox'));
  assert.ok(!titles(eva).includes('Note 4') && !titles(eva).includes('In the old one'), 'nothing in the trash');

  const seen = [];
  const prepare = db.prepare;
  db.prepare = function kept(sql) {
    seen.push(sql);
    return prepare.call(this, sql);
  };
  try {
    cards.note.search(leo, '');
  } finally {
    db.prepare = prepare;
  }
  const list = seen.find((sql) => /ORDER BY n\.updated_at DESC/.test(sql));
  assert.ok(list, 'the latest are asked for');
  const params = (list.match(/\?/g) ?? []).map((_, i, all) => (i === all.length - 1 ? 20 : leo.id));
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${list}`).all(...params).map((r) => r.detail);
  assert.ok(!plan.some((d) => /^SCAN n\b/.test(d)), `no scan of every note: ${plan.join(' / ')}`);
});

test.after(() => {
  try { db.close(); } catch { /* already */ }
  rmSync(DATA_DIR, { recursive: true, force: true });
});
