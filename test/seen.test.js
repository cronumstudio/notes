/**
 * Lists, tags, notebooks and search start from what the person reaches, a query per kind for a
 * page (0.102.0). They must answer exactly what
 * the queries of before answered: those are written out here, as they were, and both are asked the
 * same of a database with notebooks shared by person and by group (one the group's owner only
 * keeps there, which a group doesn't pass on), notes shared one by one (accepted or not, one in a
 * notebook in the trash), offers to an address without an account, the trash, tags, pinned notes
 * and notes saved at the same moment. The queries of before are those of 0.99.0 (with
 * these fixes: the shared marks count offers to addresses, the trash is reached through notebooks only).
 *
 *   npm test (node --test test/seen.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-seen-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts, database, all, get, run, tx } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { titleOf, plainText } = await import('../server/suite/web/markdown.js');
const { VISIBLE, NOTE_VISIBLE, seenBy, noteSeenBy, SEEN_NOTEBOOKS, SEEN_NOTES } = store;

/* ------------------------------- the database ------------------------------ */

let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (list) => list[Math.floor(rnd() * list.length)];
const WORDS = ['budget', 'client', 'meeting', 'plan', 'idea', 'garden', 'recipe', 'travel', 'report', 'review', 'kale', 'kayak', 'karma'];
const sentence = (n) => Array.from({ length: n }, () => pick(WORDS)).join(' ');
const bodies = [
  () => `# ${sentence(3)}\n\n${sentence(12)}.`,
  () => `\n\n&nbsp;\n## ${sentence(2)}\n- [ ] ${sentence(4)}\n- **${sentence(2)}** [link](https://example.com)\n\n> ${sentence(30)}`,
  () => `${sentence(2)}`,
  () => '',
  () => `# ${sentence(2)}\n${'x'.repeat(700)} ${sentence(40)}\n${sentence(400)}`,
  () => `| a | b |\n|---|---|\n| ${sentence(2)} | ${sentence(2)} |\n\n\`\`\`\n${sentence(5)}\n\`\`\``,
];

const people = ['ana', 'ben', 'cy', 'dee', 'eli', 'fay'].map((name) => accounts.create({ username: name, email: `${name}@example.com` }, { quiet: true }).id);
const [ana, ben, cy, dee, eli, fay] = people;
const at = (h) => new Date(Date.UTC(2026, 10, 1, h)).toISOString();

