/**
 * Notes' server: a copy that takes its files, a copy of one's data added back, the shared mark of
 * offers to addresses without an account, the trash of a note shared on its own, what search reads
 * in what is typed, tags refused before the note is made, the public page of an account switched
 * off and the name it shows, and a template's date under its title. In process, against a fresh
 * database.
 *
 *   npm test (node --test test/audit-server.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-audit-server-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts, suite, get, all, run, entitlements } = await import('../server/platform.js');
const store = await import('../server/store.js');
const files = await import('../server/files.js');
const pub = await import('../server/public-page.js');
const { NOTES_DATA } = await import('../server/portable.js');
const { titledTemplate, longDate } = await import('../server/templates.js');
await import('../server/module.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const upload = (userId, noteId, name) => files.saveFile(Readable.from([PNG]), { userId, noteId, name });

let counter = 0;
const person = (name, { displayName = name } = {}) => {
  counter += 1;
  return accounts.create({ username: `${name}${counter}`, password: `${name}-secret-1`, email: `${name}${counter}@example.com`, ...(displayName ? { displayName } : {}), emailVerified: true });
};
const status = (fn) => {
  try {
    fn();
    return 200;
  } catch (err) {
    return err.status ?? err;
  }
};
const codeOf = (fn) => {
  try {
    fn();
    return null;
  } catch (err) {
    return err.code ?? String(err);
  }
};

/** A notebook of `owner`'s that `editor` edits. */
function sharedNotebook(owner, editor, name) {
  const notebook = store.createNotebook(owner.id, { name });
  store.shareNotebook(owner.id, notebook.id, { email: editor.email, permission: 'edit' });
  store.acceptShare(editor.id, notebook.id);
  return notebook;
}

async function withCap(max, work) {
  const original = entitlements.limit;
  entitlements.limit = (user, feature) => (feature === 'files.per_note' ? max : original.call(entitlements, user, feature));
  try { return await work(); } finally { entitlements.limit = original; }
}

/* ----------------- a copy takes the files its text shows ----------------- */

test('a copy takes the files its text shows, as files of its own, and keeps them when the original’s go', async () => {
  const ana = person('ana');
  const bea = person('bea');
  const plans = sharedNotebook(ana, bea, 'Plans');
  const mine = store.createNotebook(bea.id, { name: 'Mine' });
  const note = store.createNote(ana.id, { notebookId: plans.id, body: '# Trip' });
  const photo = await upload(ana.id, note.id, 'photo.png');
  const map = await upload(ana.id, note.id, 'map.png');
  const unseen = await upload(ana.id, note.id, 'unseen.png');
  const body = `# Trip\n\n![photo](api/note-files/${photo.id})\n\n[map](api/note-files/${map.id})\n\nnot one: x/api/note-files/${unseen.id}`;
  store.updateNote(ana.id, note.id, { body });

  const copy = store.updateNote(bea.id, note.id, { notebookId: mine.id, copy: true });
  assert.equal(copy.copied_from, note.id);
  const own = all('SELECT * FROM note_files WHERE note_id = ? ORDER BY id', copy.id);
  assert.deepEqual(own.map((f) => f.name), ['photo.png', 'map.png'], 'those its text shows, not the one it doesn’t');
  assert.ok(own.every((f) => f.user_id === bea.id && f.id > unseen.id), 'new rows, sent by whoever copied');
  assert.ok(own.every((f) => f.path.startsWith(`${bea.id}/`) && fs.existsSync(suite.uploads.resolve(f.path))), 'on the disk, in her folder');
  assert.equal(store.getNote(bea.id, copy.id).body,
    `# Trip\n\n![photo](api/note-files/${own[0].id})\n\n[map](api/note-files/${own[1].id})\n\nnot one: x/api/note-files/${unseen.id}`);

  // The original's going, or Ana taking the notebook back, leaves the copy whole.
  files.deleteFile(ana.id, photo.id);
  store.removeShare(ana.id, plans.id, bea.id);
  assert.equal(files.fileAccess(bea.id, own[0].id).file.id, own[0].id);
  assert.ok(fs.existsSync(suite.uploads.resolve(own[0].path)));
  assert.equal(files.filesOf(bea.id, copy.id).length, 2);
});

