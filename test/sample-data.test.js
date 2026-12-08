/**
 * Notes' part of Cronum Work's sample data (server/sample-data.js), called as the host calls it
 * (suite-core sample-data.js): each in a transaction of its own, in the person's zone. Each of the
 * two examples (`cafe`, `app`) makes a notebook with four notes written over the past days and a
 * tag on each, in the person's language; taking it away deletes all of it for good, the trash
 * included, also what the person changed or added in it, and nothing of theirs outside it. Whoever
 * it was shared with hears it gone. The notes' texts read back from the editor's Markdown as they
 * are written, in every language.
 *
 *   npm test (node --test test/sample-data.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A database of its own, made when the server's modules are imported, with the hosted catalog:
// Free has a cap on notebooks the example must not trip on.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-sample-'));
Object.assign(process.env, { DATA_DIR, PLANS: 'cronum-work', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { db, suite, all, get, run, tx, accounts } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { createModule } = await import('../server/module.js');
const { sampleData: sampleDataItself } = await import('../server/sample-data.js');
const { ownership } = await import('../server/ownership.js');
const { day } = await import('../server/day.js');
const { inZoneOf, todayFor, addDays, dayIn } = await import('../server/suite/time.js');
const { titleOf, plainText } = await import('../server/suite/web/markdown.js');

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LANGUAGES = ['en', 'es', 'fr', 'de', 'it'];
const catalog = Object.fromEntries(LANGUAGES.map((lang) => [lang,
  JSON.parse(readFileSync(path.join(ROOT, 'public', 'i18n', `${lang}.json`), 'utf8'))]));

/** What a text holds, as Markdown writes it. */
const HEADING = /^## .+$/m;
const BOLD = /\*\*[^*\n]+\*\*/;
const QUOTE = /^> .+$/m;
const ORDERED = /^1\. .+$/m;
const TICKED = /^- \[x\] .+$/m;
const OPEN = /^- \[ \] .+$/m;

/**
 * The two stories, as the example is to be: the notebook (its name's key, icon, colour, made how many
 * days ago) and its notes in the order they were written, each with its tag, its anchor, the days
 * ago it was written, and what its text holds.
 */
const STORIES = {
  cafe: {
    notebook: 'sample.cafe.notebook', icon: '☕', color: '#8a6a45', daysAgo: 6,
    notes: [
      { key: 'sample.cafe.note.meeting', tag: 'sample.cafe.tag.works', anchor: 'works', daysAgo: 6, holds: [HEADING, BOLD, TICKED, OPEN] },
      { key: 'sample.cafe.note.tasting', tag: 'sample.cafe.tag.suppliers', anchor: 'coffee', daysAgo: 4, holds: [HEADING, BOLD, TICKED, OPEN] },
      { key: 'sample.cafe.note.social', tag: 'sample.cafe.tag.brand', anchor: 'social', daysAgo: 2, holds: [BOLD, ORDERED] },
      { key: 'sample.cafe.note.menu', tag: 'sample.cafe.tag.menu', anchor: 'menu', daysAgo: 1, pinned: true, holds: [HEADING, BOLD, QUOTE] },
    ],
  },
  app: {
    notebook: 'sample.app.notebook', icon: '📱', color: '#2564cf', daysAgo: 10,
    notes: [
      { key: 'sample.app.note.scope', tag: 'sample.app.tag.product', anchor: 'scope', daysAgo: 10, pinned: true, holds: [HEADING, BOLD, TICKED, OPEN, QUOTE] },
      { key: 'sample.app.note.ideas', tag: 'sample.app.tag.marketing', anchor: 'launch', daysAgo: 5, holds: [BOLD, ORDERED] },
      { key: 'sample.app.note.betaMeeting', tag: 'sample.app.tag.beta', anchor: 'beta', daysAgo: 2, holds: [HEADING, BOLD, TICKED, OPEN] },
      { key: 'sample.app.note.releaseNotes', tag: 'sample.app.tag.launch', anchor: 'release-notes', daysAgo: 1, holds: [HEADING, BOLD] },
    ],
  },
};
const EXAMPLES = Object.keys(STORIES);
const keysOf = (story) => [story.notebook, ...story.notes.map((n) => n.key), ...story.notes.map((n) => n.tag)];

const { sampleData } = createModule();

// Every live notice, to see that what changed is told as the module's own changes tell it.
const notices = [];
const publish = suite.live.publish;
suite.live.publish = (notice) => {
  notices.push(notice);
  return publish.call(suite.live, notice);
};
const toldTo = (userId) => notices.filter((n) => (n.audience || []).includes(userId));

