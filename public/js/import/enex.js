/**
 * Evernote, from its .enex files: what the desktop app exports, a notebook per file (Evernote
 * puts no notebook in the file, so its name is the file's), several files at once or a .zip of
 * them, with folders named after the stacks. DTD: xml.evernote.com/pub/evernote-export4.dtd.
 *
 * A file is read as a stream, a note at a time: one can be gigabytes of pictures in base64, and
 * only the note being read is ever held as text. Each note's ENML becomes Markdown
 * (to-markdown.js); its resources, decoded, are matched to their `<en-media hash>` by the MD5 of
 * their bytes, as Evernote names them; pictures and PDFs come as files, the rest is said by name
 * and counted. Encrypted text (`<en-crypt>`) can't be read without its passphrase: a line says it
 * was there. Evernote 10's tasks come as a checklist at the end of their note.
 *
 * Read with Joplin's ENEX importer (AGPL-3.0, github.com/laurent22/joplin) and obsidian-importer's
 * (MIT) in mind: the dates' form, Evernote 10's styles, and the MD5 of each resource.
 */
import { md5 } from './md5.js';
import { parseMarkup, find, childrenNamed, textOf } from './markup.js';
import { treeToMarkdown, escapeText } from './to-markdown.js';
import { kindOf, uniqueRefs } from './bundle.js';

export class EnexError extends Error {
  constructor(code, file) {
    super(code);
    this.code = code;
    this.file = file;
  }
}

/** `20201231T123456Z`, as ENEX writes a date, as an instant; null for none or nonsense. */
export function fromEnexDate(value) {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match.map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  return date.getUTCMonth() === mo - 1 && y >= 1970 && y <= 2200 ? date.toISOString() : null;
}

/** Base64 as bytes, spaces and line breaks in it skipped. */
function fromBase64(text) {
  const clean = text.replace(/[^A-Za-z0-9+/=]/g, '');
  if (typeof Uint8Array.fromBase64 === 'function') {
    try {
      return Uint8Array.fromBase64(clean);
    } catch {
      // A broken one: read as far as it goes, below.
    }
  }
  const binary = atob(clean.slice(0, clean.length - (clean.length % 4)));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** A file's own name for a resource: its file-name, or one made of its kind. */
function resourceName(resource, mime, n) {
  const attrs = find(resource.children, 'resource-attributes');
  const named = attrs ? textOf(find(attrs.children, 'file-name')).trim() : '';
  if (named) return named.split(/[\\/]/).pop();
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'application/pdf': 'pdf' }[mime] || mime.split('/')[1] || 'bin';
  return `${mime.startsWith('image/') ? 'image' : 'file'}-${n}.${ext.replace(/[^\w]/g, '')}`;
}

/**
 * One <note>: → { note, files }, `files` the pictures and PDFs to upload once it is made. What
 * stays behind is added to `report.lost`.
 */
export function readNote(xml, { notebookRef, refs, labels, report }) {
  const node = find(parseMarkup(xml), 'note');
  if (!node) return null;
  const child = (tag) => find(node.children, tag);
  const title = textOf(child('title')).replace(/\s+/g, ' ').trim();
  const created = fromEnexDate(textOf(child('created')));
  const updated = fromEnexDate(textOf(child('updated')));
  const ref = refs(`en-${md5(`${notebookRef}|${created}|${title}`)}`);

  // The resources, by the MD5 of their bytes (what <en-media hash> names).
  const resources = new Map();
  childrenNamed(node.children, 'resource').forEach((resource, i) => {
    const data = find(resource.children, 'data');
    if (!data) return;
    const bytes = fromBase64(textOf(data));
    const mime = textOf(find(resource.children, 'mime')).trim().toLowerCase();
    const hash = md5(bytes);
    if (!resources.has(hash)) resources.set(hash, { hash, mime, bytes, name: resourceName(resource, mime, i + 1), used: false });
  });

  const files = [];
  const placed = (res) => {
    const kind = kindOf(res.mime, res.name);
    if (kind !== 'image' && kind !== 'pdf') {
      if (!res.counted) report.lost[kind === 'audio' ? 'audio' : 'files'] += 1;
      res.counted = true;
      return `*${escapeText(res.name)}* `;
    }
    const fileRef = `f${res.hash.slice(0, 30)}`;
    if (!res.used) {
      files.push({ note: ref, ref: fileRef, name: res.name, type: res.mime, blob: async () => new Blob([res.bytes], { type: res.mime }) });
      report.files += 1;
    }
    res.used = true;
    return `${kind === 'image' ? '!' : ''}[${escapeText(res.name)}](import-file:${fileRef})`;
  };
  const media = (attrs) => {
    const res = resources.get(String(attrs.hash ?? '').toLowerCase());
    return res ? placed(res) : '';
  };
  const crypt = () => {
    report.lost.encrypted += 1;
    return labels.encrypted ? `🔒 *${escapeText(labels.encrypted)}*` : '🔒';
  };

  // Evernote 10's tasks: a checklist where the note keeps their group's place (sortWeight is
  // their order), the ones whose place isn't found at the end.
  const tasks = childrenNamed(node.children, 'task').map((task) => {
    const field = (tag) => textOf(find(task.children, tag)).trim();
    const name = field('title').replace(/\s+/g, ' ');
    return name ? {
      group: field('taskgroupnotelevelid').toLowerCase(),
      weight: field('sortweight') || '￿', // none: after the rest
      line: `- [${field('taskstatus').toLowerCase() === 'completed' ? 'x' : ' '}] ${escapeText(name)}`,
    } : null;
  }).filter(Boolean).sort((a, b) => (a.weight < b.weight ? -1 : a.weight > b.weight ? 1 : 0));
  report.tasks += tasks.length;
  if (tasks.length) report.taskCounts?.set(ref, tasks.length);
  const taskGroup = (id) => {
    const mine = tasks.filter((task) => !task.placed && task.group && task.group === id.toLowerCase());
    for (const task of mine) task.placed = true;
    return mine.map((task) => task.line).join('\n');
  };

  const enml = textOf(child('content'));
  const enNote = find(parseMarkup(enml), 'en-note');
  const parts = [];
  const text = treeToMarkdown(enNote ? enNote.children : parseMarkup(enml), { media, crypt, taskGroup });
  if (text) parts.push(text);
  const unplaced = tasks.filter((task) => !task.placed);
  if (unplaced.length) parts.push(unplaced.map((task) => task.line).join('\n'));
  // Pictures and PDFs the text doesn't show: at the end, as they were attached.
  const left = [...resources.values()].filter((res) => !res.used && !res.counted).map(placed).filter(Boolean);
  if (left.length) parts.push(left.join('\n\n'));

  const attributes = child('note-attributes');
  if (attributes) {
    const source = textOf(find(attributes.children, 'source-url')).trim();
    if (/^https?:\/\/\S+$/i.test(source)) parts.push(`${escapeText(labels.source || 'Source')}: ${source}`);
    if (textOf(find(attributes.children, 'reminder-time')).trim() || textOf(find(attributes.children, 'reminder-order')).trim()) {
      report.lost.reminders += 1;
    }
  }
  const tags = childrenNamed(node.children, 'tag').map((tag) => textOf(tag).trim()).filter(Boolean);
  for (const tag of tags) report.tagNames.add(tag.toLowerCase());
  return {
    note: { ref, title, body: parts.join('\n\n'), created_at: created, updated_at: updated ?? created, pinned: false, tags },
    files,
  };
}

