/**
 * What Notes puts on Cronum Work's calendar (server calendar.js): someone's own daily notes in a
 * range of days, both ends in, each opening at the note as its card does; not another person's,
 * not one in the trash, by itself or with its notebook.
 *
 *   npm test (node --test "test/*.test.js" for these alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A database of its own, made when the server's modules are imported.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-calendar-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { db, accounts } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { calendar } = await import('../server/calendar.js');
const { createModule } = await import('../server/module.js');

const eva = accounts.create({ username: 'eva', password: 'eva-secret-1', email: 'eva@example.com', emailVerified: true });
const leo = accounts.create({ username: 'leo', password: 'leo-secret-1', email: 'leo@example.com', emailVerified: true });

const daily = (user, day) => store.dailyNote(user.id, { day, title: `Day ${day}` }).note;

// Eva's days: the first and last of November, one in between, and one each side of the month.
const first = daily(eva, '2026-11-01');
const middle = daily(eva, '2026-11-15');
const last = daily(eva, '2026-11-30');
daily(eva, '2026-10-31');
daily(eva, '2026-12-01');
// One she sends to the trash, and one in a notebook she then sends to the trash.
const trashed = daily(eva, '2026-11-10');
store.deleteNote(eva.id, trashed.id);
const old = store.createNotebook(eva.id, { name: 'Old' });
const moved = daily(eva, '2026-11-20');
store.updateNote(eva.id, moved.id, { notebookId: old.id });
store.deleteNotebook(eva.id, old.id);
// One she keeps in a notebook of hers she shares with Leo, and Leo's own for a day of November.
const work = store.createNotebook(eva.id, { name: 'Work' });
store.shareNotebook(eva.id, work.id, { email: 'leo@example.com', permission: 'edit' });
store.acceptShare(leo.id, work.id);
const atWork = daily(eva, '2026-11-05');
store.updateNote(eva.id, atWork.id, { notebookId: work.id });
const leos = daily(leo, '2026-11-15');

const november = { from: '2026-11-01', to: '2026-11-30' };

test('someone\'s own daily notes in the range, both ends in, by day, opening at the note', () => {
  const items = calendar.range(eva, november);
  assert.deepEqual(items.map((item) => item.id), [first.id, atWork.id, middle.id, last.id]);
  assert.deepEqual(items[0], {
    type: 'daily',
    id: first.id,
    title: 'Day 2026-11-01',
    start: '2026-11-01',
    end: '2026-11-01',
    state: 'open',
    where: 'Inbox',
    url: `#/all/n/${first.id}`,
  });
  assert.equal(items[1].where, 'Work');
  // One day is both ends.
  assert.deepEqual(calendar.range(eva, { from: '2026-11-30', to: '2026-11-30' }).map((item) => item.id), [last.id]);
});

test('not another person\'s, even in a notebook shared with them', () => {
  assert.deepEqual(calendar.range(leo, november).map((item) => item.id), [leos.id]);
  assert.ok(!calendar.range(eva, november).some((item) => item.id === leos.id));
});

test('not one in the trash, by itself or with its notebook; restored, it comes back', () => {
  const ids = () => calendar.range(eva, november).map((item) => item.id);
  assert.ok(!ids().includes(trashed.id));
  assert.ok(!ids().includes(moved.id));
  store.restoreNote(eva.id, trashed.id);
  assert.ok(ids().includes(trashed.id));
  store.deleteNote(eva.id, trashed.id);
});

test('nothing there is an empty list, and createModule hands it to a host', () => {
  assert.deepEqual(calendar.range(eva, { from: '2027-01-01', to: '2027-02-01' }), []);
  assert.equal(createModule().calendar, calendar);
});

test.after(() => {
  try { db.close(); } catch { /* already */ }
  rmSync(DATA_DIR, { recursive: true, force: true });
});
