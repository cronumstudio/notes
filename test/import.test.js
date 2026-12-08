/**
 * Notebooks and notes from another app (server/import.js): the bundle checked strictly, a dry run
 * that writes nothing and says the plan's room, notes kept with their dates, pinned and tags, the
 * groups a source's notebooks go in, nothing brought twice, and the files named in the text.
 *
 *   npm test (node --test test/import.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-import-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false',
  PLANS: JSON.stringify({ free: { name: 'Free', 'notebooks.max': 2 }, pro: { name: 'Pro' } }),
});
const { accounts, suite, get, all, run } = await import('../server/platform.js');
const { importNotes, linkFiles } = await import('../server/import.js');
const store = await import('../server/store.js');
const { NOTES_DATA } = await import('../server/portable.js');
await import('../server/module.js');
const { readNotion } = await import('../public/js/import/notion.js');
const { expandFiles, dryRun, runImport, oneNotebook, runId, comingCounts, MAX_PIECE_NOTES } = await import('../public/js/import/bundle.js');
const { readMarkdownFolder } = await import('../public/js/import/markdown-folder.js');

let counter = 0;
const person = (plan = 'pro') => {
  counter += 1;
  const user = accounts.create({ username: `imp${counter}`, password: `imp${counter}-secret-1`, email: `imp${counter}@example.com` });
  suite.entitlements.grant({ subjectId: user.id, plan });
  return accounts.byId(user.id);
};
const ref = (name) => `ref-${name}-0000`.slice(0, 64);
const keep = (notes, extra = {}) => ({
  source: 'google-keep', import_id: 'run-00000001', dry_run: false,
  notebooks: [{ ref: ref('keep'), name: 'Google Keep', notes }], ...extra,
});
const code = (fn) => {
  try {
    fn();
  } catch (err) {
    return `${err.status} ${err.code} ${err.extra?.path ?? ''}`.trim();
  }
  return 'ok';
};

test('A note comes in with its title as the first line, its dates, pinned and tags', () => {
  const user = person();
  const answer = importNotes(user, keep([{
    ref: ref('n1'), title: 'Shopping', body: '- [ ] milk\n- [x] bread', pinned: true,
    created_at: '2021-03-04T05:06:07.000Z', updated_at: '2022-01-02T03:04:05Z', tags: ['#home', 'Home', 'errands'],
  }, { ref: ref('n2'), body: 'Just a line\nand more' },
  { ref: ref('n3'), title: '#theySay', body: 'a hashtag' }, { ref: ref('n4'), title: '## Plan', body: 'a heading' }]));
  assert.equal(answer.counts.notes, 4);
  // A title that is a hashtag keeps it; a heading's marks go.
  assert.equal(get('SELECT title FROM notes WHERE id = ?', answer.notes[2].id).title, '#theySay');
  assert.equal(get('SELECT body FROM notes WHERE id = ?', answer.notes[3].id).body, '# Plan\n\na heading');
  assert.equal(answer.counts.notebooks, 1);
  assert.equal(answer.counts.pinned, 1);
  const note = get('SELECT * FROM notes WHERE id = ?', answer.notes[0].id);
  assert.equal(note.body, '# Shopping\n\n- [ ] milk\n- [x] bread');
  assert.equal(note.title, 'Shopping');
  assert.equal(note.pinned, 1);
  assert.equal(note.created_at, '2021-03-04T05:06:07.000Z');
  assert.equal(note.updated_at, '2022-01-02T03:04:05.000Z');
  assert.deepEqual(all(`SELECT t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = ? ORDER BY t.name`, note.id)
    .map((tag) => tag.name), ['errands', 'home']);
  const untitled = get('SELECT * FROM notes WHERE id = ?', answer.notes[1].id);
  assert.equal(untitled.title, 'Just a line');
  // Without a group asked for, the notebook is in none.
  const notebook = answer.notebooks[0];
  assert.equal(get('SELECT COUNT(*) AS n FROM notes_notebook_groups WHERE notebook_id = ?', notebook.id).n, 0);
  assert.equal(get('SELECT name FROM notebooks WHERE id = ?', notebook.id).name, 'Google Keep');
});

test('A dry run writes nothing and says what would come and the plan’s room', () => {
  const user = person('free');
  const before = get('SELECT COUNT(*) AS n FROM notes').n;
  const answer = importNotes(user, keep([{ ref: ref('d1'), title: 'One', body: 'x' }], { dry_run: true }));
  assert.equal(answer.dry_run, true);
  assert.equal(answer.counts.notes, 1);
  assert.deepEqual(answer.room, { feature: 'notebooks.max', limit: 2, current: 0, attachments: true, files_per_note: null });
  assert.equal(answer.limits, null);
  assert.equal(get('SELECT COUNT(*) AS n FROM notes').n, before);
  assert.equal(get('SELECT COUNT(*) AS n FROM notes_import_refs WHERE user_id = ?', user.id).n, 0);
});

test('Notebooks past the plan’s room are said in the dry run and refused for real, writing nothing', () => {
  const user = person('free');
  const bundle = {
    source: 'evernote', import_id: 'run-00000002', group: { name: 'Evernote' },
    notebooks: ['a', 'b', 'c'].map((name) => ({ ref: ref(`nb-${name}`), name, notes: [] })),
  };
  const dry = importNotes(user, { ...bundle, dry_run: true });
  assert.deepEqual(dry.limits, { feature: 'notebooks.max', limit: 2, current: 0, needed: 3 });
  assert.equal(code(() => importNotes(user, bundle)), '402 plan_limit');
  assert.equal(get('SELECT COUNT(*) AS n FROM notebooks WHERE owner_id = ? AND is_inbox = 0', user.id).n, 0);
  assert.equal(get('SELECT COUNT(*) AS n FROM notes_groups WHERE user_id = ?', user.id).n, 0);
});

test('Evernote’s notebooks go in the source’s group, a stack’s in one named after it, made once', () => {
  const user = person();
  const bundle = (notebooks, id) => ({ source: 'evernote', import_id: id, group: { name: 'Evernote' }, notebooks });
  const first = importNotes(user, bundle([
    { ref: ref('plain'), name: 'Recipes', notes: [{ ref: ref('r1'), title: 'Bread', body: 'flour' }] },
    { ref: ref('work1'), name: 'Clients', stack: 'Work', notes: [] },
  ], 'run-00000003'));
  const second = importNotes(user, bundle([
    { ref: ref('work2'), name: 'Projects', stack: 'work', notes: [] },
    { ref: ref('plain2'), name: 'Travel', notes: [] },
  ], 'run-00000004'));
  const groupOf = (id) => get(`SELECT g.name FROM notes_notebook_groups ng JOIN notes_groups g ON g.id = ng.group_id
    WHERE ng.notebook_id = ?`, id)?.name;
  assert.equal(groupOf(first.notebooks[0].id), 'Evernote');
  assert.equal(groupOf(first.notebooks[1].id), 'Work');
  assert.equal(groupOf(second.notebooks[0].id), 'Work');
  assert.equal(groupOf(second.notebooks[1].id), 'Evernote');
  assert.equal(get('SELECT COUNT(*) AS n FROM notes_groups WHERE user_id = ?', user.id).n, 2);
});

test('Imported again, nothing comes twice: a notebook takes the new notes, a note in the trash stays there', () => {
  const user = person();
  const notes = [{ ref: ref('a1'), title: 'A', body: '' }, { ref: ref('a2'), title: 'B', body: '' }];
  const first = importNotes(user, keep(notes));
  store.deleteNote(user.id, first.notes[1].id);
  const again = importNotes(user, keep([...notes, { ref: ref('a3'), title: 'C', body: '' }]));
  assert.equal(again.counts.notes, 1);
  assert.equal(again.counts.notebooks, 0);
  assert.equal(again.skipped.notes, 2);
  assert.equal(again.notebooks[0].id, first.notebooks[0].id);
  assert.equal(again.notebooks[0].created, false);
  // The notebook in the trash: the next import makes a new one.
  store.deleteNotebook(user.id, first.notebooks[0].id);
  const third = importNotes(user, keep([{ ref: ref('a4'), title: 'D', body: '' }]));
  assert.notEqual(third.notebooks[0].id, first.notebooks[0].id);
  assert.equal(third.notebooks[0].created, true);
});

test('A notebook gone whose notes all came before isn’t made again, empty; one empty at the source still comes', () => {
  const user = person();
  const notes = [{ ref: ref('g1'), title: 'A', body: '' }, { ref: ref('g2'), title: 'B', body: '' }];
  const first = importNotes(user, keep(notes));
  // Deleting the notebook puts its notes in the trash: they came, and stay there.
  store.deleteNotebook(user.id, first.notebooks[0].id);
  const notebooks = () => get('SELECT COUNT(*) AS n FROM notebooks WHERE owner_id = ? AND is_inbox = 0', user.id).n;
  const before = notebooks();
  const dry = importNotes(user, keep(notes, { dry_run: true }));
  assert.deepEqual([dry.counts.notebooks, dry.counts.notes, dry.skipped.notes, dry.notebooks], [0, 0, 2, []]);
  const again = importNotes(user, keep(notes));
  assert.deepEqual([again.counts.notebooks, again.notebooks, again.skipped.notes], [0, [], 2]);
  assert.equal(notebooks(), before, 'no empty notebook made');
  // A new note among them still brings the notebook back, with it alone.
  const third = importNotes(user, keep([...notes, { ref: ref('g3'), title: 'C', body: '' }]));
  assert.deepEqual([third.counts.notebooks, third.counts.notes, third.notebooks[0].created], [1, 1, true]);
  // A notebook that is empty at the source is still brought.
  const empty = importNotes(user, keep([], { notebooks: [{ ref: ref('g-empty'), name: 'Empty', notes: [] }] }));
  assert.equal(empty.notebooks[0].created, true);
});

test('A notebook in pieces is counted new when a later piece makes it, the first one’s notes all here before', async () => {
  const user = person();
  const api = { post: async (url, body) => importNotes(user, body) };
  const many = Array.from({ length: MAX_PIECE_NOTES + 5 }, (_, i) => ({ ref: ref(`p${i}`), title: `N${i}`, body: '' }));
  const old = many.slice(0, MAX_PIECE_NOTES);
  const first = importNotes(user, keep(old));
  store.deleteNotebook(user.id, first.notebooks[0].id);
  const base = { source: 'google-keep', import_id: runId() };
  const notebook = [{ ref: ref('keep'), name: 'Google Keep', notes: many }];
  const dry = await dryRun(api, base, notebook);
  assert.deepEqual([dry.notebooks, dry.notes, dry.skipped], [1, 5, MAX_PIECE_NOTES]);
  const done = await runImport(api, base, notebook, [], { room: dry.room });
  assert.deepEqual([done.notebooks, done.notes], [1, 5]);
});

test('The preview counts archived notes, tasks and databases of the notes that come only', async () => {
  const report = { archivedRefs: ['n1', 'n2'], taskCounts: new Map([['n1', 3], ['n3', 2]]), databaseRefs: ['db1', 'db2'] };
  const notebooks = [{ ref: 'db1', notes: [{ ref: 'n3' }] }, { ref: 'db2', notes: [{ ref: 'n4' }] }, { ref: 'nb', notes: [{ ref: 'n1' }, { ref: 'n2' }] }];
  assert.deepEqual(comingCounts({ notebooks, report }, new Set(['n1', 'n3'])), { archived: 1, tasks: 5, databases: 1 });
  assert.deepEqual(comingCounts({ notebooks, report: {} }, new Set(['n1'])), { archived: 0, tasks: 0, databases: 0 }, 'a reader that notes none');

  // The same Notion export brought again: no database comes as a notebook.
  const user = person();
  const api = { post: async (url, body) => importNotes(user, body) };
  const zip = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'import', 'notion-export.zip');
  const files = await expandFiles([new File([fs.readFileSync(zip)], 'notion-export.zip')], { nested: true });
  const found = await readNotion(files, { labels: { notebook: 'Notion' } });
  const first = await dryRun(api, { source: 'notion', import_id: runId() }, found.notebooks);
  assert.equal(comingCounts(found, first.coming).databases, 2);
  await runImport(api, { source: 'notion', import_id: runId() }, found.notebooks, [], { room: first.room });
  const again = await dryRun(api, { source: 'notion', import_id: runId() }, found.notebooks);
  assert.deepEqual([again.notes, again.notebooks], [0, 0]);
  assert.deepEqual(comingCounts(found, again.coming), { archived: 0, tasks: 0, databases: 0 });
});

test('The bundle is read strictly: an unknown key, a bad date or ref, a ref said twice, say where', () => {
  const user = person();
  assert.equal(code(() => importNotes(user, keep([{ ref: ref('x1'), titel: 'A' }]))), '400 field_invalid notebooks[0].notes[0].titel');
  assert.equal(code(() => importNotes(user, keep([{ ref: ref('x2'), created_at: '2021-13-01' }]))), '400 field_invalid notebooks[0].notes[0].created_at');
  assert.equal(code(() => importNotes(user, keep([{ ref: 'short' }]))), '400 field_invalid notebooks[0].notes[0].ref');
  assert.equal(code(() => importNotes(user, keep([{ ref: ref('x3') }, { ref: ref('x3') }]))), '400 field_invalid notebooks[0].notes[1].ref');
  assert.equal(code(() => importNotes(user, keep([{ ref: ref('x4'), tags: [3] }]))), '400 field_invalid notebooks[0].notes[0].tags[0]');
  assert.equal(code(() => importNotes(user, keep([{ ref: ref('x5'), was: 'bad' }]))), '400 field_invalid notebooks[0].notes[0].was');
  assert.equal(code(() => importNotes(user, keep([], { folder: 7 }))), '400 field_invalid folder');
  assert.equal(code(() => importNotes(user, { ...keep([]), source: 'Bad Source' })), '400 field_invalid source');
  assert.equal(get('SELECT COUNT(*) AS n FROM notebooks WHERE owner_id = ? AND is_inbox = 0', user.id).n, 0);
});

test('Long texts are cut, not refused; tags past what a note takes are counted', () => {
  const user = person();
  const tags = Array.from({ length: 35 }, (_, i) => `tag${i}`);
  const answer = importNotes(user, keep([{ ref: ref('long'), title: 'T'.repeat(400), body: 'x'.repeat(store.BODY_MAX + 10), tags }]));
  const note = get('SELECT * FROM notes WHERE id = ?', answer.notes[0].id);
  assert.equal(note.body.length, store.BODY_MAX);
  assert.ok(note.title.length <= store.TITLE_MAX);
  assert.equal(answer.skipped.tags, 5);
  assert.equal(answer.skipped.cut, 1);
  assert.equal(get('SELECT COUNT(*) AS n FROM note_tags WHERE note_id = ?', note.id).n, store.TAGS_PER_NOTE);
});

test('The files are named in the text where the other app had them; one that didn’t come leaves its name', () => {
  const user = person();
  const answer = importNotes(user, keep([{
    ref: ref('files'), title: 'Trip', body: 'Look:\n\n![beach.jpg](import-file:file-0000001)\n\n[voice.m4a](import-file:file-0000002)',
  }]));
  const noteId = answer.notes[0].id;
  const file = Number(run(`INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at)
    VALUES (?, 'x/beach.jpg', 'beach.jpg', 'image/jpeg', 10, ?, datetime('now'))`, noteId, user.id).lastInsertRowid);
  const before = get('SELECT * FROM notes WHERE id = ?', noteId);
  const linked = linkFiles(user, { source: 'google-keep', note_id: noteId, files: [{ ref: 'file-0000001', file_id: file }, { ref: 'file-0000002', file_id: null }] });
  assert.equal(linked.linked, 1);
  const note = get('SELECT * FROM notes WHERE id = ?', noteId);
  assert.equal(note.body, `# Trip\n\nLook:\n\n![beach.jpg](api/note-files/${file})\n\nvoice.m4a`);
  assert.equal(note.version, before.version + 1);
  assert.equal(note.updated_at, before.updated_at);
  // Only this import's notes, and only a file of that note.
  const own = store.createNote(user.id, { body: '![x](import-file:file-0000001)' });
  assert.equal(code(() => linkFiles(user, { source: 'google-keep', note_id: own.id, files: [] })), '404 not_found');
  assert.equal(code(() => linkFiles(user, { source: 'google-keep', note_id: noteId, files: [{ ref: 'file-0000001', file_id: 999999 }] })),
    '400 field_invalid files[0].file_id');
  // Someone else's import: as if it weren't there.
  assert.equal(code(() => linkFiles(person(), { source: 'google-keep', note_id: noteId, files: [] })), '404 not_found');
});

test('What an import brought travels in a copy of the account', () => {
  assert.ok(NOTES_DATA.tables.notes_import_refs);
  assert.deepEqual(NOTES_DATA.tables.notes_import_refs.refs, { user_id: 'users', group_id: 'notes_groups', notebook_id: 'notebooks', note_id: 'notes' });
});

test('Notebooks past the plan’s room can all come as one, each note saying where it was', async () => {
  const user = person('free');
  // The page's requests, answered here as the route answers them.
  const api = { post: async (url, body) => importNotes(user, body) };
  const zip = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'import', 'notion-export.zip');
  const files = await expandFiles([new File([fs.readFileSync(zip)], 'notion-export.zip')], { nested: true });
  const found = await readNotion(files, { labels: { notebook: 'Notion' } });
  const base = { source: 'notion', import_id: 'run-00000010' };
  const dry = await dryRun(api, base, found.notebooks);
  assert.deepEqual(dry.limits, { feature: 'notebooks.max', limit: 2, current: 0, needed: 5 });
  const one = oneNotebook(found.notebooks, { ref: 'notion-all', name: 'Notion' });
  const fits = await dryRun(api, base, one);
  assert.deepEqual([fits.limits, fits.notebooks, fits.notes], [null, 1, 8]);
  const done = await runImport(api, base, one, [], { room: fits.room });
  assert.deepEqual([done.notebooks, done.notes], [1, 8]);
  const body = (title) => get('SELECT body FROM notes WHERE title = ? AND created_by = ?', title, user.id).body;
  assert.equal(body('Packing'), '# Packing\n\n📁 Home / Trip plan\n\n- [ ] Sunscreen\n- [ ] Hat');
  assert.equal(body('Quick note'), '# Quick note\n\nCall the plumber.', 'what was at the top says nothing more');
});

/** A folder chosen, its files as zip.js lists them: `files` { path below it: text }. */
const folderOf = (root, files) => Object.entries(files).map(([rel, text]) => {
  const parts = `${root}/${rel}`.split('/');
  const name = parts.pop();
  const blob = new Blob([text]);
  return { path: `${root}/${rel}`, name, dir: parts.join('/'), size: blob.size, modified: Date.UTC(2026, 10, 2), created: null, blob: async () => blob, text: () => blob.text() };
});

