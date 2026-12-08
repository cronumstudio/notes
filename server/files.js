/**
 * Pictures and PDFs in notes.
 *
 * Storing, serving, removing from disk and sweeping what belongs to nobody is
 * the suite's (suite/uploads.js, modules.uploads): the file travels as the
 * raw body of the request, its type is decided by its first bytes (images and
 * PDF, never SVG) and it is never served as a static file. The files are kept
 * per person who uploaded them: DATA_DIR/uploads/<user>/…
 *
 * What is Notes' own is here: the record of each file in `note_files`, the cap
 * per note and the storage a plan allows. A file is its notebook owner's: it
 * counts for their plan (`files.per_note`, `storage.mb`) whoever sent it, and
 * the row says who did (`user_id`), as it is that person's doing. Who may see a
 * file is decided by its note (store.js noteAccess), not by the folder it is in. A note says where its
 * files are in its own Markdown, with paths relative to the app's base, so the
 * same text reads on its own and as a module of Cronum Work:
 *
 *   ![photo.jpg](api/note-files/12)       a picture, shown in the note
 *   [report.pdf](api/note-files/13)       a PDF, opened from a link
 *
 * A file stays with its note until the note goes for good (its row goes with
 * it, and the file from the disk: store.js), or until someone deletes it from
 * the note's Files. A drawing drawn again is a new file; the earlier copy is
 * given up (replacedFile), leaves the Files, and goes in a sweep once neither
 * the text nor a version of the note names it (store.js sweepReplacedFiles):
 * the history still shows the drawing as it was.
 */
import { suite, all, get, run, entitlements } from './platform.js';
import { badRequest, notFound } from './suite/http.js';
import { noteAccess, perPerson, ofOne, appendToNote, namesFile } from './store.js';
import { publishNotebook } from './events.js';
import { ownership } from './ownership.js';

/** Where a file is read from, relative to the app's base: what the note's Markdown says. */
export const fileUrl = (id) => `api/note-files/${id}`;

/** The files a text names, by id: `api/note-files/12`, as fileUrl writes them (export.js reads them the same). */
export const FILE_IN_TEXT = /(?<![\w/.-])api\/note-files\/(\d+)(?!\d)/g;

const isPicture = (file) => String(file.mime).startsWith('image/');

/** A file as a note's text names it: a picture shown, anything else a link with its name. */
export const fileMarkdown = (file) => {
  const label = String(file.name).replace(/\s+/g, ' ').trim().replace(/[\\[\]]/g, '\\$&');
  return `${isPicture(file) ? '!' : ''}[${label}](${file.url})`;
};

// Someone's files: those in the notes of their notebooks, whoever sent them, the trash's too
// (they take room until the trash is swept). The bytes and the count read the same rows, by the
// same query for one person (the barrier of storage.mb) and for many (Cronum Work's /admin).
const ownFilesOfMany = (userIds, value) => perPerson(userIds, 0, (marks, batch) => all(
  `SELECT nb.owner_id AS u, ${value} AS v FROM note_files f
    JOIN notes n ON n.id = f.note_id JOIN notebooks nb ON nb.id = n.notebook_id
    WHERE nb.owner_id IN (${marks}) GROUP BY nb.owner_id`, ...batch));

/** What each of many people keeps in Notes, in bytes (storageAll in module.js): a Map of every id asked for. */
export const storageOfMany = (userIds) => ownFilesOfMany(userIds, 'SUM(f.size)');

/** What someone keeps in Notes, in bytes: the files in the notes of their notebooks, whoever sent them. */
export const storageOf = (userId) => ofOne(storageOfMany, userId);

/** How many files those bytes are, for many people at once: the Usage of Cronum Work's /admin (module.js). */
export const filesCountOfMany = (userIds) => ownFilesOfMany(userIds, 'COUNT(*)');

// The storage a plan allows (storage.mb) is checked by the suite (suite.storage, suite-core
// storage.js) against these files on its own —scripts and the command line too— and against every
// module's in Cronum Work.
suite.countStorage(storageOf);

