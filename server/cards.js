/**
 * What Notes shows of its things to the other modules of Cronum Work (suite-core
 * links.js): a note or a notebook as a card, found and created by Notes' own
 * rules, with the access of whoever asks. A note is never done: it is open, or
 * gone while it is in the trash (restored, it comes back). A link keeps the
 * note's id, never its #number, which changes when it moves.
 *
 * On its own Notes has no links and none of this is called.
 */
import { get, all } from './platform.js';
import { inBatches } from './suite/db.js';
import {
  VISIBLE, NOTE_VISIBLE, seenBy, noteSeenBy, TITLE_MAX, roleIn, noteRoleIn, inboxOf, createNote, searchNotes,
  REACHABLE_NOTES, reachableBy,
} from './store.js';
import { audienceOf } from './events.js';
import { translator, userLanguage } from './i18n.js';

const SEARCH_LIMIT = 20;

/**
 * Many cards at once, by the same rules as `read` (suite-core links.js `readMany`): a Map of each
 * id asked for (as a string) to its card, 'gone' or null. One query a batch of ids, whatever their
 * number: whether the person sees each one is worked out in it (`seen`), not asked one by one. An
 * id that is no row (or no number) is gone, as `read` says.
 */
function readManyWith(ids, rowsOf, cardOf) {
  const out = new Map();
  /** Each number asked for, with the ids it was asked as ("12", 12). */
  const asked = new Map();
  for (const id of ids) {
    out.set(String(id), 'gone');
    const number = Number(id);
    if (Number.isInteger(number) && number > 0) asked.set(number, [...(asked.get(number) || []), String(id)]);
  }
  for (const row of inBatches([...asked.keys()], (marks, batch) => rowsOf(batch, marks))) {
    const card = cardOf(row);
    for (const key of asked.get(row.id) || []) out.set(key, card);
  }
  return out;
}

/** Notes' texts in someone's language (the Inbox has no name of its own); the host itself reads English. */
export const wordsFor = (user) => translator(user ? userLanguage(user) : 'en');

export const notebookName = (notebook, t) => (notebook.is_inbox ? t('notebooks.inbox') : notebook.name);

/** Whether someone may see a notebook; `null` (the host itself, keeping a title) may. */
const sees = (user, notebook) => !user || Boolean(roleIn(user.id, notebook));

/** Whether someone may see a note: through its notebook, or the note shared with them on its own. */
const seesNote = (user, note, notebook) => !user || Boolean(noteRoleIn(user.id, note, notebook));

/**
 * Whether someone may change a note's or a notebook's links (suite-core links.js `editable`): they
 * write in it. Whoever only reads it removed its owner's links and hung their own on it.
 */
const writesIn = (role) => Boolean(role) && role !== 'view';

/** A note's card, with the notebook it is in and its #number there, opening at the note. */
function noteCard(row, notebook, t) {
  return {
    id: row.id,
    title: row.title || t('notes.untitled'),
    state: 'open',
    where: `${notebookName(notebook, t)} · #${row.number}`,
    url: `#/all/n/${row.id}`,
  };
}

const notebookCard = (row, t) => ({ id: row.id, title: notebookName(row, t), state: 'open', url: `#/notebook/${row.id}` });

/** Notes' cards for some rows, each notebook read once. */
function noteCards(user, rows) {
  const t = wordsFor(user);
  const notebooks = new Map();
  const notebookOf = (id) => {
    if (!notebooks.has(id)) notebooks.set(id, get('SELECT * FROM notebooks WHERE id = ?', id));
    return notebooks.get(id);
  };
  return rows.map((row) => noteCard(row, notebookOf(row.notebook_id), t));
}

/** The notebooks someone sees, theirs first and the Inbox at the top, as Notes lists them. */
const notebooksOf = (user) => all(`SELECT nb.* FROM notebooks nb WHERE ${VISIBLE}
  ORDER BY (nb.owner_id = ?) DESC, nb.is_inbox DESC, nb.sort_order, nb.name COLLATE NOCASE, nb.id`, ...seenBy(user.id), user.id);

/** A title as a note's first line: one line, as a heading, its Markdown marks taken as they are. */
const firstLine = (title) => {
  const words = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);
  return words ? `# ${words.replace(/[\\`*_[\]<>~#&|]/g, '\\$&')}\n` : '';
};

