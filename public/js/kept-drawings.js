/**
 * A drawing on its way into its note. It is minutes of someone's work, and the note has no copy of
 * it until it has gone up, so nothing here lets go of it before the server has it.
 *
 * `deliverDrawing`: the sheet goes only once the drawing has been taken. It closed first, and a
 * failed upload (no signal, 10 files in Free, the storage full) took the drawing with it.
 *
 * Without a signal it is kept on this device: the picture and its strokes in the `drawings` store
 * of the local copy, and a change in the outbox that says where it goes. So it waits, is sent in its
 * order, belongs to whoever drew it, follows a new note's provisional id and is asked about before
 * signing out, as any other change made offline. When it goes up the open note puts it in with its
 * editor; a note nobody has open here gets it at the end of its text from the server, after the
 * saves that wait for it (POST /api/note-files/:id/place).
 *
 * The queue's rule for what can't be sent is to forget the change; the drawing stays. Refused later
 * (no room any more, the person no longer writes there) it is kept, marked, and offered again
 * for as long as nobody has decided: `refused`, `refusedIn`, `forget`.
 *
 * A sheet can also go with nobody answering: the tab closed, a phone letting go of an app it had put
 * away, Notes' window closed in Cronum Work. What is on it is held here while it is open, each sheet
 * under its own key and never in the queue (`hold`, `heldIn`, and when to write it: `createSheetHold`),
 * and its note offers it back until it is done or left.
 *
 * Nothing here touches the page: the test runs it with the kit's memoryLocal().
 */

export const DRAWINGS = 'drawings';

/** How long after the last change a sheet's strokes are written: the hand has stopped. */
const HOLD_WAIT_MS = 400;

/** A change of the queue that is a drawing kept here. */
export const isDrawing = (op) => typeof op?.body?.drawing === 'string';

/** The note a kept drawing goes in, as its change says now (a provisional id becomes the real one in the queue). */
const noteOf = (op) => /\/notes\/([^/?]+)\/files/.exec(op.path)?.[1] ?? null;

/** The file a text names by `api/note-files/12`, as a number; null for anything else. */
export const fileIdOf = (src) => Number(/^api\/note-files\/(\d+)$/.exec(src ?? '')?.[1]) || null;

/**
 * The drawing handed to whoever keeps it: `save` answered well, the sheet may go (`close`); it
 * failed, the sheet stays with the drawing on it and is told why (`stay`). → whether it went.
 */
export async function deliverDrawing({ save = null, file, data, close, stay }) {
  try {
    await save?.(file, data);
  } catch (error) {
    stay(error);
    return false;
  }
  close({ file, data });
  return true;
}

/**
 * When a sheet's strokes are written to the device: a moment after each change (the whole drawing
 * goes each time, so not on every stroke of a quick hand), and at once when the page may go. Once
 * the person has answered (`settled`) nothing stays.
 *
 * @param {object} options
 * @param {Function} options.strokes () → what is on the sheet to keep; null when there is nothing
 * @param {Function} options.hold    (strokes) → keeps it
 * @param {Function} options.letGo   () → nothing to keep any more
 * @param {boolean} [options.unsaved] it opened with strokes that live only here: unchanged, they stay
 * @param {number} [options.wait]
 */
export function createSheetHold({ strokes, hold, letGo, unsaved = false, wait = HOLD_WAIT_MS }) {
  let timer = null;
  const stop = () => {
    clearTimeout(timer);
    timer = null;
  };
  const now = () => {
    stop();
    const drawn = strokes();
    if (drawn) hold(drawn);
    else if (!unsaved) letGo();
  };
  return {
    soon() {
      stop();
      timer = setTimeout(now, wait);
    },
    now,
    settled() {
      stop();
      letGo();
    },
  };
}

