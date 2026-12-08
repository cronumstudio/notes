/**
 * Every rule of Notes, used the same by the API (api.js) and the MCP
 * (mcp-tools.js): if an assistant and the screen told different stories about
 * the same note, there would be no way to know which to believe.
 *
 * What it keeps: notebooks, notes in Markdown, personal tags, earlier versions
 * and the trash. Who may do what:
 *
 *   owner  everything, and the only one who renames, shares or deletes a notebook
 *   edit   creates, edits, pins, moves among its owner's notebooks and restores notes; sends to
 *          the trash only those they wrote, and takes someone else's out of the owner's
 *          notebooks only as a copy (suite-core ownership.js: 403 not_yours)
 *   view   reads and searches
 *
 * Something a person may not see answers 404, as if it did not exist; an action
 * their access does not allow answers 403 (suite-core CONVENTIONS.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { suite, all, get, run, tx, entitlements } from './platform.js';
import { storedName } from './suite/uploads.js';
import { badRequest, notFound, forbidden, conflict, str, idOrNull } from './suite/http.js';
import { inBatches } from './suite/db.js';
import { publicPageUrl } from './suite/public-page.js';
import { createSharing, createAddressOffers } from './suite/sharing.js';
import { createShareBrake } from './suite/share-brake.js';
import { titleOf, plainText } from './suite/web/markdown.js';
import { publishNotebook, publishPersonal } from './events.js';
import { NOTICES } from './invitations.js';
import { isDay } from './templates.js';
import { translator, userLanguage } from './i18n.js';
import { ownership, tellGone } from './ownership.js';
import { page as publicPage } from './public-page.js';

export const NAME_MAX = 80;
export const ICON_MAX = 16;
export const BODY_MAX = 200_000;
export const TITLE_MAX = 300;
export const TAG_MAX = 40;
export const TAGS_PER_NOTE = 30;
export const CLIENT_REF_MAX = 80;
export const EXCERPT_MAX = 160;
/** A pause longer than this between two saves starts a new editing session: the text before it becomes a version. */
export const SESSION_MINUTES = 10;
/** How many of a note's versions one page of its history brings. */
export const VERSIONS_PAGE = 100;
/** A note's newest versions all stay; older than them, one a day (keepVersion). */
export const VERSIONS_KEPT = 100;
export const SORTS = ['updated', 'created', 'title'];

const COLOR = /^#[0-9a-fA-F]{6}$/;
const now = () => new Date().toISOString();
const flag = (value) => Boolean(value) && value !== '0';

/**
 * A note's public page (public-page.js) at the address of this install: on its own its base, in
 * Cronum Work the module's (`…/notes`, suite-core host.js), so the link opens in either. Null: off.
 */
export const publicUrl = (token) => publicPageUrl(suite.config.install.baseUrl, token);

/**
 * The public pages of the notes that match `where` go off: whoever has the note now didn't turn
 * them on, and the page would show them as its author (a move to someone else's notebook, a
 * notebook given away or handed over). As a note's shares go then, and for the same reason. The
 * suite's, as in every module (public-page.js).
 */
const unpublish = (where, ...params) => publicPage.unpublish(where, ...params);

/* --------------------------------- access --------------------------------- */

/*
 * A notebook is reached three ways: one owns it; it was shared with one and
 * accepted; or its owner keeps it in one of their groups that was shared with
 * one and accepted (only the notebooks the group's owner owns: one shared with
 * them that they put there is not passed on). A note is reached through its
 * notebook, or because the note itself was shared with one. The highest of the
 * ways is what one may do: view < edit < owner.
 */
const RANK = { view: 1, edit: 2, owner: 3 };
const highest = (...roles) => roles.reduce((best, role) => (role && (!best || RANK[role] > RANK[best]) ? role : best), null);

/** The SQL that says the person reaches a notebook (aliased `nb`), in the trash or not: three `?` for their id. */
const REACHES = `(nb.owner_id = ? OR EXISTS (
  SELECT 1 FROM notebook_shares s WHERE s.notebook_id = nb.id AND s.user_id = ? AND s.accepted = 1)
  OR EXISTS (SELECT 1 FROM notes_notebook_groups ng JOIN notes_groups g ON g.id = ng.group_id
    JOIN notes_group_shares gs ON gs.group_id = g.id
    WHERE ng.notebook_id = nb.id AND ng.user_id = nb.owner_id AND g.user_id = nb.owner_id AND gs.user_id = ? AND gs.accepted = 1))`;

/** The SQL that says a notebook (aliased `nb`) is one the person sees: its parameters are `seenBy(userId)`. */
export const VISIBLE = `nb.deleted_at IS NULL AND ${REACHES}`;
export const seenBy = (userId) => [userId, userId, userId];

/**
 * The SQL that says a note (aliased `n`, its notebook `nb`) is one the person
 * sees: its notebook is, or the note was shared with them and they accepted.
 * Its parameters are `noteSeenBy(userId)`.
 */
export const NOTE_VISIBLE = `nb.deleted_at IS NULL AND (${REACHES} OR EXISTS (
  SELECT 1 FROM notes_note_shares ns WHERE ns.note_id = n.id AND ns.user_id = ? AND ns.accepted = 1))`;
export const noteSeenBy = (userId) => [userId, userId, userId, userId];

/**
 * The ids of the notebooks a person reaches, in the trash or not, found from their side (by the
 * indexes on owner and person): for a list or a search to look only among those, as in Cronum Work
 * every account's notebooks are in one table. VISIBLE still says which of them are seen. Its
 * parameters are `seenBy(userId)`.
 */
export const REACHABLE_NOTEBOOKS = `SELECT id FROM notebooks WHERE owner_id = ?
    UNION SELECT notebook_id FROM notebook_shares WHERE user_id = ? AND accepted = 1
    UNION SELECT ng.notebook_id FROM notes_group_shares gs JOIN notes_groups g ON g.id = gs.group_id
      JOIN notes_notebook_groups ng ON ng.group_id = g.id AND ng.user_id = g.user_id
      WHERE gs.user_id = ? AND gs.accepted = 1`;

/*
 * The same two, found from the person's side: the ids of what they see, by the indexes on owner
 * and person, for a list or a search to start from them (`n.notebook_id IN (SEEN_NOTEBOOKS)`).
 * VISIBLE and NOTE_VISIBLE, asked of every row, make SQLite visit every note of the install: in
 * Cronum Work every account's notes are in one table.
 * They say exactly what VISIBLE and NOTE_VISIBLE say, the trash of notebooks out in every branch,
 * and take the same parameters (`seenBy`, `noteSeenBy`); test/seen.test.js holds them to it.
 */
export const SEEN_NOTEBOOKS = `SELECT id FROM notebooks WHERE owner_id = ? AND deleted_at IS NULL
  UNION SELECT s.notebook_id FROM notebook_shares s JOIN notebooks sb ON sb.id = s.notebook_id
    WHERE s.user_id = ? AND s.accepted = 1 AND sb.deleted_at IS NULL
  UNION SELECT ng.notebook_id FROM notes_group_shares gs JOIN notes_groups g ON g.id = gs.group_id
    JOIN notes_notebook_groups ng ON ng.group_id = g.id AND ng.user_id = g.user_id
    JOIN notebooks gb ON gb.id = ng.notebook_id AND gb.owner_id = g.user_id
    WHERE gs.user_id = ? AND gs.accepted = 1 AND gb.deleted_at IS NULL`;
export const SEEN_NOTES = `SELECT sn.id FROM notes sn WHERE sn.notebook_id IN (${SEEN_NOTEBOOKS})
  UNION SELECT ns.note_id FROM notes_note_shares ns JOIN notes nn ON nn.id = ns.note_id
    JOIN notebooks nnb ON nnb.id = nn.notebook_id
    WHERE ns.user_id = ? AND ns.accepted = 1 AND nnb.deleted_at IS NULL`;

