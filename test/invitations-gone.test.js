/**
 * An invitation whose notebook, group or note goes (to the trash, or deleted), or that its owner
 * takes back, tells whoever was only offered it (accepted = 0) live: «your invitations changed»,
 * the notice the page reads its sidebar again on (public/js/notices.js), so the card leaves by
 * itself instead of staying there to be pressed. Coming back from the trash,
 * it shows again the same way.
 *
 *   npm test (node --test test/invitations-gone.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-invitations-gone-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { suite, accounts } = await import('../server/platform.js');
const store = await import('../server/store.js');

const person = (name) => accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.com`, emailVerified: true });
const [eva, leo, mia, ned] = ['eva', 'leo', 'mia', 'ned'].map(person);

/** The notices `fn` publishes. */
function heard(fn) {
  const published = [];
  const publish = suite.live.publish;
  suite.live.publish = (event) => {
    published.push(event);
    return publish(event);
  };
  try {
    fn();
  } finally {
    suite.live.publish = publish;
  }
  return published;
}

/** Whether `who` was told their invitations changed, alone. */
const toldInvitations = (published, who) => published.some((e) => e.data?.invitations === true
  && e.audience.length === 1 && e.audience[0] === who.id);

const pendingOf = (who) => store.pendingShares(who.id).map((i) => `${i.kind}:${i[i.kind].id}`);

test('a notebook to the trash tells whoever was only offered it, or one of its notes; back, again', () => {
  const plan = store.createNotebook(eva.id, { name: 'Plan' });
  const note = store.createNote(eva.id, { notebookId: plan.id, body: '# Budget' });
  store.shareNotebook(eva.id, plan.id, { email: 'leo@example.com', permission: 'edit' });
  store.shareNote(eva.id, note.id, { email: 'mia@example.com', permission: 'view' });
  // Ned accepted: he is told as he always was (publishNotebook), not as one only invited.
  store.shareNotebook(eva.id, plan.id, { email: 'ned@example.com', permission: 'view' });
  store.acceptShare(ned.id, plan.id);
  assert.deepEqual(pendingOf(leo), [`notebook:${plan.id}`]);
  assert.deepEqual(pendingOf(mia), [`note:${note.id}`]);

  const gone = heard(() => store.deleteNotebook(eva.id, plan.id));
  assert.ok(toldInvitations(gone, leo), 'whoever was offered the notebook');
  assert.ok(toldInvitations(gone, mia), 'whoever was offered one of its notes');
  assert.ok(!toldInvitations(gone, ned), 'not whoever accepted it: the notebook notice reaches them');
  assert.ok(gone.some((e) => e.data?.notebook_id === plan.id && e.audience.includes(ned.id)));
  // And what they are told is so: those invitations are gone.
  assert.deepEqual(pendingOf(leo), []);
  assert.deepEqual(pendingOf(mia), []);

  const back = heard(() => store.restoreNotebook(eva.id, plan.id));
  assert.ok(toldInvitations(back, leo) && toldInvitations(back, mia), 'back from the trash, their cards come back');
  assert.deepEqual(pendingOf(leo), [`notebook:${plan.id}`]);
  assert.deepEqual(pendingOf(mia), [`note:${note.id}`]);
});

test('a note to the trash tells whoever was only offered it; back, again', () => {
  const work = store.createNotebook(eva.id, { name: 'Work' });
  const note = store.createNote(eva.id, { notebookId: work.id, body: '# Minutes' });
  store.shareNote(eva.id, note.id, { email: 'leo@example.com', permission: 'edit' });
  const gone = heard(() => store.deleteNote(eva.id, note.id));
  assert.ok(toldInvitations(gone, leo));
  assert.ok(!pendingOf(leo).includes(`note:${note.id}`));
  const back = heard(() => store.restoreNote(eva.id, note.id));
  assert.ok(toldInvitations(back, leo));
  assert.ok(pendingOf(leo).includes(`note:${note.id}`));
});

test('a group deleted tells whoever was only offered it, and whoever was offered one of the notebooks it took', () => {
  const team = store.createGroup(eva.id, { name: 'Team' });
  const docs = store.createNotebook(eva.id, { name: 'Docs' });
  store.setNotebookGroup(eva.id, docs.id, team.id);
  store.shareGroup(eva.id, team.id, { email: 'mia@example.com', permission: 'view' });
  store.shareNotebook(eva.id, docs.id, { email: 'ned@example.com', permission: 'view' });
  const gone = heard(() => store.deleteGroup(eva.id, team.id));
  assert.ok(toldInvitations(gone, mia), 'the group’s');
  assert.ok(toldInvitations(gone, ned), 'its notebook’s, which went to the trash with it');
  assert.ok(!pendingOf(mia).includes(`group:${team.id}`));
  assert.ok(!pendingOf(ned).includes(`notebook:${docs.id}`));
});

test('an invitation taken back tells whoever it was offered to, whatever its kind', () => {
  const book = store.createNotebook(eva.id, { name: 'Book' });
  const note = store.createNote(eva.id, { notebookId: book.id, body: '# Chapter' });
  const club = store.createGroup(eva.id, { name: 'Club' });
  store.shareNotebook(eva.id, book.id, { email: 'leo@example.com', permission: 'view' });
  store.shareNote(eva.id, note.id, { email: 'leo@example.com', permission: 'view' });
  store.shareGroup(eva.id, club.id, { email: 'leo@example.com', permission: 'view' });
  // Offered by address, its owner takes it back by that offer, as the share dialog lists it (a negative id).
  const offerOf = (kind, id) => store.sharesFor(kind, eva.id, id).shares.find((s) => s.user.email === 'leo@example.com').user.id;
  for (const takeBack of [
    () => store.removeShare(eva.id, book.id, offerOf('notebook', book.id)),
    () => store.removeNoteShare(eva.id, note.id, offerOf('note', note.id)),
    () => store.removeGroupShare(eva.id, club.id, offerOf('group', club.id)),
  ]) assert.ok(toldInvitations(heard(takeBack), leo));
  assert.deepEqual(pendingOf(leo).filter((key) => [`notebook:${book.id}`, `note:${note.id}`, `group:${club.id}`].includes(key)), []);
});

test('answering one that is gone is a 404 no_pending_invitation, whatever its kind (the page drops its card on it)', () => {
  const old = store.createNotebook(eva.id, { name: 'Old' });
  const note = store.createNote(eva.id, { notebookId: old.id, body: '# Old note' });
  store.shareNotebook(eva.id, old.id, { email: 'mia@example.com', permission: 'view' });
  store.shareNote(eva.id, note.id, { email: 'ned@example.com', permission: 'view' });
  store.deleteNotebook(eva.id, old.id);
  const gone = (err) => err.status === 404 && err.code === 'no_pending_invitation';
  assert.throws(() => store.acceptShare(mia.id, old.id), gone);
  assert.throws(() => store.acceptNoteShare(ned.id, note.id), gone);
  const left = store.createGroup(eva.id, { name: 'Left' });
  store.shareGroup(eva.id, left.id, { email: 'leo@example.com', permission: 'view' });
  store.deleteGroup(eva.id, left.id);
  assert.throws(() => store.acceptGroupShare(leo.id, left.id), gone);
});
