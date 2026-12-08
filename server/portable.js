/**
 * What Notes' data is, for copies of an account or of the whole install
 * (suite/portability.js): Settings → "Your data", the admin's copy of
 * everything at /admin, and `node scripts/data.js`.
 *
 * Tables in the order rows are created. A person's copy takes their notebooks
 * with every note, tag and version in them; what others shared with them stays
 * out (the suite counts it as left out). The search index is not data: the
 * triggers on notes fill it as the rows arrive. Pictures and PDFs travel as
 * files in the copy.
 */
import {
  NAME_MAX, ICON_MAX, BODY_MAX, TITLE_MAX, TAG_MAX, ownNotebooksOf, handOverSharedNotebooks, passingOn,
} from './store.js';
import { NOTES_PREFS } from './api.js';
import { entitlements, get, all, run } from './platform.js';
import { FILE_IN_TEXT, fileUrl } from './files.js';
import { badRequest } from './suite/http.js';

const COLOR = /^#[0-9a-f]{6}$/i;
const IN_IDS = 'IN (SELECT value FROM json_each(?))';

/**
 * A tag a copy brings whose name its person has here already (tags are UNIQUE per person and name,
 * any case): it isn't written again, it is that tag, and the copy's notes come into it. Each person
 * has one tag of a name; the copy was refused as damaged, also one's own brought back without
 * «Replace». The suite merges by one column only (onePerOrganization):
 * `clean` gives such a row a name of its own saying which tag it is, and `after` moves its notes
 * there and lets it go. It starts with a control character no tag has (store.js tagName), and not
 * NUL: SQLite's NOCASE stops comparing at one, and every such name read the same.
 */
const MERGING = '\u0001merge:';
let merges = 0;
/** The names given in this process, each to the tag here it is: only those merge, never one a copy wrote so. */
const merging = new Map();
function mergeTag(row) {
  if (row.user_id == null || typeof row.name !== 'string') return row;
  const here = get('SELECT id FROM tags WHERE user_id = ? AND name = ?', row.user_id, row.name);
  if (!here) return row;
  const name = `${MERGING}${here.id}:${(merges += 1)}`;
  merging.set(name, { into: here.id, userId: row.user_id });
  return { ...row, name };
}
function mergeTags(brought) {
  for (const id of brought) {
    const tag = get('SELECT name, user_id FROM tags WHERE id = ?', id);
    const merge = tag ? merging.get(tag.name) : null;
    if (!merge) continue;
    merging.delete(tag.name);
    if (merge.userId !== tag.user_id) continue;
    run('INSERT OR IGNORE INTO note_tags (note_id, tag_id) SELECT note_id, ? FROM note_tags WHERE tag_id = ?', merge.into, id);
    run('DELETE FROM tags WHERE id = ?', id);
  }
}

/**
 * An Inbox a copy brought for someone who has one here already (a copy added to an account, or to
 * an install where they are): its notes go into the one here, after its own, and it goes. Each
 * person has one Inbox; a second stayed for good, as an Inbox can't be deleted, renamed nor shared,
 * and `Inbox` named neither for sure. `brought`: the notebooks' ids here.
 */
function mergeInboxes(brought) {
  for (const id of brought) {
    const inbox = get('SELECT id, owner_id FROM notebooks WHERE id = ? AND is_inbox = 1', id);
    if (!inbox) continue;
    // The first of that person's: the one they had, or the first the copy brought.
    const kept = get('SELECT id FROM notebooks WHERE owner_id = ? AND is_inbox = 1 AND id <> ? ORDER BY id LIMIT 1', inbox.owner_id, id);
    if (!kept || kept.id > id) continue;
    for (const note of all('SELECT id FROM notes WHERE notebook_id = ? ORDER BY number, id', id)) {
      const { next_note_number: number } = get('SELECT next_note_number FROM notebooks WHERE id = ?', kept.id);
      run('UPDATE notebooks SET next_note_number = next_note_number + 1 WHERE id = ?', kept.id);
      run('UPDATE notes SET notebook_id = ?, number = ? WHERE id = ?', kept.id, number, note.id);
    }
    run('DELETE FROM notebooks WHERE id = ?', id);
  }
}