/** The refs an import sent before a folder's name was in them: each one's `was`, and no folder said. */
const asBefore = (notebooks) => notebooks.map(({ was, ...nb }) => ({ ...nb, ref: was, notes: nb.notes.map(({ was: old, ...note }) => ({ ...note, ref: old })) }));

/** A folder brought as the page brings it (a dry run, then the import): `before`, as it was brought before such refs. */
async function bringFolder(user, root, files, { before = false } = {}) {
  const api = { post: async (url, body) => importNotes(user, body) };
  const found = await readMarkdownFolder(folderOf(root, files), { app: 'obsidian', labels: { notebook: 'Obsidian' } });
  const notebooks = before ? asBefore(found.notebooks) : found.notebooks;
  const base = { source: 'obsidian', import_id: runId(), ...(before ? {} : { folder: found.folder }) };
  const dry = await dryRun(api, base, notebooks);
  return runImport(api, base, notebooks, [], { room: dry.room });
}

/** What is in a person's notebooks: "Notebook: title", their notebooks' groups apart. */
const shelf = (user) => all(`SELECT nb.name AS notebook, n.title FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
  WHERE nb.owner_id = ? AND nb.is_inbox = 0 AND n.deleted_at IS NULL ORDER BY nb.name, n.title`, user.id).map((row) => `${row.notebook}: ${row.title}`);

