/**
 * Notes' data rules (inheritance, copies, sharing), in the store, the copies and what an assistant gets:
 *
 *   · a version counts from when it was kept, not from its text's date;
 *   · a copy brought back without "Replace" merges its tags into those of the same name;
 *   · someone's own copy brings no offers by email; the whole install's keeps them;
 *   · offers by email outlive a hand-over and their maker's account, masked to the heir;
 *   · picked by id or typed by address, told apart: neither says whose an address is;
 *   · whoever has a note on its own, to edit or to read, takes a copy of it;
 *   · the trash says who sent a note there;
 *   · deleting a notebook tells each person once, with what was deleted;
 *   · a note with files moves into someone else's notebook only if their plan takes them;
 *   · a conflict on a long note doesn't hand the assistant a cut text to merge;
 *   · the heir is an account in use before a disabled one;
 *   · notes_notebook_groups has its index by notebook;
 *   · Notes sends push (modules.push).
 *
 *   npm test (node --test test/data-audit.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A database of its own with the hosted catalog: Free keeps 7 days of versions and 50 MB of files.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-data-audit-'));
Object.assign(process.env, { DATA_DIR, PLANS: 'cronum-work', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts, suite, get, all, run } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { NOTES_DATA } = await import('../server/portable.js');
const { TOOLS, describeToolError } = await import('../server/mcp-tools.js');
const { ownership } = await import('../server/ownership.js');
const { HttpError } = await import('../server/suite/http.js');
const product = (await import('../server/suite.config.js')).default;
await import('../server/module.js');

const portability = suite.portabilityFor(NOTES_DATA, { version: '1.0.0' });
const DAY = 24 * 3600 * 1000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
let counter = 0;
const person = (name) => {
  counter += 1;
  const user = accounts.create({ username: `${name}${counter}`, password: `${name}-secret-1`, email: `${name}${counter}@example.com` });
  run('UPDATE users SET display_name = ?, email_verified_at = ? WHERE id = ?', name[0].toUpperCase() + name.slice(1), ago(1), user.id);
  return accounts.byId(user.id);
};
const tool = (name) => TOOLS.find((t) => t.name === name);
const said = (result) => result.content.map((part) => part.text).join('\n');
const offers = (where, ...params) => all(`SELECT * FROM notes_address_offers WHERE ${where} ORDER BY id`, ...params);

async function copyOf(scope, userId = null) {
  counter += 1;
  const file = path.join(DATA_DIR, `copy-${scope}-${counter}.zip`);
  const job = portability.prepareExport(scope === 'account' ? { scope, userId } : { scope });
  await job.write(fs.createWriteStream(file));
  return file;
}

test('a note untouched for a month and rewritten today keeps its old text for the plan’s 7 days, then it goes', () => {
  const ana = person('ana');
  const book = store.createNotebook(ana.id, { name: 'Diary' });
  const note = store.createNote(ana.id, { notebookId: book.id, body: '# Old text' });
  const month = ago(30);
  run('UPDATE notes SET updated_at = ?, created_at = ? WHERE id = ?', month, month, note.id);
  store.updateNote(ana.id, note.id, { body: '# New text' });
  const [kept] = all('SELECT * FROM note_versions WHERE note_id = ?', note.id);
  assert.equal(kept.body, '# Old text');
  assert.equal(kept.created_at, month, 'History still dates it as its text');
  assert.ok(Date.now() - Date.parse(kept.kept_at) < 60_000, 'kept now');
  assert.equal(store.listVersions(ana.id, note.id)[0].created_at, kept.created_at);

  assert.equal(store.sweep().versions, 0);
  assert.equal(all('SELECT id FROM note_versions WHERE note_id = ?', note.id).length, 1, 'the sweep leaves it: kept today');
  run('UPDATE note_versions SET kept_at = ? WHERE id = ?', ago(8), kept.id);
  store.sweep();
  assert.equal(all('SELECT id FROM note_versions WHERE note_id = ?', note.id).length, 0, 'kept 8 days ago, on Free it goes');
  // A version from before kept_at counts from its text's date, as it did.
  run('INSERT INTO note_versions (note_id, version, body, created_at) VALUES (?, 1, ?, ?)', note.id, '# Older', ago(9));
  store.sweep();
  assert.equal(all('SELECT id FROM note_versions WHERE note_id = ?', note.id).length, 0);
});

test('a copy brought back without «Replace» merges its tags by name, into one’s own account and into another with a tag of that name', async () => {
  const ana = person('ana');
  const book = store.createNotebook(ana.id, { name: 'Work' });
  const note = store.createNote(ana.id, { notebookId: book.id, body: '# Plan', tags: ['Work', 'q4'], clientRef: 'tab-1:1' });
  const copy = await copyOf('account', ana.id);
  const tagsOf = (userId) => all('SELECT t.name, COUNT(nt.note_id) AS notes FROM tags t LEFT JOIN note_tags nt ON nt.tag_id = t.id WHERE t.user_id = ? GROUP BY t.id ORDER BY t.name COLLATE NOCASE', userId)
    .map((t) => `${t.name}:${t.notes}`);

  await portability.applyFile(copy, { mode: 'account', user: ana });
  assert.deepEqual(tagsOf(ana.id), ['q4:2', 'Work:2'], 'one tag of each name, on the note and on the one the copy brought');
  assert.equal(all('SELECT id FROM notes WHERE title = ? AND notebook_id IN (SELECT id FROM notebooks WHERE owner_id = ?)', 'Plan', ana.id).length, 2);
  assert.ok(!all("SELECT id FROM tags WHERE name LIKE '%merge:%'").length, 'nothing of the merge is left behind');

  const ben = person('ben');
  const his = store.createNote(ben.id, { body: '# Mine', tags: ['work'] });
  await portability.applyFile(copy, { mode: 'account', user: ben });
  assert.deepEqual(tagsOf(ben.id), ['q4:1', 'work:2'], 'his «work» is the copy’s «Work»: tags are one per name, any case');
  assert.deepEqual(store.getNote(ben.id, his.id).tags.map((t) => t.name), ['work']);
  assert.equal(store.getNote(ana.id, note.id).tags.length, 2, 'Ana’s note is as it was');
});

test('someone’s own copy brings no offers by email; the whole install’s copy keeps them', async () => {
  const cris = person('cris');
  const book = store.createNotebook(cris.id, { name: 'Shared' });
  store.shareNotebook(cris.id, book.id, { email: 'stranger@example.com', permission: 'view' });
  assert.equal(offers('notebook_id = ?', book.id).length, 1);
  const own = await copyOf('account', cris.id);
  const dani = person('dani');
  await portability.applyFile(own, { mode: 'account', user: dani });
  const brought = get("SELECT id FROM notebooks WHERE owner_id = ? AND name = 'Shared'", dani.id);
  assert.ok(brought, 'the notebook came');
  assert.equal(offers('notebook_id = ?', brought.id).length, 0, 'its offer by email did not');

  const whole = await copyOf('install');
  const before = offers("email = 'stranger@example.com'").length;
  await portability.applyFile(whole, { mode: 'install' });
  const after = offers("email = 'stranger@example.com'");
  assert.equal(after.length, before + 1, 'the install’s copy brings it back, for the notebook it brought');
  assert.equal(after.at(-1).owner_id, cris.id, 'whose it is: the owner of the notebook');
  assert.equal(after.at(-1).invited_by, cris.id, 'and who typed it');
});

test('an offer by email outlives the hand-over and its maker’s account; the heir sees its address masked, and it can still be taken up', () => {
  const eva = person('eva');
  const leo = person('leo');
  const book = store.createNotebook(eva.id, { name: 'Trip' });
  const note = store.createNote(eva.id, { notebookId: book.id, body: '# Day one' });
  store.shareNotebook(eva.id, book.id, { email: leo.email, permission: 'edit' });
  store.acceptShare(leo.id, book.id);
  store.shareNotebook(eva.id, book.id, { email: 'maria@example.org', permission: 'view' });
  store.shareNote(eva.id, note.id, { email: 'pablo@example.org', permission: 'edit' });
  const shownTo = (userId) => store.listShares(userId, book.id).shares.map((s) => s.user.name);
  assert.ok(shownTo(eva.id).includes('maria@example.org'), 'whole to whoever typed it');

  accounts.remove(eva.id);
  assert.equal(get('SELECT owner_id FROM notebooks WHERE id = ?', book.id).owner_id, leo.id, 'Leo inherits Trip');
  const [offer] = offers('notebook_id = ?', book.id);
  assert.equal(offer.owner_id, leo.id, 'the offer is Leo’s now');
  assert.equal(offer.invited_by, null, 'who typed it went with her account');
  assert.equal(offers('note_id = ?', note.id)[0].owner_id, leo.id, 'its note’s offer too');
  assert.deepEqual(shownTo(leo.id), ['m•••@example.org'], 'to Leo, masked');
  const listed = said(tool('share_notebook').handler(leo, { notebook: 'Trip' }));
  assert.match(listed, /m•••@example\.org/);
  assert.doesNotMatch(listed, /maria/);
  assert.equal(store.sharingOverview(leo.id).mine.find((t) => t.kind === 'notebook' && t.id === book.id).people[0].user.name, 'm•••@example.org');

  // Whoever signs up with that address still finds the invitation, and takes it up.
  const maria = accounts.create({ username: 'maria', password: 'maria-secret-1', email: 'maria@example.org' });
  run('UPDATE users SET email_verified_at = ? WHERE id = ?', ago(0), maria.id);
  assert.ok(store.pendingShares(maria.id).some((p) => p.kind === 'notebook' && p.notebook.id === book.id));
  store.acceptShare(maria.id, book.id);
  assert.equal(offers('notebook_id = ?', book.id).length, 0, 'taken up, it waits no more');

  // Erasing one's data (the account stays): the heir sees it masked, its maker still whole.
  const ivo = person('ivo');
  const una = person('una');
  const plans = store.createNotebook(ivo.id, { name: 'Plans' });
  store.shareNotebook(ivo.id, plans.id, { email: una.email });
  store.acceptShare(una.id, plans.id);
  store.shareNotebook(ivo.id, plans.id, { email: 'zoe@example.org' });
  portability.erase(accounts.byId(ivo.id));
  assert.equal(get('SELECT owner_id FROM notebooks WHERE id = ?', plans.id).owner_id, una.id);
  assert.deepEqual(offers('notebook_id = ?', plans.id).map((o) => [o.owner_id, o.invited_by]), [[una.id, ivo.id]]);
  assert.deepEqual(store.listShares(una.id, plans.id).shares.filter((s) => !s.accepted).map((s) => s.user.name), ['z•••@example.org']);
});

test('picking someone and typing an address show the same whoever the address is; by email to a member it waits as for anyone', () => {
  const ana = person('ana');
  const cris = person('cris');
  // Ana knows Cris: she accepted a notebook of hers.
  const hers = store.createNotebook(cris.id, { name: 'Cris’s' });
  store.shareNotebook(cris.id, hers.id, { email: ana.email });
  store.acceptShare(ana.id, hers.id);
  const outcome = [];
  for (const address of [cris.email, 'someone@example.org']) {
    const book = store.createNotebook(ana.id, { name: `For ${address}` });
    store.shareNotebook(ana.id, book.id, { email: address });
    const picked = store.shareNotebook(ana.id, book.id, { user_id: cris.id });
    const list = store.listShares(ana.id, book.id).shares;
    outcome.push({
      invited: picked.invited, user: picked.share?.user,
      // Who is listed first is not part of what the two ways must share.
      list: list.map((s) => (s.user.id > 0 ? [s.user.name, s.accepted] : ['address', s.accepted])).sort(),
    });
    // Taking the address back leaves Cris, who was picked.
    const address$ = list.find((s) => s.user.id < 0);
    store.removeShare(ana.id, book.id, address$.user.id);
    assert.deepEqual(store.listShares(ana.id, book.id).shares.map((s) => s.user.name), ['Cris'], address);
  }
  assert.deepEqual(outcome[0], outcome[1], 'the same whether the address is Cris’s or not');
  assert.deepEqual(outcome[0], { invited: true, user: { id: cris.id, name: 'Cris' }, list: [['Cris', false], ['address', false]] });

  // Cris has it: by email, an offer to her address answers as one to an address nobody has.
  const book = store.createNotebook(ana.id, { name: 'Ours' });
  store.shareNotebook(ana.id, book.id, { user_id: cris.id, permission: 'view' });
  store.acceptShare(cris.id, book.id);
  const strip = (a) => ({ ...a, share: { ...a.share, user: null, created_at: null } });
  const toCris = store.shareNotebook(ana.id, book.id, { email: cris.email, permission: 'edit' });
  const toNobody = store.shareNotebook(ana.id, book.id, { email: 'nobody@example.org', permission: 'edit' });
  assert.deepEqual(strip(toCris), strip(toNobody));
  assert.equal(get('SELECT permission FROM notebook_shares WHERE notebook_id = ? AND user_id = ?', book.id, cris.id).permission, 'view',
    'what Cris may do is as it was');
  const list = store.listShares(ana.id, book.id).shares;
  assert.deepEqual(list.map((s) => (s.user.id > 0 ? s.user.name : 'address')), ['Cris', 'address', 'address']);
  // Taking back the address that was hers leaves Cris, who accepted.
  store.removeShare(ana.id, book.id, list.find((s) => s.user.name === cris.email).user.id);
  assert.ok(store.listShares(ana.id, book.id).shares.some((s) => s.user.id === cris.id && s.accepted));
  assert.ok(store.getNote(cris.id, store.createNote(ana.id, { notebookId: book.id, body: '# Seen' }).id));
  // Changing Cris's permission by id moves no address's row.
  store.shareNotebook(ana.id, book.id, { user_id: cris.id, permission: 'edit' });
  assert.equal(offers("email = 'nobody@example.org' AND notebook_id = ?", book.id)[0].permission, 'edit');

  // By email to an account that hasn't it: an offer by address, claimed and accepted as always.
  const dee = person('dee');
  const plain = store.createNotebook(ana.id, { name: 'Plain' });
  store.shareNotebook(ana.id, plain.id, { email: dee.email, permission: 'view' });
  assert.ok(store.pendingShares(dee.id).some((p) => p.kind === 'notebook' && p.notebook.id === plain.id));
  store.acceptShare(dee.id, plain.id);
  assert.equal(offers('notebook_id = ?', plain.id).length, 0, 'accepted, its address waits no more');
  assert.deepEqual(store.listShares(ana.id, plain.id).shares.map((s) => [s.user.name, s.accepted]), [['Dee', true]]);

  // The MCP takes back by the address an offer waits under, or by name: never an account by its email.
  const viaMcp = (args) => said(tool('share_notebook').handler(ana, { notebook: 'Plain', ...args }));
  assert.match(viaMcp({ email: dee.email, remove: true }), /is not shared with/);
  assert.match(viaMcp({ email: 'Dee', remove: true }), /Dee no longer has "Plain"/);
});

test('migration 13: offers waiting with no offer by address were made by picking; the rest are 0', async () => {
  // As the backfill runs: on rows as they were before it.
  const ana = person('ana');
  const ben = person('ben');
  const cy = person('cy');
  const book = store.createNotebook(ana.id, { name: 'Old' });
  const at = ago(3);
  run('INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, invited_by, created_at) VALUES (?, ?, ?, 0, ?, ?)', book.id, ben.id, 'edit', ana.id, at);
  run('INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, invited_by, created_at) VALUES (?, ?, ?, 0, ?, ?)', book.id, cy.id, 'edit', ana.id, at);
  run('INSERT INTO notes_address_offers (notebook_id, email, permission, owner_id, invited_by, created_at) VALUES (?, ?, ?, ?, ?, ?)', book.id, cy.email.toUpperCase(), 'edit', ana.id, ana.id, at);
  const { MIGRATIONS } = await import('../server/migrations.js');
  const backfill = MIGRATIONS.find((m) => m.version === 13);
  run('UPDATE notebook_shares SET by_id = 0 WHERE notebook_id = ?', book.id);
  backfill.up(suite.database);
  assert.deepEqual(all('SELECT user_id, by_id FROM notebook_shares WHERE notebook_id = ? ORDER BY user_id', book.id).map((r) => [r.user_id, r.by_id]),
    [[ben.id, 1], [cy.id, 0]]);
});

test('whoever has a note on its own, to edit or to read, takes a copy of it, from the store and from an assistant', () => {
  const gus = person('gus');
  const joe = person('joe');
  const kim = person('kim');
  const secret = store.createNote(gus.id, { body: '# Secret\n\nwhat Gus wrote' });
  store.shareNote(gus.id, secret.id, { email: joe.email, permission: 'edit' });
  store.acceptNoteShare(joe.id, secret.id);
  store.shareNote(gus.id, secret.id, { email: kim.email, permission: 'view' });
  store.acceptNoteShare(kim.id, secret.id);
  const joes = store.createNotebook(joe.id, { name: 'Joe’s' });
  const kims = store.createNotebook(kim.id, { name: 'Kim’s' });
  assert.throws(() => store.updateNote(joe.id, secret.id, { notebookId: joes.id }), (err) => err.code === 'shared_note_stays');
  const copy = store.updateNote(joe.id, secret.id, { notebookId: joes.id, copy: true });
  assert.equal(copy.copied_from, secret.id);
  assert.equal(copy.notebook_id, joes.id);
  assert.equal(copy.body, '# Secret\n\nwhat Gus wrote');
  assert.equal(copy.role, 'owner');
  const kimsCopy = said(tool('move_note').handler(kim, { note_id: secret.id, to: 'Kim’s', copy: true }));
  assert.match(kimsCopy, /^Copied "Secret" to Kim’s as #\d+/);
  assert.equal(store.listNotes(kim.id, { notebookId: kims.id }).length, 1, 'read only, Kim has her copy');
  assert.throws(() => store.updateNote(kim.id, secret.id, { notebookId: kims.id }), (err) => err.code === 'read_only', 'and moves nothing');
  assert.throws(() => store.updateNote(kim.id, secret.id, { body: '# Mine', copy: true }), (err) => err.code === 'read_only', 'nor writes in it');
  assert.equal(store.getNote(gus.id, secret.id).notebook_id, secret.notebook_id, 'the note stays where it was');
  assert.match(describeToolError(new HttpError(403, 'shared_note_stays')), /copy: true/);
});

test('the trash says who sent a note there', () => {
  const eva = person('eva');
  const leo = person('leo');
  const work = store.createNotebook(eva.id, { name: 'Work' });
  store.shareNotebook(eva.id, work.id, { email: leo.email, permission: 'edit' });
  store.acceptShare(leo.id, work.id);
  const leos = store.createNote(leo.id, { notebookId: work.id, body: '# Leo’s draft' });
  const evas = store.createNote(eva.id, { notebookId: work.id, body: '# Eva’s' });
  store.deleteNote(leo.id, leos.id);
  store.deleteNote(eva.id, evas.id);
  const trash = store.listNotes(eva.id, { trash: true });
  assert.deepEqual(trash.find((n) => n.id === leos.id).deleted_by, { id: leo.id, name: 'Leo' });
  assert.deepEqual(trash.find((n) => n.id === evas.id).deleted_by, { id: eva.id, name: 'Eva' });
  assert.equal(store.listNotes(eva.id, { notebookId: work.id }).every((n) => n.deleted_by === null), true, 'out of the trash, nobody');
  store.restoreNote(eva.id, leos.id);
  assert.equal(store.getNote(eva.id, leos.id).deleted_by, null);
});

test('deleting a notebook tells each person once, naming what they had, with its id', () => {
  const told = [];
  const real = ownership.tellGone;
  ownership.tellGone = async (notice) => { told.push(notice); return 1; };
  try {
    const ana = person('ana');
    const bea = person('bea');
    const col = person('col');
    const book = store.createNotebook(ana.id, { name: 'Big' });
    const notes = [1, 2, 3].map((n) => store.createNote(ana.id, { notebookId: book.id, body: `# Note ${n}` }));
    for (const note of notes) {
      store.shareNote(ana.id, note.id, { email: bea.email });
      store.acceptNoteShare(bea.id, note.id);
    }
    store.shareNotebook(ana.id, book.id, { email: col.email });
    store.acceptShare(col.id, book.id);
    store.deleteNotebook(ana.id, book.id);
    assert.deepEqual(told.map((n) => [n.kind, n.audience, n.id, n.name]), [
      ['notebook', [col.id], book.id, 'Big'],
      ['note', [bea.id], notes[0].id, 'Note 1'],
    ], 'one notice for Bea, not one per note');
  } finally {
    ownership.tellGone = real;
  }
});

test('a note with files moves into someone else’s notebook only when their plan has room for them', () => {
  const fay = person('fay');
  const hal = person('hal');
  const halsBook = store.createNotebook(hal.id, { name: 'Hal’s' });
  store.shareNotebook(hal.id, halsBook.id, { email: fay.email, permission: 'edit' });
  store.acceptShare(fay.id, halsBook.id);
  const note = store.createNote(fay.id, { body: '# Photos' });
  run(`INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at) VALUES (?, ?, 'big.jpg', 'image/jpeg', ?, ?, ?)`,
    note.id, `${fay.id}/big.jpg`, 60 * 1024 * 1024, fay.id, ago(0));
  assert.throws(() => store.updateNote(fay.id, note.id, { notebookId: halsBook.id }),
    (err) => err.status === 409 && err.code === 'owner_no_storage' && err.extra.name === 'Hal');
  assert.equal(store.getNote(fay.id, note.id).notebook_id, note.notebook_id, 'it stays hers');
  assert.match(describeToolError(new HttpError(409, 'owner_no_storage', { name: 'Hal' })), /no room/);
  // Small enough, it goes, and is Hal's.
  run('UPDATE note_files SET size = 1000 WHERE note_id = ?', note.id);
  assert.equal(store.updateNote(fay.id, note.id, { notebookId: halsBook.id }).notebook_id, halsBook.id);
});

test('a conflict on a note longer than one read asks to read it again in parts, without its text', () => {
  const long = 'x'.repeat(52_500);
  const said = describeToolError(new HttpError(409, 'note_conflict', { note: { version: 7, body: long } }));
  assert.ok(said.length < 1000, 'no text in it');
  assert.match(said, /version 7/);
  assert.match(said, /get_note/);
  assert.match(said, /part/);
  const short = describeToolError(new HttpError(409, 'note_conflict', { note: { version: 3, body: '# Short' } }));
  assert.match(short, /Merge your change into its current text[\s\S]*# Short$/);
});

test('the heir of a notebook and of a note shared on its own is an account in use before a disabled one', () => {
  const ana = person('ana');
  const ben = person('ben');
  const cy = person('cy');
  const book = store.createNotebook(ana.id, { name: 'Passed' });
  store.shareNotebook(ana.id, book.id, { email: ben.email, permission: 'edit' });
  store.acceptShare(ben.id, book.id);
  store.shareNotebook(ana.id, book.id, { email: cy.email, permission: 'view' });
  store.acceptShare(cy.id, book.id);
  const loose = store.createNote(ana.id, { body: '# Alone' });
  store.shareNote(ana.id, loose.id, { email: ben.email, permission: 'edit' });
  store.acceptNoteShare(ben.id, loose.id);
  store.shareNote(ana.id, loose.id, { email: cy.email, permission: 'view' });
  store.acceptNoteShare(cy.id, loose.id);
  run('UPDATE users SET disabled_at = ? WHERE id = ?', ago(1), ben.id);
  accounts.remove(ana.id);
  assert.equal(get('SELECT owner_id FROM notebooks WHERE id = ?', book.id).owner_id, cy.id, 'Ben edits, but can’t sign in: Cy inherits');
  assert.equal(get('SELECT nb.owner_id FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE n.id = ?', loose.id).owner_id, cy.id);
});

test('the index by notebook, push on, one brake for the install', () => {
  assert.ok(get("SELECT 1 AS x FROM sqlite_master WHERE type = 'index' AND name = 'idx_notes_notebook_groups_notebook'"));
  assert.equal(product.modules.push, true);
  assert.ok(suite.shareBrake, 'the suite has one brake on offers');
});
