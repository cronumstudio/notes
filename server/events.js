/**
 * Live notices through the suite's channel (suite/live.js), which createApp()
 * serves at GET /api/events because suite.config.js turns on `modules.live`.
 *
 * A notice **carries no content**: it says which notebook (and note) changed,
 * and every tab that shows it reloads what it needs. Sending the text here
 * would mean dealing with arrival order, and one lost message would leave two
 * screens telling different stories. It reaches the notebook's owner and
 * everyone who reaches it: shared with them, or through a group of its owner's
 * shared with them. Whoever has only one of its notes, shared on its own, hears
 * of that note alone, and of the notebook going to the trash or coming back:
 * nothing of when its other notes change. A note written by an assistant
 * through the MCP shows up in an open tab without touching anything.
 */
import { suite, get, all } from './platform.js';

/**
 * Who hears of a notebook: its owner, whoever accepted it and whoever accepted
 * a group its owner keeps it in. With `noteId`, also whoever accepted that
 * note on its own; with `withNotes`, whoever accepted any of its notes (the
 * notebook itself went to the trash, came back or went for good).
 */
export function audienceOf(notebookId, { noteId = null, withNotes = false } = {}) {
  const notebook = get('SELECT owner_id FROM notebooks WHERE id = ?', notebookId);
  if (!notebook) return [];
  const shared = all(`SELECT user_id FROM notebook_shares WHERE notebook_id = ? AND accepted = 1
    UNION SELECT gs.user_id FROM notes_notebook_groups ng JOIN notes_groups g ON g.id = ng.group_id
      JOIN notes_group_shares gs ON gs.group_id = g.id
      WHERE ng.notebook_id = ? AND ng.user_id = ? AND g.user_id = ? AND gs.accepted = 1`,
  notebookId, notebookId, notebook.owner_id, notebook.owner_id);
  const single = withNotes
    ? all(`SELECT ns.user_id FROM notes_note_shares ns JOIN notes n ON n.id = ns.note_id
      WHERE n.notebook_id = ? AND ns.accepted = 1`, notebookId)
    : noteId != null ? noteAudienceOf(noteId) : [];
  return [...new Set([notebook.owner_id, ...shared.map((s) => s.user_id), ...single.map((s) => s.user_id ?? s)])];
}

/** Whoever accepted a note shared on its own. */
export const noteAudienceOf = (noteId) => all('SELECT user_id FROM notes_note_shares WHERE note_id = ? AND accepted = 1', noteId)
  .map((s) => s.user_id);

/**
 * Something changed in a notebook: a note, or the notebook itself (`withNotes`: all its notes with it).
 * `version`: only a note's text changed, and this is the version it has now. The tab that saved
 * that version knows it already and reloads nothing; the others know that only the note and the
 * list changed, not the sidebar. (A field added to the notice: a page that doesn't read it reloads all.)
 */
export function publishNotebook(notebookId, { noteId = null, withNotes = false, version = null } = {}) {
  suite.live.publish({
    audience: audienceOf(notebookId, { noteId, withNotes }),
    data: { notebook_id: notebookId, note_id: noteId, ...(version != null ? { version } : {}), ts: Date.now() },
  });
}

/** Something only one person sees changed (their tags, groups, invitations). */
export function publishPersonal(userId, what) {
  // To nobody, for an offer to an address without an account (store.js): the channel numbers
  // every notice, so the one an account would get still has to be counted.
  suite.live.publish({ audience: userId == null ? [] : [userId], data: { [what]: true, ts: Date.now() } });
}
