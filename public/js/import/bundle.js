/**
 * What every import of another app shares (keep.js, enex.js, notion.js, simplenote.js,
 * markdown-folder.js, page.js): the files the person chose, a .zip opened in place (and the .zip
 * files inside one, for Notion); a text file's text; what kind a file is; refs said once; the
 * notebooks all put in one; and the bundle sent to the
 * server (server/import.js) in pieces small enough for one request, first as a dry run, then for
 * real, with each note's pictures and PDFs uploaded through the note's own route and then named
 * in its text (POST /api/import/files).
 */
import { readZip, isZip, ZipError, MAX_ENTRIES } from './zip.js';
import { escapeText } from './to-markdown.js';

/** A request's size: under the server's 1 MB, with room for the JSON around the notes. */
export const MAX_PIECE_BYTES = 700 * 1024;
export const MAX_PIECE_NOTES = 400;
/** The most a note's text takes (server/store.js BODY_MAX): longer is cut there anyway. */
const BODY_MAX = 200_000;

const PICTURES = /^image\/(jpe?g|png|gif|webp|bmp|heic|heif|avif|tiff?)$/i;
const PICTURE_NAMES = /\.(jpe?g|png|gif|webp|bmp|heic|heif|avif|tiff?)$/i;

/** What Notes does with a file: 'image' and 'pdf' come; 'audio' and null (anything else) stay behind. */
export function kindOf(type, name = '') {
  const mime = String(type ?? '').toLowerCase().split(';')[0].trim();
  if (PICTURES.test(mime) || (!mime && PICTURE_NAMES.test(name))) return 'image';
  if (mime === 'application/pdf' || (!mime && /\.pdf$/i.test(name))) return 'pdf';
  if (mime.startsWith('audio/') || /\.(3gp|amr|m4a|mp3|wav|ogg|aac)$/i.test(name)) return 'audio';
  return null;
}

/** Files that come (pictures and PDFs only), counted apart: → { pictures, pdfs }. */
export function filesByKind(files) {
  const count = { pictures: 0, pdfs: 0 };
  for (const file of files) count[kindOf(file.type, file.name) === 'pdf' ? 'pdfs' : 'pictures'] += 1;
  return count;
}

/** A ref given out once in a run: the same one again (two notes alike) gets a number after it. */
export function uniqueRefs() {
  const seen = new Set();
  return (wanted) => {
    let ref = wanted.slice(0, 60);
    for (let n = 2; seen.has(ref); n += 1) ref = `${wanted.slice(0, 56)}-${n}`;
    seen.add(ref);
    return ref;
  };
}

/** A file the person chose, as zip.js gives the files in a zip (a folder chosen gives each its path in it). */
const chosen = (file) => {
  const path = file.webkitRelativePath || file.name;
  const parts = path.split('/');
  return {
    path, name: parts.pop(), dir: parts.join('/'), size: file.size, modified: file.lastModified || null, created: null,
    blob: async () => file, text: () => file.text(),
  };
};

/** The most a zip inside a zip may be (Notion's parts of a big export): past it, it isn't opened. */
const MAX_INNER_ZIP = 16 * 1024 ** 3;

/**
 * The files chosen, each .zip among them opened into its files. `nested`: a .zip inside one is
 * opened too, one level down, its files at the same root as its zip's (Notion's `…-Part-1.zip`
 * are parts of one export). Each file says the zip it came from (`archive`, the name chosen).
 * Only a file chosen on its own is an export to open: one inside a folder chosen (it has a
 * `webkitRelativePath`) is a file of the notes as it is, even when it is a zip inside (a .xlsx,
 * a .docx, a .zip kept with a note). Past MAX_ENTRIES files in all: `zip_too_many`.
 */