test('without room for its files where it goes, 409 copy_no_room and no copy at all', async () => {
  const ana = person('ana');
  const bea = person('bea');
  const plans = sharedNotebook(ana, bea, 'Plans');
  const mine = store.createNotebook(bea.id, { name: 'Mine' });
  const note = store.createNote(ana.id, { notebookId: plans.id, body: '# Two' });
  const one = await upload(ana.id, note.id, 'one.png');
  const two = await upload(ana.id, note.id, 'two.png');
  store.updateNote(ana.id, note.id, { body: `# Two\n\n![a](api/note-files/${one.id}) ![b](api/note-files/${two.id})` });
  const before = get('SELECT COUNT(*) AS n FROM notes').n;
  await withCap(1, () => {
    assert.equal(codeOf(() => store.updateNote(bea.id, note.id, { notebookId: mine.id, copy: true })), 'copy_no_room');
  });
  assert.equal(get('SELECT COUNT(*) AS n FROM notes').n, before, 'nothing made');
  // A note without files copies as it always did.
  const plain = store.createNote(ana.id, { notebookId: plans.id, body: '# Plain' });
  await withCap(1, () => {
    assert.equal(store.updateNote(bea.id, plain.id, { notebookId: mine.id, copy: true }).copied_from, plain.id);
  });
});

/* ------------------ one’s own copy added back comes in ------------------- */

test('one’s own copy added back comes in, though a note was made in a browser, and its Inbox joins the one here', async () => {
  const ana = person('ana');
  const inbox = store.inboxOf(ana.id);
  const fromBrowser = store.createNote(ana.id, { body: '# From the browser', clientRef: 'tmp-abc-1' });
  store.createNote(ana.id, { body: '# From the assistant' });
  const portability = suite.portabilityFor(NOTES_DATA, { version: '1.0.0' });
  const file = path.join(DATA_DIR, `copy-${ana.id}.zip`);
  await portability.prepareExport({ scope: 'account', userId: ana.id }).write(fs.createWriteStream(file));

  await portability.applyFile(file, { mode: 'account', user: ana });

  const inboxes = all('SELECT id FROM notebooks WHERE owner_id = ? AND is_inbox = 1', ana.id);
  assert.deepEqual(inboxes.map((nb) => nb.id), [inbox.id], 'one Inbox, the one she had');
  const notes = all('SELECT title, number, client_ref FROM notes WHERE notebook_id = ? ORDER BY number', inbox.id);
  assert.deepEqual(notes.map((n) => n.title), ['From the browser', 'From the assistant', 'From the browser', 'From the assistant']);
  assert.deepEqual(notes.map((n) => n.number), [1, 2, 3, 4]);
  assert.equal(notes.filter((n) => n.client_ref).length, 1, 'the reference stays the browser’s note’s only');
  assert.equal(get('SELECT client_ref FROM notes WHERE id = ?', fromBrowser.id).client_ref, 'tmp-abc-1');
});

/* ----------- offered to an address with an account or without ------------ */

test('offered to an address with an account or without, a notebook, a group and a note look the same', () => {
  const ana = person('ana');
  const bea = person('bea');
  const shared = (kind, email) => {
    if (kind === 'notebook') {
      const notebook = store.createNotebook(ana.id, { name: `To ${email}` });
      store.shareNotebook(ana.id, notebook.id, { email, permission: 'view' });
      return store.listNotebooks(ana.id).find((nb) => nb.id === notebook.id).shared;
    }
    if (kind === 'group') {
      const group = store.createGroup(ana.id, { name: `To ${email}` });
      const inGroup = store.createNotebook(ana.id, { name: `In ${email}`, group_id: group.id });
      store.shareGroup(ana.id, group.id, { email, permission: 'view' });
      return [store.listGroups(ana.id).find((g) => g.id === group.id).shared, store.listNotebooks(ana.id).find((nb) => nb.id === inGroup.id).shared];
    }
    const notebook = store.createNotebook(ana.id, { name: `Note to ${email}` });
    const note = store.createNote(ana.id, { notebookId: notebook.id, body: '# Shared' });
    store.shareNote(ana.id, note.id, { email, permission: 'view' });
    return [store.listNotes(ana.id, { notebookId: notebook.id })[0].shared, store.listNotebooks(ana.id).find((nb) => nb.id === notebook.id).notes_shared];
  };
  for (const kind of ['notebook', 'group', 'note']) {
    const withAccount = shared(kind, bea.email);
    const without = shared(kind, `nobody${counter}-${kind}@example.com`);
    assert.deepEqual(without, withAccount, kind);
    assert.ok([withAccount].flat().every(Boolean), `${kind}: shared`);
  }
});

/* ----------------------- a note shared on its own ------------------------ */