/**
 * The notes of one .enex, read as a stream: `onNote(xml)` for each <note>…</note>, in order.
 * Refused when the file is no Evernote export (`not_enex`).
 */
export async function eachNote(blob, onNote, { onBytes = null } = {}) {
  const reader = blob.stream().pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let from = 0;
  let checked = false;
  let read = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    read += value.length;
    onBytes?.(read);
    if (!checked && buffer.length > 4096) {
      if (!buffer.includes('<en-export')) throw new EnexError('not_enex');
      checked = true;
    }
    for (;;) {
      const start = buffer.search(/<note[\s>]/);
      if (start < 0) {
        buffer = buffer.slice(-8);
        from = 0;
        break;
      }
      const end = buffer.indexOf('</note>', Math.max(start, from));
      if (end < 0) {
        if (start > 0) {
          buffer = buffer.slice(start);
        }
        from = Math.max(0, buffer.length - 8);
        break;
      }
      const xml = buffer.slice(start, end + 7);
      buffer = buffer.slice(end + 7);
      from = 0;
      checked = true;
      await onNote(xml);
    }
  }
  if (!checked && !buffer.includes('<en-export')) throw new EnexError('not_enex');
}

/** A notebook's name from its file's: without the folders and the .enex. */
export const notebookName = (fileName) => fileName.split(/[\\/]/).pop().replace(/\.enex$/i, '').trim() || 'Evernote';

/**
 * The stacks of the files chosen: the folder each .enex is in, as Evernote's stacks are put in a
 * zip (Stack/Notebook.enex). Files all in the same folder (a zip of a folder) have no stack.
 */
export function stacksOf(files) {
  const dirs = new Set(files.map((file) => file.dir));
  return new Map(files.map((file) => [file, dirs.size > 1 && file.dir ? file.dir.split('/').pop() : null]));
}

/**
 * The notebooks of the .enex files chosen (`files` as zip.js gives them). → { notebooks, uploads,
 * report }: a notebook per file, the files to send once their notes are made, and what was found
 * and what stays behind. `onProgress(done, total)` in characters read.
 */
export async function readEnex(files, { labels = {}, onProgress = null } = {}) {
  const enex = files.filter((file) => file.name.toLowerCase().endsWith('.enex'));
  const stacks = stacksOf(enex);
  const report = {
    found: 0, notes: 0, files: 0, tasks: 0, taskCounts: new Map(), stacks: new Set([...stacks.values()].filter(Boolean)).size, tagNames: new Set(), refused: [],
    lost: { audio: 0, files: 0, encrypted: 0, reminders: 0 },
  };
  const refs = uniqueRefs();
  const notebooks = [];
  const uploads = [];
  const total = enex.reduce((n, file) => n + (file.size || 0), 0);
  let before = 0;
  // The same file chosen twice (in a zip and loose, say) is one notebook, read once.
  const chosen = new Set();
  for (const file of enex) {
    const name = notebookName(file.name);
    const stack = stacks.get(file);
    const same = `${stack ?? ''}|${name}|${file.size}`.toLowerCase();
    if (chosen.has(same)) continue;
    chosen.add(same);
    const notebookRef = refs(`enb-${md5(`${stack ?? ''}|${name}`.toLowerCase())}`);
    const notes = [];
    try {
      await eachNote(await file.blob(), (xml) => {
        report.found += 1;
        const read = readNote(xml, { notebookRef, refs, labels, report });
        if (!read) return;
        notes.push(read.note);
        uploads.push(...read.files);
      }, { onBytes: (n) => onProgress?.(before + n, total) });
    } catch (err) {
      report.refused.push(file.name);
      if (!(err instanceof EnexError)) throw err;
      continue;
    } finally {
      before += file.size || 0;
    }
    notebooks.push({ ref: notebookRef, name, stack, notes });
  }
  report.notes = notebooks.reduce((n, nb) => n + nb.notes.length, 0);
  report.tags = report.tagNames.size;
  return { notebooks, uploads, report };
}
