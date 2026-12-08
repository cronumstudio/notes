/**
 * What Cronum Work's Usage tab asks of Notes (server/metrics.js, `createModule().metrics`): notes
 * made by person and day, a few figures, the people left out, the words in five languages, and a
 * fixed number of queries.
 *
 *   npm test (node --test "test/*.test.js" for these alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A database of its own, made when the server's modules are imported.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-metrics-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { db, accounts, run } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { createModule } = await import('../server/module.js');
const { metrics } = createModule();

const person = (name) => accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.com`, emailVerified: true });
const eva = person('eva');
const leo = person('leo');
const tester = person('tester');

const LANGS = ['en', 'es', 'fr', 'de', 'it'];
const SINCE = '2026-11-23T00:00:00.000Z';
const at = (id, iso) => run('UPDATE notes SET created_at = ?, updated_at = ? WHERE id = ?', iso, iso, id);

// Eva: two notes on 11-24, one on 11-25 (in the trash: it was made), one before the period.
const a = store.createNote(eva.id, { body: '# A' });
const b = store.createNote(eva.id, { body: '# B' });
const c = store.createNote(eva.id, { body: '# C' });
const old = store.createNote(eva.id, { body: '# Old' });
at(a.id, '2026-11-24T08:00:00.000Z');
at(b.id, '2026-11-24T20:00:00.000Z');
at(c.id, '2026-11-25T09:00:00.000Z');
at(old.id, '2026-11-02T09:00:00.000Z');
store.deleteNote(eva.id, c.id);
// Leo: one note on 11-24, saved again (edited), with a public link and a file.
const l = store.createNote(leo.id, { body: '# L' });
at(l.id, '2026-11-24T10:00:00.000Z');
store.updateNote(leo.id, l.id, { body: '# L again' });
run('UPDATE notes SET updated_at = ? WHERE id = ?', '2026-11-26T10:00:00.000Z', l.id);
run("UPDATE notes SET public_token = 'tok-leo' WHERE id = ?", l.id);
run("INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at) VALUES (?, 'x/f.png', 'f.png', 'image/png', 5, ?, ?)",
  l.id, leo.id, '2026-11-26T11:00:00.000Z');
// The tester's: made in the period, shared, public, with a file: all of it must stay out.
const t = store.createNote(tester.id, { body: '# T' });
at(t.id, '2026-11-24T12:00:00.000Z');
run("UPDATE notes SET public_token = 'tok-test', version = 3 WHERE id = ?", t.id);
run("INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at) VALUES (?, 'x/g.png', 'g.png', 'image/png', 5, ?, ?)",
  t.id, tester.id, '2026-11-26T11:00:00.000Z');
const shared = store.createNotebook(eva.id, { name: 'Shared' });
store.shareNotebook(eva.id, shared.id, { email: 'leo@example.com', permission: 'edit' });
store.acceptShare(leo.id, shared.id);

const figure = (answer, i) => answer.figures[i].value;

test('made: notes by who created them and the UTC day, the trashed ones too, only from `since`', () => {
  const { made } = metrics({ since: SINCE, excluded: [] });
  const sorted = made.rows.map((r) => [r.user_id, r.day, r.count]);
  assert.deepEqual(sorted, [
    [eva.id, '2026-11-24', 2],
    [leo.id, '2026-11-24', 1],
    [tester.id, '2026-11-24', 1],
    [eva.id, '2026-11-25', 1],
  ].sort((x, y) => (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : x[0] - y[0])));
  assert.deepEqual(Object.keys(made.rows[0]).sort(), ['count', 'day', 'user_id']);
});

test('figures: the period and now, with nothing of the content', () => {
  const answer = metrics({ since: SINCE, excluded: [tester.id] });
  assert.ok(answer.figures.length >= 3 && answer.figures.length <= 6);
  assert.equal(figure(answer, 0), 1, 'notes edited: Leo\'s, saved again');
  assert.equal(figure(answer, 1), 2, 'people who wrote: Eva and Leo');
  assert.equal(figure(answer, 2), 1, 'public links: Leo\'s');
  assert.equal(figure(answer, 3), 1, 'shared: the notebook Leo accepted');
  assert.equal(figure(answer, 4), 1, 'notes with files added: Leo\'s');
  assert.doesNotMatch(JSON.stringify(answer), /# L|Shared/);
});

test('the people left out are in none of it', () => {
  const all = metrics({ since: SINCE, excluded: [] });
  const without = metrics({ since: SINCE, excluded: [tester.id] });
  assert.ok(all.made.rows.some((r) => r.user_id === tester.id));
  assert.ok(!without.made.rows.some((r) => r.user_id === tester.id));
  assert.equal(figure(all, 2), 2);
  assert.equal(figure(without, 2), 1);
  assert.equal(figure(all, 4), 2);
  assert.equal(figure(without, 4), 1);
  const everyone = metrics({ since: SINCE, excluded: [eva.id, leo.id, tester.id] });
  assert.deepEqual(everyone.made.rows, []);
  assert.deepEqual(everyone.figures.map((x) => x.value), [0, 0, 0, 0, 0]);
});

test('every label and hint comes in the five languages', () => {
  const { made, figures } = metrics({ since: SINCE, excluded: [] });
  for (const words of [made.label, ...figures.flatMap((x) => [x.label, x.hint])]) {
    for (const lang of LANGS) assert.ok(words[lang]?.trim(), `${JSON.stringify(words)} lacks ${lang}`);
  }
  assert.equal(made.label.es, 'Notas creadas');
});

test('a fixed number of queries, whoever and however many', () => {
  const prepare = db.prepare;
  let n = 0;
  db.prepare = function counted(sql) { n++; return prepare.call(this, sql); };
  try { metrics({ since: SINCE, excluded: [tester.id] }); } finally { db.prepare = prepare; }
  assert.equal(n, 2);
});