test('a note shared on its own, sent to the trash by its owner, is gone for whoever had it: not read, not restored', () => {
  const ana = person('ana');
  const carl = person('carl');
  const editor = person('eli');
  const book = sharedNotebook(ana, editor, 'Private');
  const note = store.createNote(ana.id, { notebookId: book.id, body: '# Only for Carl' });
  store.shareNote(ana.id, note.id, { email: carl.email, permission: 'edit' });
  store.acceptNoteShare(carl.id, note.id);
  assert.equal(store.getNote(carl.id, note.id).id, note.id);

  store.deleteNote(ana.id, note.id);
  assert.equal(status(() => store.getNote(carl.id, note.id, { deleted: null })), 404);
  assert.equal(status(() => store.restoreNote(carl.id, note.id)), 404);
  assert.equal(status(() => store.listVersions(carl.id, note.id)), 404);
  assert.ok(!store.listNotes(carl.id, { trash: true }).some((n) => n.id === note.id), 'not in his trash');
  // Whoever reaches its notebook still has it there, and its owner brings it back: then Carl has it again.
  assert.ok(store.listNotes(editor.id, { trash: true }).some((n) => n.id === note.id));
  store.restoreNote(ana.id, note.id);
  assert.equal(store.getNote(carl.id, note.id).id, note.id);
});

/* ------------------ signs separate the parts of a word ------------------- */

test('signs separate the parts of a word, kept together; a control character is a space, never a server’s error', () => {
  assert.deepEqual(store.parseQuery('10:30').words, ['10 30']);
  assert.deepEqual(store.parseQuery('"a(b) c"').words, ['a b', 'c']);
  assert.deepEqual(store.parseQuery('año:2025 tag:x').words, ['año 2025']);
  assert.deepEqual(store.parseQuery('x\u0000y').words, ['x', 'y']);
  const ana = person('ana');
  const note = store.createNote(ana.id, { body: '# Call at 10:30 with the team' });
  store.createNote(ana.id, { body: '# 10 people, 30 chairs' });
  assert.deepEqual(store.searchNotes(ana.id, '10:30').map((n) => n.id), [note.id], 'the parts one after the other');
  assert.deepEqual(store.searchNotes(ana.id, '"10:30"').map((n) => n.id), [note.id]);
  assert.deepEqual(store.searchNotes(ana.id, '\u0000'), []);
  assert.deepEqual(store.searchNotes(ana.id, 'te\u0000am').map((n) => n.id), []);
});

/* ---------- tags a note can’t have refuse it before it is made ----------- */

test('tags a note can’t have refuse it before it is made', () => {
  const ana = person('ana');
  const before = get('SELECT COUNT(*) AS n FROM notes').n;
  const many = Array.from({ length: store.TAGS_PER_NOTE + 1 }, (_, i) => `t${i}`);
  assert.equal(codeOf(() => store.createNote(ana.id, { body: '# Too many', tags: many })), 'too_many_tags');
  assert.equal(codeOf(() => store.createNote(ana.id, { body: '# Too long', tags: ['x'.repeat(store.TAG_MAX + 1)] })), 'field_too_long');
  assert.equal(get('SELECT COUNT(*) AS n FROM notes').n, before, 'no note left behind');
  assert.deepEqual(store.createNote(ana.id, { body: '# Fine', tags: ['a', 'A', 'b'] }).tags.map((t) => t.name), ['a', 'b']);
});

/* ------------------------------- All notes ------------------------------- */

test('All notes, a tag and the trash list what the person reaches, as before', () => {
  const ana = person('ana');
  const bea = person('bea');
  const theirs = sharedNotebook(bea, ana, 'Bea’s');
  const own = store.createNote(ana.id, { body: '# Mine' });
  const inShared = store.createNote(bea.id, { notebookId: theirs.id, body: '# Bea’s' });
  const alone = store.createNote(bea.id, { body: '# For Ana alone' });
  store.shareNote(bea.id, alone.id, { email: ana.email, permission: 'view' });
  store.acceptNoteShare(ana.id, alone.id);
  store.createNote(person('zoe').id, { body: '# Nobody’s business' });
  assert.deepEqual(store.listNotes(ana.id).map((n) => n.id).sort((a, b) => a - b), [own.id, inShared.id]);
  for (const id of [own.id, inShared.id, alone.id]) store.setNoteTags(ana.id, id, ['mine']);
  const tag = store.listTags(ana.id).find((t) => t.name === 'mine');
  assert.deepEqual(store.listNotes(ana.id, { tagId: tag.id }).map((n) => n.id).sort((a, b) => a - b), [own.id, inShared.id, alone.id]);
  store.deleteNote(ana.id, own.id);
  assert.deepEqual(store.listNotes(ana.id, { trash: true }).map((n) => n.id), [own.id]);
});

