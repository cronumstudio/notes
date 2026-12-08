/**
 * Whose a note and a notebook are (suite-core ownership.js), in the store and
 * in what an assistant gets (mcp-tools.js): whoever edits someone else's notebook doesn't send its
 * notes to the trash unless they wrote them, and doesn't take them out of the owner's notebooks
 * except as a copy; a note or a notebook of one's own put into something of someone else's
 * becomes theirs, and the assistant is told so. ownership-rest.test.js: the same over REST.
 *
 *   npm test (node --test test/ownership.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A database of its own, made when the server's modules are imported.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-ownership-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts, get } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { TOOLS, describeToolError } = await import('../server/mcp-tools.js');

const tool = (name) => TOOLS.find((t) => t.name === name);
const said = (result) => result.content.map((part) => part.text).join('\n');
const notYours = (owner, { copy = false } = {}) => (err) => err.status === 403 && err.code === 'not_yours'
  && err.extra.owner === owner && Boolean(err.extra.copy) === copy;

const eva = accounts.create({ username: 'eva', password: 'eva-secret-1', email: 'eva@example.com', emailVerified: true });
const leo = accounts.create({ username: 'leo', password: 'leo-secret-1', email: 'leo@example.com', emailVerified: true });
const work = store.createNotebook(eva.id, { name: 'Work' });
const archive = store.createNotebook(eva.id, { name: 'Archive' });
const mine = store.createNotebook(leo.id, { name: 'Mine' });
store.shareNotebook(eva.id, work.id, { email: 'leo@example.com', permission: 'edit' });
store.acceptShare(leo.id, work.id);
store.shareNotebook(eva.id, archive.id, { email: 'leo@example.com', permission: 'edit' });
store.acceptShare(leo.id, archive.id);

test('Whoever edits someone else’s notebook can’t send the owner’s notes to the trash, in the store and from an assistant', () => {
  const note = store.createNote(eva.id, { notebookId: work.id, body: '# Budget' });
  assert.throws(() => store.deleteNote(leo.id, note.id), notYours('eva'));
  assert.throws(() => tool('delete_note').handler(leo, { note_id: note.id }), (err) => notYours('eva')(err)
    && /ask eva to remove it or delete it/.test(describeToolError(err)));
  assert.equal(store.getNote(eva.id, note.id).deleted_at, null, 'it stays where it was');
  // The owner may, and whoever wrote it may too: theirs to take back.
  const leos = store.createNote(leo.id, { notebookId: work.id, body: '# Leo’s idea' });
  assert.match(said(tool('delete_note').handler(leo, { note_id: leos.id })), /is in the trash/);
  store.deleteNote(eva.id, note.id);
  assert.ok(store.getNote(eva.id, note.id, { deleted: null }).deleted_at);
});

test('A note moves among its owner’s notebooks by whoever edits it, but out of them only as a copy', () => {
  const note = store.createNote(eva.id, { notebookId: work.id, body: '# Plan\n\nwhat Eva wrote', tags: ['q4'] });
  store.setNoteTags(leo.id, note.id, ['to-read']);
  const moved = store.updateNote(leo.id, note.id, { notebookId: archive.id });
  assert.equal(moved.notebook_id, archive.id, 'between two of Eva’s notebooks it moves');

  assert.throws(() => store.updateNote(leo.id, note.id, { notebookId: mine.id }), notYours('eva', { copy: true }));
  const copy = store.updateNote(leo.id, note.id, { notebookId: mine.id, copy: true });
  assert.equal(copy.copied_from, note.id);
  assert.notEqual(copy.id, note.id);
  assert.equal(copy.notebook_id, mine.id);
  assert.equal(copy.body, '# Plan\n\nwhat Eva wrote');
  assert.deepEqual(copy.tags.map((t) => t.name), ['to-read'], 'with Leo’s own tags on it');
  assert.equal(copy.role, 'owner', 'the copy is Leo’s, in his notebook');
  assert.equal(get('SELECT owner_id FROM notebooks WHERE id = ?', copy.notebook_id).owner_id, leo.id);
  const original = store.getNote(eva.id, note.id);
  assert.equal(original.notebook_id, archive.id, 'the original stays where it was');
  assert.equal(original.body, '# Plan\n\nwhat Eva wrote');
});

test('…and an assistant is told so, and copies with copy: true', () => {
  const note = store.createNote(eva.id, { notebookId: work.id, body: '# Contract' });
  assert.throws(() => tool('move_note').handler(leo, { note_id: note.id, to: 'Mine' }), (err) => notYours('eva', { copy: true })(err)
    && /ask eva/.test(describeToolError(err)) && /copy: true/.test(describeToolError(err)));
  const answer = said(tool('move_note').handler(leo, { note_id: note.id, to: 'Mine', copy: true }));
  assert.match(answer, /^Copied "Contract" to Mine as #\d+ \(id \d+\); the original stays where it was\.$/);
  assert.equal(store.getNote(eva.id, note.id).notebook_id, work.id);
  // Among Eva's notebooks it moves, and nothing is said of whose it is.
  assert.doesNotMatch(said(tool('move_note').handler(leo, { note_id: note.id, to: 'Archive' })), /belongs/);
});

test('One’s own note moved into someone else’s notebook becomes theirs: the assistant asks first, then says so', () => {
  const note = store.createNote(leo.id, { notebookId: mine.id, body: '# For Eva' });
  // Without give: true nothing moves, and the assistant gets the sentence to ask with.
  assert.throws(() => tool('move_note').handler(leo, { note_id: note.id, to: 'Work' }),
    (err) => /^Nothing changed: "For Eva" would go into Work, which is eva's\. It will belong to eva\. .*give: true/.test(describeToolError(err)));
  assert.equal(store.getNote(leo.id, note.id).notebook_id, mine.id);
  assert.equal(store.getNote(leo.id, note.id).role, 'owner');
  const answer = said(tool('move_note').handler(leo, { note_id: note.id, to: 'Work', give: true }));
  assert.match(answer, /^Moved "For Eva" to Work, now #\d+\. It now belongs to eva, since it is in something of theirs\.$/);
  assert.equal(store.getNote(leo.id, note.id).role, 'edit');
  // Back to Leo's own it can't go now: it is Eva's.
  assert.throws(() => store.updateNote(leo.id, note.id, { notebookId: mine.id }), notYours('eva', { copy: true }));
  // Leo's own, between his notebooks: nothing to say.
  const other = store.createNotebook(leo.id, { name: 'Elsewhere' });
  const own = store.createNote(leo.id, { notebookId: mine.id, body: '# Mine still' });
  assert.doesNotMatch(said(tool('move_note').handler(leo, { note_id: own.id, to: 'Elsewhere' })), /belongs/);
  assert.equal(store.getNote(leo.id, own.id).notebook_id, other.id);
});

test('An assistant puts one’s own notebook into a group shared with one to edit, giving it to the group’s owner', () => {
  const team = store.createGroup(eva.id, { name: 'Team' });
  store.shareGroup(eva.id, team.id, { email: 'leo@example.com', permission: 'edit' });
  store.acceptGroupShare(leo.id, team.id);
  const ideas = store.createNotebook(leo.id, { name: 'Ideas' });
  // Asked first: without give: true nothing changes, not even its new name.
  assert.throws(() => tool('update_notebook').handler(leo, { notebook: 'Ideas', group: 'team', name: 'Ideas 2' }),
    (err) => /^Nothing changed: "Ideas" would go into the group "Team", which is eva's\. It will belong to eva\. .*give: true/.test(describeToolError(err)));
  assert.deepEqual({ ...get('SELECT owner_id, name FROM notebooks WHERE id = ?', ideas.id) }, { owner_id: leo.id, name: 'Ideas' });
  const answer = said(tool('update_notebook').handler(leo, { notebook: 'Ideas', group: 'team', give: true }));
  assert.equal(answer, 'Saved the notebook "Ideas", in the group "Team". It now belongs to eva, since it is in something of theirs.');
  const row = get('SELECT owner_id, given_by FROM notebooks WHERE id = ?', ideas.id);
  assert.deepEqual({ ...row }, { owner_id: eva.id, given_by: leo.id });
  assert.equal(get('SELECT COUNT(*) AS n FROM notes_groups WHERE user_id = ? AND name = ?', leo.id, 'Team').n, 0,
    'no group of Leo’s own was made for it');

  // A group of their own by that name comes first: then it is only placed.
  const ownTeam = store.createGroup(leo.id, { name: 'Team' });
  const sketches = store.createNotebook(leo.id, { name: 'Sketches' });
  assert.equal(said(tool('update_notebook').handler(leo, { notebook: 'Sketches', group: 'Team' })), 'Saved the notebook "Sketches", in the group "Team".');
  assert.equal(get('SELECT owner_id FROM notebooks WHERE id = ?', sketches.id).owner_id, leo.id);
  assert.equal(get('SELECT group_id FROM notes_notebook_groups WHERE user_id = ? AND notebook_id = ?', leo.id, sketches.id).group_id, ownTeam.id);

  // Shared to read only, it can't take one.
  const look = store.createGroup(eva.id, { name: 'Lookbook' });
  store.shareGroup(eva.id, look.id, { email: 'leo@example.com', permission: 'view' });
  store.acceptGroupShare(leo.id, look.id);
  assert.throws(() => tool('update_notebook').handler(leo, { notebook: 'Sketches', group: 'Lookbook' }),
    (err) => err.status === 403 && err.code === 'read_only');
  assert.equal(get('SELECT owner_id FROM notebooks WHERE id = ?', sketches.id).owner_id, leo.id);
});

test('A group shared with one takes one’s notebook only by its exact name: a close one makes a group of one’s own', () => {
  const clients = store.createGroup(eva.id, { name: 'Clientes 2026' });
  store.shareGroup(eva.id, clients.id, { email: 'leo@example.com', permission: 'edit' });
  store.acceptGroupShare(leo.id, clients.id);
  const mio = store.createNotebook(leo.id, { name: 'Mio' });
  // A group whose name only resembles another one used to give "Mio" to Eva by a near match.
  const answer = said(tool('update_notebook').handler(leo, { notebook: 'Mio', group: 'Clientes', give: true }));
  assert.match(answer, /^Saved the notebook "Mio", in the group "Clientes" \(new, the user's own; "Clientes 2026" is eva's, by its exact name\)\.$/);
  assert.equal(get('SELECT owner_id FROM notebooks WHERE id = ?', mio.id).owner_id, leo.id, 'still Leo’s');
  const own = get('SELECT id FROM notes_groups WHERE user_id = ? AND name = ?', leo.id, 'Clientes');
  assert.ok(own, 'a group of Leo’s own was made');
  assert.equal(get('SELECT group_id FROM notes_notebook_groups WHERE user_id = ? AND notebook_id = ?', leo.id, mio.id).group_id, own.id);
});
