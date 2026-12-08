/**
 * An owner's account that goes tells whoever was only invited to something of theirs (accepted = 0)
 * live —a notebook, a note in one of their notebooks, a group—: «your invitations changed», to each
 * alone, so the card leaves without a reload (as Projects, 0.125.0). Told once the hand-over is
 * done, inside the removal: their tabs ask after the rows are gone.
 *
 *   npm test (node --test test/owner-gone-invitations.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-owner-gone-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { suite, accounts, get } = await import('../server/platform.js');
const store = await import('../server/store.js');
await import('../server/module.js');

let counter = 0;
const person = (name) => {
  counter += 1;
  return accounts.create({ username: `${name}${counter}`, password: `${name}-secret-1`, email: `${name}${counter}@example.com`, displayName: name, emailVerified: true });
};

/** The notices `fn` publishes, each with the owner of `notebookId` when it went. */
function heard(fn, notebookId) {
  const published = [];
  const publish = suite.live.publish;
  suite.live.publish = (event) => {
    published.push({ ...event, owner: get('SELECT owner_id FROM notebooks WHERE id = ?', notebookId)?.owner_id });
    return publish(event);
  };
  try {
    fn();
  } finally {
    suite.live.publish = publish;
  }
  return published;
}

const toldInvitations = (published, who) => published.filter((e) => e.data?.invitations === true
  && e.audience.length === 1 && e.audience[0] === who.id);
const pendingOf = (who) => store.pendingShares(who.id).map((i) => `${i.kind}:${i[i.kind].id}`);

test('the owner goes: whoever was only invited to a notebook, a note or a group hears it, once, after the hand-over', () => {
  const ana = person('ana');
  const [book, note, group, heir, other] = ['book', 'note', 'group', 'heir', 'other'].map(person);
  const alone = store.createNotebook(ana.id, { name: 'Only offered' });
  const team = store.createNotebook(ana.id, { name: 'Team' });
  const page = store.createNote(ana.id, { notebookId: alone.id, body: '# Page' });
  const club = store.createGroup(ana.id, { name: 'Club' });
  store.shareNotebook(ana.id, alone.id, { email: book.email, permission: 'view' });
  store.shareNotebook(ana.id, team.id, { email: book.email, permission: 'view' });
  store.shareNotebook(ana.id, team.id, { email: heir.email, permission: 'edit' });
  store.acceptShare(heir.id, team.id);
  store.shareNote(ana.id, page.id, { email: note.email, permission: 'edit' });
  store.shareGroup(ana.id, club.id, { email: group.email, permission: 'view' });
  const theirs = store.createNotebook(other.id, { name: 'Someone else’s' });
  store.shareNotebook(other.id, theirs.id, { email: book.email, permission: 'view' });
  assert.deepEqual(pendingOf(note), [`note:${page.id}`]);
  assert.deepEqual(pendingOf(group), [`group:${club.id}`]);

  const published = heard(() => accounts.remove(ana.id), team.id);
  for (const who of [book, note, group]) {
    const told = toldInvitations(published, who);
    assert.equal(told.length, 1, `${who.display_name}: once`);
    assert.equal(told[0].owner, heir.id, 'after the hand-over');
  }
  assert.equal(toldInvitations(published, heir).length, 0, 'not the heir, who had accepted: the notebook is theirs now');
  assert.equal(toldInvitations(published, other).length, 0);

  // What went with Ana is gone from their invitations; what passed to the heir still waits, under them.
  assert.deepEqual(pendingOf(note), []);
  assert.deepEqual(pendingOf(group), []);
  assert.deepEqual(pendingOf(book).sort(), [`notebook:${team.id}`, `notebook:${theirs.id}`].sort());
});

test('an owner with no invitation waiting tells nobody of their invitations', () => {
  const fay = person('fay');
  const gus = person('gus');
  const book = store.createNotebook(fay.id, { name: 'Shared' });
  store.shareNotebook(fay.id, book.id, { email: gus.email, permission: 'edit' });
  store.acceptShare(gus.id, book.id);
  const published = heard(() => accounts.remove(fay.id), book.id);
  assert.equal(published.filter((e) => e.data?.invitations === true).length, 0);
});