const nameOf = (userId) => {
  const user = get('SELECT display_name, username FROM users WHERE id = ?', userId);
  return user ? (user.display_name || user.username) : null;
};

const serializeFile = (row) => ({
  id: row.id,
  note_id: row.note_id,
  name: row.name,
  mime: row.mime,
  size: row.size,
  url: fileUrl(row.id),
  user: row.user_id ? { id: row.user_id, name: nameOf(row.user_id) } : null,
  created_at: row.created_at,
});

/**
 * Whether someone may add a file to a note now, before a byte of it is read:
 * they write in it, the plan of the notebook's owner has attachments, and the
 * note and the storage have room. → { note, owner, max, count(), replaced }.
 * saveFile asks it first; an assistant's tool asks it too before it offers an
 * upload link (mcp-tools.js), as a link that can only be refused helps nobody.
 * `replaces`, a drawing drawn again in a note already full: the id of its earlier copy, which
 * makes way for the new one when it is a file of this same note still counted (anything else
 * counts for nothing). It was refused, and the drawing lost. Only a copy this person could delete
 * makes way (replacedFile): someone else's drawing redrawn stays, and counts.
 */
export function roomFor(userId, noteId, { replaces = null } = {}) {
  const { note } = noteAccess(userId, noteId, { write: true });
  const owner = get('SELECT u.* FROM users u JOIN notebooks nb ON nb.owner_id = u.id WHERE nb.id = ?', note.notebook_id);
  const user = owner.id === userId ? owner : suite.accounts.byId(userId);
  const max = entitlements.limit(owner, 'files.per_note');
  const earlier = replaces == null ? null
    : get('SELECT id, user_id FROM note_files WHERE id = ? AND note_id = ? AND replaced_at IS NULL', replaces, note.id);
  const replaced = earlier && ownership.mayDelete(userId, { ownerId: owner.id, authorId: earlier.user_id }) ? earlier.id : null;
  // A drawing's earlier copy, on its way out, takes none of the note's room; one the note's text
  // still shows does: marking files as replaced by hand emptied the count, and a Free note held
  // twelve files where ten fit.
  const count = () => {
    const live = get('SELECT COUNT(*) AS n FROM note_files WHERE note_id = ? AND replaced_at IS NULL AND id IS NOT ?', note.id, replaced).n;
    const marked = all('SELECT id FROM note_files WHERE note_id = ? AND replaced_at IS NOT NULL AND id IS NOT ?', note.id, replaced);
    if (!marked.length) return live;
    const body = get('SELECT body FROM notes WHERE id = ?', note.id)?.body || '';
    return live + marked.filter((f) => namesFile(body, f.id)).length;
  };
  entitlements.require(owner, 'attachments');
  if (max != null && count() >= max) throw badRequest('too_many_files', { max });
  // The notebook's owner pays for the room, whoever sends the file (suite-core's docs/architecture.md).
  suite.storage.check(user, 1, { payer: owner });
  return { note, user, owner, max, count, replaced };
}

/**
 * Stores a stream as a file of a note, for someone who may write in it,
 * against the plan of the notebook's owner: the body of a request, or a file
 * an assistant sent (suite/mcp-files.js), the same checks for both. What the
 * suite refuses arrives as a code (file_type, file_too_large…). → the file,
 * with how many the note holds now and can hold (`note_files`, max null: no
 * cap), for the page to say so: a file pasted goes where it is not seen.
 */
