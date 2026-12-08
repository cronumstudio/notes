/**
 * Notebooks and notes brought in from another app (POST /api/import, api.js): Google Keep (a
 * Takeout) and Evernote (.enex files) first. The browser reads the export the person chose
 * (public/js/import/), turns it into a bundle and sends it here, first to see what would happen
 * (`dry_run: true`) and then for real; a big export a notebook or a piece of one per request,
 * all with the same `import_id`. As Tasks' import of Microsoft To Do (tasks server/import.js).
 *
 *   {
 *     source: 'evernote', import_id: 'b1f…', dry_run: false,
 *     group: { name: 'Evernote' },              // where new notebooks go; none: in no group
 *     folder: 'My vault',                       // the folder chosen, when its name is in the refs
 *     notebooks: [{ ref, was, name, stack, notes: [{   // stack: a group of its own, named after it
 *       ref, was, title, body, created_at, updated_at, pinned, tags: ['…'],
 *     }] }],                                    // was: the ref an older browser sent for it, or none
 *   }
 *
 * → { dry_run, notebooks: [{ ref, id, created }], notes: [{ ref, id }], skipped, counts, limits,
 * room }: the notes made now with their ids, for the browser to upload their pictures and PDFs
 * through the note's own route (POST /api/notes/:id/files) and then name them in the text
 * (POST /api/import/files, linkFiles below); what was left as it was; what was (or would be) made;
 * and, in a dry run, the notes that would come (`notes: [{ ref }]`), what the plan doesn't allow
 * and the room it has.
 *
 * A note's body is Markdown, its title the first line (store.js): the title comes apart and is
 * written as the note's first line, a heading. Where a file goes, the body says `import-file:<ref>`
 * as the link's address, `![photo.jpg](import-file:3f…)`, until linkFiles names the file here.
 *
 * The bundle's shape is checked strictly: a key it doesn't have, or a value of the wrong type,
 * is a mistake of the browser's, and a mistake that goes through quietly loses someone's data.
 * Long texts are cut, not refused: the person can't shorten them in the other app any more; so
 * are tags past what a note takes (TAGS_PER_NOTE), counted.
 *
 * What came in is kept by its id at the source (`ref`, notes_import_refs): a notebook seen again
 * takes the new notes into the one it made, while it is its owner's and out of the trash; a note
 * seen again is left as it is here, even in the trash (restoring it is how it comes back); a
 * notebook not here whose notes all are (its notebook was deleted, say) isn't made again empty. A
 * folder's refs carry its name, so two folders with a note at the same place are two notes; what
 * came before they did is found by its old ref (`was`) once, in the folder's first run with the new
 * ones, and kept under the new ref too (oldRefsCount). Each request is one transaction, with one
 * line in the audit log.
 */
import { createHash } from 'node:crypto';
import { suite, all, get, run, tx, entitlements } from './platform.js';
import { HttpError, badRequest, notFound } from './suite/http.js';
import { titleOf } from './suite/web/markdown.js';
import {
  NAME_MAX, BODY_MAX, TITLE_MAX, TAG_MAX, TAGS_PER_NOTE, GROUPS_MAX, ownNotebooksOf, noteAccess,
} from './store.js';
import { publishNotebook, publishPersonal } from './events.js';
import { fileUrl } from './files.js';

/** Which app a bundle comes from (`google-keep`, `evernote`). */
const SOURCE = /^[a-z][a-z0-9-]{1,31}$/;
/** An id the browser made: the run's, or a notebook's, a note's or a file's at the source (a hash of a long one). */
const REF = /^[\w-]{8,64}$/;
/** The rows that say which groups a source's notebooks go in: no ref a source has can start so (REF). */
const GROUP_REF = ':group';
const stackRef = (name) => `:stack:${name.toLowerCase()}`;
/** The most one request brings. The browser sends a notebook, or a piece of one, at a time. */
const MAX_NOTEBOOKS = 50;
const MAX_NOTES = 2000;

const BUNDLE_KEYS = ['source', 'import_id', 'dry_run', 'group', 'folder', 'notebooks'];
const GROUP_KEYS = ['name'];
const NOTEBOOK_KEYS = ['ref', 'was', 'name', 'stack', 'notes'];
const NOTE_KEYS = ['ref', 'was', 'title', 'body', 'created_at', 'updated_at', 'pinned', 'tags'];