export const cards = {
  note: {
    read(user, id) {
      const row = get('SELECT * FROM notes WHERE id = ?', Number(id));
      const notebook = row && get('SELECT * FROM notebooks WHERE id = ?', row.notebook_id);
      // In the trash (by itself or with its notebook) it is gone for the links too; restored, it comes back.
      if (!row || row.deleted_at || !notebook || notebook.deleted_at) return 'gone';
      return seesNote(user, row, notebook) ? noteCard(row, notebook, wordsFor(user)) : null;
    },
    /** `read` for many ids: one query a batch, its notebook and whether the person sees it in it. */
    readMany(user, ids) {
      const t = wordsFor(user);
      return readManyWith(ids, (batch, marks) => all(`SELECT n.*, nb.id AS nb_id, nb.name AS nb_name, nb.is_inbox AS nb_is_inbox,
          nb.deleted_at AS nb_deleted_at, ${user ? `(${NOTE_VISIBLE})` : '1'} AS seen
        FROM notes n LEFT JOIN notebooks nb ON nb.id = n.notebook_id WHERE n.id IN (${marks})`,
      ...(user ? noteSeenBy(user.id) : []), ...batch), (row) => {
        if (row.deleted_at || row.nb_id == null || row.nb_deleted_at) return 'gone';
        return row.seen ? noteCard(row, { name: row.nb_name, is_inbox: row.nb_is_inbox }, t) : null;
      });
    },
    search(user, text) {
      const query = String(text || '').trim();
      // Notes' own search (words and filters such as notebook:Work); nothing typed yet, the latest edited,
      // among the notes the person reaches (REACHABLE_NOTES, as day.js): not every note of the
      // installation through NOTE_VISIBLE.
      const rows = query
        ? searchNotes(user.id, query, { limit: SEARCH_LIMIT })
        : all(`SELECT n.* FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
               WHERE n.id IN (${REACHABLE_NOTES}) AND ${NOTE_VISIBLE} AND n.deleted_at IS NULL
               ORDER BY n.updated_at DESC, n.id DESC LIMIT ?`,
        ...reachableBy(user.id), ...noteSeenBy(user.id), SEARCH_LIMIT);
      return noteCards(user, rows);
    },
    /** "Add to Notes": a note whose first line is the title, in the notebook chosen or the person's Inbox. */
    create(user, { title, place } = {}) {
      return createNote(user.id, { notebookId: Number(place) || null, body: firstLine(title) }).id;
    },
    /** The notebooks someone can write in, the Inbox first. */
    places(user) {
      inboxOf(user.id);
      const t = wordsFor(user);
      return notebooksOf(user).filter((nb) => roleIn(user.id, nb) !== 'view').map((nb) => ({ id: nb.id, name: notebookName(nb, t) }));
    },
    editable(user, id) {
      const row = get('SELECT * FROM notes WHERE id = ?', Number(id));
      const notebook = row && get('SELECT * FROM notebooks WHERE id = ?', row.notebook_id);
      return Boolean(row && notebook && !row.deleted_at && writesIn(noteRoleIn(user.id, row, notebook)));
    },
    audience(id) {
      // Its notebook's people, and whoever has this note on its own: not those of its other notes.
      const row = get('SELECT notebook_id FROM notes WHERE id = ?', Number(id));
      return row ? audienceOf(row.notebook_id, { noteId: Number(id) }) : [];
    },
  },
  notebook: {
    read(user, id) {
      const row = get('SELECT * FROM notebooks WHERE id = ?', Number(id));
      if (!row || row.deleted_at) return 'gone';
      return sees(user, row) ? notebookCard(row, wordsFor(user)) : null;
    },
    /** `read` for many ids: one query a batch, with whether the person reaches each notebook. */
    readMany(user, ids) {
      const t = wordsFor(user);
      return readManyWith(ids, (batch, marks) => all(`SELECT nb.*, ${user ? `(${VISIBLE})` : '1'} AS seen
        FROM notebooks nb WHERE nb.id IN (${marks})`, ...(user ? seenBy(user.id) : []), ...batch),
      (row) => {
        if (row.deleted_at) return 'gone';
        return row.seen ? notebookCard(row, t) : null;
      });
    },
    search(user, text) {
      const t = wordsFor(user);
      const query = String(text || '').trim().toLowerCase();
      return notebooksOf(user).map((nb) => notebookCard(nb, t))
        .filter((card) => card.title.toLowerCase().includes(query)).slice(0, SEARCH_LIMIT);
    },
    editable(user, id) {
      const row = get('SELECT * FROM notebooks WHERE id = ?', Number(id));
      return Boolean(row && !row.deleted_at && writesIn(roleIn(user.id, row)));
    },
    audience: (id) => audienceOf(Number(id)),
  },
};