/**
 * @param {object} options
 * @param {object} options.local    the device's store (suite local.js), with `drawings`
 * @param {Function} options.add    ({ method, path, body }) → queues a change (the outbox's `add`)
 * @param {Function} options.upload (path, blob, { key }) → the file stored (suite api.js `upload`)
 * @param {Function} options.place  (noteId, stored, kept) → true when the open note took it
 * @param {Function} [options.isOpen] (noteId) → whether that note is open in an editor here
 */
export function createKeptDrawings({ local, add, upload, place, isOpen = () => false }) {
  let counter = 0;
  const newKey = () => `${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  return {
    /**
     * A drawing with no signal to go by. `was`: the picture it was drawn over, { src, pos }.
     * The picture as bytes: what every browser keeps in IndexedDB as it was given.
     */
    async keep(noteId, file, { data = null, was = null } = {}) {
      const key = newKey();
      await local.put(DRAWINGS, key, {
        bytes: await file.arrayBuffer(), name: file.name, type: file.type || 'image/png', data, was, at: Date.now(),
      });
      try {
        await add({ method: 'POST', path: `/api/notes/${noteId}/files?name=${encodeURIComponent(file.name)}`, body: { drawing: key } });
      } catch (error) {
        await local.delete(DRAWINGS, key).catch(() => {});
        throw error;
      }
      return key;
    },

    /** Its change's turn in the queue: up, then into its note. What the upload throws is the queue's to judge. */
    async send(op) {
      const key = op.body.drawing;
      const kept = await local.get(DRAWINGS, key);
      if (!kept) return {};
      const noteId = noteOf(op);
      const open = isOpen(noteId);
      // Over the earlier copy only where the editor can swap it; in a closed note it goes at the end, and the old one stays.
      const over = open ? fileIdOf(kept.was?.src) : null;
      const stored = await upload(over ? `${op.path}&replaces=${over}` : op.path, new Blob([kept.bytes], { type: kept.type }), { key: op.id });
      await local.delete(DRAWINGS, key);
      let placed = false;
      try {
        placed = open && await place(noteId, stored, kept);
      } catch { /* the editor went as it arrived: the server puts it in */ }
      if (!placed) await add({ method: 'POST', path: `/api/note-files/${stored.id}/place`, body: {} });
      return stored;
    },

    /** The queue gave up on it: it stays here, marked, with its note. → the key, or null when there was nothing. */
    async refused(op, error) {
      const key = op.body.drawing;
      const kept = await local.get(DRAWINGS, key);
      if (!kept) return null;
      await local.put(DRAWINGS, key, { ...kept, note: noteOf(op), refused: error?.code || String(error?.status ?? 'unknown') });
      return key;
    },

    /** The drawings refused for a note, as [key, kept]. */
    async refusedIn(noteId) {
      const all = await local.entries(DRAWINGS);
      return all.filter(([, kept]) => kept.refused && String(kept.note) === String(noteId));
    },

    /** The key a new sheet holds its strokes under: its own, so one sheet never takes another's place. */
    newSheet: () => `sheet-${newKey()}`,

    /** What is on a sheet now, in place of what it held. `was`: the picture it is drawn over, { src, pos }. */
    hold: (key, noteId, data, was = null) => local.put(DRAWINGS, key, { sheet: true, note: String(noteId), data, was, at: Date.now() }),

    /** What sheets that went without an answer left of a note, as [key, kept]. */
    async heldIn(noteId) {
      const all = await local.entries(DRAWINGS);
      return all.filter(([, kept]) => kept.sheet && kept.note === String(noteId));
    },

    /** A note made offline got its real id: what its sheets hold follows it, as its changes do. */
    async created(provisional, id) {
      for (const [key, kept] of await local.entries(DRAWINGS)) {
        if (kept.sheet && kept.note === String(provisional)) await local.put(DRAWINGS, key, { ...kept, note: String(id) });
      }
    },

    get: (key) => local.get(DRAWINGS, key),
    forget: (key) => local.delete(DRAWINGS, key),
  };
}