// Whoever hears by push and email that something of theirs went (ownership.js tellGone), kept here.
const gone = [];
ownership.tellGone = async (notice) => {
  gone.push(notice);
  return 1;
};

const ZONE = 'Europe/Madrid';
let people = 0;
const person = (name = 'someone') => {
  const username = `${name}${(people += 1)}`;
  const user = accounts.create({ username, password: `${username}-secret-1`, email: `${username}@example.com`, emailVerified: true });
  run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ tz: ZONE }), user.id);
  return get('SELECT * FROM users WHERE id = ?', user.id);
};

/** As the host seeds: in the person's zone, in a transaction, with their today. */
const seed = (user, example, locale = 'es') => inZoneOf(user, () => tx(() =>
  sampleData.seed({ user, userId: user.id, locale, today: todayFor(user), example })));

/** As the host removes: what the seed made, with the ids as it keeps them (text). */
const remove = (user, items) => inZoneOf(user, () => tx(() => sampleData.remove({
  user, userId: user.id, items: items.map((item) => ({ type: item.type, id: String(item.id) })),
})));

const of = (items, type) => items.filter((item) => item.type === type);
const keys = (list) => list.map((item) => `${item.type}:${item.id}`).sort();
const all9 = (made) => keys(made.items.map((i) => ({ type: i.type, id: String(i.id) })));
const noteRow = (id) => get('SELECT * FROM notes WHERE id = ?', Number(id));
const sampleNotes = (made) => of(made.items, 'note').map((item) => noteRow(item.id));
const notebookOf = (made) => get('SELECT * FROM notebooks WHERE id = ?', Number(of(made.items, 'notebook')[0].id));
/** A note of the story by its anchor (each note is one). */
const noteAt = (made, spec) => noteRow(made.anchors[spec.anchor].id);

/** The hour (0–23) an instant is at in the zone. */
const hourIn = (at) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', hourCycle: 'h23' }).format(new Date(at)));

/** Everything an account has in Notes, to compare before and after. */
function everything(userId) {
  return {
    notebooks: all('SELECT * FROM notebooks WHERE owner_id = ? ORDER BY id', userId),
    notes: all(`SELECT n.* FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE nb.owner_id = ? ORDER BY n.id`, userId),
    tags: all('SELECT * FROM tags WHERE user_id = ? ORDER BY id', userId),
    noteTags: all(`SELECT nt.* FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE t.user_id = ? ORDER BY nt.note_id, nt.tag_id`, userId),
    versions: all(`SELECT v.* FROM note_versions v JOIN notes n ON n.id = v.note_id JOIN notebooks nb ON nb.id = n.notebook_id
      WHERE nb.owner_id = ? ORDER BY v.id`, userId),
    files: all(`SELECT f.* FROM note_files f JOIN notes n ON n.id = f.note_id JOIN notebooks nb ON nb.id = n.notebook_id
      WHERE nb.owner_id = ? ORDER BY f.id`, userId),
  };
}

/** A word of a note to look it up by: the longest of its title. */
const wordOf = (note) => note.title.split(/\s+/).sort((a, b) => b.length - a.length)[0];

/** The search index's rows for a word, and its own check of itself. */
const indexed = (word) => all('SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?', `"${word}"`).map((r) => r.rowid);
const indexIsSound = () => {
  run("INSERT INTO notes_fts(notes_fts) VALUES ('integrity-check')");
  return true;
};

/** What of the example is still there, by type. */
const left = (made) => ({
  notebook: of(made.items, 'notebook').filter((i) => get('SELECT 1 AS x FROM notebooks WHERE id = ?', Number(i.id))).length,
  notes: of(made.items, 'note').filter((i) => noteRow(i.id)).length,
  tags: of(made.items, 'tag').filter((i) => get('SELECT 1 AS x FROM tags WHERE id = ?', Number(i.id))).length,
});
const NOTHING = { notebook: 0, notes: 0, tags: 0 };

/** A file as uploads keeps it, on the disk, with its row. */
function fileOn(note, user, name) {
  const relative = `${user.id}/${name}`;
  const absolute = suite.uploads.resolve(relative);
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, Buffer.alloc(64, 7));
  run(`INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at) VALUES (?, ?, ?, 'image/jpeg', 64, ?, ?)`,
    note.id, relative, name, user.id, new Date().toISOString());
  return absolute;
}

