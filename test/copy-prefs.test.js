/**
 * A copy of Notes' data brings in only Notes' own preferences (NOTES_PREFS: how lists are sorted).
 * In Cronum Work users.prefs is one row for every module and the host, and each module's copy
 * carries all of it: imported into an account here, it wrote the other modules' keys back as the
 * copy had them, Tasks' ids among them. Now they, and the account's language and zone, stay.
 *
 *   npm test (node --test test/copy-prefs.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-copy-prefs-'));
Object.assign(process.env, { DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts, suite, get, run } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { NOTES_DATA } = await import('../server/portable.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const portability = suite.portabilityFor(NOTES_DATA, { version: '1.0.0' });
const person = (name, prefs) => {
  const user = accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.com` });
  run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify(prefs), user.id);
  return accounts.byId(user.id);
};
const prefsOf = (user) => JSON.parse(get('SELECT prefs FROM users WHERE id = ?', user.id).prefs);

test('a copy changes only Notes’ own preferences of the one row: other modules’ keys, the host’s, the language and the zone stay', async () => {
  // Ana's row, as Cronum Work keeps it: Notes' order, Tasks' default list, Projects' zoom.
  const ana = person('ana', { sort: 'title', default_list_id: 7, gantt_zoom: 'month', lang: 'es', tz: 'Europe/Madrid' });
  store.createNotebook(ana.id, { name: 'Recipes' });
  const file = path.join(DATA_DIR, 'ana.zip');
  await portability.prepareExport({ scope: 'account', userId: ana.id }).write(fs.createWriteStream(file));

  const here = { sort: 'updated', default_list_id: 42, gantt_zoom: 'week', day: { morning: { on: true } }, lang: 'it', tz: 'Europe/Rome' };
  const bea = person('bea', here);
  await portability.applyFile(file, { mode: 'account', user: bea });
  assert.deepEqual(prefsOf(bea), { ...here, sort: 'title' });
});
