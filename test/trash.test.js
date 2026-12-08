/**
 * Whoever may edit someone else's notebook may send to the trash the notes they wrote there (since
 * 0.88.0 not the owner's: ownership.test.js), but only the owner deletes them for good: what was
 * deleted, the owner can always bring back.
 *
 *   npm test (node --test test/trash.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// A database of its own, made when the server's modules are imported.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-trash-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts } = await import('../server/platform.js');
const store = await import('../server/store.js');

const eva = accounts.create({ username: 'eva', password: 'eva-secret-1', email: 'eva@example.com', emailVerified: true });
const leo = accounts.create({ username: 'leo', password: 'leo-secret-1', email: 'leo@example.com', emailVerified: true });
const work = store.createNotebook(eva.id, { name: 'Work' });
store.shareNotebook(eva.id, work.id, { email: 'leo@example.com', permission: 'edit' });
store.acceptShare(leo.id, work.id);

test('An editor sends a note they wrote in the owner’s notebook to the trash, but can’t delete it for good: the owner brings it back', () => {
  const note = store.createNote(leo.id, { notebookId: work.id, body: '# Budget' });
  store.deleteNote(leo.id, note.id);
  assert.throws(() => store.purgeNote(leo.id, note.id), (err) => err.status === 403 && err.code === 'owner_only');
  store.restoreNote(eva.id, note.id);
  assert.equal(store.getNote(eva.id, note.id).deleted_at, null);
  // The owner may.
  store.deleteNote(leo.id, note.id);
  store.purgeNote(eva.id, note.id);
  assert.throws(() => store.getNote(eva.id, note.id, { deleted: null }), (err) => err.status === 404);
});

test('…and the trash offers “Delete for good” only to the owner', () => {
  const views = readFileSync(path.join(ROOT, 'public', 'js', 'views.js'), 'utf8');
  const banner = views.slice(views.indexOf('const trashBanner'), views.indexOf('const trashBanner') + 600);
  assert.match(banner, /note\.role === 'owner' \? el\('button'[^\n]*kit\.deleteForever/);
});

/** One of main.js's actions, from its name to the end of its body. */
const action = (main, head) => {
  const from = main.indexOf(`  ${head}`);
  return from < 0 ? '' : main.slice(from, main.indexOf('\n  },\n', from));
};