export async function saveFile(req, { userId, noteId, name, replaces = null }) {
  let room;
  try {
    room = roomFor(userId, noteId, { replaces });
  } catch (err) {
    req.resume();   // the body is swallowed so the answer can be sent
    throw err;
  }
  const { note, user, owner, max, count, replaced } = room;
  // The suite counts and checks again (uploads.storeChecked): before a byte is read, then once the
  // file is here, as files sent together all passed the count above and the size is only known now.
  const stored = await suite.uploads.storeChecked(req, { folder: String(userId), name, user, payer: owner, count, max });
  const { lastInsertRowid } = run(
    'INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    note.id, stored.path, stored.name, stored.mime, stored.size, userId, new Date().toISOString());
  if (replaced != null) run('UPDATE note_files SET replaced_at = ? WHERE id = ?', new Date().toISOString(), replaced);
  publishNotebook(note.notebook_id, { noteId: note.id });
  return { ...serializeFile(get('SELECT * FROM note_files WHERE id = ?', lastInsertRowid)), note_files: { count: count(), max } };
}

/** A note's files, oldest first, for someone who sees it (also in the trash). */
export function filesOf(userId, noteId) {
  const { note } = noteAccess(userId, noteId, { deleted: null });
  return all('SELECT * FROM note_files WHERE note_id = ? AND replaced_at IS NULL ORDER BY id', note.id).map(serializeFile);
}

/**
 * The storage the files of a note count against, to its notebook's owner, and what their plan
 * allows (`{ used, limit }`, limit null: none; suite-core storage.js); null to anyone else.
 */
export function noteStorageFor(user, noteId) {
  const { role } = noteAccess(user.id, noteId, { deleted: null });
  return role === 'owner' ? suite.storage.of(user) : null;
}

/** A file and whether the person may change its note; 404 when they can't see the note. */
export function fileAccess(userId, fileId, { write = false } = {}) {
  const file = get('SELECT * FROM note_files WHERE id = ?', fileId);
  if (!file) throw notFound('file_not_found');
  const { note, notebook } = noteAccess(userId, file.note_id, { write, deleted: write ? false : null });
  return { file, note, notebook };
}

/**
 * Gone for good, from the disk too: what the note's text showed of it shows no more. Only by the
 * notebook's owner or by whoever sent it: anyone else who edits the note answers 403 not_yours
 * (suite-core ownership.js).
 */
export function deleteFile(userId, fileId) {
  const { file, note, notebook } = fileAccess(userId, fileId, { write: true });
  ownership.requireOwnerOrAuthor(userId, { ownerId: notebook.owner_id, authorId: file.user_id });
  run('DELETE FROM note_files WHERE id = ?', file.id);
  suite.uploads.remove(file.path);
  publishNotebook(note.notebook_id, { noteId: note.id });
}

/**
 * A drawing's earlier copy, given up by whoever drew it again (the browser, as the new copy takes
 * its place in the text): not deleted now, as the text that names the new one may not have
 * reached the server yet, a version may still show it, and a conflict copy may keep the old text.
 *
 * Only a file this person could delete (the notebook's owner, or whoever sent it): whoever edits
 * a shared notebook marked anyone's file, and once no text named it the sweep took it off the disk,
 * which deleteFile refuses them. Someone else's drawing
 * redrawn stays in Files until its owner deletes it, as it already did without a signal: answered
 * as done, with nothing marked.
 */
export function replacedFile(userId, fileId) {
  const { file, note, notebook } = fileAccess(userId, fileId, { write: true });
  if (file.replaced_at) return;
  if (!ownership.mayDelete(userId, { ownerId: notebook.owner_id, authorId: file.user_id })) return;
  run('UPDATE note_files SET replaced_at = ? WHERE id = ?', new Date().toISOString(), file.id);
  publishNotebook(note.notebook_id, { noteId: note.id });
}

/**
 * A file put at the end of its note's text, for someone who writes in it: a drawing kept on the
 * device while there was no signal, whose note isn't open when it goes up (public/js/kept-drawings.js),
 * so no editor is there to put it in. After the saves that wait for that note, in the same queue.
 */
export function placeFile(userId, fileId) {
  const { file, note } = fileAccess(userId, fileId, { write: true });
  appendToNote(userId, note.id, { text: fileMarkdown(serializeFile(file)) });
}

/** On the suite's timers: files on disk that no note has any more (a cut upload, a failed delete). */
export const sweepFiles = () => (suite.uploads ? suite.uploads.sweep(all('SELECT path FROM note_files').map((f) => f.path)) : 0);