export async function expandFiles(fileList, { nested = false } = {}) {
  const out = [];
  let unsafe = 0;
  const add = (files) => {
    out.push(...files);
    if (out.length > MAX_ENTRIES) throw new ZipError('zip_too_many');
  };
  for (const file of fileList) {
    if (file.webkitRelativePath || !(await isZip(file))) {
      add([chosen(file)]);
      continue;
    }
    const files = await readZip(file);
    unsafe += files.unsafe || 0;
    for (const inner of files) inner.archive = file.name;
    if (!nested) {
      add(files);
      continue;
    }
    for (const inner of files) {
      if (!/\.zip$/i.test(inner.name) || inner.size > MAX_INNER_ZIP) {
        add([inner]);
        continue;
      }
      const blob = await inner.blob();
      if (!(await isZip(blob))) {
        add([inner]);
        continue;
      }
      const parts = await readZip(blob);
      unsafe += parts.unsafe || 0;
      for (const part of parts) part.archive = file.name;
      add(parts);
    }
  }
  out.unsafe = unsafe;
  return out;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/**
 * A text file's text, whatever it was written in: UTF-16 by its byte-order mark, UTF-8 (its mark
 * dropped), and what isn't UTF-8 read as Windows-1252, as old .txt files on Windows are.
 */
export async function readText(file) {
  const bytes = new Uint8Array(await (await file.blob()).arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return utf8.decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** A random id for a run (the server's REF). */
export const runId = () => `run-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')}`;

/** A note's text, no longer than the server keeps. */
export const fitBody = (text) => (text.length > BODY_MAX ? text.slice(0, BODY_MAX) : text);

/** The line under a note's title that says where it was, deeper than its notebook: "📁 Projects / 2024". */
export const PLACE_MARK = '📁 ';
export const placeLine = (names) => `${PLACE_MARK}${names.map((name) => escapeText(name)).join(' / ')}`;

/**
 * All the notebooks as one, `{ ref, name, was }`: what a plan with room for fewer notebooks still takes.
 * Each note says the notebook it would have been in, on the line under its title (placeLine), in
 * front of the folders it already says.
 */
export function oneNotebook(notebooks, { ref, name, was = null }) {
  const notes = [];
  for (const notebook of notebooks) {
    const lead = [notebook.stack, notebook.name].filter((part) => part && part !== name);
    for (const note of notebook.notes) {
      if (!lead.length) {
        notes.push(note);
        continue;
      }
      const body = note.body.startsWith(PLACE_MARK)
        ? `${placeLine(lead)} / ${note.body.slice(PLACE_MARK.length)}`
        : `${placeLine(lead)}\n\n${note.body}`.trimEnd();
      notes.push({ ...note, body });
    }
  }
  return [{ ref, ...(was ? { was } : {}), name, stack: null, notes }];
}

/**
 * A bundle per notebook, each in pieces of at most MAX_PIECE_BYTES and MAX_PIECE_NOTES: a
 * notebook with no notes is one piece, which makes it.
 */
export function pieces(base, notebook) {
  const out = [];
  const head = JSON.stringify({ ...base, notebooks: [{ ...notebook, notes: [] }] }).length;
  let notes = [];
  let bytes = head;
  const flush = () => {
    out.push({ ...base, notebooks: [{ ...notebook, notes }] });
    notes = [];
    bytes = head;
  };
  for (const note of notebook.notes) {
    const size = new TextEncoder().encode(JSON.stringify(note)).length + 1;
    if (notes.length && (bytes + size > MAX_PIECE_BYTES || notes.length >= MAX_PIECE_NOTES)) flush();
    notes.push(note);
    bytes += size;
  }
  if (notes.length || !out.length) flush();
  return out;
}

/**
 * What the server would do with these notebooks, asked without writing (`dry_run`). Each note
 * goes as its ref, pinned and tags only, all a dry run needs. Each request knows only its own
 * notebook: whether they all fit in the plan is said here, against them all.
 */
export async function dryRun(api, base, notebooks) {
  const sum = { notebooks: 0, notes: 0, pinned: 0, skipped: 0, tagsDropped: 0, limits: null, room: null, coming: new Set() };
  for (const notebook of notebooks) {
    const light = { ...notebook, notes: notebook.notes.map(({ ref, was, pinned, tags }) => ({ ref, was, pinned, tags })) };
    let made = false;
    for (const piece of pieces({ ...base, dry_run: true }, light)) {
      const answer = await api.post('/api/import', piece);
      // A notebook in several pieces is new in each of them, a dry run writing nothing: counted once.
      // A piece whose notes all came before makes none, so it is new when any piece makes it.
      made ||= (answer.counts?.notebooks || 0) > 0;
      sum.notes += answer.counts?.notes || 0;
      for (const note of answer.notes ?? []) sum.coming.add(note.ref);
      sum.pinned += answer.counts?.pinned || 0;
      sum.skipped += answer.skipped?.notes || 0;
      sum.tagsDropped += answer.skipped?.tags || 0;
      sum.room = answer.room ?? sum.room;
    }
    if (made) sum.notebooks += 1;
  }
  const room = sum.room;
  if (room?.limit != null && sum.notebooks && room.current + sum.notebooks > room.limit) {
    sum.limits = { feature: room.feature, limit: room.limit, current: room.current, needed: sum.notebooks };
  }
  return sum;
}

/**
 * What the preview's lines count, of the notes that would come (`coming`, dryRun's): archived
 * notes, Evernote's tasks and Notion's databases, as the readers noted them (`archivedRefs`,
 * `taskCounts`, `databaseRefs`). The same export brought again says none of them.
 */
export function comingCounts({ notebooks, report }, coming) {
  let tasks = 0;
  for (const [ref, n] of report.taskCounts ?? []) if (coming.has(ref)) tasks += n;
  const databases = new Set(report.databaseRefs ?? []);
  return {
    archived: (report.archivedRefs ?? []).filter((ref) => coming.has(ref)).length,
    tasks,
    databases: notebooks.filter((nb) => databases.has(nb.ref) && nb.notes.some((note) => coming.has(note.ref))).length,
  };
}

/**
 * The import itself: each notebook's pieces, then the files of the notes made now, one by one
 * through the note's own upload (the plan's room and the file's type are checked there), then
 * each note's text naming them. A file that fails is counted, and its name stays in the text.
 * `progress(step, done, total)`. → what was done.
 */
export async function runImport(api, base, notebooks, uploads, { progress = () => {}, room = null } = {}) {
  const done = { notebooks: 0, notes: 0, skipped: 0, files: 0, pictures: 0, pdfs: 0, filesFailed: 0, filesOver: 0 };
  const created = new Map();          // note ref → its id here
  const all = notebooks.map((notebook) => pieces({ ...base, dry_run: false }, notebook));
  const total = all.reduce((n, list) => n + list.length, 0);
  let sent = 0;
  for (const list of all) {
    for (const piece of list) {
      progress('notes', sent, total, piece.notebooks[0].name);
      const answer = await api.post('/api/import', piece);
      for (const note of answer.notes || []) created.set(note.ref, note.id);
      done.notebooks += (answer.notebooks || []).filter((nb) => nb.created).length;
      done.notes += answer.counts?.notes || 0;
      done.skipped += answer.skipped?.notes || 0;
      sent += 1;
    }
  }
  progress('notes', sent, total);

  // Only those of notes made now: one an earlier import brought already has its files.
  const byNote = new Map();
  for (const file of uploads) {
    if (!created.has(file.note)) continue;
    if (!byNote.has(file.note)) byNote.set(file.note, []);
    byNote.get(file.note).push(file);
  }
  const allowed = room?.attachments !== false;
  const perNote = room?.files_per_note ?? null;
  const count = [...byNote.values()].reduce((n, list) => n + list.length, 0);
  let up = 0;
  for (const [noteRef, files] of byNote) {
    const noteId = created.get(noteRef);
    const named = [];
    for (const [i, file] of files.entries()) {
      progress('files', up, count);
      up += 1;
      if (!allowed || (perNote != null && i >= perNote)) {
        done.filesOver += 1;
        named.push({ ref: file.ref, file_id: null });
        continue;
      }
      try {
        const blob = await file.blob();
        const answer = await api.upload(`/api/notes/${noteId}/files?name=${encodeURIComponent(file.name || 'file')}`, blob, { type: blob.type || file.type || 'application/octet-stream' });
        named.push({ ref: file.ref, file_id: answer.id });
        done.files += 1;
        done[kindOf(file.type, file.name) === 'pdf' ? 'pdfs' : 'pictures'] += 1;
      } catch {
        named.push({ ref: file.ref, file_id: null });
        done.filesFailed += 1;
      }
    }
    try {
      await api.post('/api/import/files', { source: base.source, note_id: noteId, files: named });
    } catch {
      // The files are in the note's Files anyway; only their place in the text is missing.
    }
  }
  progress('files', count, count);
  return done;
}