test('What goes to the trash goes without a question, and the kit’s Undo brings it back; what can’t come back asks, naming it', () => {
  const main = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  // A note and a notebook: to the trash at once, their notice the kit's, its Undo their restore.
  const trash = action(main, 'async trash(note) {');
  assert.match(trash, /undoToast\(t\('kit\.trash\.moved', \{ name: note\.title \|\| t\('notes\.untitled'\) \}\), async \(\) => \{\s*await outbox\.add\(\{ method: 'POST', path: `\/api\/notes\/\$\{note\.id\}\/restore` \}\)/);
  const notebook = action(main, 'async deleteNotebook(notebook) {');
  assert.match(notebook, /undoToast\(t\('kit\.trash\.moved', \{ name: notebookName\(notebook\) \}\), \(\) => app\.restoreNotebook\(notebook, \{ quiet: true \}\)\)/);
  assert.match(action(main, 'async restoreNotebook(notebook, { quiet = false } = {}) {'), /api\.post\(`\/api\/notebooks\/\$\{notebook\.id\}\/restore`\)/);
  for (const body of [trash, notebook]) assert.doesNotMatch(body, /confirmDialog|deleteDialog/, 'no question');
  // For good: a note out of the trash, the whole trash, a group (its notebooks go to the trash, it doesn't).
  assert.match(action(main, 'async purge(note) {'), /deleteDialog\(name, \{ detail: `\$\{t\('trash\.purgeConfirm'\)\} \$\{t\('kit\.cantUndo'\)\}` \}\)/);
  assert.match(action(main, 'async emptyTrash() {'), /deleteDialog\(null, \{ title: t\('kit\.trash\.emptyAsk'\), confirm: t\('kit\.trash\.emptyConfirm'\), detail \}\)/);
  assert.match(action(main, 'async purgeNotebook(notebook) {'), /deleteDialog\(name, \{ detail: \[holds, t\('kit\.cantUndo'\)\]\.filter\(Boolean\)\.join\(' '\) \}\)/);
  assert.match(action(main, 'async deleteGroup(group) {'), /deleteDialog\(group\.name, \{ detail: n \? t\('groups\.deleteConfirm', \{ n \}\) : null \}\)/);
  // No module word for Undo of its own: the kit's.
  assert.doesNotMatch(main, /notes\.undo/);
});

test('From its row (a swipe) a note goes to the trash and is pinned as from its detail, but closes, opens again on Undo and changes the note open only if it is that one', async () => {
  const main = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  const openAs = main.match(/^const openAs = .*$/m)?.[0];
  assert.equal(openAs, 'const openAs = (note) => (current && String(current.note.id) === String(note.id) ? current : null);');
  const methods = ['async togglePin(note) {', 'async trash(note) {'].map((head) => `${action(main, head)}\n  },`).join('\n');
  /** The two actions, with the note open (`current`, or none) and what they call written down. */
  const run = (current) => {
    const done = [];
    let undo = null;
    const app = { closeNote: () => done.push(['close']), open: (id) => done.push(['open', id]) };
    Object.assign(app, new Function('openAs', 'changeNote', 'trashNote', 'undoToast', 't', 'outbox', 'flush', 'refresh', 'app', `return {\n${methods}\n};`)(
      new Function('current', `${openAs}\nreturn openAs;`)(current),
      async (note, changes) => { Object.assign(note, changes); done.push(['change', note.id, changes]); },
      async (note) => done.push(['trashed', note.id]),
      (text, onUndo) => { undo = onUndo; },
      (key) => key,
      { add: async (op) => done.push([op.method, op.path]) },
      async () => {},
      () => done.push(['refresh']),
      app));
    return { done, undo: () => undo(), app };
  };
  const openNote = (id) => {
    const open = { note: { id, body: '' }, flushed: 0, updates: [] };
    open.flush = () => { open.flushed++; };
    open.update = (next) => open.updates.push(next);
    return open;
  };
  const restore = (id) => ['POST', `/api/notes/${id}/restore`];

  // From its detail: closed, and open again on Undo.
  const shown = openNote(5);
  let made = run(shown);
  await made.app.trash(shown.note);
  assert.equal(shown.flushed, 1, 'what was being written saved first');
  assert.ok(shown.note.deleted_at);
  assert.deepEqual(made.done, [['trashed', 5], ['close'], ['refresh']]);
  await made.undo();
  assert.deepEqual(made.done.slice(3), [restore(5), ['refresh'], ['open', 5]]);

  // From the row of the note open beside the list (another copy of it): the same, and the open copy
  // counts as in the trash, so leaving it doesn't throw away an empty new one (leaveNote).
  const beside = openNote(6);
  made = run(beside);
  const itsRow = { id: 6 };
  await made.app.trash(itsRow);
  assert.equal(beside.note.deleted_at, itsRow.deleted_at);
  assert.deepEqual(made.done, [['trashed', 6], ['close'], ['refresh']]);

  // From the row of another note: the one open stays as it was, and Undo opens nothing.
  const other = openNote(7);
  made = run(other);
  await made.app.trash({ id: 8 });
  assert.equal(other.flushed, 0);
  assert.equal(other.note.deleted_at, undefined);
  assert.deepEqual(made.done, [['trashed', 8], ['refresh']]);
  await made.undo();
  assert.deepEqual(made.done.slice(2), [restore(8), ['refresh']]);
  // …and none open (a phone's list): the same.
  made = run(null);
  await made.app.trash({ id: 9 });
  assert.deepEqual(made.done, [['trashed', 9], ['refresh']]);

  // Pinned from its row: the note open changes only if it is that one, keeping what it has.
  made = run(other);
  await made.app.togglePin({ id: 8, pinned: false });
  assert.deepEqual(other.updates, []);
  await made.app.togglePin({ id: 7, pinned: false });
  assert.deepEqual(other.updates, [{ id: 7, body: '', pinned: true }]);
  assert.deepEqual(made.done.filter(([what]) => what === 'change'), [['change', 8, { pinned: true }], ['change', 7, { pinned: true }]]);
});

test('Deleting the notebook open goes to all notes with the Undo notice alone: its notes aren’t asked for again, to answer 404', async () => {
  const main = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  /** One of main.js's own functions, from its head to its closing line. */
  const own = (head) => {
    const from = main.indexOf(`\n${head}`);
    assert.ok(from > 0, head);
    return main.slice(from, main.indexOf('\n}\n', from) + 2);
  };
  const line = (head) => main.match(new RegExp(`^${head}.*$`, 'm'))[0];
  const source = [line('const ROUTE = '), own('function parseHash() {'), own('function hashFor('), line('const sameRoute = '),
    own('async function refresh() {'), own('function leaveLost() {'),
    `const methods = {\n${action(main, 'go(target) {')}\n  },\n${action(main, 'async deleteNotebook(notebook) {')}\n  },\n};`].join('\n');
  const asked = [];
  const told = [];
  const state = { route: { view: 'notebook', id: 1, note: null }, query: '', notebooks: [{ id: 1 }, { id: 2 }] };
  // The page's hash: set at once, its hashchange (onRoute) a moment later, as a browser and Cronum Work's windows do.
  const place = {
    at: '#/notebook/1',
    get hash() { return this.at; },
    set hash(hash) { this.at = hash; setTimeout(() => { state.route = made.parseHash(); asked.push(`moved:${hashOf(state.route)}`); }); },
  };
  const hashOf = (route) => (route.view === 'notebook' ? `notebook=${route.id}` : route.view);
  // The server answers after the hashchange has come.
  const network = () => new Promise((resolve) => { setTimeout(resolve, 5); });
  const app = {};
  const made = new Function('place', 'state', 'api', 'loadNotebooks', 'loadList', 'failed', 'undoToast', 't', 'app', 'current', 'isTempId', 'notebookName',
    `${source}\nreturn { parseHash, refresh, methods };`)(
    place, state,
    { delete: async (url) => { asked.push(`DELETE ${url}`); state.notebooks = [{ id: 2 }]; } },
    network,
    async () => {
      const route = { ...state.route };
      asked.push(`list:${hashOf(route)}`);
      await network();
      if (route.view === 'notebook' && !state.notebooks.some((nb) => nb.id === route.id)) throw new Error('404 not_found');
    },
    (err) => told.push(`error:${err.message}`),
    (text) => told.push(`undo:${text}`),
    (key) => key, app, null, () => false, (nb) => nb.name);
  Object.assign(app, made.methods);

  await app.deleteNotebook({ id: 1 });
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  assert.deepEqual(told, ['undo:kit.trash.moved'], 'no «Not found» beside it');
  assert.deepEqual(asked, ['DELETE /api/notebooks/1', 'moved:all'], 'the deleted notebook\'s notes never asked for');
  assert.equal(place.hash, '#/all');
  // The list on screen is still read again by a refresh that moves nowhere.
  await made.refresh();
  assert.deepEqual(asked.slice(2), ['list:all']);
});

test('The trash is at the sidebar’s foot, a view of its own marked while it shows; its "…" empties it, there only while it holds something', () => {
  const main = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  const views = readFileSync(path.join(ROOT, 'public', 'js', 'views.js'), 'utf8');
  // Gone to as an entry of the sidebar is (app.go), not by a link: in Cronum Work the hash is the window's.
  assert.match(main, /trash: \{ onClick: \(\) => app\.go\(\{ view: 'trash' \}\) \}/);
  assert.match(views, /if \(trash && !state\.query && state\.route\.view === 'trash'\) setCurrent\(shell\.nav, trash\);\n\s*else trash\?\.removeAttribute\('aria-current'\);/);
  // No row of its own among the sidebar's entries any more.
  assert.doesNotMatch(views, /\{ view: 'trash' \}\)|nav-gap/);

  // The list's head, run with what it reads: its one button is the kit's «…».
  const from = views.indexOf('  function headActions() {');
  const source = `${views.slice(from, views.indexOf('\n  }\n', from))}\n  }`;
  const headActions = new Function('clear', 'actions', 'state', 'moreButton', 't', 'app', 'listOptions', `${source}\nreturn headActions;`);
  const head = (route, { notes = [], deletedNotebooks = [], trash = { days: undefined, purgeable: null } } = {}) => {
    const shown = [];
    const emptied = [];
    const actions = { append: (...nodes) => shown.push(...nodes) };
    headActions(() => shown.splice(0), actions, { route, notes, deletedNotebooks, trash }, (items, options) => ({ items, options }),
      (key) => key, { emptyTrash: () => emptied.push(route.view) }, 'listOptions')();
    return { shown, emptied };
  };
  assert.deepEqual(head({ view: 'trash' }).shown, [], 'nothing to empty: no «…»');
  const full = head({ view: 'trash' }, { notes: [{ id: 1, can_purge: true }] });
  assert.equal(full.shown.length, 1);
  assert.deepEqual(full.shown[0].items.map(({ label, danger }) => ({ label, danger })), [{ label: 'kit.trash.emptyAction', danger: true }]);
  full.shown[0].items[0].onClick();
  assert.deepEqual(full.emptied, ['trash'], 'its one entry empties it (asking first: emptyTrash)');
  assert.equal(head({ view: 'trash' }, { deletedNotebooks: [{ id: 2 }] }).shown.length, 1, 'a notebook in it is something to empty too');
  // Only what the person may delete for good: others' notes stay.
  assert.deepEqual(head({ view: 'trash' }, { notes: [{ id: 3, can_purge: false }] }).shown, [], 'only others\' in it: nothing to empty');
  assert.deepEqual(head({ view: 'trash' }, { notes: [{ id: 3, can_purge: true }], trash: { purgeable: { notes: 0, notebooks: 0 } } }).shown, [],
    'the server\'s count rules');
  assert.equal(head({ view: 'trash' }, { trash: { purgeable: { notes: 4, notebooks: 0 } } }).shown.length, 1, 'beyond the page shown too');
  // Any other list: the «…» of its order and options, read as it opens, named as the kit names it.
  assert.deepEqual(head({ view: 'all' }).shown, [{ items: 'listOptions', options: undefined }]);
  // No button of its own: the kit's «…», as every module's head.
  assert.doesNotMatch(views, /kit-btn--danger-quiet', text: t\('trash\.empty'\)/);
});

test('…as the server keeps it: a notebook deleted is in the trash with its notes and comes back, a group goes for good', () => {
  const book = store.createNotebook(eva.id, { name: 'Trip' });
  const note = store.createNote(eva.id, { notebookId: book.id, body: '# Tickets' });
  store.deleteNotebook(eva.id, book.id);
  assert.ok(store.deletedNotebooks(eva.id).some((nb) => nb.id === book.id), 'in the trash');
  assert.equal(store.deletedNotebooks(eva.id).find((nb) => nb.id === book.id).note_count, 1, 'holding its note, not «empty»');
  assert.throws(() => store.getNote(eva.id, note.id, { deleted: null }), (err) => err.status === 404, 'its note with it');
  store.restoreNotebook(eva.id, book.id);
  assert.equal(store.getNote(eva.id, note.id).deleted_at, null, 'and back with it');
  const group = store.createGroup(eva.id, { name: 'Holidays' });
  store.deleteGroup(eva.id, group.id);
  assert.ok(!store.listGroups(eva.id).some((g) => g.id === group.id), 'no trash for a group');
});

test('A note’s row says who wrote it, so whoever edits swipes theirs to the trash from the list, and not the owner’s', () => {
  const theirs = store.createNote(leo.id, { notebookId: work.id, body: '# De Leo' });
  const owners = store.createNote(eva.id, { notebookId: work.id, body: '# De Eva' });
  const rows = store.listNotes(leo.id, { notebookId: work.id });
  const byId = (id) => rows.find((n) => n.id === id);
  assert.deepEqual(byId(theirs.id).created_by, { id: leo.id });
  assert.deepEqual(byId(owners.id).created_by, { id: eva.id });
  // The row's swipe asks what the detail asks (views.js noteSwipe and renderNote).
  const views = readFileSync(path.join(ROOT, 'public', 'js', 'views.js'), 'utf8');
  const swipe = views.slice(views.indexOf('function noteSwipe'), views.indexOf('function noteSwipe') + 900);
  assert.match(swipe, /mayTrash\(note, role\) \? app\.trash\(note\) : tellNotYours\(/);
  assert.match(views, /^const mayTrash = \(note, role\) => [^\n]*note\.created_by\?\.id === state\.user\?\.id;$/m);
  // The whole note still names its writer.
  assert.equal(store.getNote(leo.id, theirs.id).created_by.id, leo.id);
  assert.ok(store.getNote(leo.id, theirs.id).created_by.name);
});

test('The trash says how long it keeps things, by the plan, and what emptying it takes: the person\'s own only', () => {
  const mine = store.createNotebook(leo.id, { name: 'Leo\'s' });
  const own = store.createNote(leo.id, { notebookId: mine.id, body: '# Mine' });
  const theirs = store.createNote(leo.id, { notebookId: work.id, body: '# In Eva\'s' });
  store.deleteNote(leo.id, own.id);
  store.deleteNote(leo.id, theirs.id);
  const rows = store.listNotes(leo.id, { trash: true });
  const row = (id) => rows.find((n) => n.id === id);
  assert.equal(row(own.id).can_purge, true, 'in their own notebook: theirs to delete for good');
  assert.equal(row(theirs.id).can_purge, false, 'in Eva\'s: only she may');
  assert.equal(store.listNotes(leo.id, {}).every((n) => !('can_purge' in n)), true, 'said in the trash only');
  const before = store.purgeableOf(leo.id);
  assert.equal(before.notes, 1);
  const spare = store.createNotebook(leo.id, { name: 'Spare' });
  store.deleteNotebook(leo.id, spare.id);
  assert.deepEqual(store.purgeableOf(leo.id), { notes: 1, notebooks: before.notebooks + 1 });
  assert.ok(store.deletedNotebooks(leo.id).every((nb) => nb.can_purge === true), 'a notebook in the trash is its owner\'s');
  // Emptying takes exactly that, and Eva's note stays for her.
  const removed = store.emptyTrash(leo.id);
  assert.equal(removed.notes + removed.notebooks, before.notes + before.notebooks + 1);
  assert.ok(store.getNote(eva.id, theirs.id, { deleted: null }).deleted_at, 'still in Eva\'s trash');
  // Without PLANS nothing goes by itself: until the trash is emptied.
  assert.equal(store.trashDaysOf(leo), null);
  store.purgeNote(eva.id, theirs.id);
});

test('The trash speaks the kit\'s words, and says what each action did', () => {
  const main = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  const views = readFileSync(path.join(ROOT, 'public', 'js', 'views.js'), 'utf8');
  assert.match(action(main, 'async restore(note) {'), /toast\(t\('kit\.trash\.restored', \{ name: note\.title \|\| t\('notes\.untitled'\) \}\)\)/);
  assert.match(action(main, 'async restoreNotebook(notebook, { quiet = false } = {}) {'), /if \(!quiet\) toast\(t\('kit\.trash\.restored'/);
  assert.match(action(main, 'async purge(note) {'), /toast\(t\('kit\.trash\.deleted', \{ name \}\)\)/);
  assert.match(action(main, 'async purgeNotebook(notebook) {'), /api\.delete\(`\/api\/trash\/notebooks\/\$\{notebook\.id\}`\)[\s\S]*toast\(t\('kit\.trash\.deleted', \{ name \}\)\)/);
  assert.match(action(main, 'async emptyTrash() {'), /toast\(t\('kit\.trash\.emptied'/);
  // A notebook in the trash goes for good from its own row; how long the trash keeps things shows above its rows.
  const row = views.slice(views.indexOf('function deletedNotebookRow(nb) {'), views.indexOf('keepSwipe(row);', views.indexOf('function deletedNotebookRow(nb) {')));
  assert.match(row, /text: t\('kit\.restore'\)/);
  assert.match(row, /class: 'kit-link kit-link--danger', text: t\('kit\.deleteForever'\), onClick: \(\) => app\.purgeNotebook\(nb\)/);
  assert.match(views, /keeps\.textContent = keeps\.hidden \? '' : trashKeeps\(days\);/);
  // The module's own words are gone from its five catalogs.
  for (const lang of ['en', 'es', 'fr', 'de', 'it']) {
    const words = JSON.parse(readFileSync(path.join(ROOT, 'public', 'i18n', `${lang}.json`), 'utf8'));
    for (const key of ['trash.restore', 'trash.deleteForever', 'trash.empty', 'trash.emptyHint', 'notes.trashed', 'notebooks.deleted']) {
      assert.ok(!(key in words), `${lang}: ${key}`);
    }
    for (const key of ['trash.emptyDetail', 'trash.emptyKeepsShared', 'trash.purgeNotebookDetail']) assert.ok(key in words, `${lang}: ${key}`);
  }
});
