/**
 * The person's tags, as the sidebar and the tag picker list them (GET /api/tags, store.js
 * listTags): those some note they see, out of the trash, carries. A tag written by mistake and
 * taken off goes; one whose notes went to the trash comes back with them.
 *
 *   npm test (node --test test/tags.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A database of its own, made when the server's modules are imported.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-tags-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { TOOLS } = await import('../server/mcp-tools.js');

const tool = (name) => TOOLS.find((t) => t.name === name);
const eva = accounts.create({ username: 'eva', password: 'eva-secret-1', email: 'eva@example.com', emailVerified: true });
const leo = accounts.create({ username: 'leo', password: 'leo-secret-1', email: 'leo@example.com', emailVerified: true });
/** The person's tags as the sidebar shows them: name and how many notes. */
const listed = (userId) => store.listTags(userId).map((tag) => `${tag.name}:${tag.count}`);

test('A tag written by mistake and taken off leaves the list; written again, it is the same tag', () => {
  const note = store.createNote(eva.id, { body: '# Call the client', tags: ['clinet'] });
  const typo = store.listTags(eva.id).find((tag) => tag.name === 'clinet');
  assert.deepEqual(listed(eva.id), ['clinet:1']);
  store.setNoteTags(eva.id, note.id, ['client']);
  assert.deepEqual(listed(eva.id), ['client:1'], 'no #clinet in the sidebar nor in the picker');
  store.setNoteTags(eva.id, note.id, ['client', 'clinet']);
  assert.equal(store.listTags(eva.id).find((tag) => tag.name === 'clinet')?.id, typo.id, 'its row stayed: #/tag/<id> still opens it');
  store.setNoteTags(eva.id, note.id, []);
  assert.deepEqual(listed(eva.id), []);
});

test('A note in the trash takes its tags out of the list while it is there, and brings them back when restored', () => {
  const trip = store.createNote(eva.id, { body: '# Flights', tags: ['trip'] });
  const kept = store.createNote(eva.id, { body: '# Hotel', tags: ['trip', 'hotel'] });
  store.deleteNote(eva.id, kept.id);
  assert.deepEqual(listed(eva.id), ['trip:1'], 'the one in the trash counts for nothing');
  store.deleteNote(eva.id, trip.id);
  assert.deepEqual(listed(eva.id), []);
  store.restoreNote(eva.id, kept.id);
  assert.deepEqual(listed(eva.id), ['hotel:1', 'trip:1']);
  store.restoreNote(eva.id, trip.id);
  assert.deepEqual(listed(eva.id), ['hotel:1', 'trip:2']);
  for (const note of [trip, kept]) store.setNoteTags(eva.id, note.id, []);
});

test('…a notebook in the trash, the tags of its notes the same; and deleted for good, the tag is gone', () => {
  const receipts = store.createNotebook(eva.id, { name: 'Receipts' });
  store.createNote(eva.id, { notebookId: receipts.id, body: '# Taxi', tags: ['expenses'] });
  store.deleteNotebook(eva.id, receipts.id);
  assert.deepEqual(listed(eva.id), []);
  store.restoreNotebook(eva.id, receipts.id);
  assert.deepEqual(listed(eva.id), ['expenses:1']);
  store.deleteNotebook(eva.id, receipts.id);
  store.emptyTrash(eva.id);
  assert.deepEqual(listed(eva.id), []);
});

test('Tags are each person’s: someone else’s on a shared note aren’t in one’s list', () => {
  const work = store.createNotebook(eva.id, { name: 'Work' });
  store.shareNotebook(eva.id, work.id, { email: 'leo@example.com', permission: 'edit' });
  store.acceptShare(leo.id, work.id);
  const note = store.createNote(eva.id, { notebookId: work.id, body: '# Budget', tags: ['money'] });
  store.setNoteTags(leo.id, note.id, ['mine']);
  assert.deepEqual(listed(eva.id), ['money:1']);
  assert.deepEqual(listed(leo.id), ['mine:1']);
});

test('The assistant taking a tag off the last note that had it takes it out of the list too', () => {
  const note = store.createNote(eva.id, { body: '# Ideas', tags: ['someday'] });
  assert.ok(listed(eva.id).includes('someday:1'));
  const answer = tool('tag_note').handler(eva, { note_id: note.id, tags: ['#someday'], mode: 'remove' });
  assert.match(answer.content[0].text, /has no tags now/);
  assert.ok(!store.listTags(eva.id).some((tag) => tag.name === 'someday'));
});