const GARDEN = { 'README.md': '# Read me\n\nThe garden.', 'Ideas.md': 'Plant tulips.', 'Daily/2026-01-01.md': 'Sunny.' };
const WORK = { 'README.md': '# Read me\n\nThe office.', 'Daily/2026-01-01.md': 'Team meeting.' };

test('Two folders with notes at the same places are two: none is taken for the other\'s, none goes in its notebooks', async () => {
  const user = person();
  assert.deepEqual(await bringFolder(user, 'Garden Vault', GARDEN), { notebooks: 2, notes: 3, skipped: 0, files: 0, pictures: 0, pdfs: 0, filesFailed: 0, filesOver: 0 });
  const work = await bringFolder(user, 'Work Vault', WORK);
  assert.deepEqual([work.notebooks, work.notes, work.skipped], [2, 2, 0]);
  assert.deepEqual(shelf(user), ['Daily: 2026-01-01', 'Daily: 2026-01-01', 'Garden Vault: Ideas', 'Garden Vault: Read me', 'Work Vault: Read me']);
  const office = get('SELECT n.body, nb.name FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE n.body LIKE ? AND nb.owner_id = ?', '%office%', user.id);
  assert.equal(office.name, 'Work Vault');
  // Each again, with a new note: only that one comes.
  const again = await bringFolder(user, 'Work Vault', { ...WORK, 'Plan.md': 'Q1.' });
  assert.deepEqual([again.notebooks, again.notes, again.skipped], [0, 1, 2]);
  assert.deepEqual([(await bringFolder(user, 'Garden Vault', GARDEN)).notes, shelf(user).length], [0, 6]);
});

