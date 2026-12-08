/**
 * What Notes gives Cronum Work's daily summary (server/day.js): nothing for the morning; for the
 * evening, the notes someone made or wrote in on a day of their zone, each once, at the last time
 * they wrote in it that day, latest first: not a shared note only someone else wrote in, not one
 * in the trash, empty, a daily note nobody wrote in, nor one they no longer see.
 *
 *   npm test (node --test test/day.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A database of its own, made when the server's modules are imported.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-day-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { db, run, get, accounts } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { day, DAY_MAX } = await import('../server/day.js');
const { createModule } = await import('../server/module.js');
const { inZoneOf } = await import('../server/suite/time.js');

const person = (username, tz) => {
  const user = accounts.create({ username, password: `${username}-secret-1`, email: `${username}@example.com`, emailVerified: true });
  run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ tz }), user.id);
  return get('SELECT * FROM users WHERE id = ?', user.id);
};
const eva = person('eva', 'Europe/Madrid');
const leo = person('leo', 'America/New_York');
const ivo = person('ivo', 'Europe/Madrid');

/** What `user` wrote on `date`, read in the zone of `zoneUser` (theirs), as the host asks it. */
const doneOf = (user, date, zoneUser = user) => inZoneOf(zoneUser, () => day.done(user, { day: date }));
const ids = (items) => items.map((item) => item.id);

/** Saves made now, moved to the times the test needs (20 October 2026: UTC+2 in Madrid, UTC-4 in New York). */
const made = (note, at) => run('UPDATE notes SET created_at = ?, updated_at = ? WHERE id = ?', at, at, note.id);
const saved = (note, at) => run('UPDATE notes SET updated_at = ? WHERE id = ?', at, note.id);
const versionsOf = (note) => db.prepare('SELECT * FROM note_versions WHERE note_id = ? ORDER BY id').all(note.id);

// Made at 10:00 in Madrid, nothing written since.
const shopping = store.createNote(eva.id, { body: '# Shopping\n\nbread' });
made(shopping, '2026-10-20T08:00:00.000Z');
// Made two days before, written in on the 20th.
const plan = store.createNote(eva.id, { body: '# Plan\n\none' });
made(plan, '2026-10-18T09:00:00.000Z');
store.updateNote(eva.id, plan.id, { body: '# Plan\n\none\n\ntwo' });
saved(plan, '2026-10-20T07:00:00.000Z');
// In a notebook of hers she shares with Leo to edit: she writes, then he does. Her text stays as a
// version that says it was hers, kept when he started.
const work = store.createNotebook(eva.id, { name: 'Work' });
store.shareNotebook(eva.id, work.id, { email: 'leo@example.com', permission: 'edit' });
store.acceptShare(leo.id, work.id);
const minutes = store.createNote(eva.id, { notebookId: work.id, body: '# Minutes\n\nEva\'s' });
made(minutes, '2026-10-20T09:00:00.000Z');
store.updateNote(eva.id, minutes.id, { body: '# Minutes\n\nEva\'s, more' });
saved(minutes, '2026-10-20T11:00:00.000Z');
store.updateNote(leo.id, minutes.id, { body: '# Minutes\n\nEva\'s, more, and Leo\'s' });
saved(minutes, '2026-10-20T16:00:00.000Z');
// One of hers she shares on its own with Leo: only he writes in it on the 20th.
const recipe = store.createNote(eva.id, { body: '# Recipe\n\nflour' });
made(recipe, '2026-10-01T09:00:00.000Z');
store.shareNote(eva.id, recipe.id, { email: 'leo@example.com', permission: 'edit' });
store.acceptNoteShare(leo.id, recipe.id);
store.updateNote(leo.id, recipe.id, { body: '# Recipe\n\nflour, water' });
saved(recipe, '2026-10-20T13:00:00.000Z');
// 00:30 of the 20th in Madrid, though its date in UTC is the 19th; and 00:30 of the 21st.
const dawn = store.createNote(eva.id, { body: '# Dawn' });
made(dawn, '2026-10-19T22:30:00.000Z');
const night = store.createNote(eva.id, { body: '# Night' });
made(night, '2026-10-20T22:30:00.000Z');
// What doesn't count: one in the trash, one in a notebook in the trash, an empty one, and the
// day's note as asking for it made it.
const trashed = store.createNote(eva.id, { body: '# Trashed' });
made(trashed, '2026-10-20T10:00:00.000Z');
store.deleteNote(eva.id, trashed.id);
const old = store.createNotebook(eva.id, { name: 'Old' });
const gone = store.createNote(eva.id, { notebookId: old.id, body: '# In the old one' });
made(gone, '2026-10-20T10:00:00.000Z');
store.deleteNotebook(eva.id, old.id);
const empty = store.createNote(eva.id, { body: '' });
made(empty, '2026-10-20T10:00:00.000Z');
const { note: daily } = store.dailyNote(eva.id, { day: '2026-10-20', title: 'Tuesday, 20 October' });
made(daily, '2026-10-20T06:00:00.000Z');

