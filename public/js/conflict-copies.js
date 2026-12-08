/**
 * A save that lost to a newer text keeps what it said in a conflict copy, a note of its own, with
 * a notice (main.js onConflict). Saves queued without a signal come in a chain, each from the
 * version the one before made, and when the first of them finds a newer text so do the rest: one
 * thing written, so one copy and one notice, which later saves of the chain bring up to date.
 *
 * Only the chain: the saves that follow it and were already waiting when its conflict was settled.
 * Anything written after that starts from the other text, and if it loses too it is another
 * conflict, with its own copy and its own notice. Keyed by the note alone for as long as Notes
 * stayed on the page, days in Cronum Work, a second conflict overwrote the first copy and said
 * nothing. The copy itself is written with its version, as any save
 * is, so someone who opened it and changed it meanwhile doesn't lose that either.
 *
 * Nothing here touches the page or the network: the test runs it with fakes.
 */

/**
 * @param {object} options
 * @param {Function} options.make    (notebookId, text) → the copy made, { id, version }
 * @param {Function} options.update  (copyId, text, version) → queues the copy's new text
 * @param {Function} options.told    (copy) → says a copy was made; `copy.id` follows it to its real id
 * @param {Function} [options.now]
 */
export function createConflictCopies({ make, update, told, now = Date.now }) {
  const copies = new Map();

  return {
    /**
     * Keeps the text of a save that lost. `version`: the one it started from; `queuedAt`: when it
     * was queued (the outbox's `ts`); `text`: () → the copy's text. → the copy.
     */
    async keep({ noteId, notebookId, version, queuedAt, text }) {
      const key = String(noteId);
      const copy = copies.get(key);
      if (copy && Number.isInteger(version) && version === copy.saved + 1 && queuedAt <= copy.settled) {
        copy.saved = version;
        await update(copy.id, text(), copy.version);
        copy.version += 1;
        return copy;
      }
      const made = await make(notebookId, text());
      const kept = { id: made.id, version: made.version ?? 1, saved: version, settled: now() };
      copies.set(key, kept);
      told(kept);
      return kept;
    },
    /** A copy made offline got its real id. */
    created(provisional, id) {
      for (const copy of copies.values()) if (copy.id === provisional) copy.id = id;
    },
    clear: () => copies.clear(),
  };
}