test('A folder brought before its name was in the refs comes again without anything twice; another folder still comes whole', async () => {
  const user = person();
  assert.equal((await bringFolder(user, 'Garden Vault', GARDEN, { before: true })).notes, 3);
  // Another folder after it: its README and its day are its own, in notebooks of its own.
  const work = await bringFolder(user, 'Work Vault', WORK);
  assert.deepEqual([work.notebooks, work.notes, work.skipped], [2, 2, 0]);
  // The first folder again, its notebook renamed since: what came before is known, only the new note comes, where its folder's went.
  run("UPDATE notebooks SET name = 'Garden' WHERE owner_id = ? AND name = 'Garden Vault'", user.id);
  const garden = await bringFolder(user, 'Garden Vault', { ...GARDEN, 'Seeds.md': 'Order bulbs.' });
  assert.deepEqual([garden.notebooks, garden.notes, garden.skipped], [0, 1, 3]);
  assert.deepEqual(shelf(user), ['Daily: 2026-01-01', 'Daily: 2026-01-01', 'Garden: Ideas', 'Garden: Read me', 'Garden: Seeds', 'Work Vault: Read me']);
  // From then on its new refs are enough: the old ones count no more, in any run.
  const later = await bringFolder(user, 'Garden Vault', { ...GARDEN, 'Seeds.md': 'Order bulbs.', 'Daily/2026-01-02.md': 'Rain.' });
  assert.deepEqual([later.notebooks, later.notes, later.skipped], [0, 1, 4]);
  assert.deepEqual(shelf(user), ['Daily: 2026-01-01', 'Daily: 2026-01-01', 'Daily: 2026-01-02', 'Garden: Ideas', 'Garden: Read me', 'Garden: Seeds', 'Work Vault: Read me']);
  const rain = get(`SELECT g.name FROM notes n JOIN notes_notebook_groups ng ON ng.notebook_id = n.notebook_id JOIN notes_groups g ON g.id = ng.group_id
    WHERE n.title = '2026-01-02' AND n.created_by = ?`, user.id);
  assert.equal(rain.name, 'Garden Vault', 'in the Daily the folder brought before');
});

test('A folder brought before such refs, brought again a request at a time: each request knows the notes of the one before', async () => {
  const user = person();
  const files = { 'Daily/2026-01-01.md': 'Sunny.', 'Daily/2026-01-02.md': 'Rain.', 'Home.md': 'Start here.' };
  await bringFolder(user, 'Garden Vault', files, { before: true });
  const found = await readMarkdownFolder(folderOf('Garden Vault', files), { app: 'obsidian', labels: { notebook: 'Obsidian' } });
  const daily = found.notebooks.find((nb) => nb.name === 'Daily');
  const base = { source: 'obsidian', import_id: runId(), folder: found.folder, dry_run: false };
  // A notebook too big for one request goes in pieces, one notebook in each (bundle.js pieces).
  const first = importNotes(user, { ...base, notebooks: [{ ...daily, notes: daily.notes.slice(0, 1) }] });
  const second = importNotes(user, { ...base, notebooks: [{ ...daily, notes: daily.notes.slice(1) }] });
  assert.deepEqual([first.counts.notes, first.skipped.notes, second.counts.notes, second.skipped.notes], [0, 1, 0, 1]);
  assert.equal(first.notebooks[0].id, second.notebooks[0].id);
  assert.equal(shelf(user).length, 3);
});