/* ------- the public page of an account switched off shows nothing -------- */

test('the public page of an account switched off shows nothing, and comes back with it', () => {
  const ana = person('ana');
  const note = store.createNote(ana.id, { body: '# Public' });
  const token = new URL(pub.openPublic(ana.id, note.id).url).searchParams.get('p');
  assert.equal(pub.publicView(token).note.owner, 'ana');
  run('UPDATE users SET disabled_at = ? WHERE id = ?', new Date().toISOString(), ana.id);
  assert.equal(codeOf(() => pub.publicView(token)), 'public_not_found');
  run('UPDATE users SET disabled_at = NULL WHERE id = ?', ana.id);
  assert.equal(pub.publicView(token).note.title, 'Public');
});

test('without a name of their own, the page names nobody: never the username, the start of the email', () => {
  // Made without a name, an account's is its username (accounts.js); signed in with WorkOS without
  // one, the start of its email (workos-accounts.js).
  const ana = person('ana', { displayName: null });
  assert.equal(get('SELECT display_name, username FROM users WHERE id = ?', ana.id).display_name, ana.username);
  const note = store.createNote(ana.id, { body: '# Public' });
  const token = new URL(pub.openPublic(ana.id, note.id).url).searchParams.get('p');
  assert.equal(pub.publicView(token).note.owner, null);
  run("UPDATE users SET display_name = ?, email = 'Ana.Perez@example.com' WHERE id = ?", 'Ana.Perez', ana.id);
  assert.equal(pub.publicView(token).note.owner, null);
  run("UPDATE users SET display_name = '  ' WHERE id = ?", ana.id);
  assert.equal(pub.publicView(token).note.owner, null);
  run("UPDATE users SET display_name = 'Ana' WHERE id = ?", ana.id);
  assert.equal(pub.publicView(token).note.owner, 'Ana', 'a name of their own shows');
});

/* ------------------- accepting into a group -------------------- */

test('accepting into a group that isn’t one’s own is refused before the offer is taken up', () => {
  const ana = person('ana');
  const bea = person('bea');
  const notebook = store.createNotebook(ana.id, { name: 'Offered' });
  store.shareNotebook(ana.id, notebook.id, { email: bea.email, permission: 'view' });
  const hers = store.createGroup(ana.id, { name: 'Ana’s' });
  assert.equal(status(() => store.sharing.accept('notebook', bea.id, notebook.id, { group_id: 999999 })), 404);
  assert.equal(status(() => store.sharing.accept('notebook', bea.id, notebook.id, { group_id: hers.id })), 404);
  assert.equal(get('SELECT accepted FROM notebook_shares WHERE notebook_id = ? AND user_id = ?', notebook.id, bea.id).accepted, 0, 'still waiting');
  const own = store.createGroup(bea.id, { name: 'Bea’s' });
  assert.equal(store.sharing.accept('notebook', bea.id, notebook.id, { group_id: own.id }).group_id, own.id);
});

/* ----------------- a template’s date under its title ----------------- */

test('a title over a first line that carried the date puts the date under it', () => {
  const day = '2026-11-13';
  const date = longDate(day, 'en');
  const minutes = '# Meeting — {date}\n\n**Attendees:**\n\n## Agenda';
  assert.equal(titledTemplate(minutes, day, 'en', 'Week 43'), `# Week 43\n\n${date}\n\n**Attendees:**\n\n## Agenda`);
  assert.equal(titledTemplate(minutes, day, 'en'), `# Meeting — ${date}\n\n**Attendees:**\n\n## Agenda`, 'without a title, as it was');
  assert.equal(titledTemplate('# {date}\nToday', day, 'en', 'Friday'), `# Friday\n\n${date}\n\nToday`, 'a line right below gets its blank line');
  assert.equal(titledTemplate('# Brief\n\n- Start: {date}', day, 'en', 'Launch'), `# Launch\n\n- Start: ${date}`, 'a date further down stays where it is');
  assert.equal(titledTemplate(minutes, day, 'en', `Review ${date}`), `# Review ${date}\n\n**Attendees:**\n\n## Agenda`, 'a title with the date already');
});
