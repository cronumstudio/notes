/**
 * What a live notice asks this tab to read again, and what a save made here
 * puts right in the list by itself. A notice carries no content (server
 * events.js): it says which notebook and note changed and, when only a note's
 * text did, the version that made. Without these rules every save made here
 * came back as a notice that read the whole note and the whole sidebar and
 * list again (one save, four reads); now the tab that saved reads nothing, and
 * the others read the note and the list, not the sidebar.
 *
 * Nothing here touches the page or the network: main.js and state.js call it.
 */

/**
 * @param {Array<{ data: object }>} events  a batch of notices (the kit's connectLive)
 * @param {object} options
 * @param {string|null} [options.open]  the id of the note open here
 * @param {Function} [options.mine]    (noteId, version) → whether this tab saved that version itself
 * @returns {{ note: boolean, nav: boolean, list: boolean }} what to read again: the open note (once
 *          for the batch), the sidebar (notebooks, tags), the list
 */
export function readAgain(events, { open = null, mine = () => false } = {}) {
  const out = { note: false, nav: false, list: false };
  for (const { data } of events) {
    const note = data?.note_id != null ? String(data.note_id) : null;
    const textOnly = note !== null && data.version != null;
    // A save of this tab coming back: the note has that text, and the list was put right then.
    if (textOnly && mine(note, Number(data.version))) continue;
    if (note !== null && note === open) out.note = true;
    out.list = true;
    // Only a text changed: notebooks, counts and tags are as they were.
    if (!textOnly) out.nav = true;
  }
  return out;
}

/**
 * The list after a note's text was saved here, without asking the server: its
 * row with the new title, excerpt and time, where the server's order puts it
 * (server store.js ORDER: pinned first, then by `sort`). → the new list, or null
 * when only the server can say (a title that moves it in a list by title, a
 * note not loaded yet that may now come first).
 *
 * @param {Array<object>} notes  the rows shown
 * @param {object} row           the note's new row (id, title, excerpt, version, updated_at)
 * @param {object} options
 * @param {string} [options.sort]     'updated' | 'created' | 'title'
 * @param {boolean} [options.hasMore] whether the server has more rows than are shown
 */
export function placeSaved(notes, row, { sort = 'updated', hasMore = false } = {}) {
  const at = notes.findIndex((n) => String(n.id) === String(row.id));
  if (at < 0) {
    // All of the list is here and the note isn't in it: a text doesn't change which notes a list has.
    // Otherwise it may be further down, and by its time it now goes first.
    return hasMore && sort === 'updated' ? null : notes;
  }
  const before = notes[at];
  const after = { ...before, title: row.title, excerpt: row.excerpt, version: row.version, updated_at: row.updated_at };
  if (sort === 'title' && after.title !== before.title) return null;
  const out = notes.slice();
  out[at] = after;
  if (sort !== 'updated') return out;
  // Just changed, it is the latest of its kind: first of the pinned ones, or first after them.
  out.splice(at, 1);
  const first = before.pinned ? 0 : out.findIndex((n) => !n.pinned);
  out.splice(first < 0 ? out.length : first, 0, after);
  return out;
}