test('the module gives the host its sample data, and an example it doesn\'t have is refused, making nothing', () => {
  assert.equal(sampleData, sampleDataItself);
  assert.equal(typeof sampleData.seed, 'function');
  assert.equal(typeof sampleData.remove, 'function');
  const user = person('nobody');
  for (const example of [undefined, null, '', 'shop', 'Cafe', 'constructor', '__proto__', 'toString']) {
    assert.throws(() => seed(user, example), TypeError, String(example));
  }
  assert.deepEqual(everything(user.id).notebooks, []);
  assert.deepEqual(everything(user.id).tags, []);
});

for (const example of EXAMPLES) {
  const story = STORIES[example];
  const pinned = story.notes.find((n) => n.pinned);

  test(`${example}: seeding in Spanish makes a notebook past the plan's cap, four notes written over the past days, a tag on each`, () => {
    const eva = person('eva');
    // Her own things first, and her Free plan's ten notebooks all used.
    const ownNote = store.createNote(eva.id, { body: '# Groceries\n\n- [ ] bread', tags: ['home'] });
    for (let i = 1; i <= 10; i++) store.createNotebook(eva.id, { name: `Mine ${i}` });
    assert.throws(() => store.createNotebook(eva.id, { name: 'One more' }), (err) => err.status === 402 && err.code === 'plan_limit');
    const before = everything(eva.id);
    const today = todayFor(eva);
    notices.length = 0;

    const made = seed(eva, example);
    assert.ok(made && typeof made.then !== 'function', 'synchronous');

    // What it says it made: the notebook, four notes, four tags (none of hers had those names), no stamps.
    assert.equal(of(made.items, 'notebook').length, 1);
    assert.equal(of(made.items, 'note').length, 4);
    assert.equal(of(made.items, 'tag').length, 4);
    assert.equal(made.items.length, 9);
    for (const item of made.items) assert.deepEqual(Object.keys(item).sort(), ['id', 'type']);

    // The notebook: its name from the catalog, its icon, the kit's colour, hers, made days ago.
    const notebook = notebookOf(made);
    const es = catalog.es;
    assert.equal(notebook.name, es[story.notebook]);
    assert.equal(notebook.icon, story.icon);
    assert.equal(notebook.color, story.color);
    assert.equal(notebook.owner_id, eva.id);
    assert.equal(notebook.is_inbox, 0);
    assert.equal(notebook.deleted_at, null);
    assert.equal(dayIn(ZONE, notebook.created_at), addDays(today, -story.daysAgo));
    // It is past her cap now, as the example fits any account, and her next one is still refused.
    assert.equal(store.ownNotebooksOf(eva.id), 11);
    assert.throws(() => store.createNotebook(eva.id, { name: 'One more' }), (err) => err.code === 'plan_limit');

    // The notes: in it, numbered in the order they were written, each its text from the catalog.
    const notes = sampleNotes(made);
    assert.deepEqual(notes.map((n) => n.notebook_id), [notebook.id, notebook.id, notebook.id, notebook.id]);
    for (const [i, spec] of story.notes.entries()) {
      const note = noteAt(made, spec);
      assert.equal(note.number, i + 1, spec.key);
      assert.equal(note.body, es[spec.key], spec.key);
      // The title is its first heading's words.
      assert.equal(note.title, titleOf(es[spec.key]));
      assert.equal(note.title, es[spec.key].split('\n')[0].replace(/^# /, ''));
      assert.equal(note.pinned, spec.pinned ? 1 : 0, spec.key);
      assert.equal(note.created_by, eva.id);
      assert.equal(note.updated_by, eva.id);
      assert.equal(note.version, 1);
      assert.equal(note.deleted_at, null);
      assert.equal(note.daily_date, null);
      // Written that day, at a time of the day, and not touched since.
      assert.equal(note.created_at, note.updated_at);
      assert.equal(dayIn(ZONE, note.created_at), addDays(today, -spec.daysAgo), spec.key);
      assert.ok(hourIn(note.created_at) >= 8 && hourIn(note.created_at) <= 20, `${spec.key} at ${note.created_at}`);
      assert.match(note.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      assert.ok(note.created_at > notebook.created_at);
      // What its text holds: headings, bold, lists of both kinds, a quote, checklists with boxes ticked.
      for (const shape of spec.holds) assert.match(note.body, shape, `${spec.key}: ${shape}`);
      // Its tag, hers, named from the catalog, one the example made.
      const tags = all('SELECT t.* FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = ?', note.id);
      assert.deepEqual(tags.map((t) => [t.name, t.user_id]), [[es[spec.tag], eva.id]], spec.key);
      assert.ok(of(made.items, 'tag').some((item) => Number(item.id) === tags[0].id));
      // Its anchor, a note card she may edit.
      assert.deepEqual(made.anchors[spec.anchor], { type: 'note', id: note.id });
      assert.ok(createModule().cards.note.editable(eva, note.id), spec.anchor);
    }
    assert.deepEqual(Object.keys(made.anchors).sort(), story.notes.map((n) => n.anchor).sort());
    // The notebook was last written in when its last note was.
    assert.equal(notebook.updated_at, noteAt(made, story.notes.at(-1)).updated_at);
    assert.equal(notebook.next_note_number, 5);

    // As the app serves it: the text as it is, the title its heading, the list's excerpt without
    // marks, the pinned one at the top of the notebook, then the latest written.
    for (const spec of story.notes) {
      const served = store.getNote(eva.id, noteAt(made, spec).id);
      assert.equal(served.body, es[spec.key]);
      assert.equal(served.title, titleOf(es[spec.key]));
      assert.deepEqual(served.tags.map((t) => t.name), [es[spec.tag]]);
      assert.equal(served.excerpt, store.excerptOf(es[spec.key]));
      assert.doesNotMatch(served.excerpt, /\*\*|^#|\[x\]/);
      assert.ok(plainText(es[spec.key]).includes(served.title));
    }
    const listed = store.listNotes(eva.id, { notebookId: notebook.id }).map((n) => n.id);
    const rest = story.notes.filter((n) => !n.pinned).sort((a, b) => a.daysAgo - b.daysAgo);
    assert.deepEqual(listed, [pinned, ...rest].map((spec) => noteAt(made, spec).id));
    // Searchable by its words, as any note.
    for (const note of notes) assert.ok(store.searchNotes(eva.id, wordOf(note)).some((n) => n.id === note.id), note.title);

    // The evening's summary: none of them written today, each on its day.
    const doneOn = (date) => inZoneOf(eva, () => day.done(eva, { day: date })).map((item) => item.id);
    const ids = notes.map((n) => n.id);
    assert.deepEqual(doneOn(today).filter((id) => ids.includes(id)), []);
    for (const spec of story.notes) assert.deepEqual(doneOn(addDays(today, -spec.daysAgo)), [noteAt(made, spec).id], spec.key);

    // Nothing of hers changed; her tabs heard of the notebook and of the tags.
    const after = everything(eva.id);
    assert.deepEqual(after.notebooks.filter((nb) => nb.id !== notebook.id), before.notebooks);
    assert.deepEqual(after.notes.filter((n) => !ids.includes(n.id)), before.notes);
    assert.deepEqual(noteRow(ownNote.id), before.notes.find((n) => n.id === ownNote.id));
    assert.deepEqual(after.tags.filter((t) => !of(made.items, 'tag').some((i) => Number(i.id) === t.id)), before.tags);
    assert.ok(toldTo(eva.id).some((n) => n.data.notebook_id === notebook.id));
    assert.ok(toldTo(eva.id).some((n) => n.data.tags === true));
  });

  test(`${example}: taking it away right after leaves nothing of it, in the trash neither, and nothing of the account changes`, () => {
    const leo = person('leo');
    const work = store.createNotebook(leo.id, { name: 'Work' });
    store.createNote(leo.id, { notebookId: work.id, body: '# Plan\n\n- [x] one\n- [ ] two', tags: ['clients'] });
    store.createNote(leo.id, { body: '# In the inbox' });
    const trashed = store.createNote(leo.id, { notebookId: work.id, body: '# Old idea' });
    store.deleteNote(leo.id, trashed.id);
    const before = everything(leo.id);

    const made = seed(leo, example);
    const ids = of(made.items, 'note').map((i) => Number(i.id));
    const words = sampleNotes(made).map(wordOf);
    for (const word of words) assert.ok(indexed(word).some((id) => ids.includes(id)), word);
    notices.length = 0;
    const answer = remove(leo, made.items);

    assert.ok(answer && typeof answer.then !== 'function', 'synchronous');
    assert.deepEqual(keys(answer.removed), all9(made));
    assert.deepEqual(left(made), NOTHING);
    // Nothing in the trash: no note, no notebook; no tag links, versions or search rows left behind.
    assert.deepEqual(store.listNotes(leo.id, { trash: true }).map((n) => n.id), [trashed.id]);
    assert.deepEqual(store.deletedNotebooks(leo.id), []);
    assert.equal(get(`SELECT COUNT(*) AS n FROM note_tags WHERE note_id IN (${ids.join(',')})`).n, 0);
    assert.equal(get(`SELECT COUNT(*) AS n FROM note_versions WHERE note_id IN (${ids.join(',')})`).n, 0);
    for (const word of words) assert.deepEqual(indexed(word).filter((id) => ids.includes(id)), [], word);
    assert.ok(indexIsSound());
    // His own things as they were, tags and all.
    assert.deepEqual(everything(leo.id), before);
    assert.deepEqual(store.listTags(leo.id).map((t) => t.name), ['clients']);
    // His tabs heard of the notebook going, and of the tags.
    const notebookId = Number(of(made.items, 'notebook')[0].id);
    assert.ok(toldTo(leo.id).some((n) => n.data.notebook_id === notebookId && n.data.note_id == null));
    assert.ok(toldTo(leo.id).some((n) => n.data.tags === true));

    // Asked again, what is gone counts as removed, and nothing else goes.
    const again = remove(leo, made.items);
    assert.deepEqual(keys(again.removed), all9(made));
    assert.deepEqual(everything(leo.id), before);
  });

  test(`${example}: all of it goes, also what the person changed or added in it, and nothing of theirs outside it`, () => {
    const ana = person('ana');
    const work = store.createNotebook(ana.id, { name: 'Work' });
    const plan = store.createNote(ana.id, { notebookId: work.id, body: '# Plan\n\nours', tags: ['clients'] });
    const made = seed(ana, example);
    const notebook = notebookOf(made);
    const [first, second, third, fourth] = story.notes.map((spec) => noteAt(made, spec));
    // She writes in one note, ticks a box in another as the editor saves it, renames the notebook,
    // adds notes of her own to it (one sent to the trash), moves a note into her own notebook and
    // writes in it there, unpins and retags others, sends one to the trash, puts a picture in one,
    // and puts one of the example's tags on a note of hers outside it.
    const write = (note, body) => store.updateNote(ana.id, note.id, { body, baseVersion: noteRow(note.id).version });
    write(first, `${first.body}\n\nCall back on Monday.`);
    const boxed = [second, third, fourth].find((n) => n.body.includes('- [ ] '));
    write(boxed, boxed.body.replace('- [ ] ', '- [x] '));
    store.updateNotebook(ana.id, notebook.id, { name: 'Ours now', icon: '🌟' });
    const mine = store.createNote(ana.id, { notebookId: notebook.id, body: '# Opening hours', tags: ['schedule'] });
    const mineTrashed = store.createNote(ana.id, { notebookId: notebook.id, body: '# A draft' });
    store.deleteNote(ana.id, mineTrashed.id);
    store.updateNote(ana.id, third.id, { notebookId: work.id });
    write(third, `${noteRow(third.id).body}\n\nMine now.`);
    store.updateNote(ana.id, noteAt(made, pinned).id, { pinned: false });
    store.setNoteTags(ana.id, second.id, ['ideas']);
    store.deleteNote(ana.id, fourth.id);
    const picture = fileOn(second, ana, `${example}-photo.jpg`);
    const keptTag = all('SELECT tag_id FROM note_tags WHERE note_id = ?', fourth.id)[0].tag_id;
    store.setNoteTags(ana.id, plan.id, ['clients', get('SELECT name FROM tags WHERE id = ?', keptTag).name]);
    assert.ok(get('SELECT COUNT(*) AS n FROM note_versions WHERE note_id = ?', first.id).n > 0);

    // What of hers is outside the example, as it is now: that is what stays, exactly.
    const exampleNotes = new Set([...of(made.items, 'note').map((i) => Number(i.id)), mine.id, mineTrashed.id]);
    const now = everything(ana.id);
    const outside = {
      notebooks: now.notebooks.filter((nb) => nb.id !== notebook.id),
      notes: now.notes.filter((n) => !exampleNotes.has(n.id)),
      tags: now.tags.filter((t) => !of(made.items, 'tag').some((i) => Number(i.id) === t.id) || t.id === keptTag),
      noteTags: now.noteTags.filter((nt) => !exampleNotes.has(nt.note_id)),
      versions: now.versions.filter((v) => !exampleNotes.has(v.note_id)),
      files: now.files.filter((f) => !exampleNotes.has(f.note_id)),
    };
    assert.deepEqual(outside.notes.map((n) => n.id), [plan.id]);

    const { removed } = remove(ana, made.items);
    // Everything it made is gone but the tag she put on a note of hers; with it, her notes in it.
    assert.deepEqual(keys(removed), keys(made.items.filter((i) => !(i.type === 'tag' && i.id === keptTag))
      .map((i) => ({ type: i.type, id: String(i.id) }))));
    assert.deepEqual(left(made), { notebook: 0, notes: 0, tags: 1 });
    for (const id of exampleNotes) assert.equal(noteRow(id), undefined, `note ${id}`);
    assert.equal(existsSync(picture), false);
    assert.deepEqual(store.listNotes(ana.id, { trash: true }), []);
    assert.deepEqual(store.deletedNotebooks(ana.id), []);
    assert.ok(indexIsSound());
    // Hers outside it as they were: her notebook, her note with both its tags, her own tags.
    assert.deepEqual(everything(ana.id), outside);
    assert.deepEqual(store.getNote(ana.id, plan.id).tags.map((t) => t.id).sort(),
      [get('SELECT id FROM tags WHERE user_id = ? AND name = ?', ana.id, 'clients').id, keptTag].sort());
    assert.ok(get('SELECT 1 AS x FROM tags WHERE user_id = ? AND name = ?', ana.id, 'ideas'));
  });

  test(`${example}: shared, it goes for whoever had it too, and they hear it as when its owner deletes it`, () => {
    const owner = person('owner');
    const partner = person('partner');
    const reader = person('reader');
    const offered = person('offered');
    const made = seed(owner, example);
    const notebook = notebookOf(made);
    const alone = noteAt(made, story.notes[0]);
    // The notebook shared with a partner, who writes a note in it; one note shared on its own with a
    // reader; the notebook offered to someone who hasn't accepted it.
    store.shareNotebook(owner.id, notebook.id, { email: partner.email, permission: 'edit' });
    store.acceptShare(partner.id, notebook.id);
    const theirs = store.createNote(partner.id, { notebookId: notebook.id, body: '# From the partner' });
    store.shareNote(owner.id, alone.id, { email: reader.email, permission: 'view' });
    store.acceptNoteShare(reader.id, alone.id);
    store.shareNotebook(owner.id, notebook.id, { email: offered.email, permission: 'view' });
    const partnersOwn = store.createNote(partner.id, { body: '# Partner, elsewhere' });
    gone.length = 0;
    notices.length = 0;

    const { removed } = remove(owner, made.items);
    assert.deepEqual(keys(removed), all9(made));
    assert.deepEqual(left(made), NOTHING);
    assert.equal(noteRow(theirs.id), undefined);
    assert.throws(() => store.getNote(partner.id, alone.id), (err) => err.status === 404);
    assert.throws(() => store.getNote(reader.id, alone.id), (err) => err.status === 404);
    assert.equal(get('SELECT COUNT(*) AS n FROM notebook_shares WHERE notebook_id = ?', notebook.id).n, 0);
    // The partner hears of the notebook, the reader of their note, the one offered sees it go; and
    // every tab of theirs and the owner's repaints.
    assert.deepEqual(gone.map((n) => [n.kind, n.audience, n.actorId]).sort(),
      [['note', [reader.id], owner.id], ['notebook', [partner.id], owner.id]].sort());
    assert.equal(gone.find((n) => n.kind === 'notebook').name, notebook.name);
    assert.ok(toldTo(offered.id).some((n) => n.data.invitations === true));
    for (const user of [owner, partner, reader]) assert.ok(toldTo(user.id).some((n) => n.data.notebook_id === notebook.id), user.username);
    // What the partner has elsewhere is theirs, untouched.
    assert.ok(noteRow(partnersOwn.id));
  });

  test(`${example}: the notebook sent to the trash with its notes goes for good with them, telling no one again`, () => {
    const kai = person('kai');
    const partner = person('partner');
    const made = seed(kai, example);
    store.shareNotebook(kai.id, notebookOf(made).id, { email: partner.email, permission: 'edit' });
    store.acceptShare(partner.id, notebookOf(made).id);
    store.deleteNotebook(kai.id, notebookOf(made).id);
    assert.equal(store.deletedNotebooks(kai.id).length, 1);
    gone.length = 0;
    const { removed } = remove(kai, made.items);
    assert.deepEqual(keys(removed), all9(made));
    assert.deepEqual(left(made), NOTHING);
    assert.deepEqual(store.deletedNotebooks(kai.id), []);
    assert.deepEqual(store.purgeableOf(kai.id), { notes: 0, notebooks: 0 });
    // They heard it when it went to the trash.
    assert.deepEqual(gone, []);
  });

  test(`${example}: a tag of that name the person had is used, not the example's, and stays when it goes`, () => {
    const noa = person('noa');
    const spec = story.notes[0];
    // Spelt otherwise: tags are one whatever the case.
    const hers = store.createNote(noa.id, { body: '# Lunch ideas', tags: [catalog.es[spec.tag].toUpperCase()] });
    const tag = get('SELECT * FROM tags WHERE user_id = ?', noa.id);
    const made = seed(noa, example);
    assert.equal(of(made.items, 'tag').length, 3);
    assert.ok(!of(made.items, 'tag').some((i) => Number(i.id) === tag.id));
    assert.deepEqual(all('SELECT tag_id FROM note_tags WHERE note_id = ?', noteAt(made, spec).id).map((r) => r.tag_id), [tag.id]);
    assert.equal(get('SELECT COUNT(*) AS n FROM tags WHERE user_id = ?', noa.id).n, 4);

    remove(noa, made.items);
    assert.deepEqual(left(made), NOTHING);
    assert.deepEqual(get('SELECT * FROM tags WHERE id = ?', tag.id), tag);
    assert.deepEqual(store.getNote(noa.id, hers.id).tags.map((t) => t.id), [tag.id]);
  });

  test(`${example}: every language takes each of its texts from its own catalog`, () => {
    const prefix = `sample.${example}.`;
    const sampleKeys = (lang) => Object.keys(catalog[lang]).filter((key) => key.startsWith(prefix));
    for (const lang of LANGUAGES) {
      assert.deepEqual(sampleKeys(lang), sampleKeys('en'), `${lang}: the same keys, in the same order`);
      for (const key of keysOf(story)) assert.ok(typeof catalog[lang][key] === 'string' && catalog[lang][key].trim(), `${lang}: ${key}`);
    }
    assert.deepEqual([...sampleKeys('en')].sort(), [...keysOf(story)].sort());
    for (const lang of LANGUAGES) {
      const user = person(`reader-${lang}-`);
      const t = catalog[lang];
      const made = seed(user, example, lang);
      assert.equal(notebookOf(made).name, t[story.notebook], lang);
      for (const spec of story.notes) {
        const note = noteAt(made, spec);
        assert.equal(note.body, t[spec.key], `${lang}: ${spec.key}`);
        assert.equal(note.title, titleOf(t[spec.key]));
        assert.deepEqual(store.getNote(user.id, note.id).tags.map((tag) => tag.name), [t[spec.tag]], `${lang}: ${spec.tag}`);
      }
      remove(user, made.items);
      assert.deepEqual(left(made), NOTHING, lang);
    }
  });
}

test('the catalogs hold the two examples\' texts and nothing else under sample., the café\'s first', () => {
  for (const lang of LANGUAGES) {
    const sample = Object.keys(catalog[lang]).filter((key) => key.startsWith('sample.'));
    const cafe = keysOf(STORIES.cafe);
    assert.deepEqual(sample.slice(0, cafe.length).sort(), [...cafe].sort(), `${lang}: the café's first`);
    assert.deepEqual(sample.slice(cafe.length).sort(), [...keysOf(STORIES.app)].sort(), `${lang}: then the app's`);
    // All together, one after the other, as in every language.
    const at = Object.keys(catalog[lang]).indexOf(sample[0]);
    assert.deepEqual(Object.keys(catalog[lang]).slice(at, at + sample.length), sample, lang);
    assert.deepEqual(sample, Object.keys(catalog.en).filter((key) => key.startsWith('sample.')), lang);
  }
});

test('two people seeding at once, one example each: each has their own, and neither\'s removal touches the other\'s', () => {
  const one = person('one');
  const two = person('two');
  const first = seed(one, 'cafe');
  const second = seed(two, 'app', 'en');
  // Each sees only theirs.
  const seenBy = (user, made) => sampleNotes(made).filter((n) => {
    try { store.getNote(user.id, n.id); return true; } catch { return false; }
  }).length;
  assert.equal(seenBy(one, first), 4);
  assert.equal(seenBy(one, second), 0);
  assert.equal(seenBy(two, second), 4);
  assert.equal(seenBy(two, first), 0);
  for (const item of of(first.items, 'tag')) assert.equal(get('SELECT user_id FROM tags WHERE id = ?', Number(item.id)).user_id, one.id);
  for (const item of of(second.items, 'tag')) assert.equal(get('SELECT user_id FROM tags WHERE id = ?', Number(item.id)).user_id, two.id);
  // The other's items, given by mistake, remove nothing: they are not theirs.
  const before = everything(one.id);
  assert.deepEqual(remove(two, first.items).removed, []);
  assert.deepEqual(everything(one.id), before);
  // Their own go, and the other's stay as they were.
  remove(one, first.items);
  assert.deepEqual(left(first), NOTHING);
  assert.deepEqual(left(second), { notebook: 1, notes: 4, tags: 4 });
  remove(two, second.items);
  assert.deepEqual(left(second), NOTHING);
});

test('what became someone else\'s stays theirs: a note moved into another\'s notebook', () => {
  const ivo = person('ivo');
  const host = person('host');
  const theirs = store.createNotebook(host.id, { name: 'Shared plans' });
  store.shareNotebook(host.id, theirs.id, { email: ivo.email, permission: 'edit' });
  store.acceptShare(ivo.id, theirs.id);
  const made = seed(ivo, 'app');
  const moved = noteAt(made, STORIES.app.notes[1]);
  store.updateNote(ivo.id, moved.id, { notebookId: theirs.id });
  assert.equal(noteRow(moved.id).notebook_id, theirs.id);
  const { removed } = remove(ivo, made.items);
  assert.ok(!removed.some((i) => i.type === 'note' && Number(i.id) === moved.id));
  assert.equal(noteRow(moved.id).notebook_id, theirs.id);
  assert.deepEqual(left(made), { notebook: 0, notes: 1, tags: 1 });
});

/*
 * The editor (public/js/editor.js) keeps a note as Tiptap writes it: a text written otherwise would
 * be rewritten whole the first time a box in it is ticked. Tiptap's bundle runs without a page (no
 * element), with the parts of the editor that write Markdown: the StarterKit as the editor sets it,
 * its paragraph that writes an empty line as &nbsp;, its code block, task lists that nest, tables,
 * inline pictures and the Markdown extension. (What needs a page, the placeholder and the links'
 * addresses, writes nothing.)
 */
const { Editor, StarterKit, TaskList, TaskItem, TableKit, Image, CodeBlock, Markdown } = await import('../public/vendor/tiptap.js');
const NotesParagraph = StarterKit.config.addExtensions.call({ options: {} })
  .find((extension) => extension.name === 'paragraph')
  .extend({
    renderMarkdown(node, helpers, context) {
      if (context?.parentType === 'doc' && !node.content?.length) return '&nbsp;';
      return this.parent(node, helpers, context);
    },
  });
const editorOf = (body) => new Editor({
  element: null,
  extensions: [
    StarterKit.configure({ underline: false, trailingNode: false, codeBlock: false, paragraph: false }),
    NotesParagraph, CodeBlock, TaskList, TaskItem.configure({ nested: true }), TableKit.configure({ table: { resizable: false } }),
    Image.configure({ inline: true, allowBase64: false }), Markdown,
  ],
  content: body,
  contentType: 'markdown',
});

test('every language\'s notes of both examples read back from the editor as they are written, and a box ticked there changes only its line', () => {
  for (const lang of LANGUAGES) {
    for (const spec of [...STORIES.cafe.notes, ...STORIES.app.notes]) {
      const body = catalog[lang][spec.key];
      const editor = editorOf(body);
      assert.equal(editor.getMarkdown(), body, `${lang}: ${spec.key} as the editor writes it`);
      // Each box turned the other way, as a tap does: only its line changes.
      const boxes = [];
      editor.state.doc.descendants((node, pos) => { if (node.type.name === 'taskItem') boxes.push(pos); });
      assert.equal(boxes.length > 0, spec.holds.includes(OPEN), `${lang}: ${spec.key} has boxes`);
      for (const pos of boxes) {
        const was = editor.getMarkdown().split('\n');
        editor.chain().command(({ tr }) => {
          const node = tr.doc.nodeAt(pos);
          tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: !node.attrs.checked });
          return true;
        }).run();
        const now = editor.getMarkdown().split('\n');
        assert.equal(now.length, was.length);
        const changed = now.filter((line, i) => line !== was[i]);
        assert.equal(changed.length, 1, `${lang}: ${spec.key}`);
        assert.match(changed[0], /^\s*- \[[ x]\] /);
      }
      editor.destroy();
    }
  }
});

test.after(() => {
  try { db.close(); } catch { /* already */ }
  rmSync(DATA_DIR, { recursive: true, force: true });
});