export const NOTES_DATA = {
  tables: {
    // `settings` went in migration 14: a copy made before still has it, and comes in without it.
    notebooks: {
      refs: { owner_id: 'users', given_by: 'users' },
      limits: { name: NAME_MAX, color: COLOR, icon: ICON_MAX },
      dropped: ['settings'],
    },
    notebook_shares: {
      refs: { notebook_id: 'notebooks', user_id: 'users', invited_by: 'users' },
      limits: { permission: /^(?:view|edit)$/ },
    },
    // A person's groups of notebooks, and where they keep each notebook: of one
    // shared with them, the place stays out with the notebook.
    notes_groups: {
      refs: { user_id: 'users' },
      limits: { name: NAME_MAX, color: COLOR, icon: ICON_MAX },
    },
    notes_notebook_groups: { refs: { user_id: 'users', notebook_id: 'notebooks', group_id: 'notes_groups' } },
    // A group offered to someone (0.28.0): as a notebook's shares, it travels with both ends.
    notes_group_shares: {
      refs: { group_id: 'notes_groups', user_id: 'users', invited_by: 'users' },
      limits: { permission: /^(?:view|edit)$/ },
    },
    notes: {
      refs: { notebook_id: 'notebooks', created_by: 'users', updated_by: 'users', deleted_by: 'users' },
      // What the editor accepts: a copy is a file anyone can write.
      limits: { title: TITLE_MAX, body: BODY_MAX, daily_date: /^\d{4}-\d{2}-\d{2}$/ },
      // A public page's token is its one key: no copy carries it (the suite leaves it out of
      // every one), and a note brought back from one comes with its page off. `client_ref`
      // is only the queue's of the browser that made the note: brought back into the same account
      // it clashed with the note still here, and the whole copy was refused as damaged.
      omit: ['client_ref'],
    },
    // A single note offered to someone (0.28.0), the same.
    notes_note_shares: {
      refs: { note_id: 'notes', user_id: 'users', invited_by: 'users' },
      limits: { permission: /^(?:view|edit)$/ },
    },
    // A notebook, a group or a note offered by email, waiting under the address it went to (0.75.1):
    // whose offer it is (owner_id, the thing's owner) and who typed it (invited_by, migration 12).
    // A copy from before owner_id brings it as invited_by, who was the owner then. Only the whole
    // install's copy keeps them (`after`).
    notes_address_offers: {
      refs: { notebook_id: 'notebooks', group_id: 'notes_groups', note_id: 'notes', owner_id: 'users', invited_by: 'users' },
      limits: { email: 200, permission: /^(?:view|edit)$/ },
      clean: (row) => (row.owner_id == null ? { ...row, owner_id: row.invited_by } : row),
    },
    tags: {
      refs: { user_id: 'users' },
      limits: { name: TAG_MAX, color: COLOR },
      clean: mergeTag,
    },
    note_tags: { refs: { note_id: 'notes', tag_id: 'tags' } },
    note_versions: {
      refs: { note_id: 'notes', edited_by: 'users' },
      limits: { body: BODY_MAX },
    },
    // A person's own templates.
    notes_templates: {
      refs: { user_id: 'users' },
      limits: { name: NAME_MAX, body: BODY_MAX },
    },
    // Pictures and PDFs: the rows here, the files themselves in the copy (the suite's uploads).
    note_files: {
      refs: { note_id: 'notes', user_id: 'users' },
      file: { path: 'path', folder: 'user_id', feature: 'attachments' },
    },
    // What an import from another app brought in, by its id there (migration 15, import.js): it
    // travels, so the same import into the copy's account doesn't bring its notes in twice. What
    // it points at and didn't come (a note moved into someone else's notebook) arrives empty, and
    // the import takes that row as never seen.
    notes_import_refs: {
      refs: { user_id: 'users', group_id: 'notes_groups', notebook_id: 'notebooks', note_id: 'notes' },
      limits: { source: 32, ref: 120 },
    },
  },
  /**
   * Someone's own import can't take them past the notebooks their plan allows, nor past the
   * storage it allows with the copy's pictures counted (the suite checks both, with the rows
   * already in, before anything is committed).
   */
  planLimit: { feature: 'notebooks.max', count: ownNotebooksOf },
  /**
   * Nor with more files in a note than their plan lets one have (files.per_note): the notes the
   * copy brought are the newest, and theirs. A drawing's earlier copy takes no room, as in roomFor.
   */
  check({ user, counts }) {
    const perNote = entitlements.limit(user, 'files.per_note');
    const brought = counts?.notes ?? 0;
    if (perNote != null && brought && get(`SELECT f.note_id FROM note_files f WHERE f.replaced_at IS NULL
      AND f.note_id IN (SELECT id FROM notes ORDER BY id DESC LIMIT ?) GROUP BY f.note_id HAVING COUNT(*) > ? LIMIT 1`,
    brought, perNote)) throw badRequest('too_many_files', { max: perNote });
  },
  /** Before someone erases or replaces their data (Settings → Your data): what they share passes to the people using it. */
  handOver: handOverSharedNotebooks,
  /** What that would pass on, by name, for the question before "replace". */
  shared: passingOn,
  /**
   * A text names its files by id (files.js), and every file arrives with a new one: each text the
   * copy brought, its notes', their versions' and the templates', names them as they are here. A
   * file the copy didn't bring stays as the text says it, a broken picture rather than someone else's.
   */
  after({ ids, rows, mode }) {
    mergeInboxes(rows('notebooks'));
    mergeTags(rows('tags'));
    // Someone's own copy brings no offers by email: shares don't travel in it, and a copy is a file
    // anyone can write, so thousands of offers went round the brake an invitation has to every
    // account with those addresses (as Tasks). The whole install's
    // copy keeps them, as it keeps the shares.
    if (mode === 'account') {
      const offers = rows('notes_address_offers');
      if (offers.length) run(`DELETE FROM notes_address_offers WHERE id ${IN_IDS}`, JSON.stringify(offers));
    }
    const namedHere = (body) => body.replace(FILE_IN_TEXT, (found, old) => {
      const here = ids('note_files', old);
      return here == null ? found : fileUrl(here);
    });
    for (const table of ['notes', 'note_versions', 'notes_templates']) {
      for (const id of rows(table)) {
        const { body } = get(`SELECT body FROM ${table} WHERE id = ?`, id);
        const named = namedHere(body);
        if (named !== body) run(`UPDATE ${table} SET body = ? WHERE id = ?`, named, id);
      }
    }
  },
  users: {
    // Notes' keys of the one users.prefs (an order; api.js): no ids among them, so the copy's
    // travel as they are, and the rest of the row stays as the account has it.
    prefs: NOTES_PREFS,
  },
};
