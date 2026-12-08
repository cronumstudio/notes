/**
 * What Cronum Work's /admin shows of every account at once (server/module.js `usageAll`,
 * `storageAll`; suite-core usage.js `peaksOf`): of many people, what `usage` and `storage` say of
 * each, in a fixed number of queries (grouped by person, by batches of 500) instead of a few per
 * person.
 *
 *   npm test (node --test "test/*.test.js" for these alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A database of its own, made when the server's modules are imported.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-usage-all-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { db, accounts, run } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { createModule } = await import('../server/module.js');
const { usage, usageAll, storage, storageAll } = createModule();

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

const person = (name) => accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.com`, emailVerified: true });
const eva = person('eva');
const leo = person('leo');
const ana = person('ana');
const zoe = person('zoe');   // has nothing
const kim = person('kim');   // only a notebook in the trash and the Inbox

let fileNo = 0;
const file = (noteId, userId, size, { deleted = false } = {}) => run(
  "INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at, deleted_at) VALUES (?, ?, 'p.png', 'image/png', ?, ?, ?, ?)",
  noteId, `x/f-${++fileNo}.png`, size, userId, new Date(Date.UTC(2026, 9, 1, 0, fileNo)).toISOString(),
  deleted ? new Date().toISOString() : null);

// Eva: two notebooks and the Inbox, one shared with Leo (he writes in it), a note in the trash, a
// notebook in the trash with its notes, a note shared with Ana alone; files in all of them, one
// sent by Leo and one marked deleted.
const work = store.createNotebook(eva.id, { name: 'Work' });
const home = store.createNotebook(eva.id, { name: 'Home' });
store.shareNotebook(eva.id, work.id, { email: 'leo@example.com', permission: 'edit' });
store.acceptShare(leo.id, work.id);
const one = store.createNote(eva.id, { notebookId: work.id, body: '# One' });
store.createNote(eva.id, { notebookId: home.id, body: '# Two' });
store.createNote(eva.id, { body: '# In the Inbox' });
const byLeo = store.createNote(leo.id, { notebookId: work.id, body: '# Leo wrote it in Eva’s' });
const trashed = store.createNote(eva.id, { notebookId: home.id, body: '# Trashed' });
store.deleteNote(eva.id, trashed.id);
const old = store.createNotebook(eva.id, { name: 'Old' });
const inOld = store.createNote(eva.id, { notebookId: old.id, body: '# With its notebook' });
store.deleteNotebook(eva.id, old.id);
store.shareNote(eva.id, one.id, { email: 'ana@example.com', permission: 'view' });
store.acceptNoteShare(ana.id, one.id);
file(one.id, eva.id, 100);
file(one.id, eva.id, 250, { deleted: true });
file(byLeo.id, leo.id, 1000);
file(trashed.id, eva.id, 30);
file(inOld.id, eva.id, 7);
// Leo: a notebook of his own with a note and a file.
const leos = store.createNotebook(leo.id, { name: 'Leo’s' });
const leoNote = store.createNote(leo.id, { notebookId: leos.id, body: '# Mine' });
file(leoNote.id, leo.id, 5);
// Kim: a notebook made and put in the trash, and the Inbox with nothing in it.
const kims = store.createNotebook(kim.id, { name: 'Gone' });
store.deleteNotebook(kim.id, kims.id);
store.inboxOf(kim.id);

const UNKNOWN = 999999;
const ids = [eva.id, leo.id, ana.id, zoe.id, kim.id, UNKNOWN];
const countsOf = (answer) => Object.fromEntries(answer.counts.map((c) => [c.id, c.count]));

test('usageAll says of every person what usage says of each, and storageAll what storage says', () => {
  const many = usageAll(ids);
  const bytes = storageAll(ids);
  assert.deepEqual([...many.keys()], ids);
  assert.deepEqual([...bytes.keys()], ids);
  for (const id of ids) {
    assert.deepEqual(many.get(id), usage(id), `usage of ${id}`);
    assert.equal(bytes.get(id), storage(id), `storage of ${id}`);
  }
});

/**
 * What usage and storage asked of one person before they were usageAll with one id (Notes
 * 0.54.0's store.js and files.js, query for query): the grouped queries must tell the same story.
 */
function before(userId) {
  const one = (sql, n = 1) => db.prepare(sql).get(...Array(n).fill(userId));
  const ownFiles = `FROM note_files f
    JOIN notes n ON n.id = f.note_id JOIN notebooks nb ON nb.id = n.notebook_id WHERE nb.owner_id = ?`;
  return {
    usage: {
      counts: [
        { id: 'notebooks', count: Number(one('SELECT COUNT(*) AS n FROM notebooks WHERE owner_id = ? AND deleted_at IS NULL AND is_inbox = 0').n), feature: 'notebooks.max' },
        { id: 'notes', count: Number(one(`SELECT COUNT(*) AS n FROM notes n
          JOIN notebooks nb ON nb.id = n.notebook_id WHERE nb.owner_id = ? AND nb.deleted_at IS NULL AND n.deleted_at IS NULL`).n) },
        { id: 'files', count: Number(one(`SELECT COUNT(*) AS n ${ownFiles}`).n) },
      ],
      active_at: one(`SELECT MAX(at) AS at FROM (
          SELECT MAX(created_at) AS at FROM notebooks WHERE owner_id = ? AND is_inbox = 0
          UNION ALL SELECT MAX(created_at) FROM notes WHERE created_by = ?
          UNION ALL SELECT MAX(updated_at) FROM notes WHERE updated_by = ?
          UNION ALL SELECT MAX(deleted_at) FROM notes WHERE deleted_by = ?
          UNION ALL SELECT MAX(created_at) FROM note_files WHERE user_id = ?)`, 5).at ?? null,
    },
    storage: Number(one(`SELECT COALESCE(SUM(f.size), 0) AS n ${ownFiles}`).n),
  };
}