test('the notes someone wrote on a day of their zone, latest first, each once at their last time, opening at the note', () => {
  const items = doneOf(eva, '2026-10-20');
  assert.deepEqual(ids(items), [minutes.id, shopping.id, plan.id, dawn.id]);
  assert.deepEqual(items[0], {
    type: 'note',
    id: minutes.id,
    title: 'Minutes',
    // Her last save that day, kept as a version once Leo started; not his, later.
    at: '2026-10-20T11:00:00.000Z',
    where: 'Work',
    url: `#/all/n/${minutes.id}`,
    kind: 'written',
  });
  assert.equal(items[1].where, 'Inbox');
  assert.equal(items[2].at, '2026-10-20T07:00:00.000Z');
  // Made on the 18th: that day has it too, at when it was made.
  assert.deepEqual(doneOf(eva, '2026-10-18').map((item) => [item.id, item.at]), [[plan.id, '2026-10-18T09:00:00.000Z']]);
  assert.deepEqual(ids(doneOf(eva, '2026-10-21')), [night.id]);
});

test('a shared note is the day\'s of whoever wrote in it, by its last save and its versions', () => {
  assert.equal(versionsOf(minutes).at(-1).edited_by, eva.id, 'the version Leo\'s save kept is Eva\'s text');
  const leos = doneOf(leo, '2026-10-20');
  assert.deepEqual(ids(leos), [minutes.id, recipe.id]);
  assert.equal(leos[0].at, '2026-10-20T16:00:00.000Z');
  assert.ok(!ids(doneOf(eva, '2026-10-20')).includes(recipe.id), 'only Leo wrote in her recipe that day');
});

test('the day is the person\'s zone, not the date\'s start in UTC', () => {
  // Eva's notes read in New York's day: 00:30 in Madrid was the evening before there, and the
  // night one is still the 20th.
  assert.deepEqual(ids(doneOf(eva, '2026-10-20', leo)), [night.id, minutes.id, shopping.id, plan.id]);
  assert.deepEqual(ids(doneOf(eva, '2026-10-19', leo)), [dawn.id]);
});

test('not one in the trash, empty, nor the day\'s note until someone writes in it', () => {
  const today = () => ids(doneOf(eva, '2026-10-20'));
  for (const note of [trashed, gone, empty, daily]) assert.ok(!today().includes(note.id));
  store.restoreNote(eva.id, trashed.id);
  assert.ok(today().includes(trashed.id), 'restored, it is back');
  store.deleteNote(eva.id, trashed.id);
  store.appendToNote(eva.id, daily.id, { text: 'Called Ana.' });
  saved(daily, '2026-10-20T18:00:00.000Z');
  assert.equal(ids(doneOf(eva, '2026-10-20'))[0], daily.id, 'written in, the day\'s note counts');
});

test('a note one no longer sees is out of one\'s days', () => {
  store.removeShare(eva.id, work.id, leo.id);
  assert.deepEqual(ids(doneOf(leo, '2026-10-20')), [recipe.id]);
});

test('one statement, a cap of the latest 200, and nothing for a day without notes or a day that is none', () => {
  const start = Date.parse('2026-10-22T06:00:00.000Z');
  const mine = [];
  for (let i = 0; i < DAY_MAX + 5; i += 1) {
    const note = store.createNote(ivo.id, { body: `# Note ${i}` });
    made(note, new Date(start + i * 60_000).toISOString());
    mine.push(note.id);
  }
  const seen = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { seen.push(sql); return prepare(sql); };
  let items;
  try {
    items = doneOf(ivo, '2026-10-22');
  } finally {
    db.prepare = prepare;
  }
  assert.equal(seen.length, 1);
  assert.equal(items.length, DAY_MAX);
  assert.deepEqual(ids(items), mine.slice(-DAY_MAX).reverse());
  assert.deepEqual(doneOf(ivo, '2026-10-23'), []);
  assert.deepEqual(doneOf(ivo, 'yesterday'), []);
  assert.deepEqual(day.done(ivo, {}), []);
});

test('only the evening\'s part, and createModule hands it to a host', () => {
  assert.equal(createModule().day, day);
  assert.equal(day.agenda, undefined, 'no morning list: not offered in the morning\'s notice');
});

test.after(() => {
  try { db.close(); } catch { /* already */ }
  rmSync(DATA_DIR, { recursive: true, force: true });
});