tx(() => {
  const notebook = (owner, name, deleted = null) => run(`INSERT INTO notebooks (owner_id, name, is_inbox, sort_order, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, owner, name, name ? 0 : 1, name ? Math.floor(rnd() * 3) : -1, at(0), at(0), deleted).lastInsertRowid;
  const numbers = new Map();
  const note = (nb, by, { deleted = false, same = false } = {}) => {
    const number = (numbers.get(nb) || 0) + 1;
    numbers.set(nb, number);
    // Some alike word for word (conflict copies): they rank the same in a search.
    const body = same ? '# Same client\n\nThe very same client text.' : pick(bodies)();
    // Few distinct moments: many notes saved "at once", as a copy imported is.
    const when = at(Math.floor(rnd() * 6));
    return run(`INSERT INTO notes (notebook_id, number, title, body, pinned, created_by, updated_by, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, nb, number, titleOf(body), body, rnd() < 0.2 ? 1 : 0, by, by,
    at(Math.floor(rnd() * 6)), when, deleted ? at(Math.floor(rnd() * 3) + 7) : null).lastInsertRowid;
  };
  const share = (nb, to, accepted = 1) => run(`INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, created_at)
    VALUES (?, ?, 'edit', ?, ?)`, nb, to, accepted, at(0));
  const shareNote = (id, to, accepted = 1) => run(`INSERT INTO notes_note_shares (note_id, user_id, permission, accepted, created_at)
    VALUES (?, ?, 'view', ?, ?)`, id, to, accepted, at(0));
  const group = (owner, name) => run('INSERT INTO notes_groups (user_id, name, created_at) VALUES (?, ?, ?)', owner, name, at(0)).lastInsertRowid;
  const place = (user, nb, g) => run('INSERT INTO notes_notebook_groups (user_id, notebook_id, group_id) VALUES (?, ?, ?)', user, nb, g);
  const shareGroup = (g, to, accepted = 1) => run(`INSERT INTO notes_group_shares (group_id, user_id, permission, accepted, created_at)
    VALUES (?, ?, 'view', ?, ?)`, g, to, accepted, at(0));
  const tag = (user, id, name) => {
    run('INSERT OR IGNORE INTO tags (user_id, name) VALUES (?, ?)', user, name);
    run('INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)', id, get('SELECT id FROM tags WHERE user_id = ? AND name = ?', user, name).id);
  };

  const books = new Map(people.map((p) => [p, [notebook(p, ''), notebook(p, `Work ${p}`), notebook(p, `Home ${p}`)]]));
  const gone = new Map(people.map((p) => [p, notebook(p, `Old ${p}`, at(8))]));
  const notes = [];
  for (const p of people) {
    for (const nb of [...books.get(p), gone.get(p)]) {
      for (let i = 0; i < 14; i++) notes.push([note(nb, p, { deleted: nb === gone.get(p) || rnd() < 0.15, same: i % 5 === 0 }), p]);
    }
  }
  // Ana's Work to Ben (accepted) and Cy (not yet); her Old (in the trash) to Ben.
  share(books.get(ana)[1], ben); share(books.get(ana)[1], cy, 0); share(gone.get(ana), ben);
  // Dee's group Clients, with her Home, her Old and Ana's Work (shared with her: not passed on), to Eli and Fay (not yet).
  share(books.get(ana)[1], dee);
  const clients = group(dee, 'Clients');
  place(dee, books.get(dee)[2], clients); place(dee, gone.get(dee), clients); place(dee, books.get(ana)[1], clients);
  shareGroup(clients, eli); shareGroup(clients, fay, 0);
  // Eli keeps Dee's Home in a group of his own.
  place(eli, books.get(dee)[2], group(eli, 'Mine'));
  // Notes one by one: accepted, not yet, one in a notebook in the trash, one already reached otherwise.
  const of = (p) => notes.filter(([, by]) => by === p).map(([id]) => id);
  shareNote(of(fay)[0], ana); shareNote(of(fay)[1], ana); shareNote(of(fay)[2], ana, 0);
  shareNote(of(cy)[44], ana);   // in Cy's Old
  shareNote(of(ana)[16], ben);  // in Ana's Work, which Ben has
  shareNote(of(fay)[0], cy); shareNote(of(fay)[3], eli);
  // Offers to an address without an account: a notebook, a group no account was given, a note.
  const offer = (column, id, by) => run(`INSERT INTO notes_address_offers (${column}, email, permission, owner_id, invited_by, created_at)
    VALUES (?, 'nobody@example.com', 'view', ?, ?, ?)`, id, by, by, at(0));
  offer('notebook_id', books.get(ben)[2], ben);
  const solo = group(cy, 'Solo');
  place(cy, books.get(cy)[1], solo); offer('group_id', solo, cy);
  offer('note_id', of(eli)[5], eli); offer('note_id', of(cy)[3], cy);
  // A note in the trash shared on its own, tagged by whoever it was shared with: in the trash it
  // reaches them no more, by a tag neither.
  run('UPDATE notes SET deleted_at = ? WHERE id = ?', at(9), of(fay)[4]); shareNote(of(fay)[4], ana);
  tag(ana, of(fay)[4], 'red');
  // Personal tags, on one's own notes and on what one sees.
  for (const [id, by] of notes) {
    if (rnd() < 0.3) tag(by, id, pick(['red', 'Blue', 'green']));
    if (rnd() < 0.15) tag(pick(people), id, pick(['red', 'shared', 'Zed']));
  }
});

/* ---------------------------- the queries of before ---------------------------- */

