/**
 * A notebook that passes to someone whose plan keeps less (given to their group, or theirs when
 * its owner goes) keeps its earlier versions and its trash for the days of that plan before the
 * sweep takes what the plan doesn't keep: the same as dropping from Pro, which takes nothing at
 * once (suite-core entitlements.js cutoff). It used to lose them in the next hourly sweep; now
 * there is a notice, and the deleting comes after the plan's days.
 *
 *   npm test (node --test test/given-history.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A database of its own with the hosted catalog: Free keeps 7 days of versions and 90 of trash.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-given-history-'));
Object.assign(process.env, { DATA_DIR, PLANS: 'cronum-work', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts, entitlements, get, run } = await import('../server/platform.js');
const store = await import('../server/store.js');

const DAY = 24 * 3600 * 1000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const person = (name) => accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.com`, emailVerified: true });

/** A Pro owner's notebook with a version 20 days old and a note in its trash for 100. */
function oldNotebook(owner, name) {
  const notebook = store.createNotebook(owner.id, { name });
  const kept = store.createNote(owner.id, { notebookId: notebook.id, body: `# ${name}` });
  run('INSERT INTO note_versions (note_id, version, body, edited_by, created_at) VALUES (?, 1, ?, ?, ?)', kept.id, '# Old', owner.id, ago(20));
  const binned = store.createNote(owner.id, { notebookId: notebook.id, body: '# Binned' });
  store.deleteNote(owner.id, binned.id);
  run('UPDATE notes SET deleted_at = ? WHERE id = ?', ago(100), binned.id);
  return { notebook, kept, binned };
}

const versionsOf = (noteId) => get('SELECT COUNT(*) AS n FROM note_versions WHERE note_id = ?', noteId).n;
const exists = (noteId) => Boolean(get('SELECT id FROM notes WHERE id = ?', noteId));

test('Given to a Free plan’s group, a notebook keeps its history for that plan’s days, then loses what it doesn’t keep', () => {
  const pia = person('pia');
  const fay = person('fay');
  entitlements.grant({ subjectId: pia.id, plan: 'pro' });
  const team = store.createGroup(fay.id, { name: 'Team' });
  store.shareGroup(fay.id, team.id, { email: 'pia@example.com', permission: 'edit' });
  store.acceptGroupShare(pia.id, team.id);

  const { notebook, kept, binned } = oldNotebook(pia, 'Diary');
  store.sweep();
  assert.equal(versionsOf(kept.id), 1, 'Pro keeps them');
  store.setNotebookGroup(pia.id, notebook.id, team.id);
  assert.equal(get('SELECT owner_id FROM notebooks WHERE id = ?', notebook.id).owner_id, fay.id);

  store.sweep();
  assert.equal(versionsOf(kept.id), 1, 'the version 20 days old stays: Fay has had it for less than her 7 days');
  assert.ok(exists(binned.id), 'and the note 100 days in the trash, for less than her 90');

  run('UPDATE notebooks SET owner_since = ? WHERE id = ?', ago(8), notebook.id);
  store.sweep();
  assert.equal(versionsOf(kept.id), 0, 'hers for more than 7 days: what is older than them goes');
  assert.ok(exists(binned.id), 'the trash still waits for its 90');

  run('UPDATE notebooks SET owner_since = ? WHERE id = ?', ago(91), notebook.id);
  store.sweep();
  assert.ok(!exists(binned.id), 'and after them it goes too');
  assert.ok(exists(kept.id));
});

test('A notebook passed on when its owner erases their data waits the same for its heir’s plan', () => {
  const ugo = person('ugo');
  const val = person('val');
  entitlements.grant({ subjectId: ugo.id, plan: 'pro' });
  const { notebook, kept, binned } = oldNotebook(ugo, 'Recipes');
  store.shareNotebook(ugo.id, notebook.id, { email: 'val@example.com', permission: 'edit' });
  store.acceptShare(val.id, notebook.id);

  store.handOverSharedNotebooks(ugo.id);
  assert.equal(get('SELECT owner_id FROM notebooks WHERE id = ?', notebook.id).owner_id, val.id);
  store.sweep();
  assert.equal(versionsOf(kept.id), 1);
  assert.ok(exists(binned.id));
});