/** Ids as one parameter, for `IN (SELECT value FROM json_each(?))`: one text of SQL for any number of them. */
const idList = (ids) => JSON.stringify(ids.map(Number));
const IN_IDS = 'IN (SELECT value FROM json_each(?))';
/** Rows of `table` by id, in the order of `ids` (one query for a page instead of one per row). */
const rowsInOrder = (table, ids) => {
  if (!ids.length) return [];
  const byId = new Map(all(`SELECT * FROM ${table} WHERE id ${IN_IDS}`, idList(ids)).map((row) => [row.id, row]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
};

/** The group of its owner through which the person reaches a notebook, with the permission it gives; null when none. */
function sharedGroupOf(userId, notebook) {
  return get(`SELECT g.id, g.name, gs.permission FROM notes_notebook_groups ng JOIN notes_groups g ON g.id = ng.group_id
    JOIN notes_group_shares gs ON gs.group_id = g.id
    WHERE ng.notebook_id = ? AND ng.user_id = ? AND g.user_id = ? AND gs.user_id = ? AND gs.accepted = 1`,
  notebook.id, notebook.owner_id, notebook.owner_id, userId) ?? null;
}

/** 'owner', 'edit', 'view', or null when the person has no access. */
export function roleIn(userId, notebook) {
  if (!notebook) return null;
  if (notebook.owner_id === userId) return 'owner';
  const share = get('SELECT permission FROM notebook_shares WHERE notebook_id = ? AND user_id = ? AND accepted = 1',
    notebook.id, userId);
  return highest(share?.permission, sharedGroupOf(userId, notebook)?.permission);
}

/** The permission of a note shared with the person on its own, accepted; null when it wasn't. */
const noteShareOf = (userId, noteId) => get(
  'SELECT permission FROM notes_note_shares WHERE note_id = ? AND user_id = ? AND accepted = 1', noteId, userId,
)?.permission ?? null;

/** What the person may do with a note: through its notebook or the note's own share, the highest. */
export const noteRoleIn = (userId, note, notebook) => highest(roleIn(userId, notebook), noteShareOf(userId, note.id));

/**
 * A notebook the person may reach. `write`: they may change notes in it;
 * `owner`: they own it; `deleted`: also in the trash (to restore it).
 */
export function notebookAccess(userId, id, { write = false, owner = false, deleted = false } = {}) {
  const notebook = get('SELECT * FROM notebooks WHERE id = ?', id);
  const role = roleIn(userId, notebook);
  if (!role || (notebook.deleted_at && !deleted)) throw notFound();
  if (owner && role !== 'owner') throw forbidden('owner_only');
  if (write && role === 'view') throw forbidden('read_only');
  return { notebook, role };
}

/**
 * A note the person may reach. `deleted`: false (default) only outside the
 * trash, true only in it, null either way. A note of a deleted notebook is
 * reached by restoring the notebook. `owner`: they own its notebook.
 *
 * In the trash a note is reached through its notebook only: whoever had it on its own no longer
 * reads, nor restores, what its owner was told is gone for them (tellGone).
 */
export function noteAccess(userId, id, { write = false, owner = false, deleted = false } = {}) {
  const note = get('SELECT * FROM notes WHERE id = ?', id);
  if (!note) throw notFound();
  const notebook = get('SELECT * FROM notebooks WHERE id = ?', note.notebook_id);
  const role = note.deleted_at ? roleIn(userId, notebook) : noteRoleIn(userId, note, notebook);
  if (!role || notebook.deleted_at) throw notFound();
  if (deleted === false && note.deleted_at) throw notFound();
  if (deleted === true && !note.deleted_at) throw notFound();
  if (owner && role !== 'owner') throw forbidden('owner_only');
  if (write && role === 'view') throw forbidden('read_only');
  return { note, notebook, role };
}

/* -------------------------------- notebooks ------------------------------- */

/** Each person's Inbox, made the first time it is needed: where a note goes when no notebook is named. */
export function inboxOf(userId) {
  const found = get('SELECT * FROM notebooks WHERE owner_id = ? AND is_inbox = 1', userId);
  if (found) return found;
  const at = now();
  const { lastInsertRowid } = run(
    'INSERT INTO notebooks (owner_id, is_inbox, sort_order, created_at, updated_at) VALUES (?, 1, -1, ?, ?)',
    userId, at, at);
  return get('SELECT * FROM notebooks WHERE id = ?', lastInsertRowid);
}

const nameOf = (userId) => {
  const user = get('SELECT display_name, username FROM users WHERE id = ?', userId);
  return user ? (user.display_name || user.username) : null;
};

export const serializeNotebook = (notebook, userId) => serializeNotebooks([notebook], userId)[0];

/**
 * Notebooks as the sidebar shows them, with what the person may do in each. What each one needs
 * (the person's share and group, its counts, its shares, where the person keeps it, its owner's
 * name) is asked for all of them at once, a query per kind, not six per notebook.
 */
export function serializeNotebooks(notebooks, userId) {
  if (!notebooks.length) return [];
  const ids = idList(notebooks.map((nb) => nb.id));
  const one = (rows, key = 'notebook_id') => new Map(rows.map((row) => [row[key], row]));
  const direct = one(all(`SELECT notebook_id, permission FROM notebook_shares
    WHERE user_id = ? AND accepted = 1 AND notebook_id ${IN_IDS}`, userId, ids));
  // The group of its owner's through which the person reaches it (sharedGroupOf): one at most,
  // as its owner keeps a notebook in one group.
  const groups = one(all(`SELECT ng.notebook_id, g.id, g.name, gs.permission FROM notebooks nb
    JOIN notes_notebook_groups ng ON ng.notebook_id = nb.id AND ng.user_id = nb.owner_id
    JOIN notes_groups g ON g.id = ng.group_id AND g.user_id = nb.owner_id
    JOIN notes_group_shares gs ON gs.group_id = g.id AND gs.user_id = ? AND gs.accepted = 1
    WHERE nb.id ${IN_IDS}`, userId, ids));
  const counts = one(all(`SELECT notebook_id,
      SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS notes,
      SUM(CASE WHEN deleted_at IS NULL AND pinned = 1 THEN 1 ELSE 0 END) AS pinned
    FROM notes WHERE notebook_id ${IN_IDS} GROUP BY notebook_id`, ids));
  // Offered to someone, an address without an account too (notes_address_offers): else the mark
  // told which addresses have one.
  const shared = new Set(all(`SELECT notebook_id FROM notebook_shares WHERE notebook_id ${IN_IDS}
    UNION SELECT notebook_id FROM notes_address_offers WHERE notebook_id ${IN_IDS}
    UNION SELECT ng.notebook_id FROM notebooks nb
      JOIN notes_notebook_groups ng ON ng.notebook_id = nb.id AND ng.user_id = nb.owner_id
      WHERE nb.id ${IN_IDS} AND (EXISTS (SELECT 1 FROM notes_group_shares gs WHERE gs.group_id = ng.group_id)
        OR EXISTS (SELECT 1 FROM notes_address_offers o WHERE o.group_id = ng.group_id))`, ids, ids, ids)
    .map((row) => row.notebook_id));
  const places = one(all(`SELECT notebook_id, group_id FROM notes_notebook_groups WHERE user_id = ? AND notebook_id ${IN_IDS}`,
    userId, ids));
  const notesShared = new Set(all(`SELECT n.notebook_id FROM notes_note_shares ns JOIN notes n ON n.id = ns.note_id
      WHERE n.notebook_id ${IN_IDS}
    UNION SELECT n.notebook_id FROM notes_address_offers o JOIN notes n ON n.id = o.note_id
      WHERE n.notebook_id ${IN_IDS}`, ids, ids).map((row) => row.notebook_id));
  const others = [...new Set(notebooks.filter((nb) => nb.owner_id !== userId).map((nb) => nb.owner_id))];
  const names = new Map(others.length
    ? all(`SELECT id, display_name, username FROM users WHERE id ${IN_IDS}`, idList(others))
      .map((user) => [user.id, user.display_name || user.username])
    : []);
  return notebooks.map((notebook) => {
    const id = notebook.id;
    const owned = notebook.owner_id === userId;
    // Reached through a group of its owner's: it sits in that group unless the person keeps it in one of theirs.
    const viaGroup = owned ? null : groups.get(id) ?? null;
    const role = owned ? 'owner' : highest(direct.get(id)?.permission, viaGroup?.permission);
    return serializedNotebook(notebook, {
      role,
      owned,
      viaGroup,
      direct: !owned && direct.has(id),
      counts: counts.get(id) ?? { notes: null, pinned: null },
      shared: shared.has(id),
      place: places.get(id),
      notesShared: notesShared.has(id),
      ownerName: owned ? null : names.get(notebook.owner_id) ?? null,
    });
  });
}

function serializedNotebook(notebook, { role, owned, viaGroup, direct, counts, shared, place, notesShared, ownerName }) {
  return {
    id: notebook.id,
    name: notebook.name,
    is_inbox: Boolean(notebook.is_inbox),
    color: notebook.color,
    icon: notebook.icon,
    // The person's own group for it, theirs or shared with them; else the shared group it came through (null: in none).
    group_id: place?.group_id ?? viaGroup?.id ?? null,
    role,
    shared,
    // Some of its notes are shared on their own: giving it away to a group drops those shares too.
    notes_shared: owned && notesShared,
    owner: owned ? null : { id: notebook.owner_id, name: ownerName },
    // How someone else's notebook reaches the person when only a group of its owner's brings it.
    via: viaGroup && !direct ? { kind: 'group', id: viaGroup.id, name: viaGroup.name } : null,
    note_count: counts.notes || 0,
    pinned_count: counts.pinned || 0,
    sort_order: notebook.sort_order,
    created_at: notebook.created_at,
    updated_at: notebook.updated_at,
    deleted_at: notebook.deleted_at,
  };
}

/** Own notebooks first (the Inbox at the top), then the ones shared with the person. */
export function listNotebooks(userId) {
  inboxOf(userId);
  const rows = all(`SELECT nb.* FROM notebooks nb WHERE nb.id IN (${SEEN_NOTEBOOKS})
    ORDER BY (nb.owner_id = ?) DESC, nb.is_inbox DESC, nb.sort_order, nb.name COLLATE NOCASE, nb.id`,
  ...seenBy(userId), userId);
  return serializeNotebooks(rows, userId);
}

/**
 * Notebooks the person owns that are in the trash: theirs, so each may go for good from there
 * (`can_purge`, purgeNotebook), as a note in the trash says it (listNotes). What each holds is
 * the notes in it, all in the trash with it and all going with it for good: counted as a live
 * notebook's, it said «empty» (`note_count` 0).
 */
export function deletedNotebooks(userId) {
  const rows = all('SELECT * FROM notebooks WHERE owner_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC', userId);
  if (!rows.length) return [];
  const held = new Map(all(`SELECT n.notebook_id AS id, COUNT(*) AS n FROM notes n
    WHERE n.notebook_id ${IN_IDS} GROUP BY n.notebook_id`, idList(rows.map((nb) => nb.id))).map((row) => [row.id, row.n]));
  return serializeNotebooks(rows, userId).map((nb) => ({ ...nb, note_count: held.get(nb.id) ?? 0, can_purge: true }));
}

function notebookFields({ name, color, icon }, { partial }) {
  const fields = {};
  if (name !== undefined || !partial) fields.name = str(name, { field: 'name', min: 1, max: NAME_MAX });
  if (color !== undefined) {
    if (color !== null && (typeof color !== 'string' || !COLOR.test(color))) throw badRequest('field_invalid', { field: 'color' });
    fields.color = color;
  }
  if (icon !== undefined) fields.icon = icon === null || icon === '' ? null : str(icon, { field: 'icon', max: ICON_MAX });
  return fields;
}

/**
 * Something of many people at once, in one query per batch of ≤ 500 of them, grouped by person
 * instead of asked one by one: a Map of every id asked for, exactly as it was asked (the host's
 * user ids are numbers), to its value, `none` for those the query has no row of (no one, or an
 * id that is no account). `rowsOf(marks, batch)` runs the query for a batch: `marks` is its
 * `?, ?, …` for an `IN (…)` and `batch` the ids, as numbers; its rows are `{ u, v }`, the person
 * and the value. The functions of one person below are this with one id, so the two ways of
 * asking can't tell different stories.
 */
export function perPerson(ids, none, rowsOf) {
  const out = new Map();
  /** Each number asked for, with the ids it was asked as (12, "12"). */
  const asked = new Map();
  for (const id of ids) {
    out.set(id, none);
    const number = Number(id);
    if ((typeof id === 'number' || typeof id === 'string') && Number.isInteger(number)) {
      asked.set(number, [...(asked.get(number) || []), id]);
    }
  }
  for (const { u, v } of inBatches([...asked.keys()], rowsOf)) {
    for (const id of asked.get(u) || []) out.set(id, v ?? none);
  }
  return out;
}

/** perPerson() for a single id: its value. */
export const ofOne = (many, userId) => many([userId]).get(userId);

/**
 * The plan's cap on notebooks (notebooks.max): one's own, out of the trash,
 * the Inbox aside. Those shared with someone don't count. Restoring one from
 * the trash needs room like making one. For many people at once (usageAll in
 * module.js), by the same query.
 */
export const ownNotebooksOfMany = (userIds) => perPerson(userIds, 0, (marks, batch) => all(
  `SELECT owner_id AS u, COUNT(*) AS v FROM notebooks
    WHERE owner_id IN (${marks}) AND deleted_at IS NULL AND is_inbox = 0 GROUP BY owner_id`, ...batch));
export const ownNotebooksOf = (userId) => ofOne(ownNotebooksOfMany, userId);

/**
 * The notes someone has: those in the notebooks they own, out of the trash, as
 * the notebooks are counted for their plan. What is in the trash is on its way
 * out; its files still count, as they take room until it is swept (files.js).
 */
export const ownNotesOfMany = (userIds) => perPerson(userIds, 0, (marks, batch) => all(
  `SELECT nb.owner_id AS u, COUNT(*) AS v FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
    WHERE nb.owner_id IN (${marks}) AND nb.deleted_at IS NULL AND n.deleted_at IS NULL GROUP BY nb.owner_id`, ...batch));

/**
 * The last time someone made or changed something in Notes, or null: a notebook
 * made (not the Inbox, which comes by itself on first use), a note made, saved or
 * put in the trash, a file sent. From what the rows say each person did, so what
 * others write in a notebook shared with them doesn't count as theirs (a rename or
 * a restore leaves no name, and isn't seen).
 */
export const activeAtOfMany = (userIds) => perPerson(userIds, null, (marks, batch) => all(
  `SELECT u, MAX(at) AS v FROM (
      SELECT owner_id AS u, MAX(created_at) AS at FROM notebooks WHERE owner_id IN (${marks}) AND is_inbox = 0 GROUP BY owner_id
      UNION ALL SELECT created_by, MAX(created_at) FROM notes WHERE created_by IN (${marks}) GROUP BY created_by
      UNION ALL SELECT updated_by, MAX(updated_at) FROM notes WHERE updated_by IN (${marks}) GROUP BY updated_by
      UNION ALL SELECT deleted_by, MAX(deleted_at) FROM notes WHERE deleted_by IN (${marks}) GROUP BY deleted_by
      UNION ALL SELECT user_id, MAX(created_at) FROM note_files WHERE user_id IN (${marks}) GROUP BY user_id)
    GROUP BY u`, ...batch, ...batch, ...batch, ...batch, ...batch));

const requireNotebookRoom = (userId) => entitlements.require(get('SELECT * FROM users WHERE id = ?', userId),
  'notebooks.max', { current: ownNotebooksOf(userId) });

/**
 * A notebook may be made straight into one of the person's groups (`group_id`). `capped: false`
 * makes it whatever the plan's notebooks.max says: only the example's (sample-data.js), which has
 * to fit any account, Free included. Neither the API nor the MCP passes it.
 */
export function createNotebook(userId, input, { capped = true } = {}) {
  const fields = notebookFields(input, { partial: false });
  const groupId = input.group_id == null ? null : ownGroup(userId, input.group_id).id;
  if (capped) requireNotebookRoom(userId);
  const at = now();
  const order = get('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM notebooks WHERE owner_id = ?', userId).n;
  const { lastInsertRowid } = tx(() => {
    const made = run(
      'INSERT INTO notebooks (owner_id, name, color, icon, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      userId, fields.name, fields.color ?? null, fields.icon ?? null, order, at, at);
    if (groupId) run('INSERT INTO notes_notebook_groups (user_id, notebook_id, group_id) VALUES (?, ?, ?)', userId, made.lastInsertRowid, groupId);
    return made;
  });
  publishNotebook(lastInsertRowid);
  return serializeNotebook(get('SELECT * FROM notebooks WHERE id = ?', lastInsertRowid), userId);
}

export function updateNotebook(userId, id, input) {
  const { notebook } = notebookAccess(userId, id, { owner: true });
  const fields = notebookFields(input, { partial: true });
  // The Inbox has no name of its own: each language gives it one.
  if (notebook.is_inbox && fields.name !== undefined) throw badRequest('inbox_fixed');
  const columns = Object.keys(fields);
  if (columns.length) {
    run(`UPDATE notebooks SET ${columns.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      ...columns.map((c) => fields[c]), now(), id);
    publishNotebook(id);
    // In Cronum Work, what it is linked with shows its new name (suite-core links.js).
    if (fields.name !== undefined) suite.links?.changed('notebook', id);
  }
  return serializeNotebook(get('SELECT * FROM notebooks WHERE id = ?', id), userId);
}

/**
 * In Cronum Work, the links of a notebook and of the notes it took to the trash
 * or brought back show it (suite-core links.js); on its own, nothing to do.
 */
function notebookRelinked(id, noteIds) {
  if (!suite.links) return;
  suite.links.changed('notebook', id);
  for (const noteId of noteIds) suite.links.changed('note', noteId);
}

/**
 * Who uses a notebook besides its owner, accepted: on its own, or through a group of its owner's
 * it sits in. What its owner deleting it tells (deleteNotebook).
 */
const notebookAudience = (notebook) => [...new Set([
  ...all('SELECT user_id FROM notebook_shares WHERE notebook_id = ? AND accepted = 1', notebook.id),
  ...all(`SELECT gs.user_id FROM notes_notebook_groups ng JOIN notes_group_shares gs ON gs.group_id = ng.group_id
    WHERE ng.notebook_id = ? AND ng.user_id = ? AND gs.accepted = 1`, notebook.id, notebook.owner_id),
].map((s) => s.user_id))].filter((person) => person !== notebook.owner_id);

/**
 * Whoever was only offered a notebook, or one of its notes out of the trash (accepted = 0): in no
 * audience, so its trash or its coming back reached nobody of them, and the card of an invitation
 * gone stayed on their sidebar to be pressed. Told apart (publishInvited), their invitations are
 * asked for again.
 */
const invitedToNotebook = (notebookId) => all(`SELECT user_id FROM notebook_shares WHERE notebook_id = ? AND accepted = 0
  UNION SELECT ns.user_id FROM notes_note_shares ns JOIN notes n ON n.id = ns.note_id
    WHERE n.notebook_id = ? AND n.deleted_at IS NULL AND ns.accepted = 0`, notebookId, notebookId).map((r) => r.user_id);

/** Whoever was only offered a note on its own (accepted = 0). */
const invitedToNote = (noteId) => all('SELECT user_id FROM notes_note_shares WHERE note_id = ? AND accepted = 0', noteId)
  .map((r) => r.user_id);

/** Each of them hears that their invitations changed (the notice the page already reads them again on). */
const publishInvited = (people) => { for (const person of new Set(people)) publishPersonal(person, 'invitations'); };

/**
 * Whoever was only invited (accepted = 0) to something of an owner's: a notebook, a note in one of
 * their notebooks, or a group. For their account going (module.js, accounts.whenRemoved): gathered
 * before the hand-over changes whose notebooks they are, told after it (tellInvited), so the cards of
 * what went leave by themselves and those of what passed to an heir name them now.
 */
export const invitedByOwner = (userId) => all(`SELECT s.user_id FROM notebook_shares s JOIN notebooks b ON b.id = s.notebook_id
    WHERE b.owner_id = ? AND s.accepted = 0
  UNION SELECT ns.user_id FROM notes_note_shares ns JOIN notes n ON n.id = ns.note_id JOIN notebooks b ON b.id = n.notebook_id
    WHERE b.owner_id = ? AND ns.accepted = 0
  UNION SELECT gs.user_id FROM notes_group_shares gs JOIN notes_groups g ON g.id = gs.group_id
    WHERE g.user_id = ? AND gs.accepted = 0`, userId, userId, userId)
  .map((r) => r.user_id).filter((id) => id !== userId);

/** Each of them hears that their invitations changed (publishInvited, for module.js). */
export const tellInvited = (people) => publishInvited(people);

/**
 * Whoever hears that a notebook out of the trash is going, gathered while they still reach it, as
 * afterwards nobody does: whoever used it hears it (suite-core ownership.js tellGone), whoever had
 * only one of its notes, shared on its own, hears of that note, and whoever was only offered it, or
 * one of its notes, sees that invitation go. → `tell()`, for once it has gone (deleteNotebook,
 * eraseNotebook).
 */
function notebookGoing(userId, notebook) {
  const audience = notebookAudience(notebook);
  const notesHad = all(`SELECT DISTINCT n.id, n.title, ns.user_id FROM notes n JOIN notes_note_shares ns ON ns.note_id = n.id
    WHERE n.notebook_id = ? AND n.deleted_at IS NULL AND ns.accepted = 1 ORDER BY n.number, n.id`, notebook.id)
    .filter((row) => row.user_id !== notebook.owner_id && !audience.includes(row.user_id));
  const invited = invitedToNotebook(notebook.id);
  return () => {
    publishInvited(invited);
    if (audience.length) tellGone({ kind: 'notebook', name: notebook.name, icon: notebook.icon, actorId: userId, audience, id: notebook.id });
    // One notice per person, of the first of their notes, however many of them the notebook held: one
    // per note and person made fifty emails of a notebook of fifty. The
    // suite's brake makes it once a day from the same owner, whatever else they delete.
    const firstOf = new Map();
    for (const row of notesHad) if (!firstOf.has(row.user_id)) firstOf.set(row.user_id, row);
    for (const row of firstOf.values()) tellGone({ kind: 'note', name: row.title, actorId: userId, audience: [row.user_id], id: row.id });
  };
}

/** To the trash with its notes, all with the same date, so restoring it brings back exactly those. */
export function deleteNotebook(userId, id) {
  const { notebook } = notebookAccess(userId, id, { owner: true });
  if (notebook.is_inbox) throw badRequest('inbox_fixed');
  const at = now();
  const taken = suite.links ? all('SELECT id FROM notes WHERE notebook_id = ? AND deleted_at IS NULL', id).map((n) => n.id) : [];
  const tell = notebookGoing(userId, notebook);
  tx(() => {
    run('UPDATE notes SET deleted_at = ?, deleted_by = ? WHERE notebook_id = ? AND deleted_at IS NULL', at, userId, id);
    run('UPDATE notebooks SET deleted_at = ?, updated_at = ? WHERE id = ?', at, at, id);
  });
  publishNotebook(id, { withNotes: true });
  tell();
  notebookRelinked(id, taken);
}

export function restoreNotebook(userId, id) {
  const { notebook } = notebookAccess(userId, id, { owner: true, deleted: true });
  if (!notebook.deleted_at) return serializeNotebook(notebook, userId);
  requireNotebookRoom(userId);
  const back = suite.links
    ? all('SELECT id FROM notes WHERE notebook_id = ? AND deleted_at = ?', id, notebook.deleted_at).map((n) => n.id) : [];
  tx(() => {
    run('UPDATE notes SET deleted_at = NULL, deleted_by = NULL WHERE notebook_id = ? AND deleted_at = ?', id, notebook.deleted_at);
    run('UPDATE notebooks SET deleted_at = NULL, updated_at = ? WHERE id = ?', now(), id);
  });
  publishNotebook(id, { withNotes: true });
  // Back, its invitations waiting show again.
  publishInvited(invitedToNotebook(id));
  notebookRelinked(id, back);
  return serializeNotebook(get('SELECT * FROM notebooks WHERE id = ?', id), userId);
}

/**
 * The files of notes about to go for good (`where` picks the notes, `n`):
 * their rows go with the notes (ON DELETE CASCADE), and `gone()` takes them
 * off the disk afterwards (files.js; the suite's uploads).
 */
function filesGoing(where, ...params) {
  const paths = all(`SELECT f.path FROM note_files f JOIN notes n ON n.id = f.note_id WHERE ${where}`, ...params).map((f) => f.path);
  return { gone: () => { for (const path of paths) suite.uploads?.remove(path); } };
}

/** Gone for good, with its notes: only from the trash, only its owner. */
export function purgeNotebook(userId, id) {
  const { notebook } = notebookAccess(userId, id, { owner: true, deleted: true });
  if (!notebook.deleted_at) throw badRequest('not_in_trash');
  const notes = suite.links ? all('SELECT id FROM notes WHERE notebook_id = ?', id).map((n) => n.id) : [];
  const files = filesGoing('n.notebook_id = ?', id);
  // Told before it goes: afterwards nobody would be left to tell.
  publishNotebook(id, { withNotes: true });
  run('DELETE FROM notebooks WHERE id = ?', id);
  files.gone();
  notebookRelinked(id, notes);
}

/**
 * Notes gone for good at once, in the trash or not, with their versions, tags, files and search
 * rows (ON DELETE CASCADE and the FTS triggers): what an example made, taken away again
 * (sample-data.js), which never goes through the trash. Whoever had one out of the trash hears it
 * as deleteNote tells it (noteGoing); as purgeNote, the notebooks' tabs are told first, as
 * afterwards whoever had one is not found to tell, the files leave the disk after and the links
 * are told. `notes`: rows of notes `userId` may delete, as the caller checked.
 */
export function eraseNotes(userId, notes) {
  if (!notes.length) return;
  const tells = notes.map((note) => {
    const notebook = get('SELECT * FROM notebooks WHERE id = ?', note.notebook_id);
    return note.deleted_at || !notebook || notebook.deleted_at ? null : noteGoing(userId, note, notebook);
  });
  const ids = idList(notes.map((note) => note.id));
  const files = filesGoing(`n.id ${IN_IDS}`, ids);
  for (const note of notes) publishNotebook(note.notebook_id, { noteId: note.id });
  run(`DELETE FROM notes WHERE id ${IN_IDS}`, ids);
  files.gone();
  for (const note of notes) suite.links?.changed('note', note.id);
  for (const tell of tells) tell?.();
}

/**
 * A notebook gone for good with everything in it, in the trash or not (sample-data.js), as
 * purgeNotebook does it from there. Out of the trash, whoever used it or one of its notes hears it
 * as deleteNotebook tells it (notebookGoing).
 */
export function eraseNotebook(userId, id) {
  const notebook = get('SELECT * FROM notebooks WHERE id = ?', id);
  if (!notebook) return;
  const tell = notebook.deleted_at ? null : notebookGoing(userId, notebook);
  const notes = suite.links ? all('SELECT id FROM notes WHERE notebook_id = ?', id).map((n) => n.id) : [];
  const files = filesGoing('n.notebook_id = ?', id);
  publishNotebook(id, { withNotes: true });
  run('DELETE FROM notebooks WHERE id = ?', id);
  files.gone();
  notebookRelinked(id, notes);
  tell?.();
}

/* --------------------------------- groups --------------------------------- */

/*
 * Each person may keep their notebooks in groups (Work, Home…), one level, as
 * Tasks keeps lists. A group is personal: it is where a notebook sits in that
 * person's sidebar, also one shared with them, and nobody else sees it unless
 * its owner shares the group: then whoever accepts it reaches every notebook
 * of the owner's in it, now and later (sharing, below). The Inbox stays above
 * every group. Deleting a group leaves its notebooks in none, never deletes them.
 */

/** How many groups one person may have: far more than a sidebar can show well. */
export const GROUPS_MAX = 50;

const serializeGroup = (row) => ({ id: row.id, name: row.name, color: row.color, icon: row.icon, sort_order: row.sort_order });

/** Offered to anyone, an address without an account too. */
const groupShared = (groupId) => Boolean(get(`SELECT EXISTS (SELECT 1 FROM notes_group_shares WHERE group_id = ?)
  OR EXISTS (SELECT 1 FROM notes_address_offers WHERE group_id = ?) AS shared`, groupId, groupId).shared);

/** One of the person's own groups as they see it: whether they share it. */
const serializeOwnGroup = (row) => ({ ...serializeGroup(row), shared: groupShared(row.id), shared_with_me: false });

/**
 * The person's groups, in their order, then the groups shared with them that
 * they accepted (by owner and name): those carry their owner and the
 * permission they give.
 */
export function listGroups(userId) {
  const own = all('SELECT * FROM notes_groups WHERE user_id = ? ORDER BY sort_order, id', userId).map(serializeOwnGroup);
  const others = all(`SELECT g.*, gs.permission FROM notes_group_shares gs JOIN notes_groups g ON g.id = gs.group_id
    JOIN users u ON u.id = g.user_id WHERE gs.user_id = ? AND gs.accepted = 1
    ORDER BY COALESCE(u.display_name, u.username) COLLATE NOCASE, g.sort_order, g.id`, userId)
    .map((row) => ({ ...serializeGroup(row), shared: true, shared_with_me: true, owner: personOf(row.user_id), role: row.permission }));
  return [...own, ...others];
}

/**
 * A group the person reaches: their own, or one shared with them that they
 * accepted (`role` its permission). `owner`: only its owner may (403 to whoever
 * it is shared with); anyone else's answers 404.
 */
function groupAccess(userId, id, { owner = false } = {}) {
  const group = Number.isInteger(Number(id)) ? get('SELECT * FROM notes_groups WHERE id = ?', Number(id)) : null;
  if (!group) throw notFound();
  if (group.user_id === userId) return { group, role: 'owner' };
  const share = get('SELECT permission FROM notes_group_shares WHERE group_id = ? AND user_id = ? AND accepted = 1', group.id, userId);
  if (!share) throw notFound();
  if (owner) throw forbidden('owner_only');
  return { group, role: share.permission };
}

/** Each person changes only their own groups. */
const ownGroup = (userId, id) => groupAccess(userId, id, { owner: true }).group;

/**
 * Forgets where someone kept notebooks they no longer reach (a group or a
 * notebook taken back, a notebook moved out of a shared group): offered again,
 * one starts out of their groups.
 */
function forgetLostPlaces(userId) {
  run(`DELETE FROM notes_notebook_groups WHERE user_id = ? AND NOT EXISTS (
    SELECT 1 FROM notebooks nb WHERE nb.id = notes_notebook_groups.notebook_id AND ${REACHES})`, userId, ...seenBy(userId));
}

/** Who a group is shared with, accepted or not. */
const groupAudience = (groupId) => all('SELECT user_id FROM notes_group_shares WHERE group_id = ?', groupId).map((s) => s.user_id);

/**
 * What a group holds changed for whoever it is shared with (a notebook in or
 * out, its name): their sidebars are told and, with `forget`, the places of
 * what they no longer reach forgotten.
 */
function groupsChanged(groupIds, { forget = false } = {}) {
  const people = new Set(groupIds.filter(Boolean).flatMap(groupAudience));
  for (const person of people) {
    if (forget) forgetLostPlaces(person);
    publishPersonal(person, 'groups');
  }
}

/** A group with its name, and a colour and an emoji if wanted: the same rules as a notebook's. */
export function createGroup(userId, input) {
  const fields = notebookFields(input, { partial: false });
  if (get('SELECT COUNT(*) AS n FROM notes_groups WHERE user_id = ?', userId).n >= GROUPS_MAX) {
    throw badRequest('too_many_groups', { max: GROUPS_MAX });
  }
  const order = get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM notes_groups WHERE user_id = ?', userId).n;
  const { lastInsertRowid } = run('INSERT INTO notes_groups (user_id, name, color, icon, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    userId, fields.name, fields.color ?? null, fields.icon ?? null, order, now());
  publishPersonal(userId, 'groups');
  return serializeOwnGroup(get('SELECT * FROM notes_groups WHERE id = ?', lastInsertRowid));
}

export function updateGroup(userId, id, input) {
  const group = ownGroup(userId, id);
  const fields = notebookFields(input, { partial: true });
  const columns = Object.keys(fields);
  if (columns.length) {
    run(`UPDATE notes_groups SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...columns.map((c) => fields[c]), group.id);
    publishPersonal(userId, 'groups');
    groupsChanged([group.id]);
  }
  return serializeOwnGroup(get('SELECT * FROM notes_groups WHERE id = ?', group.id));
}

/**
 * The group goes, and what is in it, as in Tasks: the person's own notebooks
 * to the trash with their notes, where each can be brought back, in no group. A notebook of someone
 * else's they kept here stays theirs, and the Inbox has no group. Whoever it was shared with no
 * longer reaches them through it, and those who had accepted it hear it once, of the group
 * (suite-core ownership.js tellGone): it goes first, so its notebooks don't count them as theirs.
 */
export function deleteGroup(userId, id) {
  const group = ownGroup(userId, id);
  const people = groupAudience(group.id);
  const accepted = all('SELECT user_id FROM notes_group_shares WHERE group_id = ? AND accepted = 1', group.id).map((s) => s.user_id);
  const notebooks = all(`SELECT nb.id FROM notes_notebook_groups ng JOIN notebooks nb ON nb.id = ng.notebook_id
    WHERE ng.group_id = ? AND ng.user_id = ? AND nb.owner_id = ? AND nb.is_inbox = 0 AND nb.deleted_at IS NULL`, group.id, userId, userId);
  run('DELETE FROM notes_groups WHERE id = ?', group.id);
  for (const notebook of notebooks) deleteNotebook(userId, notebook.id);
  publishPersonal(userId, 'groups');
  for (const person of people) {
    forgetLostPlaces(person);
    publishPersonal(person, 'groups');
    publishPersonal(person, 'invitations');
  }
  if (accepted.length) tellGone({ kind: 'group', name: group.name, icon: group.icon, actorId: userId, audience: accepted, id: group.id });
}

/** The person's groups in this order: ids that aren't theirs are ignored, each one counted once. */
export function reorderGroups(userId, ids) {
  if (!Array.isArray(ids)) throw badRequest('field_invalid', { field: 'ids' });
  const mine = new Set(all('SELECT id FROM notes_groups WHERE user_id = ?', userId).map((g) => g.id));
  const order = [...new Set(ids.map(Number))].filter((id) => mine.has(id));
  tx(() => order.forEach((id, i) => run('UPDATE notes_groups SET sort_order = ? WHERE id = ?', i, id)));
  publishPersonal(userId, 'groups');
  return listGroups(userId);
}

/**
 * The person's own notebooks in this order, as they drag them in the sidebar:
 * ids that aren't theirs, the Inbox (always first) and the trash are ignored.
 * Those shared with them keep their owner's order.
 */
export function reorderNotebooks(userId, ids) {
  if (!Array.isArray(ids)) throw badRequest('field_invalid', { field: 'ids' });
  const mine = new Set(all('SELECT id FROM notebooks WHERE owner_id = ? AND is_inbox = 0 AND deleted_at IS NULL', userId).map((nb) => nb.id));
  const order = [...new Set(ids.map(Number))].filter((id) => mine.has(id));
  tx(() => order.forEach((id, i) => run('UPDATE notebooks SET sort_order = ? WHERE id = ?', i, id)));
  publishPersonal(userId, 'groups');
  // Whoever has a group of theirs sees the new order too.
  groupsChanged(all('SELECT id FROM notes_groups WHERE user_id = ?', userId).map((g) => g.id));
  return listNotebooks(userId);
}

/**
 * Puts a notebook the person sees in one of their groups, or in none (`groupId`
 * null). Anyone with the notebook may: it changes only their own sidebar, and
 * one reached through a shared group goes back to it when taken out of theirs.
 * Its owner moving it into or out of a group they share shares it with that
 * group's people, or stops. Into a group someone else shares with them to
 * edit, it becomes that group's owner's (giveNotebookToGroup).
 */
export function setNotebookGroup(userId, notebookId, groupId) {
  const { notebook } = notebookAccess(userId, notebookId);
  const before = get('SELECT group_id FROM notes_notebook_groups WHERE user_id = ? AND notebook_id = ?', userId, notebook.id)?.group_id ?? null;
  let after = null;
  if (groupId == null) {
    run('DELETE FROM notes_notebook_groups WHERE user_id = ? AND notebook_id = ?', userId, notebook.id);
  } else {
    if (notebook.is_inbox) throw badRequest('inbox_not_grouped');
    const { group, role } = groupAccess(userId, groupId);
    if (group.user_id !== userId) return giveNotebookToGroup(userId, notebook, group, role, before);
    after = group.id;
    run(`INSERT INTO notes_notebook_groups (user_id, notebook_id, group_id) VALUES (?, ?, ?)
      ON CONFLICT (user_id, notebook_id) DO UPDATE SET group_id = excluded.group_id`, userId, notebook.id, after);
  }
  publishPersonal(userId, 'groups');
  if (notebook.owner_id === userId && before !== after) groupsChanged([before, after], { forget: true });
  return serializeNotebook(get('SELECT * FROM notebooks WHERE id = ?', notebook.id), userId);
}

/**
 * One's own notebook put in a group someone else shares with one to edit: it
 * becomes the group's owner's, with every note in it, as a note moved into a
 * notebook shared with one becomes that notebook's owner's. It arrives at the
 * end of their notebooks, in that group, and reaches whoever has the group;
 * whoever gave it keeps it through the group, no longer as its owner, and is
 * its first heir if that owner goes (`given_by`, handOverSharedNotebooks). Its
 * shares, and those of its notes on their own, go, with the offers by email
 * still waiting: they were the giver's to give, as a note's are when it moves
 * (updateNote); its notes' public pages too. The new owner needs room
 * for it in their plan (notebooks.max).
 */
function giveNotebookToGroup(userId, notebook, group, role, before) {
  if (notebook.owner_id !== userId) throw forbidden('owner_only');
  if (role !== 'edit') throw forbidden('read_only');
  const heirId = group.user_id;
  const heir = get('SELECT * FROM users WHERE id = ?', heirId);
  const limit = entitlements.limit(heir, 'notebooks.max');
  if (limit != null && ownNotebooksOf(heirId) >= limit) throw conflict('owner_no_room', { name: nameOf(heirId) });
  // Its files count for the new owner from then on (files.js): their plan must take them.
  const bytes = get(`SELECT COALESCE(SUM(f.size), 0) AS n FROM note_files f JOIN notes n ON n.id = f.note_id
    WHERE n.notebook_id = ?`, notebook.id).n;
  if (bytes) {
    if (!entitlements.can(heir, 'attachments')) throw conflict('owner_no_storage', { name: nameOf(heirId) });
    try {
      suite.storage.check(heir, bytes);
    } catch (err) {
      if (err?.code === 'plan_limit') throw conflict('owner_no_storage', { name: nameOf(heirId) });
      throw err;
    }
  }
  const unshared = [...new Set([
    ...all('SELECT user_id FROM notebook_shares WHERE notebook_id = ?', notebook.id),
    ...all('SELECT s.user_id FROM notes_note_shares s JOIN notes n ON n.id = s.note_id WHERE n.notebook_id = ?', notebook.id),
  ].map((s) => s.user_id))];
  // Told while they still have it.
  if (unshared.length) publishNotebook(notebook.id, { withNotes: true });
  tx(() => {
    const last = get('SELECT COALESCE(MAX(sort_order), -1) AS n FROM notebooks WHERE owner_id = ?', heirId).n;
    const at = now();
    run('UPDATE notebooks SET owner_id = ?, given_by = ?, owner_since = ?, sort_order = ?, updated_at = ? WHERE id = ?', heirId, userId, at, last + 1, at, notebook.id);
    run('DELETE FROM notebook_shares WHERE notebook_id = ?', notebook.id);
    run('DELETE FROM notes_note_shares WHERE note_id IN (SELECT id FROM notes WHERE notebook_id = ?)', notebook.id);
    // Taken up later, an offer by email would bring in someone the new owner never asked for.
    run('DELETE FROM notes_address_offers WHERE notebook_id = ? OR note_id IN (SELECT id FROM notes WHERE notebook_id = ?)', notebook.id, notebook.id);
    unpublish('notebook_id = ?', notebook.id);
    // Where the giver and the heir kept it goes: it sits in the group, which brings it to the giver.
    run('DELETE FROM notes_notebook_groups WHERE notebook_id = ? AND user_id IN (?, ?)', notebook.id, userId, heirId);
    run('INSERT INTO notes_notebook_groups (user_id, notebook_id, group_id) VALUES (?, ?, ?)', heirId, notebook.id, group.id);
  });
  for (const person of unshared) {
    forgetLostPlaces(person);
    publishPersonal(person, 'invitations');
  }
  publishPersonal(userId, 'groups');
  publishPersonal(heirId, 'groups');
  // A group of the giver's they shared it through no longer brings it; the heir's group does.
  groupsChanged([before, group.id], { forget: true });
  publishNotebook(notebook.id, { withNotes: true });
  return serializeNotebook(get('SELECT * FROM notebooks WHERE id = ?', notebook.id), userId);
}

/**
 * A group by an approximate name, for the assistant and the search: one of the
 * person's own, or also one shared with them (`shared`). Null when none is close.
 */
export function groupNamed(userId, name, { shared = false } = {}) {
  const wanted = String(name ?? '').trim().toLowerCase();
  if (!wanted) return null;
  const groups = listGroups(userId).filter((g) => shared || !g.shared_with_me);
  return groups.find((g) => g.name.toLowerCase() === wanted)
    ?? groups.find((g) => g.name.toLowerCase().startsWith(wanted)) ?? null;
}

/* --------------------------------- sharing -------------------------------- */

/*
 * A notebook, a group or a single note is offered to someone by their email,
 * to read or to edit, and shows up for them only when they accept it: sharing
 * is offering, not putting something in someone else's sidebar (the same as
 * Tasks' lists). Only its owner offers, changes and takes back; whoever it was
 * offered to may decline it or, later, leave it. A group brings every notebook
 * its owner keeps in it; a note brings its files and versions. The Inbox is no
 * one's but its owner's (a note in it may be shared on its own).
 *
 * The engine is the suite's (suite/sharing.js, which started here): what is
 * Notes' own is each kind's rules below, and the 15 routes it makes from them
 * keep the paths and answers they always had (api.js).
 */

/** The offers an hour one person may make: Notes kept 40 when the brake was its own (0.48.4). */
export const OFFERS_PER_HOUR = 40;

/** A group by its id, or null (an id that isn't a number finds nothing). */
const groupById = (id) => (Number.isInteger(Number(id)) ? get('SELECT * FROM notes_groups WHERE id = ?', Number(id)) : null);

/* ---------------------------- offers by address ---------------------------- */

/*
 * By email, an offer waits under the address it went to (notes_address_offers), whether an
 * account has that address or not: its owner sees the same pending row, by
 * the address, and its tabs get the same notices on the live channel either way. In the owner's
 * list such a row's `user.id` is the offer's, negative —no account's id, which would tell there
 * is one—, and PATCH and DELETE …/shares/-<id> change it or take it back. Only an account that
 * confirmed the address is offered to by it (suite-core sharing.js): one that only typed it, or
 * signs up with it later, finds the invitation once it is confirmed. Accepted, the account shows by
 * its name.
 *
 * The engine keeps them (each kind's `addressOffers`, suite-core sharing.js): its owner sees every
 * account by its name, never its email —picking a chip told them the email—, and an account
 * waiting behind an offer by address only by that offer: PATCH or DELETE …/shares/<its id> answer
 * 404, as for a share that isn't there. An offer by address goes when the invitation it brought is
 * accepted or declined; picked by id, or typed again once they had it, it isn't theirs to answer,
 * and nothing they do moves it: neither their answer to an offer by name, nor leaving, nor a
 * permission given them by name.
 */

/**
 * The offers by address of notebooks, groups and notes, in one table: each with whose offer it is
 * (owner_id, which follows the thing to an heir) and who typed the address (invited_by), who sees
 * it whole; typed again by an heir, it is theirs to see.
 */
const OFFERS = createAddressOffers({
  db: { get, all, run }, table: 'notes_address_offers', owner: 'owner_id',
  kinds: {
    notebook: { key: 'notebook_id', shares: 'notebook_shares' },
    group: { key: 'group_id', shares: 'notes_group_shares' },
    note: { key: 'note_id', shares: 'notes_note_shares' },
  },
});

/** Whether the share of `targetId` was made by picking them (by id): it never stands for an offer by address. */
const pickedById = (kind, thingId, targetId) => Boolean(targetId && sharing.shareRow(kind, thingId, targetId)?.by_id);

/**
 * A new offer made by picking someone (`invited`) is dated now: picked after an offer typed to their
 * address, the row that offer left kept its date, and the owner's list showed them dated, and
 * ordered, with the address when it was theirs.
 */
function pickedNow(kind, thingId, targetId, invited) {
  if (!invited || !pickedById(kind, thingId, targetId)) return;
  const { table, key } = KINDS[kind];
  run(`UPDATE ${table} SET created_at = ? WHERE ${key} = ? AND user_id = ? AND accepted = 0`, now(), thingId, targetId);
}

/** Who has a thing: its owner and each person it was offered to, those waiting by their address. */
export const sharesFor = (kind, userId, id) => sharing.list(kind, userId, id);

/**
 * A new permission for an offer by address (PATCH …/shares/-<id>), counted as an offer made again,
 * whether an account waits behind it or none. → its row, as the owner's list shows it.
 */
export const setAddressPermission = (kind, userId, id, offerId, permission) => sharing.setPermission(kind, userId, id, -offerId, permission);

/** Takes back an offer by address (DELETE …/shares/-<id>), with the account waiting behind it if there is one. */
export const withdrawAddressOffer = (kind, userId, id, offerId) => sharing.remove(kind, userId, id, -offerId);

/**
 * Of who has a thing, as its owner's list shows them, the one the MCP names to take it back: an
 * offer waiting under an address as the list shows it (whole, or masked as `m•••@example.com` to an
 * heir), or an account by the name it shows. Never an account by its email, which the list doesn't
 * show: finding it told the owner whose that address is. → that row, or null,
 * also when two rows read the same.
 */
export function shareByEmail(shares, email) {
  const wanted = String(email ?? '').trim().toLowerCase();
  if (!wanted) return null;
  const one = (rows) => (rows.length === 1 ? rows[0] : null);
  const byAddress = shares.filter((s) => s.user?.email && String(s.user.email).toLowerCase() === wanted);
  if (byAddress.length) return one(byAddress);
  return one(shares.filter((s) => !s.user?.email && s.user?.id > 0 && String(s.user.name ?? '').trim().toLowerCase() === wanted));
}

const KINDS = {
  notebook: {
    table: 'notebook_shares', key: 'notebook_id',
    owner: { join: 'JOIN notebooks t ON t.id = s.notebook_id', column: 't.owner_id' },
    // Where its offers by email wait (offers by address, above), which the owner's list shows.
    addressOffers: OFFERS,
    // Picked by id or typed by address, told apart (migration 13): neither says whose an address is.
    byId: 'by_id',
    path: '/api/notebooks/:id',
    own: (userId, id) => notebookAccess(userId, id, { owner: true }).notebook,
    offering: (userId, notebook) => { if (notebook.is_inbox) throw badRequest('inbox_not_shared'); },
    read(userId, id) {
      const { notebook, role } = notebookAccess(userId, id);
      return { thing: notebook, role, ownerId: notebook.owner_id };
    },
    offered({ thing, targetId, invited }) {
      pickedNow('notebook', thing.id, targetId, invited);
      publishNotebook(thing.id);
      publishPersonal(targetId, 'invitations');
    },
    changed({ thing, targetId }) {
      publishNotebook(thing.id);
      publishPersonal(targetId, 'invitations');
    },
    // Its owner takes it back from anyone, also from the trash; anyone else only from themselves.
    leaving(userId, id, targetId) {
      const notebook = get('SELECT * FROM notebooks WHERE id = ?', id);
      if (!notebook) throw notFound();
      if (targetId !== userId) notebookAccess(userId, id, { owner: true, deleted: true });
      return { thing: notebook, ownerId: notebook.owner_id };
    },
    removing: ({ thing }) => publishNotebook(thing.id),
    removed({ thing, targetId }) {
      // Where they kept it goes with it, unless a group still brings it: offered again, it starts out of their groups.
      if (targetId) forgetLostPlaces(targetId);
      publishPersonal(targetId, 'invitations');
      publishPersonal(thing.owner_id, 'invitations');
    },
    pending(userId, id) {
      const notebook = get('SELECT * FROM notebooks WHERE id = ? AND deleted_at IS NULL', id);
      if (!notebook) throw notFound('no_pending_invitation');
      return notebook;
    },
    // The group it goes into, checked before the offer is taken up: refused after, the answer was
    // 404 with the offer accepted all the same. Only one's own:
    // into someone else's it would be given to them, and it isn't the person's to give.
    accepting({ userId, body }) {
      const groupId = idOrNull(body?.group_id, 'group_id');
      if (groupId) ownGroup(userId, groupId);
    },
    // Accepting may put the notebook straight into one of the person's groups.
    accepted({ userId, thing, body }) {
      publishNotebook(thing.id);
      const groupId = idOrNull(body?.group_id, 'group_id');
      return groupId ? setNotebookGroup(userId, thing.id, groupId) : serializeNotebook(thing, userId);
    },
    // A notebook's invitation keeps the fields it always had (`notebook`).
    invitation: {
      select: 'nb.id, nb.name, nb.color, nb.icon', join: 'JOIN notebooks nb ON nb.id = s.notebook_id',
      where: 'nb.deleted_at IS NULL', owner: 'nb.owner_id',
      shape: (row) => ({ notebook: { id: row.id, name: row.name, color: row.color, icon: row.icon } }),
    },
  },

  group: {
    table: 'notes_group_shares', key: 'group_id',
    owner: { join: 'JOIN notes_groups t ON t.id = s.group_id', column: 't.user_id' },
    addressOffers: OFFERS,
    // Picked by id or typed by address, told apart (migration 13): neither says whose an address is.
    byId: 'by_id',
    path: '/api/notebook-groups/:id',
    own: (userId, id) => ownGroup(userId, id),
    read(userId, id) {
      const { group, role } = groupAccess(userId, id);
      return { thing: group, role, ownerId: group.user_id };
    },
    offered({ userId, thing, targetId, invited }) {
      pickedNow('group', thing.id, targetId, invited);
      publishPersonal(userId, 'groups');
      publishPersonal(targetId, 'invitations');
      publishPersonal(targetId, 'groups');
    },
    changed({ targetId }) {
      publishPersonal(targetId, 'invitations');
      publishPersonal(targetId, 'groups');
    },
    // Where they kept the notebooks it brought goes too, unless they still reach them otherwise.
    leaving(userId, id, targetId) {
      const group = groupById(id);
      if (!group) throw notFound();
      if (targetId !== userId) ownGroup(userId, group.id);
      return { thing: group, ownerId: group.user_id };
    },
    removed({ thing, targetId }) {
      if (targetId) forgetLostPlaces(targetId);
      for (const person of [targetId, thing.user_id]) {
        publishPersonal(person, 'groups');
        publishPersonal(person, 'invitations');
      }
    },
    pending(userId, id) {
      const group = groupById(id);
      if (!group) throw notFound('no_pending_invitation');
      return group;
    },
    // It shows up after one's own groups, with its notebooks.
    accepted({ userId, thing }) {
      publishPersonal(userId, 'groups');
      publishPersonal(thing.user_id, 'invitations');
      return listGroups(userId).find((g) => g.id === thing.id && g.shared_with_me);
    },
    invitation: {
      select: 'g.id, g.name, g.color, g.icon', join: 'JOIN notes_groups g ON g.id = s.group_id', owner: 'g.user_id',
      shape: (row) => ({ group: { id: row.id, name: row.name, color: row.color, icon: row.icon } }),
    },
  },

  note: {
    table: 'notes_note_shares', key: 'note_id',
    owner: { join: 'JOIN notes n ON n.id = s.note_id JOIN notebooks t ON t.id = n.notebook_id', column: 't.owner_id' },
    addressOffers: OFFERS,
    // Picked by id or typed by address, told apart (migration 13): neither says whose an address is.
    byId: 'by_id',
    path: '/api/notes/:id',
    // Only its notebook's owner; it goes with the note wherever it moves.
    own: (userId, id) => noteAccess(userId, id, { owner: true }).note,
    name: (note) => note.title,
    // Who has it on its own (not through its notebook).
    read(userId, id) {
      const { note, notebook, role } = noteAccess(userId, id);
      return { thing: note, role, ownerId: notebook.owner_id };
    },
    offered({ thing, targetId, invited }) {
      pickedNow('note', thing.id, targetId, invited);
      publishNotebook(thing.notebook_id, { noteId: thing.id });
      publishPersonal(targetId, 'invitations');
    },
    changed({ thing, targetId }) {
      publishNotebook(thing.notebook_id, { noteId: thing.id });
      publishPersonal(targetId, 'invitations');
    },
    // Its notebook's owner, also with the note or the notebook in the trash; whoever reads it is told
    // it isn't theirs (403), anyone else finds nothing (404).
    leaving(userId, id, targetId) {
      const note = get('SELECT * FROM notes WHERE id = ?', id);
      if (!note) throw notFound();
      const notebook = get('SELECT * FROM notebooks WHERE id = ?', note.notebook_id);
      if (targetId !== userId && notebook.owner_id !== userId) {
        noteAccess(userId, note.id, { deleted: null });
        throw forbidden('owner_only');
      }
      return { thing: note, ownerId: notebook.owner_id };
    },
    removing: ({ thing }) => publishNotebook(thing.notebook_id, { noteId: thing.id }),
    removed({ ownerId, targetId }) {
      publishPersonal(targetId, 'invitations');
      publishPersonal(ownerId, 'invitations');
    },
    pending(userId, id) {
      const note = get(`SELECT n.* FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
        WHERE n.id = ? AND n.deleted_at IS NULL AND nb.deleted_at IS NULL`, id);
      if (!note) throw notFound('no_pending_invitation');
      return note;
    },
    // It shows up under Shared with me.
    accepted({ userId, thing }) {
      publishNotebook(thing.notebook_id, { noteId: thing.id });
      return serializeNote(thing, userId);
    },
    invitation: {
      select: 'n.id, n.title, n.notebook_id, nb.color',
      join: 'JOIN notes n ON n.id = s.note_id JOIN notebooks nb ON nb.id = n.notebook_id',
      where: 'n.deleted_at IS NULL AND nb.deleted_at IS NULL', owner: 'nb.owner_id',
      shape: (row) => ({ note: { id: row.id, title: row.title, notebook_id: row.notebook_id, color: row.color } }),
    },
  },
};

export const sharing = createSharing({
  // Every offer, change, withdrawal and leave goes in /admin › Activity. suite.audit is
  // read when a line is written: it may not be there yet while this file loads. Kits before 0.290.0 ignore it.
  audit: { record: (entry) => suite.audit?.record(entry) },
  module: 'notes',
  db: { get, all, run },
  // One brake for the whole install where the suite has one (suite.shareBrake, 0.295.0):
  // in Cronum Work every module's offers count together. On its own, Notes' 40 an hour.
  brake: suite.shareBrake ?? createShareBrake({ offersPerHour: OFFERS_PER_HOUR }),
  // By email always, and by push too to whoever has a device that takes it (in Cronum Work, the
  // phone's app): since suite-core 0.212.0 the push no longer stands in for the email.
  notify: NOTICES,
  hasPush: (userId) => (suite.push?.subscriptionsOf?.([userId]) || []).length > 0,
  requirePlan: (userId) => entitlements.require(get('SELECT * FROM users WHERE id = ?', userId), 'sharing'),
  kinds: KINDS,
});

/** Someone as the sharing screens show them: by their name. */
const personOf = (userId, options) => sharing.personOf(userId, options);
const sharesOf = (kind, id, options) => sharing.sharesOf(kind, id, options);

/*
 * What the MCP (mcp-tools.js) and Settings › Sharing use, as they always did:
 * the routes themselves are the engine's (api.js).
 */

/** Who has a notebook: its owner and each person it was offered to. → { role, owner, shares }. */
export const listShares = (userId, notebookId) => sharesFor('notebook', userId, notebookId);
/** Offers a notebook by email (or `user_id`), or changes a permission. → { share, invited }. */
export const shareNotebook = (userId, notebookId, body) => sharing.share('notebook', userId, notebookId, body);
export const removeShare = (userId, notebookId, targetId) => sharing.remove('notebook', userId, notebookId, targetId);
export const listGroupShares = (userId, groupId) => sharesFor('group', userId, groupId);
export const shareGroup = (userId, groupId, body) => sharing.share('group', userId, groupId, body);
export const removeGroupShare = (userId, groupId, targetId) => sharing.remove('group', userId, groupId, targetId);
export const listNoteShares = (userId, noteId) => sharesFor('note', userId, noteId);
export const shareNote = (userId, noteId, body) => sharing.share('note', userId, noteId, body);
export const removeNoteShare = (userId, noteId, targetId) => sharing.remove('note', userId, noteId, targetId);
/** Taking up an offer, as the routes do (POST …/accept): for the MCP and the tests. */
export const acceptShare = (userId, notebookId) => sharing.accept('notebook', userId, notebookId);
export const acceptGroupShare = (userId, groupId) => sharing.accept('group', userId, groupId);
export const acceptNoteShare = (userId, noteId) => sharing.accept('note', userId, noteId);

/**
 * What was offered to the person that they have not answered yet, newest
 * first: notebooks, groups and notes, each with its `kind`. A notebook's keeps
 * the fields it always had (`notebook`); a group's has `group`, a note's `note`.
 */
export const pendingShares = (userId) => {
  sharing.claimAddressOffers(userId);
  return sharing.pending(userId);
};

/** How many notes the person reaches only because they were shared with them one by one: Shared with me. */
export const sharedNotesCount = (userId) => get(`SELECT COUNT(*) AS n FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
  JOIN notes_note_shares ns ON ns.note_id = n.id
  WHERE ns.user_id = ? AND ns.accepted = 1 AND n.deleted_at IS NULL AND nb.deleted_at IS NULL AND NOT ${REACHES}`,
userId, ...seenBy(userId)).n;

const KIND_ORDER = { group: 0, notebook: 1, note: 2 };
const byKindAndName = (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
  || String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' }) || a.id - b.id;

/**
 * Everything the person shares and everything shared with them, for Settings ›
 * Sharing. `mine`: what they own that was offered to anyone (accepted or not),
 * with who has it; `with_me`: every offer made to them, answered or not, with
 * whose it is and the permission of that offer. Notes carry where they are
 * (`path`, "Group › Notebook") and their notebook, to open them.
 */
export function sharingOverview(userId) {
  const t = translator(userLanguage(get('SELECT * FROM users WHERE id = ?', userId)));
  const notebookName = (nb) => (nb.is_inbox ? t('notebooks.inbox') : nb.name);
  const people = (kind, id) => sharesOf(kind, id, { owner: true, viewer: userId })
    .map(({ user, permission, accepted }) => ({ user, permission, accepted }));
  const ownerGroup = (nb) => get(`SELECT g.name FROM notes_notebook_groups ng JOIN notes_groups g ON g.id = ng.group_id
    WHERE ng.notebook_id = ? AND ng.user_id = ?`, nb.id, nb.owner_id)?.name ?? null;
  const pathOf = (nb, withNotebook) => [ownerGroup(nb), withNotebook ? notebookName(nb) : null].filter(Boolean).join(' › ') || null;
  const noteName = (row) => row.title || t('notes.untitled');

  const mine = [
    ...all(`SELECT * FROM notes_groups g WHERE g.user_id = ? AND (EXISTS (SELECT 1 FROM notes_group_shares s WHERE s.group_id = g.id)
      OR EXISTS (SELECT 1 FROM notes_address_offers o WHERE o.group_id = g.id))`, userId)
      .map((g) => ({ kind: 'group', id: g.id, name: g.name, color: g.color, icon: g.icon, path: null, people: people('group', g.id) })),
    // Also from the trash: what one shares can be taken back while it waits there.
    ...all(`SELECT * FROM notebooks nb WHERE nb.owner_id = ?
      AND (EXISTS (SELECT 1 FROM notebook_shares s WHERE s.notebook_id = nb.id)
        OR EXISTS (SELECT 1 FROM notes_address_offers o WHERE o.notebook_id = nb.id))`, userId)
      .map((nb) => ({
        kind: 'notebook', id: nb.id, name: notebookName(nb), color: nb.color, icon: nb.icon, path: pathOf(nb, false), people: people('notebook', nb.id),
      })),
    ...all(`SELECT n.id, n.title, n.notebook_id FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
      WHERE nb.owner_id = ? AND (EXISTS (SELECT 1 FROM notes_note_shares s WHERE s.note_id = n.id)
        OR EXISTS (SELECT 1 FROM notes_address_offers o WHERE o.note_id = n.id))`, userId)
      .map((row) => {
        const nb = get('SELECT * FROM notebooks WHERE id = ?', row.notebook_id);
        return {
          kind: 'note', id: row.id, name: noteName(row), color: nb.color, icon: null, path: pathOf(nb, true),
          notebook_id: nb.id, people: people('note', row.id),
        };
      }),
  ].sort(byKindAndName);

  const offered = (row) => ({ owner: personOf(row.owner_id), permission: row.permission, accepted: Boolean(row.accepted) });
  const withMe = [
    ...all(`SELECT g.*, g.user_id AS owner_id, s.permission, s.accepted FROM notes_group_shares s
      JOIN notes_groups g ON g.id = s.group_id WHERE s.user_id = ?`, userId)
      .map((g) => ({ kind: 'group', id: g.id, name: g.name, color: g.color, icon: g.icon, path: null, ...offered(g) })),
    ...all(`SELECT nb.*, s.permission, s.accepted FROM notebook_shares s JOIN notebooks nb ON nb.id = s.notebook_id
      WHERE s.user_id = ? AND nb.deleted_at IS NULL`, userId)
      .map((nb) => ({ kind: 'notebook', id: nb.id, name: notebookName(nb), color: nb.color, icon: nb.icon, path: null, ...offered(nb) })),
    ...all(`SELECT n.id, n.title, n.notebook_id, nb.name AS notebook_name, nb.is_inbox, nb.color, nb.owner_id, s.permission, s.accepted
      FROM notes_note_shares s JOIN notes n ON n.id = s.note_id JOIN notebooks nb ON nb.id = n.notebook_id
      WHERE s.user_id = ? AND n.deleted_at IS NULL AND nb.deleted_at IS NULL`, userId)
      .map((row) => ({
        kind: 'note', id: row.id, name: noteName(row), color: row.color, icon: null,
        path: row.is_inbox ? t('notebooks.inbox') : row.notebook_name, notebook_id: row.notebook_id, ...offered(row),
      })),
  ].sort(byKindAndName);
  return { mine, with_me: withMe };
}

/* ---------------------------------- notes --------------------------------- */

/**
 * The excerpts made last, by the start of the note they come from (what excerptOf reads, at most
 * 4 × EXCERPT_MAX characters): the same start makes the same excerpt, and reading its Markdown is
 * most of what a list costs. A list is asked for again on every notice; its notes mostly haven't
 * changed. The oldest read go first past EXCERPTS_KEPT.
 */
const excerpts = new Map();
const EXCERPTS_KEPT = 3000;

/** The words after the title, for a list: the start of the note without its marks. */
export function excerptOf(body) {
  const source = String(body ?? '');
  // The title's line: the first with words (an empty line may be written "&nbsp;"). Found line by
  // line from the start, without splitting the whole note: a list reads a page of them.
  let rest = '';
  for (let from = 0; ;) {
    const end = source.indexOf('\n', from);
    if (titleOf(end < 0 ? source.slice(from) : source.slice(from, end))) {
      // A long note is cut before reading it: a list never needs more than its start.
      rest = end < 0 ? '' : source.slice(end + 1, end + 1 + 4 * EXCERPT_MAX);
      break;
    }
    if (end < 0) break;
    from = end + 1;
  }
  if (excerpts.has(rest)) {
    const known = excerpts.get(rest);
    // Read last: it goes to the end of the line of those kept, the first to go is the oldest read.
    excerpts.delete(rest);
    excerpts.set(rest, known);
    return known;
  }
  const text = plainText(rest).replace(/\s+/g, ' ').trim();
  const excerpt = text.length > EXCERPT_MAX ? `${text.slice(0, EXCERPT_MAX - 1).trimEnd()}…` : text;
  excerpts.set(rest, excerpt);
  if (excerpts.size > EXCERPTS_KEPT) excerpts.delete(excerpts.keys().next().value);
  return excerpt;
}

const deriveTitle = (body) => titleOf(body).slice(0, TITLE_MAX);

/** The person's own tags on a note. */
const tagsOn = (userId, noteId) => tagsOnMany(userId, [noteId]).get(noteId) ?? [];

/** The person's own tags on each of these notes, by name: a Map of note id to its tags (none: not in it). */
function tagsOnMany(userId, noteIds) {
  if (!noteIds.length) return new Map();
  const rows = all(`SELECT nt.note_id, t.id, t.name, t.color FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
    WHERE nt.note_id ${IN_IDS} AND t.user_id = ? ORDER BY t.name COLLATE NOCASE`, idList(noteIds), userId);
  const out = new Map();
  for (const { note_id: noteId, ...tag } of rows) {
    if (!out.has(noteId)) out.set(noteId, []);
    out.get(noteId).push(tag);
  }
  return out;
}

/** A note as a list shows it: no body. */
export const serializeSummary = (note, userId) => serializeSummaries([note], userId)[0];

/**
 * Notes as a list shows them, a page at once: the person's tags on them and which are shared on
 * their own in one query each, not two per note.
 */
export function serializeSummaries(notes, userId) {
  if (!notes.length) return [];
  const ids = notes.map((note) => note.id);
  const tags = tagsOnMany(userId, ids);
  // Offered to an address without an account too.
  const shared = new Set(all(`SELECT note_id FROM notes_note_shares WHERE note_id ${IN_IDS}
    UNION SELECT note_id FROM notes_address_offers WHERE note_id ${IN_IDS}`, idList(ids), idList(ids))
    .map((row) => row.note_id));
  return notes.map((note) => summaryOf(note, { tags: tags.get(note.id) ?? [], shared: shared.has(note.id) }));
}

function summaryOf(note, { tags, shared }) {
  return {
    id: note.id,
    notebook_id: note.notebook_id,
    number: note.number,
    title: note.title,
    excerpt: excerptOf(note.body),
    pinned: Boolean(note.pinned),
    version: note.version,
    daily_date: note.daily_date,
    tags,
    // Offered to someone on its own (the list's shared mark), an address without an account too.
    shared,
    // Who wrote it, by id: in a notebook shared to edit, its writer sends it to the trash from its
    // row as from its detail (views.js noteSwipe, deleteNote). The whole note says the name too.
    created_by: note.created_by ? { id: note.created_by } : null,
    created_at: note.created_at,
    updated_at: note.updated_at,
    deleted_at: note.deleted_at,
    // In the trash, who sent it there, by name: «Deleted by Leo», as Tasks' trash says it. Nobody
    // is told by push.
    deleted_by: note.deleted_at && note.deleted_by ? { id: note.deleted_by, name: nameOf(note.deleted_by) } : null,
  };
}

/** A note whole, with who wrote it and where it lives. */
export function serializeNote(note, userId) {
  const notebook = get('SELECT * FROM notebooks WHERE id = ?', note.notebook_id);
  const notebookRole = roleIn(userId, notebook);
  return {
    ...serializeSummary(note, userId),
    body: note.body,
    notebook: { id: notebook.id, name: notebook.name, is_inbox: Boolean(notebook.is_inbox), color: notebook.color, icon: notebook.icon },
    role: highest(notebookRole, noteShareOf(userId, note.id)),
    // Reached only because the note itself was shared with the person: whose it is.
    owner: notebookRole ? null : personOf(notebook.owner_id),
    created_by: note.created_by ? { id: note.created_by, name: nameOf(note.created_by) } : null,
    updated_by: note.updated_by ? { id: note.updated_by, name: nameOf(note.updated_by) } : null,
    versions: get('SELECT COUNT(*) AS n FROM note_versions WHERE note_id = ?', note.id).n,
    // Its public page's link, to its notebook's owner only: the token is the page's one key.
    ...(notebookRole === 'owner' ? { public_url: publicUrl(note.public_token) } : {}),
  };
}

const ORDER = {
  updated: 'n.pinned DESC, n.updated_at DESC, n.id DESC',
  created: 'n.pinned DESC, n.created_at DESC, n.id DESC',
  title: "n.pinned DESC, n.title COLLATE NOCASE, n.id",
};

/**
 * Notes the person sees: of one notebook, of a tag, only pinned ones, the
 * trash, or those shared with them one by one (`shared`: Shared with me, the
 * ones whose notebook they don't otherwise reach). All notes, Pinned and the
 * trash are those of the notebooks they see (in the trash a note shared on its
 * own reaches nobody else: noteAccess); a tag also takes the notes shared with
 * them. Pinned notes first, then by `sort`.
 *
 * Only among what the person reaches (SEEN_NOTEBOOKS, or the tag's own notes): checked note by note
 * against VISIBLE, All notes went through every note of the install.
 */
export function listNotes(userId, {
  notebookId = null, tagId = null, pinned = false, trash = false, shared = false, sort = 'updated', limit = 200, offset = 0,
} = {}) {
  if (notebookId) notebookAccess(userId, notebookId);
  if (shared) return sharedNotes(userId, { sort, limit, offset });
  // From the notes the person reaches (SEEN_NOTEBOOKS, SEEN_NOTES: what VISIBLE and NOTE_VISIBLE
  // say), or from the tag's own notes, then those of them the person sees: never from every note
  // of the install. Their ids sorted and cut to the page before a row is read whole, bodies and
  // all. In the trash, through the notebook only (noteAccess).
  const where = [];
  const params = [];
  if (tagId) {
    where.push('n.id IN (SELECT nt.note_id FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE t.id = ? AND t.user_id = ?)',
      `EXISTS (SELECT 1 FROM notebooks nb WHERE nb.id = n.notebook_id AND ${trash ? VISIBLE : NOTE_VISIBLE})`);
    params.push(tagId, userId, ...(trash ? seenBy(userId) : noteSeenBy(userId)));
  } else {
    where.push(`n.notebook_id IN (${SEEN_NOTEBOOKS})`);
    params.push(...seenBy(userId));
  }
  where.push(trash ? 'n.deleted_at IS NOT NULL' : 'n.deleted_at IS NULL');
  if (notebookId) { where.push('n.notebook_id = ?'); params.push(notebookId); }
  if (pinned) where.push('n.pinned = 1');
  const order = trash ? 'n.deleted_at DESC, n.id DESC' : ORDER[sort] || ORDER.updated;
  const ids = all(`SELECT n.id FROM notes n WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ...params, limit, offset).map((row) => row.id);
  const summaries = serializeSummaries(rowsInOrder('notes', ids), userId);
  if (!trash) return summaries;
  // In the trash, whether the person may delete each for good: only its notebook's owner (purgeNote),
  // so emptying it offers and counts only those.
  const own = new Set(all('SELECT id FROM notebooks WHERE owner_id = ?', userId).map((nb) => nb.id));
  return summaries.map((note) => ({ ...note, can_purge: own.has(note.notebook_id) }));
}

/**
 * Notes shared with the person one by one whose notebook they don't reach
 * otherwise, as a list shows them, with whose each one is, the permission and
 * its notebook (which isn't among theirs).
 */
function sharedNotes(userId, { sort = 'updated', limit = 200, offset = 0 } = {}) {
  const rows = all(`SELECT n.*, ns.permission AS shared_permission FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
    JOIN notes_note_shares ns ON ns.note_id = n.id
    WHERE ns.user_id = ? AND ns.accepted = 1 AND n.deleted_at IS NULL AND nb.deleted_at IS NULL AND NOT ${REACHES}
    ORDER BY ${ORDER[sort] || ORDER.updated} LIMIT ? OFFSET ?`, userId, ...seenBy(userId), limit, offset);
  const summaries = serializeSummaries(rows, userId);
  const notebooks = new Map(rowsInOrder('notebooks', [...new Set(rows.map((n) => n.notebook_id))]).map((nb) => [nb.id, nb]));
  const owners = new Map();
  const ownerOf = (id) => {
    if (!owners.has(id)) owners.set(id, personOf(id));
    const person = owners.get(id);
    return person && typeof person === 'object' ? { ...person } : person;
  };
  return rows.map((n, i) => {
    const nb = notebooks.get(n.notebook_id);
    return {
      ...summaries[i],
      role: n.shared_permission,
      owner: ownerOf(nb.owner_id),
      notebook: { id: nb.id, name: nb.name, is_inbox: Boolean(nb.is_inbox), color: nb.color, icon: nb.icon },
    };
  });
}

export function getNote(userId, id, { deleted = false } = {}) {
  return serializeNote(noteAccess(userId, id, { deleted }).note, userId);
}

/** The note #n of a notebook, for the MCP. */
export function noteByNumber(userId, notebookId, number) {
  notebookAccess(userId, notebookId);
  const note = get('SELECT * FROM notes WHERE notebook_id = ? AND number = ? AND deleted_at IS NULL', notebookId, number);
  if (!note) throw notFound();
  return note;
}

const bodyOf = (value) => (value == null ? '' : str(value, { field: 'body', max: BODY_MAX, trim: false }));

/**
 * A new note. With `clientRef` (the browser's provisional id, the MCP never
 * sends one) creating it twice makes it once: the outbox may send a creation
 * again after a cut, and the same note comes back.
 */
export function createNote(userId, { notebookId = null, body = '', clientRef = null, pinned = false, tags = null, dailyDate = null } = {}) {
  const ref = clientRef == null ? null : str(clientRef, { field: 'client_ref', max: CLIENT_REF_MAX });
  if (ref) {
    const existing = get('SELECT * FROM notes WHERE created_by = ? AND client_ref = ?', userId, ref);
    if (existing) {
      // The reference stays theirs for good, but the note may have left their reach since (access
      // withdrawn, moved to a notebook they can't see): then nothing of it comes back. Trashed
      // notes still answer, as they are theirs to see.
      try {
        noteAccess(userId, existing.id, { deleted: null });
      } catch {
        throw conflict('client_ref_taken');
      }
      return serializeNote(existing, userId);
    }
  }
  const notebook = notebookId ? notebookAccess(userId, notebookId, { write: true }).notebook : inboxOf(userId);
  const text = bodyOf(body);
  // Tags it can't have refuse the note before it is made: refused after, it stayed made, and an
  // assistant that corrects them and tries again made it twice.
  if (tags) tagNames(tags);
  const at = now();
  const id = tx(() => {
    const { next_note_number: number } = get('SELECT next_note_number FROM notebooks WHERE id = ?', notebook.id);
    run('UPDATE notebooks SET next_note_number = next_note_number + 1, updated_at = ? WHERE id = ?', at, notebook.id);
    return run(`INSERT INTO notes (notebook_id, number, title, body, pinned, daily_date, created_by, updated_by, client_ref, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    notebook.id, number, deriveTitle(text), text, pinned ? 1 : 0, dailyDate, userId, userId, ref, at, at).lastInsertRowid;
  });
  if (tags) setNoteTags(userId, id, tags, { quiet: true });
  publishNotebook(notebook.id, { noteId: id });
  return serializeNote(get('SELECT * FROM notes WHERE id = ?', id), userId);
}

/**
 * Keeps the text a note had before this save as a version, when a new editing
 * session starts: the last save was long enough ago, or someone else made it.
 * Two people writing in it at once hand it over on almost every save: then one
 * version per session is enough, the first, and none more until it is
 * SESSION_MINUTES old. An empty note has nothing worth keeping.
 * Past the newest VERSIONS_KEPT, the last of each day is enough: two people
 * writing by turns all day long leave one a minute, and every one is a whole
 * copy of the note.
 * A version says when its text was written (created_at, what History shows) and when it was kept
 * (kept_at, now): its plan's days count from the second, so the text of a note untouched for a
 * month and rewritten today stays as long as the plan says.
 */
function keepVersion(note, userId, { always = false } = {}) {
  if (!note.body.trim()) return;
  const since = new Date(Date.now() - SESSION_MINUTES * 60_000).toISOString();
  const quiet = note.updated_at < since;
  if (!always && !quiet) {
    if (note.updated_by === userId) return;
    if (get('SELECT 1 FROM note_versions WHERE note_id = ? AND COALESCE(kept_at, created_at) >= ? LIMIT 1', note.id, since)) return;
  }
  run('INSERT INTO note_versions (note_id, version, body, edited_by, created_at, kept_at) VALUES (?, ?, ?, ?, ?, ?)',
    note.id, note.version, note.body, note.updated_by, note.updated_at, now());
  run(`DELETE FROM note_versions WHERE note_id = ? AND id NOT IN (
      SELECT id FROM note_versions WHERE note_id = ? ORDER BY created_at DESC, id DESC LIMIT ?)
    AND id NOT IN (SELECT MAX(id) FROM note_versions WHERE note_id = ? GROUP BY substr(created_at, 1, 10))`,
  note.id, note.id, VERSIONS_KEPT, note.id);
}

/**
 * Changes a note: its text, pinned, or its notebook. A new text says which
 * version it started from (`baseVersion`); if the note moved on in the
 * meantime the answer is 409 note_conflict with the note as it is now, and
 * nothing is overwritten. Every save of a text counts one version more, so a
 * browser that queued several saves offline knows which each one starts from.
 * `keepAlways` keeps the text before it as a version even inside an editing
 * session: an assistant rewriting a note writes as its person, but its rewrite
 * is not part of what they were typing.
 */
export function updateNote(userId, id, { body, baseVersion = null, pinned, notebookId, keepAlways = false, copy = false } = {}) {
  // A copy of it somewhere of one's own is for whoever reaches it, also only to read: it changes
  // nothing of the note. Anything else is for whoever may write in it.
  const copying = copy && body === undefined && pinned === undefined && notebookId != null;
  const { note } = noteAccess(userId, id, { write: !copying });
  const changed = new Set([note.notebook_id]);
  // What its links show of it (its title, its notebook) changed: only then are they told.
  let relinked = false;
  // Whoever it was shared with on its own, when a move to someone else's notebook took that away.
  let unshared = [];
  // The copy made instead of moving someone else's note out of their notebooks (`copy`).
  let copied = null;
  tx(() => {
    if (body !== undefined) {
      const text = bodyOf(body);
      if (baseVersion != null && Number(baseVersion) !== note.version) {
        throw conflict('note_conflict', { note: serializeNote(note, userId) });
      }
      keepVersion(note, userId, { always: keepAlways });
      const title = deriveTitle(text);
      run('UPDATE notes SET title = ?, body = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?',
        title, text, now(), userId, id);
      relinked = title !== note.title;
    }
    if (pinned !== undefined) run('UPDATE notes SET pinned = ? WHERE id = ?', flag(pinned) ? 1 : 0, id);
    if (notebookId !== undefined && notebookId !== null && notebookId !== note.notebook_id) {
      const source = get('SELECT * FROM notebooks WHERE id = ?', note.notebook_id);
      const target = notebookAccess(userId, notebookId, { write: true }).notebook;
      // Whoever has only the note, to edit or to read, takes a copy of it (`copy`): a copy is what
      // the move offers whoever may not take it away, and was refused to them
      // before `copy` was looked at.
      if (copy) {
        copied = copyNoteInto(userId, get('SELECT * FROM notes WHERE id = ?', id), target);
        changed.add(target.id);
        return;
      }
      // Moving takes it out of its notebook: whoever has only the note, not its notebook to write in, can't.
      if (['owner', 'edit'].indexOf(roleIn(userId, source)) < 0) throw forbidden('shared_note_stays');
      // Out of its owner's notebooks, only its owner takes it: whoever edits it is refused (403
      // not_yours), or with `copy` makes a copy there, and the note stays as it is, with its
      // shares and its public page (suite-core ownership.js). And `copy` is a
      // copy whoever asks: it was looked at only where the move was going to be refused, so the
      // owner asking for one moved the note, into someone else's notebook giving it away with its
      // shares and its page.
      if (target.owner_id !== source.owner_id && userId !== source.owner_id) {
        ownership.requireOwner(userId, source.owner_id, { copy: true });
      }
      // Into someone else's notebook its shares don't go: they were its owner's to give, and the
      // new owner would see and hold them. Told while they still have it.
      if (target.owner_id !== source.owner_id) {
        // Its files count for the new owner from then on (files.js): their plan must take them, as
        // for a notebook given (giveNotebookToGroup) and a copy (roomForCopy), or the note left them
        // past their storage, unable to send anything more.
        roomForFilesOf(id, target.owner_id);
        unshared = all('SELECT user_id FROM notes_note_shares WHERE note_id = ?', id).map((s) => s.user_id);
        if (unshared.length) publishNotebook(source.id, { noteId: id });
        run('DELETE FROM notes_note_shares WHERE note_id = ?', id);
        run('DELETE FROM notes_address_offers WHERE note_id = ?', id);
        unpublish('id = ?', id);
      }
      const { next_note_number: number } = get('SELECT next_note_number FROM notebooks WHERE id = ?', target.id);
      run('UPDATE notebooks SET next_note_number = next_note_number + 1 WHERE id = ?', target.id);
      run('UPDATE notes SET notebook_id = ?, number = ? WHERE id = ?', target.id, number, id);
      changed.add(target.id);
      relinked = true;
    }
  });
  // Only its text changed: the notice says which version that made, so the tab that saved it reloads nothing.
  const textOnly = body !== undefined && pinned === undefined && changed.size === 1;
  const version = textOnly ? get('SELECT version FROM notes WHERE id = ?', id).version : null;
  for (const notebook of changed) publishNotebook(notebook, { noteId: copied && notebook !== note.notebook_id ? copied : id, version });
  for (const person of unshared) publishPersonal(person, 'invitations');
  // In Cronum Work, what it is linked with shows its new title or notebook (suite-core links.js).
  if (relinked) suite.links?.changed('note', id);
  // A copy instead of the move: the copy is the answer, saying which note it was made from.
  if (copied) return { ...serializeNote(get('SELECT * FROM notes WHERE id = ?', copied), userId), copied_from: id };
  return serializeNote(get('SELECT * FROM notes WHERE id = ?', id), userId);
}

/** A file's address in a text, by its id: as files.js FILE_IN_TEXT reads it (files.js imports this module). */
const FILE_ADDRESS = /(?<![\w/.-])api\/note-files\/(\d+)(?!\d)/g;

/**
 * A copy of a note in a notebook, as it is now: its text (and so its title), the person's own tags
 * on it, and the pictures, drawings and PDFs its text shows, each a file of the copy's own (a new
 * row, a copy on the disk through the suite's uploads, the text naming it), sent by whoever copies.
 * Naming the original's, the copy showed them only to whoever saw the original, and not at all once
 * its owner took the access back or deleted them, nor on its public page or in a copy of the data:
 * just when a copy of one's own was the point. They count for the
 * owner of the notebook it goes to: without room for them there, 409 copy_no_room and nothing is
 * copied. The next number there, written by them. Inside updateNote's transaction. → the copy's id.
 */
function copyNoteInto(userId, note, target) {
  const shown = new Set([...note.body.matchAll(FILE_ADDRESS)].map((m) => Number(m[1])));
  const files = shown.size ? all('SELECT * FROM note_files WHERE note_id = ? ORDER BY id', note.id).filter((f) => shown.has(f.id)) : [];
  if (files.length) roomForCopy(userId, target, files);
  const at = now();
  const { next_note_number: number } = get('SELECT next_note_number FROM notebooks WHERE id = ?', target.id);
  run('UPDATE notebooks SET next_note_number = next_note_number + 1, updated_at = ? WHERE id = ?', at, target.id);
  const copyId = run(`INSERT INTO notes (notebook_id, number, title, body, created_by, updated_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, target.id, number, note.title, note.body, userId, userId, at, at).lastInsertRowid;
  const copied = new Map();
  for (const file of files) {
    const stored = copyOnDisk(userId, file);
    if (!stored) continue;
    copied.set(file.id, Number(run('INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      copyId, stored, file.name, file.mime, file.size, userId, at).lastInsertRowid));
  }
  if (copied.size) {
    run('UPDATE notes SET body = ? WHERE id = ?', note.body.replace(FILE_ADDRESS,
      (found, old) => (copied.has(Number(old)) ? `api/note-files/${copied.get(Number(old))}` : found)), copyId);
  }
  const tags = tagsOn(userId, note.id).map((tag) => tag.name);
  if (tags.length) setNoteTags(userId, copyId, tags, { quiet: true });
  return copyId;
}

/**
 * Whether the files of a note (all of them, as giveNotebookToGroup counts a notebook's) fit in the
 * plan of `ownerId`, whose they become: it has attachments and room for them in its storage. Else
 * 409 owner_no_storage, with their name.
 */
function roomForFilesOf(noteId, ownerId) {
  const bytes = get('SELECT COALESCE(SUM(size), 0) AS n FROM note_files WHERE note_id = ?', noteId).n;
  if (!bytes) return;
  const owner = get('SELECT * FROM users WHERE id = ?', ownerId);
  const refused = () => conflict('owner_no_storage', { name: nameOf(ownerId) });
  if (!entitlements.can(owner, 'attachments')) throw refused();
  try {
    suite.storage.check(owner, bytes);
  } catch (err) {
    if (err?.code === 'plan_limit') throw refused();
    throw err;
  }
}

/**
 * Whether the files of a note fit where its copy goes, as a file sent there would (files.js
 * roomFor): the plan of the notebook's owner has attachments, as many files in one note and the
 * storage for them. Else 409 copy_no_room.
 */
function roomForCopy(userId, target, files) {
  const owner = get('SELECT * FROM users WHERE id = ?', target.owner_id);
  const user = owner.id === userId ? owner : get('SELECT * FROM users WHERE id = ?', userId);
  const noRoom = () => conflict('copy_no_room', { files: files.length });
  if (!entitlements.can(owner, 'attachments')) throw noRoom();
  const max = entitlements.limit(owner, 'files.per_note');
  if (max != null && files.length > max) throw noRoom();
  try {
    suite.storage.check(user, files.reduce((sum, f) => sum + f.size, 0), { payer: owner });
  } catch (err) {
    if (err?.code === 'plan_limit') throw noRoom();
    throw err;
  }
}

/**
 * A file copied on the disk into the folder of whoever copies it, as an upload of theirs would be
 * kept (the suite's uploads: its path, its name). → its path, or null when it can't be (gone from
 * the disk): then the copy's text names the original's, as before.
 */
function copyOnDisk(userId, file) {
  const from = suite.uploads?.resolve(file.path);
  const relative = storedName({ folder: String(userId), name: file.name, ext: path.extname(file.path).slice(1) || 'bin' });
  const to = suite.uploads?.resolve(relative);
  if (!from || !to) return null;
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    return relative;
  } catch {
    return null;
  }
}

/** Adds text at the end, or at the end of a section (a heading), without rewriting the rest. */
export function appendToNote(userId, id, { text, heading = null }) {
  const { note } = noteAccess(userId, id, { write: true });
  const addition = str(text, { field: 'text', min: 1, max: BODY_MAX, trim: false }).replace(/^\n+|\n+$/g, '');
  const body = heading == null ? joinBlocks(note.body, addition) : insertInSection(note.body, heading, addition);
  return updateNote(userId, id, { body, baseVersion: note.version });
}

/** A list item: a new item added after another goes on the same list, without a blank line between. */
const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s+/;
const gapBetween = (last, addition) => (LIST_ITEM.test(last || '') && LIST_ITEM.test(addition.split('\n')[0]) ? [] : ['']);

function joinBlocks(before, addition) {
  if (!before.trim()) return `${addition}\n`;
  const trimmed = before.replace(/\n+$/, '');
  const last = trimmed.slice(trimmed.lastIndexOf('\n') + 1);
  return [trimmed, ...gapBetween(last, addition), addition, ''].join('\n');
}

/** Where a section starts and ends: from its heading to the next heading of the same level or higher. */
export function findSection(body, heading) {
  const lines = body.split('\n');
  const wanted = String(heading).replace(/^#+\s*/, '').trim().toLowerCase();
  let fence = false;
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s{0,3}(```|~~~)/.test(lines[i])) fence = !fence;
    if (fence) continue;
    const match = lines[i].match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (!match) continue;
    if (start >= 0 && match[1].length <= level) return { lines, start, end: i, level };
    if (start < 0 && match[2].trim().toLowerCase() === wanted) {
      start = i;
      level = match[1].length;
    }
  }
  if (start < 0) throw badRequest('section_not_found', { field: 'section' });
  return { lines, start, end: lines.length, level };
}

function insertInSection(body, heading, addition) {
  const { lines, end } = findSection(body, heading);
  let at = end;
  while (at > 0 && !lines[at - 1].trim()) at--;
  return [...lines.slice(0, at), ...gapBetween(lines[at - 1], addition), addition,
    ...(end < lines.length ? ['', ...lines.slice(end)] : [''])].join('\n');
}

/** Replaces what is under a heading (the heading stays). */
export function replaceSection(body, heading, content) {
  const { lines, start, end } = findSection(body, heading);
  const inner = String(content).replace(/^\n+|\n+$/g, '');
  return [...lines.slice(0, start + 1), '', inner, ...(end < lines.length ? ['', ...lines.slice(end)] : [''])].join('\n');
}

/** What is under a heading, the heading included: for reading a long note in parts. */
export function sectionOf(body, heading) {
  const { lines, start, end } = findSection(body, heading);
  return lines.slice(start, end).join('\n').replace(/\n+$/, '');
}

/**
 * Who had a note only because it was shared with them on its own, accepted: those whom its
 * owner deleting it leaves without it (whoever reaches its notebook still has the trash).
 */
const noteOnlyAudience = (note, notebook) => all(
  'SELECT user_id FROM notes_note_shares WHERE note_id = ? AND accepted = 1', note.id,
).map((s) => s.user_id).filter((person) => person !== notebook.owner_id && !roleIn(person, notebook));

/**
 * Whoever hears that a note out of the trash is going, gathered while it is there: whoever it was
 * shared with on its own, when its owner takes it away, as it is gone for them; whoever was only
 * offered it sees that invitation go. → `tell()`, for once it has gone (deleteNote, eraseNotes).
 */
function noteGoing(userId, note, notebook) {
  const audience = userId === notebook.owner_id ? noteOnlyAudience(note, notebook) : [];
  const invited = invitedToNote(note.id);
  return () => {
    publishInvited(invited);
    if (audience.length) tellGone({ kind: 'note', name: note.title, actorId: userId, audience, id: note.id });
  };
}

/**
 * To the trash, by its owner (its notebook's) or by whoever wrote it: someone else who edits it
 * answers 403 not_yours (suite-core ownership.js). Who hears it: noteGoing.
 */
export function deleteNote(userId, id) {
  const { note, notebook } = noteAccess(userId, id, { write: true });
  ownership.requireOwnerOrAuthor(userId, { ownerId: notebook.owner_id, authorId: note.created_by });
  const tell = noteGoing(userId, note, notebook);
  run('UPDATE notes SET deleted_at = ?, deleted_by = ? WHERE id = ?', now(), userId, id);
  publishNotebook(note.notebook_id, { noteId: id });
  // In Cronum Work, what it is linked with shows it as gone (suite-core links.js).
  suite.links?.changed('note', id);
  tell();
}

export function restoreNote(userId, id) {
  const { note } = noteAccess(userId, id, { write: true, deleted: true });
  run('UPDATE notes SET deleted_at = NULL, deleted_by = NULL WHERE id = ?', id);
  publishNotebook(note.notebook_id, { noteId: id });
  publishInvited(invitedToNote(id));
  // In Cronum Work, what it is linked with shows it back.
  suite.links?.changed('note', id);
  return serializeNote(get('SELECT * FROM notes WHERE id = ?', id), userId);
}

/**
 * Gone for good: only from the trash, and only its owner (its notebook's). Whoever edits it may
 * send it there, and its owner can always bring it back.
 */
export function purgeNote(userId, id) {
  const { note } = noteAccess(userId, id, { owner: true, deleted: true });
  const files = filesGoing('n.id = ?', id);
  // Told before it goes, as purgeNotebook: afterwards whoever had it on its own isn't found to tell.
  publishNotebook(note.notebook_id, { noteId: id });
  run('DELETE FROM notes WHERE id = ?', id);
  files.gone();
  suite.links?.changed('note', id);
}

/**
 * How long the person's trash keeps what is in it, by their plan (`retention.days`, sweep), as
 * Tasks says it: null, until it is emptied.
 */
export const trashDaysOf = (user) => entitlements.limit(user, 'retention.days');

/**
 * What emptying the trash would take (emptyTrash): the person's own notes in it and their notebooks
 * in it, never what others threw away from notebooks shared with them, which stays.
 */
export function purgeableOf(userId) {
  return {
    notes: get(`SELECT COUNT(*) AS n FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
      WHERE nb.owner_id = ? AND nb.deleted_at IS NULL AND n.deleted_at IS NOT NULL`, userId).n,
    notebooks: get('SELECT COUNT(*) AS n FROM notebooks WHERE owner_id = ? AND deleted_at IS NOT NULL', userId).n,
  };
}

/** Empties the person's trash: deleted notes of the notebooks they own, and their deleted notebooks. */
export function emptyTrash(userId) {
  const touched = all(`SELECT DISTINCT n.notebook_id AS id FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
    WHERE nb.owner_id = ? AND n.deleted_at IS NOT NULL`, userId).map((r) => r.id);
  // In Cronum Work, the links of what goes for good are told (suite-core links.js). A deleted
  // notebook's notes are all in the trash with it.
  const going = suite.links ? {
    notes: all(`SELECT n.id FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
      WHERE nb.owner_id = ? AND n.deleted_at IS NOT NULL`, userId).map((r) => r.id),
    notebooks: all('SELECT id FROM notebooks WHERE owner_id = ? AND deleted_at IS NOT NULL', userId).map((r) => r.id),
  } : { notes: [], notebooks: [] };
  const files = filesGoing(`n.notebook_id IN (SELECT id FROM notebooks WHERE owner_id = ?)
    AND (n.deleted_at IS NOT NULL OR n.notebook_id IN (SELECT id FROM notebooks WHERE deleted_at IS NOT NULL))`, userId);
  const counts = tx(() => ({
    notes: run(`DELETE FROM notes WHERE deleted_at IS NOT NULL
      AND notebook_id IN (SELECT id FROM notebooks WHERE owner_id = ? AND deleted_at IS NULL)`, userId).changes,
    notebooks: run('DELETE FROM notebooks WHERE owner_id = ? AND deleted_at IS NOT NULL', userId).changes,
  }));
  files.gone();
  for (const id of touched) publishNotebook(id, { withNotes: true });
  for (const id of going.notes) suite.links?.changed('note', id);
  for (const id of going.notebooks) suite.links?.changed('notebook', id);
  return counts;
}

/* -------------------------------- versions -------------------------------- */

/**
 * A note's earlier versions, newest first, without their text. With `page`, VERSIONS_PAGE of
 * them, older than the version `before` if given, as { versions, has_more }.
 */
export function listVersions(userId, noteId, { page = false, before = null } = {}) {
  noteAccess(userId, noteId, { deleted: null });
  const from = before == null ? null : get('SELECT id, created_at FROM note_versions WHERE id = ? AND note_id = ?', Number(before), noteId);
  if (before != null && !from) throw badRequest('field_invalid', { field: 'before' });
  const rows = all(`SELECT id, version, edited_by, created_at, length(body) AS length FROM note_versions WHERE note_id = ?
    ${from ? 'AND (created_at < ? OR (created_at = ? AND id < ?))' : ''}
    ORDER BY created_at DESC, id DESC${page ? ' LIMIT ?' : ''}`,
  noteId, ...(from ? [from.created_at, from.created_at, from.id] : []), ...(page ? [VERSIONS_PAGE + 1] : []))
    .map((v) => ({ ...v, edited_by: v.edited_by ? { id: v.edited_by, name: nameOf(v.edited_by) } : null }));
  return page ? { versions: rows.slice(0, VERSIONS_PAGE), has_more: rows.length > VERSIONS_PAGE } : rows;
}

function versionAccess(userId, versionId, options) {
  const version = get('SELECT * FROM note_versions WHERE id = ?', versionId);
  if (!version) throw notFound();
  const access = noteAccess(userId, version.note_id, options);
  return { version, ...access };
}

export function getVersion(userId, versionId) {
  const { version } = versionAccess(userId, versionId, { deleted: null });
  return {
    id: version.id, note_id: version.note_id, version: version.version, body: version.body, created_at: version.created_at,
    edited_by: version.edited_by ? { id: version.edited_by, name: nameOf(version.edited_by) } : null,
  };
}

/** Brings back an earlier text; the current one becomes a version first, so nothing is lost. */
export function restoreVersion(userId, versionId) {
  const { version, note } = versionAccess(userId, versionId, { write: true });
  const title = deriveTitle(version.body);
  tx(() => {
    keepVersion(note, userId, { always: true });
    run('UPDATE notes SET title = ?, body = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?',
      title, version.body, now(), userId, note.id);
  });
  publishNotebook(note.notebook_id, { noteId: note.id });
  // In Cronum Work, what it is linked with shows the title it had then (suite-core links.js).
  if (title !== note.title) suite.links?.changed('note', note.id);
  return serializeNote(get('SELECT * FROM notes WHERE id = ?', note.id), userId);
}

/* ---------------------------------- tags ---------------------------------- */

/** A tag as people write it: without the #, spaces tidied. */
function tagName(value) {
  const name = str(typeof value === 'string' ? value.replace(/^#+/, '').replace(/\s+/g, ' ') : value,
    { field: 'tags', min: 1, max: TAG_MAX });
  return name;
}

/**
 * The person's tags that some note they see, out of the trash, carries, with how many do: the
 * sidebar and the tag picker. A tag nothing carries any more is not one of them (#clinet written by
 * mistake and taken off), and as its row stays, a note brought back from the trash brings it back.
 */
export function listTags(userId) {
  // Counted from each tag's own notes (idx_note_tags_tag): what one tagged, never the install.
  return all(`SELECT t.id, t.name, t.color, (
      SELECT COUNT(*) FROM note_tags nt JOIN notes n ON n.id = nt.note_id JOIN notebooks nb ON nb.id = n.notebook_id
      WHERE nt.tag_id = t.id AND n.deleted_at IS NULL AND ${NOTE_VISIBLE}) AS count
    FROM tags t WHERE t.user_id = ? ORDER BY t.name COLLATE NOCASE`, ...noteSeenBy(userId), userId)
    .filter((tag) => tag.count > 0);
}

/**
 * The tags a note is given, checked: each a valid name, the first spelling of a name winning
 * ("client" and "Client" are one tag), at most TAGS_PER_NOTE. → the names.
 */
function tagNames(names) {
  if (!Array.isArray(names)) throw badRequest('field_invalid', { field: 'tags' });
  const unique = new Map();
  for (const name of names.map(tagName)) if (!unique.has(name.toLowerCase())) unique.set(name.toLowerCase(), name);
  const wanted = [...unique.values()];
  if (wanted.length > TAGS_PER_NOTE) throw badRequest('too_many_tags', { max: TAGS_PER_NOTE });
  return wanted;
}

/** The person's tags on a note become exactly these (made when new). */
export function setNoteTags(userId, noteId, names, { quiet = false } = {}) {
  noteAccess(userId, noteId);
  const wanted = tagNames(names);
  tx(() => {
    run('DELETE FROM note_tags WHERE note_id = ? AND tag_id IN (SELECT id FROM tags WHERE user_id = ?)', noteId, userId);
    for (const name of wanted) {
      run('INSERT INTO tags (user_id, name) VALUES (?, ?) ON CONFLICT (user_id, name) DO NOTHING', userId, name);
      const tag = get('SELECT id FROM tags WHERE user_id = ? AND name = ?', userId, name);
      run('INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)', noteId, tag.id);
    }
  });
  if (!quiet) publishPersonal(userId, 'tags');
  return tagsOn(userId, noteId);
}

/* --------------------------------- search --------------------------------- */

/**
 * What someone typed, read: words to look for and filters —notebook:Work,
 * group:Clients, tag:client, is:pinned— with quotes for names with spaces.
 */
export function parseQuery(q) {
  const out = { words: [], notebook: null, group: null, tag: null, pinned: false };
  // A control character (a NUL from %00) reached FTS5 and failed there, a server's error instead of
  // nothing found: it is a space.
  const typed = String(q ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ');
  for (const match of typed.matchAll(/(\w+):"([^"]*)"|(\w+):(\S+)|"([^"]*)"|(\S+)/gu)) {
    const key = (match[1] || match[3] || '').toLowerCase();
    const value = match[2] ?? match[4];
    if (key === 'notebook') out.notebook = value;
    else if (key === 'group') out.group = value;
    else if (key === 'tag') out.tag = value.replace(/^#/, '');
    else if (key === 'is' && value.toLowerCase() === 'pinned') out.pinned = true;
    else out.words.push(...(match[5] ?? match[0]).split(/\s+/));
  }
  // A sign between the parts of a word separates them, as the index read the note: taken out,
  // 10:30 was looked for as 1030 and never found. The parts stay together, a phrase.
  out.words = out.words.map((w) => w.replace(/["*^():{}[\]\\]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  return out;
}

/**
 * The FTS5 query: every word must be there, each one of two letters or more also as the start of
 * a longer word. One letter as a start matches nearly every note: it is a word of its own. A word
 * written with signs in it (10:30, a(b)) is a phrase: its parts one after the other.
 */
const ftsQuery = (words) => words.map((w) => (w.length > 1 ? `"${w}"*` : `"${w}"`)).join(' ');

/**
 * The ids of the notes a person may see, found from their side (what they own, what was shared
 * with them, by the indexes on owner and person), for a search to look only among them: in Cronum
 * Work every account's notes are in one table and one index. NOTE_VISIBLE still says which of
 * them are. Its parameters are `reachableBy(userId)`.
 */
export const REACHABLE_NOTES = `SELECT r.id FROM notes r WHERE r.notebook_id IN (${REACHABLE_NOTEBOOKS})
  UNION SELECT note_id FROM notes_note_shares WHERE user_id = ? AND accepted = 1`;
export const reachableBy = (userId) => [userId, userId, userId, userId];

/** Marks around what matched in a snippet, which the browser turns into <mark> without any HTML. */
export const MARK_START = '\u0002';
export const MARK_END = '\u0003';

/**
 * Full-text search over the notes the person sees, best first, with where the
 * words appear. A filter names a notebook (or "inbox"), one of their groups or
 * one of their tags.
 */
export function searchNotes(userId, q, { limit = 50 } = {}) {
  const query = parseQuery(q);
  // What the person may see, from their side (SEEN_NOTES, what NOTE_VISIBLE says), then the filters.
  const where = ['n.deleted_at IS NULL'];
  const params = [];
  if (query.notebook) {
    const name = query.notebook.toLowerCase();
    const match = all(`SELECT nb.id, nb.name, nb.is_inbox FROM notebooks nb WHERE nb.id IN (${SEEN_NOTEBOOKS})`, ...seenBy(userId))
      .filter((nb) => (nb.is_inbox ? name === 'inbox' : nb.name.toLowerCase() === name || nb.name.toLowerCase().startsWith(name)));
    if (!match.length) return [];
    where.push(`n.notebook_id IN (${match.map(() => '?').join(', ')})`);
    params.push(...match.map((nb) => nb.id));
  }
  if (query.group) {
    // One of the person's groups, by its name or its start: the notebooks they keep in it; of one
    // shared with them, the notebooks its owner keeps there.
    const group = groupNamed(userId, query.group, { shared: true });
    if (!group) return [];
    where.push('n.notebook_id IN (SELECT notebook_id FROM notes_notebook_groups WHERE user_id = ? AND group_id = ?)');
    params.push(group.shared_with_me ? group.owner.id : userId, group.id);
  }
  if (query.tag) {
    where.push('EXISTS (SELECT 1 FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = n.id AND t.user_id = ? AND t.name = ?)');
    params.push(userId, query.tag);
  }
  if (query.pinned) where.push('n.pinned = 1');
  if (!query.words.length) {
    if (!query.notebook && !query.group && !query.tag && !query.pinned) return [];
    const ids = all(`SELECT n.id FROM notes n WHERE n.id IN (${SEEN_NOTES}) AND ${where.join(' AND ')}
      ORDER BY n.updated_at DESC, n.id DESC LIMIT ?`, ...noteSeenBy(userId), ...params, limit).map((row) => row.id);
    return serializeSummaries(rowsInOrder('notes', ids), userId);
  }
  // Each match of the index is checked against what the person sees by its id, before its note is
  // read (the unary + keeps SQLite from handing that test to FTS5, which would run the whole query
  // once per id): a match in someone else's notes costs a look in a list, not a row of notes with
  // its body. Only the ids and ranks are sorted; the snippets and the rows are made for the page
  // alone. The same matches, ranks and order as one query (test/seen.test.js); what is left is one
  // pass over each word's matches, which bm25 needs anyway to weigh the word.
  const match = ftsQuery(query.words);
  const ranked = all(`SELECT n.id, bm25(notes_fts, 5.0, 1.0) AS rank FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid
    WHERE notes_fts MATCH ? AND +notes_fts.rowid IN (${SEEN_NOTES}) AND ${where.join(' AND ')} ORDER BY rank LIMIT ?`,
  match, ...noteSeenBy(userId), ...params, limit);
  if (!ranked.length) return [];
  const ids = ranked.map((row) => row.id);
  const snippets = new Map(all(`SELECT rowid AS id, snippet(notes_fts, 1, ?, ?, '…', 14) AS snippet FROM notes_fts
    WHERE notes_fts MATCH ? AND +rowid ${IN_IDS}`, MARK_START, MARK_END, match, idList(ids)).map((row) => [row.id, row.snippet]));
  return serializeSummaries(rowsInOrder('notes', ids), userId).map((note) => ({ ...note, snippet: snippets.get(note.id) }));
}

/* ------------------------- templates and the daily note ------------------------- */

/**
 * Whether the person's plan offers templates (the suite's `templates`: Pro in
 * Cronum Work's catalog, as Tasks' are). Without it none is offered, the built-in
 * ones included; renaming or deleting one's own needs no plan: it is their data.
 */
export const templatesAllowed = (userId) => entitlements.can(get('SELECT * FROM users WHERE id = ?', userId), 'templates');

/** How many templates of one's own: enough for every kind of note one writes often. */
export const TEMPLATES_MAX = 50;

const serializeTemplate = (row) => ({ id: row.id, builtin: false, name: row.name, body: row.body, created_at: row.created_at });

/** A person's own templates, by name. */
export function ownTemplates(userId) {
  return all('SELECT * FROM notes_templates WHERE user_id = ? ORDER BY name COLLATE NOCASE, id', userId).map(serializeTemplate);
}

function templateFields({ name, body }, { partial }) {
  const fields = {};
  if (name !== undefined || !partial) fields.name = str(name, { field: 'name', min: 1, max: NAME_MAX });
  if (body !== undefined || !partial) fields.body = bodyOf(body);
  return fields;
}

/**
 * Keeps a text as one of the person's templates. One with the same name gets
 * the new text instead of a second of that name, and keeps its first spelling
 * (as tags do). → { template, replaced }.
 */
export function saveTemplate(userId, input) {
  entitlements.require(get('SELECT * FROM users WHERE id = ?', userId), 'templates');
  const { name, body } = templateFields(input, { partial: false });
  const same = get('SELECT * FROM notes_templates WHERE user_id = ? AND name = ? COLLATE NOCASE', userId, name);
  if (same) {
    run('UPDATE notes_templates SET body = ? WHERE id = ?', body, same.id);
    return { template: serializeTemplate(get('SELECT * FROM notes_templates WHERE id = ?', same.id)), replaced: true };
  }
  if (get('SELECT COUNT(*) AS n FROM notes_templates WHERE user_id = ?', userId).n >= TEMPLATES_MAX) {
    throw badRequest('too_many_templates', { max: TEMPLATES_MAX });
  }
  const { lastInsertRowid } = run('INSERT INTO notes_templates (user_id, name, body, created_at) VALUES (?, ?, ?, ?)', userId, name, body, now());
  return { template: serializeTemplate(get('SELECT * FROM notes_templates WHERE id = ?', lastInsertRowid)), replaced: false };
}

/** Each person sees and changes only their own templates; anyone else's answers 404. */
function ownTemplate(userId, id) {
  const row = get('SELECT * FROM notes_templates WHERE id = ? AND user_id = ?', id, userId);
  if (!row) throw notFound();
  return row;
}

export function updateTemplate(userId, id, input) {
  ownTemplate(userId, id);
  const fields = templateFields(input, { partial: true });
  if (fields.name && get('SELECT 1 FROM notes_templates WHERE user_id = ? AND name = ? COLLATE NOCASE AND id <> ?', userId, fields.name, id)) {
    throw conflict('template_exists');
  }
  const columns = Object.keys(fields);
  if (columns.length) run(`UPDATE notes_templates SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...columns.map((c) => fields[c]), id);
  return serializeTemplate(get('SELECT * FROM notes_templates WHERE id = ?', id));
}

export function deleteTemplate(userId, id) {
  ownTemplate(userId, id);
  run('DELETE FROM notes_templates WHERE id = ?', id);
}

/**
 * The person's note of a day (YYYY-MM-DD), made the first time it is asked
 * for: in their Inbox, its first line the day written out (`title`, in their
 * language). A daily note sent to the trash is not that day's any more: asking
 * again makes a new one. → { note, created }.
 */
export function dailyNote(userId, { day, title }) {
  if (!isDay(day)) throw badRequest('field_invalid', { field: 'date' });
  const found = get(`SELECT n.* FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
    WHERE n.created_by = ? AND n.daily_date = ? AND n.deleted_at IS NULL AND ${VISIBLE}
    ORDER BY n.id LIMIT 1`, userId, day, ...seenBy(userId));
  if (found) return { note: serializeNote(found, userId), created: false };
  return { note: createNote(userId, { body: `# ${title}\n\n`, dailyDate: day }), created: true };
}

/* --------------------------------- sweeps --------------------------------- */

/** Who a notebook of `userId` passes to, if anyone has it, and who has it through their groups. */
function heirOfNotebook(id, userId, givenBy) {
  const direct = all('SELECT user_id, permission, created_at FROM notebook_shares WHERE notebook_id = ? AND accepted = 1 AND user_id <> ?', id, userId);
  const viaGroup = all(`SELECT gs.user_id, gs.permission, gs.created_at FROM notes_notebook_groups ng
    JOIN notes_group_shares gs ON gs.group_id = ng.group_id
    WHERE ng.notebook_id = ? AND ng.user_id = ? AND gs.accepted = 1 AND gs.user_id <> ?`, id, userId, userId);
  // Each person once, by the highest way they have it and since when, an account in use before a
  // disabled one, which could never use it nor share it (suite-core ownership.js heirOf).
  const heir = ownership.heirOf([...direct, ...viaGroup].map((row) => ({
    userId: row.user_id, permission: row.permission, since: row.created_at,
  })), { prefer: givenBy });
  return { heir, viaGroup };
}

/**
 * Someone leaves: they erase their data, or their account is deleted (the
 * suite's portability.erase and accounts.remove). Each notebook of theirs that
 * someone accepted, on its own or through a group of the owner's it sits in,
 * passes with every note in it to whoever gave it to them (`given_by`,
 * giveNotebookToGroup) if they still have it, or else to whoever has been in
 * it longest, an editor before a reader: the people using it keep it. It
 * arrives at the end of the heir's notebooks; the heir's share goes, the
 * others' stay, whoever had it through the group gets it on its own with the
 * permission the group gave them (the group goes with its owner), and its
 * notes' public pages go off: the heir didn't publish them.
 * An Inbox is never shared, and one nobody accepted goes with its owner. A
 * note shared on its own in a notebook nobody inherits (the Inbox too) passes
 * by itself to its heir's Inbox: it went with its
 * owner, and with it what the others had written in it.
 * → the ids of the notebooks handed over.
 */
export function handOverSharedNotebooks(userId) {
  const handed = [];
  // Whoever the leaving person's groups are shared with reached some of these through them.
  const people = new Set(all('SELECT id FROM notes_groups WHERE user_id = ?', userId).flatMap((g) => groupAudience(g.id)));
  for (const { id, given_by: givenBy } of all('SELECT id, given_by FROM notebooks WHERE owner_id = ? AND is_inbox = 0 AND deleted_at IS NULL ORDER BY id', userId)) {
    const { heir, viaGroup } = heirOfNotebook(id, userId, givenBy);
    if (!heir) continue;
    const last = get('SELECT COALESCE(MAX(sort_order), -1) AS n FROM notebooks WHERE owner_id = ?', heir.userId).n;
    const at = now();
    run('UPDATE notebooks SET owner_id = ?, given_by = NULL, owner_since = ?, sort_order = ?, updated_at = ? WHERE id = ?', heir.userId, at, last + 1, at, id);
    run('DELETE FROM notebook_shares WHERE notebook_id = ? AND user_id = ?', id, heir.userId);
    for (const row of viaGroup.filter((r) => r.user_id !== heir.userId)) {
      run(`INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, created_at) VALUES (?, ?, ?, 1, ?)
        ON CONFLICT (notebook_id, user_id) DO UPDATE SET accepted = 1,
          permission = CASE WHEN excluded.permission = 'edit' THEN 'edit' ELSE notebook_shares.permission END`,
      id, row.user_id, row.permission, row.created_at);
    }
    unpublish('notebook_id = ?', id);
    // The offers by email still waiting for it and its notes stay, now the heir's, who sees their
    // addresses masked: who typed them is kept (invited_by).
    run(`UPDATE notes_address_offers SET owner_id = ? WHERE notebook_id = ?
      OR note_id IN (SELECT n.id FROM notes n WHERE n.notebook_id = ?)`, heir.userId, id, id);
    // It arrives in none of the heir's groups: where they kept it as someone else's would now be
    // its owner's place, and pass it on to whoever they share that group with.
    run('DELETE FROM notes_notebook_groups WHERE notebook_id = ? AND user_id = ?', id, heir.userId);
    handed.push(id);
  }
  for (const person of people) forgetLostPlaces(person);
  // Those of notebooks that passed went with them: only what is still theirs is left to hand over.
  for (const note of notesPassingOn(userId)) handOverNote(note);
  return handed;
}

/**
 * The notes shared one by one that would otherwise go with their notebook, which nobody inherits
 * (no one has it, or it is the Inbox), each with its heir: whoever uses it, the highest way and the
 * longest. In the trash, nobody sees it, so it stays with its owner.
 */
function notesPassingOn(userId) {
  const notes = all(`SELECT n.id, n.title, n.notebook_id FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
    WHERE nb.owner_id = ? AND n.deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM notes_note_shares s WHERE s.note_id = n.id AND s.accepted = 1 AND s.user_id <> ?) ORDER BY n.id`, userId, userId);
  return notes.map((note) => ({
    ...note,
    heir: ownership.heirOf(all(`SELECT user_id AS userId, permission, created_at AS since FROM notes_note_shares
      WHERE note_id = ? AND accepted = 1 AND user_id <> ?`, note.id, userId)),
  }));
}

/**
 * A note to its heir's Inbox, with its versions and files, which follow the note. Their share goes
 * and the others' stay. Its public page goes off: the heir didn't publish it.
 */
function handOverNote({ id, heir }) {
  const inbox = inboxOf(heir.userId);
  const { next_note_number: number } = get('SELECT next_note_number FROM notebooks WHERE id = ?', inbox.id);
  run('UPDATE notebooks SET next_note_number = next_note_number + 1 WHERE id = ?', inbox.id);
  run('UPDATE notes SET notebook_id = ?, number = ? WHERE id = ?', inbox.id, number, id);
  run('DELETE FROM notes_note_shares WHERE note_id = ? AND user_id = ?', id, heir.userId);
  // Its offers by email still waiting stay, the heir's, as a notebook's do.
  run('UPDATE notes_address_offers SET owner_id = ? WHERE note_id = ?', heir.userId, id);
  unpublish('id = ?', id);
}

/**
 * What handOverSharedNotebooks would pass on, by name: the plan of a "replace" says it first. A
 * notebook by its name, a note by its title.
 */
export function passingOn(userId) {
  const passing = all('SELECT id, name, given_by FROM notebooks WHERE owner_id = ? AND is_inbox = 0 AND deleted_at IS NULL ORDER BY id', userId)
    .filter((notebook) => heirOfNotebook(notebook.id, userId, notebook.given_by).heir);
  const goes = new Set(passing.map((notebook) => notebook.id));
  return [...passing.map((notebook) => notebook.name), ...notesPassingOn(userId).filter((note) => !goes.has(note.notebook_id)).map((note) => note.title)];
}

/**
 * What a plan keeps for a while only: earlier
 * versions after `history.days`, the trash after `retention.days`. The owner's
 * plan decides for a notebook, and the days count from when their Pro ended
 * (the suite's cutoff), so dropping from Pro takes nothing at once; and from
 * when the notebook became theirs (`owner_since`), so one given to them or
 * handed over from a plan that kept more loses nothing at once either. A version
 * counts from when it was kept (kept_at), not from the date of its text: what a
 * save today put there stays the plan's days, however old the text;
 * a drawing's earlier copy stays while one of those versions names it
 * (sweepReplacedFiles). Without PLANS both are unlimited and nothing goes. Run by
 * the suite (createApp sweep).
 */
/** A notebook (`nb`) its owner has had for longer than the plan's days: one `?`, the cutoff. */
const HELD = '(nb.owner_since IS NULL OR nb.owner_since < ?)';

export function sweep() {
  const owners = all('SELECT * FROM users WHERE id IN (SELECT DISTINCT owner_id FROM notebooks)');
  const removed = { versions: 0, notes: 0, notebooks: 0, files: 0 };
  for (const owner of owners) {
    const versionsBefore = entitlements.cutoff(owner, 'history.days');
    if (versionsBefore) {
      removed.versions += run(`DELETE FROM note_versions WHERE COALESCE(kept_at, created_at) < ? AND note_id IN (
        SELECT n.id FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE nb.owner_id = ? AND ${HELD})`,
        versionsBefore, owner.id, versionsBefore).changes;
    }
    const before = entitlements.cutoff(owner, 'retention.days');
    if (before) {
      const files = filesGoing(`n.notebook_id IN (SELECT nb.id FROM notebooks nb WHERE nb.owner_id = ? AND ${HELD})
        AND n.deleted_at IS NOT NULL AND n.deleted_at < ?`, owner.id, before, before);
      removed.notes += run(`DELETE FROM notes WHERE deleted_at IS NOT NULL AND deleted_at < ?
        AND notebook_id IN (SELECT nb.id FROM notebooks nb WHERE nb.owner_id = ? AND ${HELD})`, before, owner.id, before).changes;
      removed.notebooks += run(`DELETE FROM notebooks AS nb WHERE nb.owner_id = ? AND nb.deleted_at IS NOT NULL AND nb.deleted_at < ?
        AND ${HELD}`, owner.id, before, before).changes;
      files.gone();
    }
  }
  removed.files = sweepReplacedFiles();
  return removed;
}

/** Whether a text names a file's address: `api/note-files/12`, but not as the start of `…/123`. */
function names(text, url) {
  for (let at = text.indexOf(url); at !== -1; at = text.indexOf(url, at + 1)) {
    if (!/\d/.test(text[at + url.length] || '')) return true;
  }
  return false;
}

/** Whether a note's text shows a file of it, by the file's id (files.js roomFor). */
export const namesFile = (text, id) => names(String(text ?? ''), `api/note-files/${id}`);

/**
 * The files of an account that goes, from the disk: those of every note left in its notebooks once
 * the shared ones are handed over (module.js, before the rows go by cascade). They stayed on the
 * disk for the sweep, which gives up when the strays are more than half the folder: an account with
 * most of Notes' pictures kept them for good, against «deleted with everything in it». What it put
 * in someone else's notebook is theirs, and stays.
 */
export function removeFilesOfLeaving(userId) {
  filesGoing('n.notebook_id IN (SELECT id FROM notebooks WHERE owner_id = ?)', userId).gone();
}

/**
 * The earlier copies of drawings drawn again (files.js replacedFile) that neither their note's
 * text nor any of its versions names any more go, from the disk too. → how many.
 */
export function sweepReplacedFiles() {
  let gone = 0;
  for (const file of all('SELECT f.id, f.note_id, f.path, n.body FROM note_files f JOIN notes n ON n.id = f.note_id WHERE f.replaced_at IS NOT NULL')) {
    const url = `api/note-files/${file.id}`;
    if (names(file.body, url)) continue;
    const versions = all('SELECT body FROM note_versions WHERE note_id = ? AND instr(body, ?) > 0', file.note_id, url);
    if (versions.some((v) => names(v.body, url))) continue;
    run('DELETE FROM note_files WHERE id = ?', file.id);
    suite.uploads?.remove(file.path);
    gone++;
  }
  return gone;
}