const oldExcerpt = (body) => {
  const lines = String(body ?? '').split('\n');
  const first = lines.findIndex((l) => titleOf(l));
  const rest = first < 0 ? '' : lines.slice(first + 1).join('\n');
  const text = plainText(rest.slice(0, 4 * store.EXCERPT_MAX)).replace(/\s+/g, ' ').trim();
  return text.length > store.EXCERPT_MAX ? `${text.slice(0, store.EXCERPT_MAX - 1).trimEnd()}…` : text;
};
const oldSummary = (note, userId) => ({
  id: note.id, notebook_id: note.notebook_id, number: note.number, title: note.title, excerpt: oldExcerpt(note.body),
  pinned: Boolean(note.pinned), version: note.version, daily_date: note.daily_date,
  tags: all(`SELECT t.id, t.name, t.color FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
    WHERE nt.note_id = ? AND t.user_id = ? ORDER BY t.name COLLATE NOCASE`, note.id, userId),
  shared: Boolean(get(`SELECT EXISTS (SELECT 1 FROM notes_note_shares WHERE note_id = ?)
      OR EXISTS (SELECT 1 FROM notes_address_offers WHERE note_id = ?) AS shared`, note.id, note.id).shared),
  created_by: note.created_by ? { id: note.created_by } : null,
  created_at: note.created_at, updated_at: note.updated_at, deleted_at: note.deleted_at,
  // Who sent it to the trash: not one of the queries' changes.
  deleted_by: note.deleted_at && note.deleted_by
    ? { id: note.deleted_by, name: ((u) => u.display_name || u.username)(get('SELECT * FROM users WHERE id = ?', note.deleted_by)) } : null,
});
const ORDER = {
  updated: 'n.pinned DESC, n.updated_at DESC, n.id DESC',
  created: 'n.pinned DESC, n.created_at DESC, n.id DESC',
  title: 'n.pinned DESC, n.title COLLATE NOCASE, n.id',
};
function oldList(userId, { notebookId = null, tagId = null, pinned = false, trash = false, sort = 'updated', limit = 200, offset = 0 } = {}) {
  // In the trash through the notebook only (main 0.99.0).
  const byNote = Boolean(tagId) && !trash;
  const where = [byNote ? NOTE_VISIBLE : VISIBLE, trash ? 'n.deleted_at IS NOT NULL' : 'n.deleted_at IS NULL'];
  const params = byNote ? noteSeenBy(userId) : seenBy(userId);
  if (notebookId) { where.push('n.notebook_id = ?'); params.push(notebookId); }
  if (pinned) where.push('n.pinned = 1');
  if (tagId) {
    where.push('EXISTS (SELECT 1 FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = n.id AND t.id = ? AND t.user_id = ?)');
    params.push(tagId, userId);
  }
  const order = trash ? 'n.deleted_at DESC, n.id DESC' : ORDER[sort];
  return all(`SELECT n.* FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
    WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, limit, offset).map((n) => oldSummary(n, userId));
}
function oldNotebook(notebook, userId) {
  const role = store.roleIn(userId, notebook);
  const owned = role === 'owner';
  const viaGroup = owned ? null : get(`SELECT g.id, g.name, gs.permission FROM notes_notebook_groups ng JOIN notes_groups g ON g.id = ng.group_id
    JOIN notes_group_shares gs ON gs.group_id = g.id
    WHERE ng.notebook_id = ? AND ng.user_id = ? AND g.user_id = ? AND gs.user_id = ? AND gs.accepted = 1`,
  notebook.id, notebook.owner_id, notebook.owner_id, userId) ?? null;
  const direct = !owned && Boolean(get('SELECT 1 FROM notebook_shares WHERE notebook_id = ? AND user_id = ? AND accepted = 1', notebook.id, userId));
  const counts = get(`SELECT SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS notes,
      SUM(CASE WHEN deleted_at IS NULL AND pinned = 1 THEN 1 ELSE 0 END) AS pinned FROM notes WHERE notebook_id = ?`, notebook.id);
  const shares = get(`SELECT (SELECT COUNT(*) FROM notebook_shares WHERE notebook_id = ?)
      + (SELECT COUNT(*) FROM notes_address_offers WHERE notebook_id = ?) AS n`, notebook.id, notebook.id).n
    + get(`SELECT COUNT(*) AS n FROM notes_notebook_groups ng WHERE ng.notebook_id = ? AND ng.user_id = ?
      AND (EXISTS (SELECT 1 FROM notes_group_shares gs WHERE gs.group_id = ng.group_id)
        OR EXISTS (SELECT 1 FROM notes_address_offers o WHERE o.group_id = ng.group_id))`, notebook.id, notebook.owner_id).n;
  const place = get('SELECT group_id FROM notes_notebook_groups WHERE user_id = ? AND notebook_id = ?', userId, notebook.id);
  const owner = get('SELECT display_name, username FROM users WHERE id = ?', notebook.owner_id);
  return {
    id: notebook.id, name: notebook.name, is_inbox: Boolean(notebook.is_inbox), color: notebook.color, icon: notebook.icon,
    group_id: place?.group_id ?? viaGroup?.id ?? null, role, shared: shares > 0,
    notes_shared: owned && Boolean(get(`SELECT 1 FROM notes n WHERE n.notebook_id = ?
      AND (EXISTS (SELECT 1 FROM notes_note_shares ns WHERE ns.note_id = n.id)
        OR EXISTS (SELECT 1 FROM notes_address_offers o WHERE o.note_id = n.id)) LIMIT 1`, notebook.id)),
    owner: owned ? null : { id: notebook.owner_id, name: owner ? (owner.display_name || owner.username) : null },
    via: viaGroup && !direct ? { kind: 'group', id: viaGroup.id, name: viaGroup.name } : null,
    note_count: counts.notes || 0, pinned_count: counts.pinned || 0,
    sort_order: notebook.sort_order, created_at: notebook.created_at, updated_at: notebook.updated_at, deleted_at: notebook.deleted_at,
  };
}
const oldNotebooks = (userId) => all(`SELECT nb.* FROM notebooks nb WHERE ${VISIBLE}
  ORDER BY (nb.owner_id = ?) DESC, nb.is_inbox DESC, nb.sort_order, nb.name COLLATE NOCASE, nb.id`, ...seenBy(userId), userId)
  .map((nb) => oldNotebook(nb, userId));
function oldSearch(userId, words, { tag = null, pinned = false, limit = 50 } = {}) {
  const where = [NOTE_VISIBLE, 'n.deleted_at IS NULL'];
  const params = [...noteSeenBy(userId)];
  if (tag) {
    where.push('EXISTS (SELECT 1 FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = n.id AND t.user_id = ? AND t.name = ?)');
    params.push(userId, tag);
  }
  if (pinned) where.push('n.pinned = 1');
  if (!words) {
    // Notes saved at the same moment came in whatever order SQLite's plan of the day gave them
    // (here one way, with a tag the other): now the newest note first, always.
    return all(`SELECT n.* FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE ${where.join(' AND ')}
      ORDER BY n.updated_at DESC, n.id DESC LIMIT ?`, ...params, limit).map((n) => oldSummary(n, userId));
  }
  const fts = words.split(' ').map((w) => (w.length > 1 ? `"${w}"*` : `"${w}"`)).join(' ');
  return all(`SELECT n.*, snippet(notes_fts, 1, ?, ?, '…', 14) AS snippet, bm25(notes_fts, 5.0, 1.0) AS rank
    FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid JOIN notebooks nb ON nb.id = n.notebook_id
    WHERE notes_fts MATCH ? AND ${where.join(' AND ')} ORDER BY rank LIMIT ?`,
  store.MARK_START, store.MARK_END, fts, ...params, limit).map((n) => ({ ...oldSummary(n, userId), snippet: n.snippet }));
}

/* ---------------------------------- the tests ---------------------------------- */

/** As the API and the MCP send them: JSON (rows of node:sqlite have no prototype, objects made here do). */
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)), message);
const ids = (rows) => rows.map((row) => row.id).sort((a, b) => a - b);

test('What the person sees, found from their side, is exactly what VISIBLE and NOTE_VISIBLE say', () => {
  for (const userId of people) {
    assert.deepEqual(ids(all(SEEN_NOTEBOOKS, ...seenBy(userId))),
      ids(all(`SELECT nb.id FROM notebooks nb WHERE ${VISIBLE}`, ...seenBy(userId))));
    assert.deepEqual(ids(all(SEEN_NOTES, ...noteSeenBy(userId))),
      ids(all(`SELECT n.id FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE ${NOTE_VISIBLE}`, ...noteSeenBy(userId))));
  }
  // A notebook shared with Dee that she keeps in her group goes to nobody through it.
  const work = get("SELECT id FROM notebooks WHERE owner_id = ? AND name LIKE 'Work%'", ana).id;
  assert.ok(!all(SEEN_NOTEBOOKS, ...seenBy(eli)).some((row) => row.id === work));
});

test('Every list answers as before: All notes, Pinned, a notebook, a tag, the trash, each sort and page', () => {
  let compared = 0;
  for (const userId of people) {
    const lists = [{}, { pinned: true }, { trash: true }, { sort: 'created' }, { sort: 'title' }, { limit: 7, offset: 5 },
      { sort: 'title', limit: 3, offset: 10 }, { trash: true, limit: 4, offset: 2 }];
    for (const nb of all(`SELECT nb.id FROM notebooks nb WHERE ${VISIBLE}`, ...seenBy(userId))) {
      lists.push({ notebookId: nb.id }, { notebookId: nb.id, pinned: true, sort: 'title' });
    }
    for (const tag of all('SELECT id FROM tags WHERE user_id = ?', userId)) lists.push({ tagId: tag.id }, { tagId: tag.id, trash: true }, { tagId: tag.id, sort: 'created' });
    for (const options of lists) {
      const listed = store.listNotes(userId, options);
      // In the trash each also says whether the person may delete it for good: its notebook's owner
      // only.
      //The rest as before.
      if (options.trash) {
        const own = new Set(all('SELECT id FROM notebooks WHERE owner_id = ?', userId).map((nb) => nb.id));
        for (const row of listed) {
          assert.equal(row.can_purge, own.has(row.notebook_id));
          delete row.can_purge;
        }
      }
      same(listed, oldList(userId, options), `${userId} ${JSON.stringify(options)}`);
      compared += 1;
    }
  }
  assert.ok(compared > 100);
});

test('Tags count as before, and the sidebar’s notebooks are the same, field by field and in order', () => {
  const oldTags = (userId) => all(`SELECT t.id, t.name, t.color, (
      SELECT COUNT(*) FROM note_tags nt JOIN notes n ON n.id = nt.note_id JOIN notebooks nb ON nb.id = n.notebook_id
      WHERE nt.tag_id = t.id AND n.deleted_at IS NULL AND ${NOTE_VISIBLE}) AS count
    FROM tags t WHERE t.user_id = ? ORDER BY t.name COLLATE NOCASE`, ...noteSeenBy(userId), userId);
  for (const userId of people) {
    // Those no note the person sees out of the trash carries aren't listed (tags.test.js).
    same(store.listTags(userId), oldTags(userId).filter((tag) => tag.count > 0));
    same(store.listNotebooks(userId), oldNotebooks(userId));
    const trashed = all('SELECT * FROM notebooks WHERE owner_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC', userId);
    // In the trash, what each holds is every note in it, all there with it (it said «empty»).
    const held = (nb) => get('SELECT COUNT(*) AS n FROM notes WHERE notebook_id = ?', nb.id).n;
    same(store.deletedNotebooks(userId), trashed.map((nb) => ({ ...oldNotebook(nb, userId), note_count: held(nb), can_purge: true })));
    for (const nb of all('SELECT * FROM notebooks')) same(store.serializeNotebook(nb, userId), oldNotebook(nb, userId));
  }
});

test('Search finds the same notes, ranked and cut the same, with the same snippets', () => {
  let found = 0;
  for (const userId of people) {
    for (const words of ['client', 'ka', 'budget plan', 'kayak', 'x', 'garden recipe travel', 'nothing']) {
      const now = store.searchNotes(userId, words);
      same(now, oldSearch(userId, words), `${userId} ${words}`);
      same(store.searchNotes(userId, words, { limit: 3 }), oldSearch(userId, words, { limit: 3 }));
      same(store.searchNotes(userId, `is:pinned ${words}`), oldSearch(userId, words, { pinned: true }));
      found += now.length;
    }
    for (const tag of all('SELECT name FROM tags WHERE user_id = ?', userId)) {
      same(store.searchNotes(userId, `tag:${tag.name} client`), oldSearch(userId, 'client', { tag: tag.name }));
      same(store.searchNotes(userId, `tag:${tag.name}`), oldSearch(userId, null, { tag: tag.name }));
    }
    same(store.searchNotes(userId, 'is:pinned'), oldSearch(userId, null, { pinned: true }));
  }
  assert.ok(found > 50);
});

test('A list’s excerpt is what it was, for every note and for the odd ones', () => {
  const odd = ['', '\n', 'Title', 'Title\n', '\n\n\nTitle\nrest', '&nbsp;\n# T\nbody **bold**', `# T\n${'word '.repeat(400)}`,
    'T\r\nwith\r\nreturns', '   \n\t\nT\n- a\n- b', `# T\n${'é'.repeat(700)}`, '#\n##\nReal\nafter'];
  for (const body of [...odd, ...all('SELECT body FROM notes').map((row) => row.body)]) {
    assert.equal(store.excerptOf(body), oldExcerpt(body), JSON.stringify(body.slice(0, 60)));
    // Again, now from what it keeps.
    assert.equal(store.excerptOf(body), oldExcerpt(body));
  }
});

test('A page of notes, the sidebar and a search take a few queries, whatever their length', () => {
  const { db } = database;
  const prepare = db.prepare;
  let count = 0;
  db.prepare = (sql) => { count += 1; return prepare.call(db, sql); };
  const counted = (fn) => { count = 0; const out = fn(); return { out, count }; };
  try {
    const page = counted(() => store.listNotes(ana, { limit: 500 }));
    assert.ok(page.out.length > 20);
    // The ids, the rows, the tags and the shared marks: not two more per note.
    assert.equal(page.count, 4);
    const notebooks = counted(() => store.listNotebooks(ben));
    assert.ok(notebooks.out.length >= 4);
    // The Inbox's, the ids, and eight for every notebook at once (not six per notebook).
    assert.ok(notebooks.count <= 10, `${notebooks.count}`);
    assert.equal(counted(() => store.searchNotes(ana, 'client')).count, 5);
  } finally {
    db.prepare = prepare;
  }
});