test('…and what usage and storage answered before, one query at a time', () => {
  const many = usageAll(ids);
  const bytes = storageAll(ids);
  for (const id of ids) {
    const was = before(id);
    assert.deepEqual(many.get(id), was.usage, `usage of ${id}`);
    assert.equal(bytes.get(id), was.storage, `storage of ${id}`);
  }
});

test('…by the rules usage has always had: own notebooks out of the trash, the Inbox aside; their files, the trash’s too', () => {
  const many = usageAll(ids);
  const bytes = storageAll(ids);
  // Eva: Work and Home (Old is in the trash, the Inbox doesn't count); One, Two, the Inbox's and
  // Leo's in her Work (not Trashed, not the one in Old); every file in her notebooks, whoever sent it.
  assert.deepEqual(countsOf(many.get(eva.id)), { notebooks: 2, notes: 4, files: 5 });
  assert.equal(bytes.get(eva.id), 100 + 250 + 1000 + 30 + 7);
  assert.equal(many.get(eva.id).counts[0].feature, 'notebooks.max');
  assert.ok(many.get(eva.id).active_at);
  // Leo: his own notebook only (Work is Eva's), his note there and its file; he was active in hers.
  assert.deepEqual(countsOf(many.get(leo.id)), { notebooks: 1, notes: 1, files: 1 });
  assert.equal(bytes.get(leo.id), 5);
  assert.ok(many.get(leo.id).active_at >= byLeo.updated_at);
  // Ana sees a note of Eva's: none of it is hers.
  assert.deepEqual(countsOf(many.get(ana.id)), { notebooks: 0, notes: 0, files: 0 });
  assert.equal(many.get(ana.id).active_at, null);
  // Kim made a notebook (it is in the trash): no notebook counted, but she was active.
  assert.deepEqual(countsOf(many.get(kim.id)), { notebooks: 0, notes: 0, files: 0 });
  assert.ok(many.get(kim.id).active_at);
  // Zoe and no one: zeros, no activity, no bytes.
  for (const id of [zoe.id, UNKNOWN]) {
    assert.deepEqual(countsOf(many.get(id)), { notebooks: 0, notes: 0, files: 0 });
    assert.equal(many.get(id).active_at, null);
    assert.equal(bytes.get(id), 0);
  }
});

test('a fixed number of queries whatever the number of people: 4 for usageAll, 1 for storageAll, per 500', () => {
  const few = ids;
  const lots = [...ids, ...Array.from({ length: 494 }, (_, i) => 100000 + i)];   // 500
  assert.equal(queries(() => usageAll(few)).n, 4);
  assert.equal(queries(() => usageAll(lots)).n, 4);
  assert.equal(queries(() => storageAll(few)).n, 1);
  assert.equal(queries(() => storageAll(lots)).n, 1);
  assert.equal(queries(() => usageAll([])).n, 0);
  // One by one, as the host asked before: 4 and 1 per person.
  assert.equal(queries(() => lots.map((id) => usage(id))).n, 4 * lots.length);
  assert.equal(queries(() => lots.map((id) => storage(id))).n, lots.length);
});

test('past 500 people, one more batch each 500, and the people after the first batch answered alike', () => {
  const filler = Array.from({ length: 1100 }, (_, i) => 200000 + i);
  const asked = [...filler.slice(0, 600), eva.id, ...filler.slice(600), leo.id];   // 1102: 3 batches
  const many = queries(() => usageAll(asked));
  const bytes = queries(() => storageAll(asked));
  assert.equal(many.n, 3 * 4);
  assert.equal(bytes.n, 3);
  assert.equal(many.result.size, asked.length);
  for (const id of [eva.id, leo.id, filler[0], filler[1099]]) {
    assert.deepEqual(many.result.get(id), usage(id));
    assert.equal(bytes.result.get(id), storage(id));
  }
});

test('the ids are the keys exactly as asked: a number stays a number, a string a string', () => {
  const many = usageAll([eva.id, String(leo.id), 'nope']);
  assert.deepEqual([...many.keys()], [eva.id, String(leo.id), 'nope']);
  assert.deepEqual(many.get(String(leo.id)), usage(leo.id));
  assert.deepEqual(countsOf(many.get('nope')), { notebooks: 0, notes: 0, files: 0 });
  assert.equal(storageAll([String(eva.id)]).get(String(eva.id)), storage(eva.id));
});

test('with { activity: false } (suite-core 0.275.0) the same counts, active_at null, and no query for it', () => {
  const all = usageAll(ids);
  const quiet = queries(() => usageAll(ids, { activity: false }));
  assert.equal(quiet.n, 3, 'its MAX over notes and files is not run');
  assert.deepEqual([...quiet.result.keys()], ids);
  for (const id of ids) {
    assert.deepEqual(quiet.result.get(id), { ...all.get(id), active_at: null }, `usage of ${id}`);
    assert.deepEqual(usage(id, { activity: false }), quiet.result.get(id), 'usage passes it through');
  }
  assert.ok(all.get(eva.id).active_at, 'not vacuous: Eva has a date when asked');
  // Asked for, or not said: as before.
  assert.deepEqual(usageAll(ids, { activity: true }), all);
  assert.deepEqual(usage(eva.id, { activity: true }), usage(eva.id));
  assert.equal(queries(() => usage(eva.id, { activity: false })).n, 3);
  assert.equal(queries(() => usage(eva.id, {})).n, 4);
});

test.after(() => {
  try { db.close(); } catch { /* already */ }
  rmSync(DATA_DIR, { recursive: true, force: true });
});