/** Where a file goes in a body until it is here: `[name](import-file:<ref>)`, a picture with `!`. */
export const FILE_PLACE = /(!?)\[((?:[^\]\\\n]|\\.)*)\]\(import-file:([\w-]{8,64})\)/g;

/* ------------------------------ the bundle -------------------------------- */

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const at = (path, key) => (path ? `${path}.${key}` : key);

/**
 * 400 `field_invalid` at a place in the bundle (`path`: `notebooks[0].notes[3].created_at`), and
 * why: `unknown` (a key the bundle doesn't have), `type`, `format` or `duplicate` (a ref said twice).
 */
const invalid = (field, path, reason) => badRequest('field_invalid', { field, path, reason });
const missing = (field, path) => badRequest('field_required', { field, path });
const tooLong = (field, path, max) => badRequest('field_too_long', { field, path, max });

function onlyKeys(value, known, path) {
  for (const key of Object.keys(value)) if (!known.includes(key)) throw invalid(key, at(path, key), 'unknown');
}

function object(value, field, path, keys) {
  if (value == null) throw missing(field, path);
  if (!isObject(value)) throw invalid(field, path, 'type');
  onlyKeys(value, keys, path);
  return value;
}

function array(value, field, path) {
  if (value == null) throw missing(field, path);
  if (!Array.isArray(value)) throw invalid(field, path, 'type');
  return value;
}

function flag(value, field, path) {
  if (value == null) return false;
  if (typeof value !== 'boolean') throw invalid(field, path, 'type');
  return value;
}

function optionalText(value, field, path) {
  if (value == null) return null;
  if (typeof value !== 'string') throw invalid(field, path, 'type');
  return value || null;
}

/** One line: what a name or a title is, its spaces tidied. */
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();

function requiredName(value, field, path, max) {
  const text = oneLine(optionalText(value, field, path) ?? '');
  if (!text) throw missing(field, path);
  return cut(text, max);
}

function ref(value, field, path) {
  if (value == null) throw missing(field, path);
  if (typeof value !== 'string') throw invalid(field, path, 'type');
  if (!REF.test(value)) throw invalid(field, path, 'format');
  return value;
}

/** An instant with its zone (…Z or ±hh:mm), in the years a note may have: → ISO, as the app writes them. */
function instant(value, field, path) {
  const text = optionalText(value, field, path);
  if (text == null) return null;
  const ms = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(text) ? Date.parse(text) : NaN;
  if (!Number.isFinite(ms)) throw invalid(field, path, 'format');
  const year = new Date(ms).getUTCFullYear();
  if (year < 1970 || year > 2200) throw invalid(field, path, 'format');
  return new Date(ms).toISOString();
}

/**
 * `text` in at most `max` characters, the last an ellipsis when it had more: an import cuts what
 * the app's screens would refuse. Never in the middle of a character written in two (an emoji).
 */
