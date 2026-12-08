/**
 * A note's public page: a link its notebook's owner turns on, which shows the note to whoever
 * opens it, without an account and read only (public/shared.html). It shows the note as it reads
 * now: its text as the app draws Markdown (the kit's renderMarkdown, which never reads HTML), the
 * pictures, drawings and PDFs its text shows, when it last changed, and the name its owner shows
 * (if they set one: never their username).
 *
 * What it never shows: the note's earlier versions, its tags (each person's own), its notebook and
 * the other notes in it, who else wrote in it, and anything of the owner beyond the name they show.
 * A link to another note, which nobody outside could open, reads as its words (shared-page.js).
 * The link is a long random token (the page's only key): turned off, it stops working at once;
 * turned on again, it is a new one, so whoever had the old link no longer sees it. A note in the
 * trash shows nothing while it is there; a note that changes hands (moved to someone else's
 * notebook, its notebook given away or handed over) loses its page (store.js unpublish).
 *
 * Its files are served through the token too, as the app's own address for them needs a session:
 * only the files of that very note, and only those its text still shows. A file taken out of the
 * text but kept in the note's Files is the owner's, not the page's.
 *
 * Any site may frame it (module.js `embeds`), but it shows embedded only when its owner's plan has
 * `embed` (Pro): `shared.html?p=…&embed=1` in an iframe, the code the owner copies. The page counts
 * itself embedded when it is in a frame whatever its address says (shared-page.js), and then asks
 * with `?embed=1`, which the server refuses (403 embed_not_allowed) for an owner without it: the
 * plain link framed on Free shows a card that opens it in a page of its own, not the note. The link
 * itself is Free's (`publish`).
 *
 * The mechanics are the suite's (public-page.js): the token, on and off, the plan's `publish` asked
 * again when it is served, an owner whose account is switched off (disabled by the admin, or its
 * deletion asked for; cancelled, the page is back), `embed`, and the
 * name the owner shows.
 *
 *   GET    /api/notes/:id/public               read it, never turning it on   → { url, since, embed } (url null when off)
 *   POST   /api/notes/:id/public               turn it on (or read it, if on) → { url, since, embed }
 *   DELETE /api/notes/:id/public               turn it off                    → { ok: true }
 *   GET    /api/public/:token[?embed=1]         the page's data, for anyone    → { note }
 *   GET    /api/public/:token/files/:fileId     a picture or PDF it shows, for anyone
 */
import { get, run, entitlements } from './platform.js';
import { notFound } from './suite/http.js';
import { createPublicPage } from './suite/public-page.js';
import { noteAccess, publicUrl } from './store.js';
import { publishNotebook } from './events.js';
import { FILE_IN_TEXT } from './files.js';

/** The files a note's text shows, by id. */
const filesShown = (body) => new Set([...String(body ?? '').matchAll(FILE_IN_TEXT)].map((m) => Number(m[1])));

/** The suite's mechanics, for a note: its owner is its notebook's. */
export const page = createPublicPage({
  db: { get, run },
  entitlements,
  table: 'notes',
  // Called later, never while store.js (which imports this file for its hand-overs) is loading.
  publicUrl: (token) => publicUrl(token),
  // Out of the trash, its notebook too; its owner, the notebook's.
  find: (token) => get(`SELECT n.*, nb.owner_id FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
    WHERE n.public_token = ? AND n.deleted_at IS NULL AND nb.deleted_at IS NULL`, token),
  // Its other tabs and devices learn its link (serializeNote's public_url).
  changed: (note) => publishNotebook(note.notebook_id, { noteId: note.id }),
});

/**
 * The note, for its owner (its notebook's: a note has no other). Turning its page off works from
 * the trash too, where it shows nothing already.
 */
const ownNote = (userId, noteId, what = 'open') =>
  noteAccess(userId, noteId, { owner: true, ...(what === 'close' ? { deleted: null } : {}) }).note;

/** Turns the page on, for the note's owner; on already, the same link. And whether their plan embeds it. */
export const openPublic = (userId, noteId) => page.open(userId, ownNote(userId, noteId));

/** How the page is, for its owner, without changing it (the dialog: a POST would turn it on again). */
export const readPublic = (userId, noteId) => page.read(userId, ownNote(userId, noteId, 'read'));

/** Turns it off: the link stops working. Also from the trash, where it shows nothing already. */
export function closePublic(userId, noteId) {
  page.close(userId, ownNote(userId, noteId, 'close'));
}

/** What the page shows of a note the suite found showable (page.serve). */
function viewOf({ row: note, name }) {
  return {
    note: {
      title: note.title,
      // As it is written: the page draws it, links to other notes as words and its files through
      // the token (shared-page.js); the kit's renderer shows HTML in it as the text it is.
      body: note.body,
      created_at: note.created_at,
      updated_at: note.updated_at,
      // The name its owner shows, if they set one: never their username.
      owner: name,
    },
  };
}

/**
 * What the page shows of the note whose token this is; 404 for one nobody has (or turned off).
 * `embed`: the page is in another site's frame, which only an owner with `embed` (Pro) allows;
 * for anyone else 403 embed_not_allowed, and the page says so instead of showing the note.
 */
export const publicView = (token, { embed = false } = {}) => viewOf(page.serve(token, { embed }));

/** A file the page shows: of that note, named in its text now. → the file's row, for the suite to serve. */
export function publicFile(token, fileId) {
  const { row: note } = page.serve(token);
  const id = Number(fileId);
  const file = Number.isInteger(id) && id > 0 ? get('SELECT * FROM note_files WHERE id = ? AND note_id = ?', id, note.id) : null;
  if (!file || !filesShown(note.body).has(file.id)) throw notFound('file_not_found');
  return file;
}

/** Its routes: the owner's three and the page's (suite public-page.js); the page's files are api.js'. */
export function publicRoutes(api, { user, id }) {
  page.routes(api, { path: '/api/notes/:id/public', user, id, own: ownNote, view: viewOf });
}