function cut(text, max) {
  if (text.length <= max) return text;
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

/** A tag as store.js takes one (tagName): without the #, spaces tidied, at most TAG_MAX. */
const tagOf = (value) => (typeof value === 'string' ? cut(oneLine(value.replace(/^#+/, '')), TAG_MAX) : '');

/**
 * The tags of a note: each name once whatever its case (the first spelling wins), at most
 * TAGS_PER_NOTE; `dropped` how many past that.
 */
function readTags(value, path) {
  if (value == null) return { tags: [], dropped: 0 };
  const names = array(value, 'tags', path);
  const unique = new Map();
  names.forEach((name, i) => {
    if (typeof name !== 'string') throw invalid('tags', `${path}[${i}]`, 'type');
    const tag = tagOf(name);
    if (tag && !unique.has(tag.toLowerCase())) unique.set(tag.toLowerCase(), tag);
  });
  const tags = [...unique.values()];
  return { tags: tags.slice(0, TAGS_PER_NOTE), dropped: Math.max(0, tags.length - TAGS_PER_NOTE) };
}

/**
 * The note's text as Notes keeps it: the title as its first line, a heading, and the body below;
 * without a title, the body alone (its first line is the title). At most BODY_MAX (`cut`).
 */
function composeBody(title, body) {
  // A heading's own marks go (`## Plan`); a hashtag stays (`#theySay`).
  const head = title ? `# ${title.replace(/^#{1,6}\s+/, '')}` : '';
  const text = [head, (body ?? '').replace(/\r\n?/g, '\n').replace(/^\n+/, '').trimEnd()].filter(Boolean).join('\n\n');
  return { text: cut(text, BODY_MAX), cut: text.length > BODY_MAX };
}

function readNote(raw, path, unique) {
  const note = object(raw, 'notes', path, NOTE_KEYS);
  const title = cut(oneLine(optionalText(note.title, 'title', at(path, 'title')) ?? ''), TITLE_MAX);
  const body = optionalText(note.body, 'body', at(path, 'body'));
  const createdAt = instant(note.created_at, 'created_at', at(path, 'created_at'));
  const updatedAt = instant(note.updated_at, 'updated_at', at(path, 'updated_at'));
  const { tags, dropped } = readTags(note.tags, at(path, 'tags'));
  const composed = composeBody(title, body);
  return {
    ref: unique(ref(note.ref, 'ref', at(path, 'ref')), at(path, 'ref')),
    was: note.was == null ? null : ref(note.was, 'was', at(path, 'was')),
    body: composed.text,
    cut: composed.cut,
    createdAt,
    updatedAt,
    pinned: flag(note.pinned, 'pinned', at(path, 'pinned')),
    tags,
    tagsDropped: dropped,
  };
}

function readNotebook(raw, path, unique) {
  const notebook = object(raw, 'notebooks', path, NOTEBOOK_KEYS);
  const stack = oneLine(optionalText(notebook.stack, 'stack', at(path, 'stack')) ?? '');
  return {
    ref: unique(ref(notebook.ref, 'ref', at(path, 'ref')), at(path, 'ref')),
    was: notebook.was == null ? null : ref(notebook.was, 'was', at(path, 'was')),
    name: requiredName(notebook.name, 'name', at(path, 'name'), NAME_MAX),
    stack: stack ? cut(stack, NAME_MAX) : null,
    notes: array(notebook.notes, 'notes', at(path, 'notes')).map((note, i) => readNote(note, `${at(path, 'notes')}[${i}]`, unique)),
  };
}

/** The bundle a request carries, checked and as the import uses it, or a 400 that says where it is wrong. */
function readBundle(body) {
  if (!isObject(body)) throw badRequest('invalid_json');
  onlyKeys(body, BUNDLE_KEYS, '');
  if (body.source == null) throw missing('source', 'source');
  if (typeof body.source !== 'string') throw invalid('source', 'source', 'type');
  if (!SOURCE.test(body.source)) throw invalid('source', 'source', 'format');
  const importId = ref(body.import_id, 'import_id', 'import_id');
  const dryRun = flag(body.dry_run, 'dry_run', 'dry_run');
  const group = body.group == null ? null : object(body.group, 'group', 'group', GROUP_KEYS);
  const groupName = group ? requiredName(group.name, 'name', 'group.name', NAME_MAX) : null;
  const folderName = oneLine(optionalText(body.folder, 'folder', 'folder') ?? '');
  const notebooks = array(body.notebooks, 'notebooks', 'notebooks');
  if (notebooks.length > MAX_NOTEBOOKS) throw tooLong('notebooks', 'notebooks', MAX_NOTEBOOKS);
  // Counted before anything is read of them.
  const total = notebooks.reduce((n, nb) => n + (Array.isArray(nb?.notes) ? nb.notes.length : 0), 0);
  if (total > MAX_NOTES) throw badRequest('too_many_notes', { max: MAX_NOTES });
  // One request names each notebook and note once: two with the same ref are one, and which of them is meant can't be known.
  const seen = new Set();
  const unique = (value, path) => {
    if (seen.has(value)) throw invalid('ref', path, 'duplicate');
    seen.add(value);
    return value;
  };
  return {
    source: body.source, importId, dryRun, groupName, folder: folderName ? cut(folderName, NAME_MAX) : null,
    notebooks: notebooks.map((nb, i) => readNotebook(nb, `notebooks[${i}]`, unique)),
  };
}

/* ------------------------------ what it does ------------------------------ */

/** The rows of the refs a bundle names that came in before, its old ones too (`was`): Map ref → row. */
function storedRefs(userId, bundle) {
  const refs = bundle.notebooks.flatMap((nb) => [nb.ref, nb.was, ...nb.notes.flatMap((note) => [note.ref, note.was])]).filter(Boolean);
  if (!refs.length) return new Map();
  return new Map(all(
    'SELECT * FROM notes_import_refs WHERE user_id = ? AND source = ? AND ref IN (SELECT value FROM json_each(?))',
    userId, bundle.source, JSON.stringify(refs),
  ).map((row) => [row.ref, row]));
}

/** A group an earlier import of this source made under `groupRef`, while it is the person's: { id, name } or null. */
function importGroup(userId, source, groupRef) {
  return get(`SELECT g.id, g.name FROM notes_import_refs r JOIN notes_groups g ON g.id = r.group_id
    WHERE r.user_id = ? AND r.source = ? AND r.ref = ? AND g.user_id = ?`, userId, source, groupRef, userId) ?? null;
}

/**
 * A folder's name as told apart from another's: case, marks, numbers and spaces aside, so that
 * "My notes (2)" or "Notes 2026-12-05" is the folder it was before.
 */
const folderKey = (name) => String(name ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}]+/gu, ' ').trim();
/**
 * The rows that say a folder came in a run with the refs that name it: `:folder:<its key>:<run>:old`
 * when that run took its old refs too, `…:new` when not. → the start they all have.
 */
const folderRows = (key) => `:folder:${createHash('sha256').update(key).digest('hex').slice(0, 16)}:`;

/**
 * Whether the old refs (`was`) a folder's bundle carries may count: only in the first run that
 * brings the folder with the refs that name it, and only when what an earlier import of the
 * source made, a notebook or a group, has the folder's name, as an import before such refs named
 * them after the folder. Another folder with a note at the same place is then another note, not
 * one already here. Said by the run's first request and kept (folderRows): what its own requests
 * make doesn't change it.
 */
function oldRefsCount(userId, bundle) {
  const key = bundle.folder ? folderKey(bundle.folder) : '';
  if (!key) return false;
  const runs = all('SELECT ref FROM notes_import_refs WHERE user_id = ? AND source = ? AND ref LIKE ?',
    userId, bundle.source, `${folderRows(key)}%`).map((row) => row.ref);
  const said = runs.find((refValue) => refValue.startsWith(`${folderRows(key)}${bundle.importId}:`));
  if (said) return said.endsWith(':old');
  if (runs.length) return false;
  return all(`SELECT r.ref, n.name AS notebook, g.name AS grp FROM notes_import_refs r
    LEFT JOIN notebooks n ON n.id = r.notebook_id AND n.owner_id = r.user_id
    LEFT JOIN notes_groups g ON g.id = r.group_id AND g.user_id = r.user_id
    WHERE r.user_id = ? AND r.source = ? AND (r.notebook_id IS NOT NULL OR r.group_id IS NOT NULL)`, userId, bundle.source)
    .some((row) => [row.notebook, row.grp, row.ref.startsWith(':stack:') ? row.ref.slice(7) : null]
      .some((name) => name && folderKey(name) === key));
}

/** The plan's room for notebooks as it is, and for files: what a dry run says always. */
function roomOf(user) {
  const limit = entitlements.limit(user, 'notebooks.max');
  return {
    feature: 'notebooks.max',
    limit: limit ?? null,
    current: ownNotebooksOf(user.id),
    attachments: entitlements.can(user, 'attachments'),
    files_per_note: entitlements.limit(user, 'files.per_note') ?? null,
  };
}

/** What notebooks.max says to `adding` more: null when they fit; else what the dry run answers, and what the refusal says. */
function notebookRoom(user, adding) {
  if (!adding) return null;
  const limit = entitlements.limit(user, 'notebooks.max');
  if (limit == null) return null;
  const current = ownNotebooksOf(user.id);
  return current + adding > limit ? { feature: 'notebooks.max', limit, current, needed: adding } : null;
}

/**
 * What a bundle would do for `user`, writing nothing: per notebook, the one it already made
 * (`existing`) and the notes still to make; what is left as it was; the counts; and the plan's say.
 */
function planOf(user, bundle) {
  const refs = storedRefs(user.id, bundle);
  // A ref the other kind of thing took before (a notebook's for a note) can't be both.
  const kindOf = (row) => (row?.note_id != null ? 'note' : row?.notebook_id != null ? 'notebook' : null);
  const old = oldRefsCount(user.id, bundle);
  // What came under an old ref, taken now: its new ref is noted as well (`adopted`), and is enough from then on.
  const adopted = [];
  let skipped = 0;
  const notebooks = bundle.notebooks.map((nb, i) => {
    let row = refs.get(nb.ref);
    const fromOld = !row && old && nb.was && kindOf(refs.get(nb.was)) === 'notebook';
    if (fromOld) row = refs.get(nb.was);
    if (kindOf(row) === 'note') throw invalid('ref', `notebooks[${i}].ref`, 'duplicate');
    const existing = kindOf(row) === 'notebook'
      ? get('SELECT id FROM notebooks WHERE id = ? AND owner_id = ? AND deleted_at IS NULL', row.notebook_id, user.id) ?? null
      : null;
    if (fromOld && existing) adopted.push({ ref: nb.ref, notebook: existing.id });
    const notes = nb.notes.filter((note, j) => {
      let kind = kindOf(refs.get(note.ref));
      // An old ref is this note only when what it made is in this very notebook: another folder's note at the same place isn't.
      const was = !kind && old && note.was && existing ? refs.get(note.was) : null;
      if (kindOf(was) === 'note' && get('SELECT 1 FROM notes WHERE id = ? AND notebook_id = ?', was.note_id, existing.id)) {
        kind = 'note';
        adopted.push({ ref: note.ref, note: was.note_id });
      }
      if (kind === 'notebook') throw invalid('ref', `notebooks[${i}].notes[${j}].ref`, 'duplicate');
      if (kind === 'note') skipped += 1;
      return kind !== 'note';
    });
    // Not here, and every note it has came before: there is nothing to make it for. One empty at the source still comes.
    const idle = !existing && nb.notes.length > 0 && notes.length === 0;
    return { ...nb, existing, notes, idle };
  });
  const notes = notebooks.flatMap((nb) => nb.notes);
  const adding = notebooks.filter((nb) => !nb.existing && !nb.idle).length;
  return {
    notebooks,
    adding,
    adopted,
    old,
    counts: {
      notebooks: adding,
      notes: notes.length,
      pinned: notes.filter((note) => note.pinned).length,
      tags: new Set(notes.flatMap((note) => note.tags.map((tag) => tag.toLowerCase()))).size,
    },
    skipped: {
      notes: skipped,
      tags: notes.reduce((n, note) => n + note.tagsDropped, 0),
      cut: notes.filter((note) => note.cut).length,
    },
    limits: notebookRoom(user, adding),
  };
}

/** Notes a ref as brought in, pointing at what it made (one of `group`, `notebook`, `note`). */
function remember(userId, source, refValue, { group = null, notebook = null, note = null }) {
  run(`INSERT INTO notes_import_refs (user_id, source, ref, group_id, notebook_id, note_id) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, source, ref) DO UPDATE SET
      group_id = excluded.group_id, notebook_id = excluded.notebook_id, note_id = excluded.note_id, created_at = excluded.created_at`,
  userId, source, refValue, group, notebook, note);
}

/**
 * The group a new notebook goes in: the one an earlier import of this source made under that ref,
 * or a new one at the end of the person's, as the sidebar's "New group" makes one. Past the groups
 * one may have (GROUPS_MAX) the notebook goes in no group rather than the import being refused.
 */
function groupFor(userId, source, groupRef, name, made) {
  if (made.has(groupRef)) return made.get(groupRef);
  let group = importGroup(userId, source, groupRef);
  if (!group && get('SELECT COUNT(*) AS n FROM notes_groups WHERE user_id = ?', userId).n < GROUPS_MAX) {
    const order = get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM notes_groups WHERE user_id = ?', userId).n;
    const id = Number(run('INSERT INTO notes_groups (user_id, name, sort_order, created_at) VALUES (?, ?, ?, ?)',
      userId, name, order, new Date().toISOString()).lastInsertRowid);
    remember(userId, source, groupRef, { group: id });
    group = { id, name, created: true };
  }
  made.set(groupRef, group);
  return group;
}

/** A notebook of the person's at the end of their order, in `groupId` when there is one, as createNotebook makes one. */
function makeNotebook(userId, name, groupId, at) {
  const order = get('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM notebooks WHERE owner_id = ?', userId).n;
  const id = Number(run(
    'INSERT INTO notebooks (owner_id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    userId, name, order, at, at,
  ).lastInsertRowid);
  if (groupId) run('INSERT INTO notes_notebook_groups (user_id, notebook_id, group_id) VALUES (?, ?, ?)', userId, id, groupId);
  return id;
}

/**
 * One note as it was in the other app, written straight in: its dates, pinned, its tags. Not
 * through createNote, which dates it now; its number is handed out as for any note.
 */
function writeNote(notebookId, userId, note, at) {
  const createdAt = note.createdAt ?? note.updatedAt ?? at;
  const updatedAt = note.updatedAt ?? createdAt;
  const { next_note_number: number } = get('SELECT next_note_number FROM notebooks WHERE id = ?', notebookId);
  run('UPDATE notebooks SET next_note_number = next_note_number + 1, updated_at = ? WHERE id = ?', at, notebookId);
  const id = Number(run(`INSERT INTO notes (notebook_id, number, title, body, pinned, created_by, updated_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  notebookId, number, titleOf(note.body).slice(0, TITLE_MAX), note.body, note.pinned ? 1 : 0, userId, userId, createdAt, updatedAt).lastInsertRowid);
  for (const name of note.tags) {
    run('INSERT INTO tags (user_id, name) VALUES (?, ?) ON CONFLICT (user_id, name) DO NOTHING', userId, name);
    const tag = get('SELECT id FROM tags WHERE user_id = ? AND name = ?', userId, name);
    run('INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)', id, tag.id);
  }
  return id;
}

/** Everything `plan` says, in the transaction the caller holds. → what was made. */
function write(user, bundle, plan) {
  const at = new Date().toISOString();
  const key = bundle.folder ? folderKey(bundle.folder) : '';
  if (key) remember(user.id, bundle.source, `${folderRows(key)}${bundle.importId}:${plan.old ? 'old' : 'new'}`, {});
  const groups = new Map();
  const notebooks = [];
  const notes = [];
  for (const nb of plan.notebooks) {
    if (nb.idle) continue;
    let notebookId = nb.existing?.id;
    if (!notebookId) {
      const group = nb.stack ? groupFor(user.id, bundle.source, stackRef(nb.stack), nb.stack, groups)
        : bundle.groupName ? groupFor(user.id, bundle.source, GROUP_REF, bundle.groupName, groups) : null;
      notebookId = makeNotebook(user.id, nb.name, group?.id ?? null, at);
      remember(user.id, bundle.source, nb.ref, { notebook: notebookId });
    }
    notebooks.push({ ref: nb.ref, id: notebookId, created: !nb.existing });
    for (const note of nb.notes) {
      const id = writeNote(notebookId, user.id, note, at);
      remember(user.id, bundle.source, note.ref, { note: id });
      notes.push({ ref: note.ref, id });
    }
  }
  for (const { ref: refValue, notebook = null, note = null } of plan.adopted) remember(user.id, bundle.source, refValue, { notebook, note });
  return { groups: [...groups.values()].filter(Boolean), notebooks, notes };
}

/**
 * The import of a request's bundle for `user`: a dry run answers what would happen and changes
 * nothing; a real one does it all or nothing, refused with the suite's 402 `plan_limit` when the
 * new notebooks don't fit in the plan.
 */
export function importNotes(user, body, { req = null } = {}) {
  const bundle = readBundle(body);
  if (bundle.dryRun) {
    const plan = planOf(user, bundle);
    return {
      dry_run: true,
      notebooks: plan.notebooks.filter((nb) => !nb.idle).map((nb) => ({ ref: nb.ref, id: nb.existing?.id ?? null, created: !nb.existing })),
      // The notes that would come (refs only): the preview counts just their files.
      notes: plan.notebooks.flatMap((nb) => nb.notes.map((note) => ({ ref: note.ref }))),
      skipped: plan.skipped,
      counts: plan.counts,
      limits: plan.limits,
      room: roomOf(user),
    };
  }

  // Counted and written with nothing awaited in between: two requests can't both fit in the last notebook's room.
  const { plan, made } = tx(() => {
    const planned = planOf(user, bundle);
    if (planned.limits) {
      const { plan: entitled } = entitlements.of(user);
      throw new HttpError(402, 'plan_limit', {
        feature: planned.limits.feature, limit: planned.limits.limit, current: planned.limits.current,
        needed: planned.limits.needed, plan: entitled.id, plan_name: entitled.name,
      });
    }
    return { plan: planned, made: write(user, bundle, planned) };
  });

  // One notice per notebook that changed, and the sidebar's groups and tags: no notice of each note.
  for (const nb of made.notebooks) publishNotebook(nb.id, { withNotes: true });
  if (made.groups.some((group) => group.created)) publishPersonal(user.id, 'groups');
  if (plan.counts.tags) publishPersonal(user.id, 'tags');
  // As a copy's import goes in the audit log: who, from where and how much; never a title.
  suite.audit?.record({
    action: 'notes.import', actor: user, req,
    meta: {
      module: 'notes', source: bundle.source, import_id: bundle.importId, ...plan.counts,
      skipped: plan.skipped.notes, groups_created: made.groups.filter((group) => group.created).length,
    },
  });
  return {
    dry_run: false,
    notebooks: made.notebooks,
    notes: made.notes,
    skipped: plan.skipped,
    counts: plan.counts,
    limits: null,
  };
}

/* ------------------------------ its files --------------------------------- */

/**
 * POST /api/import/files { source, note_id, files: [{ ref, file_id }] }: the pictures and PDFs of a
 * note an import made, once the browser has uploaded them through the note's own route, named in
 * its text where the other app had them (`import-file:<ref>` becomes `api/note-files/<id>`). A
 * file that didn't come (`file_id` null: the plan's room, a type Notes doesn't keep) leaves its
 * name, as text. Only in a note this import made, and only a file of that note: nothing else is
 * rewritten. The note keeps the date it had in the other app; its version grows, as any change.
 */
export function linkFiles(user, body) {
  if (!isObject(body)) throw badRequest('invalid_json');
  onlyKeys(body, ['source', 'note_id', 'files'], '');
  if (typeof body.source !== 'string' || !SOURCE.test(body.source)) throw invalid('source', 'source', 'format');
  const noteId = Number(body.note_id);
  if (!Number.isInteger(noteId) || noteId <= 0) throw invalid('note_id', 'note_id', 'format');
  const files = array(body.files, 'files', 'files');
  if (files.length > 500) throw tooLong('files', 'files', 500);
  if (!get('SELECT 1 FROM notes_import_refs WHERE user_id = ? AND source = ? AND note_id = ?', user.id, body.source, noteId)) throw notFound();
  const { note } = noteAccess(user.id, noteId, { write: true });
  const named = new Map();
  files.forEach((raw, i) => {
    const file = object(raw, 'files', `files[${i}]`, ['ref', 'file_id']);
    const key = ref(file.ref, 'ref', `files[${i}].ref`);
    if (file.file_id == null) {
      named.set(key, null);
      return;
    }
    const id = Number(file.file_id);
    if (!Number.isInteger(id) || !get('SELECT 1 FROM note_files WHERE id = ? AND note_id = ?', id, note.id)) {
      throw invalid('file_id', `files[${i}].file_id`, 'format');
    }
    named.set(key, id);
  });
  const text = note.body.replace(FILE_PLACE, (found, bang, label, key) => {
    if (!named.has(key)) return found;
    const id = named.get(key);
    return id == null ? label : `${bang}[${label}](${fileUrl(id)})`;
  });
  if (text !== note.body) {
    const version = note.version + 1;
    run('UPDATE notes SET body = ?, title = ?, version = ? WHERE id = ?', text, titleOf(text).slice(0, TITLE_MAX), version, note.id);
    publishNotebook(note.notebook_id, { noteId: note.id, version });
  }
  return { note_id: note.id, linked: [...named.values()].filter((id) => id != null).length };
}
