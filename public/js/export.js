/**
 * A note to take away, as other apps take it: its Markdown with what it is at
 * the top (a front matter, which Obsidian and most Markdown tools read), and,
 * when it has files, a ZIP with the note and its files beside it in files/,
 * its text pointing at them there instead of at the app:
 *
 *   Trip to Lisbon.md         ![beach.png](files/beach.png)
 *   files/beach.png
 *   files/ticket.pdf
 *
 * Nothing here touches the page or the network, so the smoke test runs it as
 * it is; main.js fetches the files and saves what comes out.
 */

const encoder = new TextEncoder();

/** What a file may be called on any system: no \ / : * ? " < > |, no control characters, not empty. */
export function safeFileName(name, fallback = 'note') {
  const clean = String(name ?? '').replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^\.+/, '').slice(0, 80).trim();
  return clean || fallback;
}

/** A value of the front matter: double-quoted as YAML reads JSON's strings. */
const yaml = (value) => JSON.stringify(String(value));

/**
 * The lines at the top of the file: title, notebook, tags, created, updated.
 * What is unknown is left out.
 */
export function frontMatter({ title, notebook, tags = [], created, updated } = {}) {
  const lines = ['---'];
  if (title) lines.push(`title: ${yaml(title)}`);
  if (notebook) lines.push(`notebook: ${yaml(notebook)}`);
  if (tags.length) lines.push('tags:', ...tags.map((tag) => `  - ${yaml(tag)}`));
  if (created) lines.push(`created: ${created}`);
  if (updated) lines.push(`updated: ${updated}`);
  lines.push('---', '', '');
  return lines.join('\n');
}

/** "photo.jpg" a second time is "photo (2).jpg". */
function uniqueName(name, taken) {
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

/** A path in Markdown's (…): spaces and brackets written so that any reader takes it whole. */
const ESCAPED = { ' ': '%20', '(': '%28', ')': '%29', '<': '%3C', '>': '%3E' };
const markdownPath = (path) => path.replace(/[ ()<>]/g, (c) => ESCAPED[c]);

/**
 * The note's text with its files' addresses (`api/note-files/12`, as files.js
 * writes them) turned into `files/<name>`, and where each file goes in the
 * ZIP. Every file of the note goes, also one the text doesn't show; an address
 * that isn't one of them is left as it is.
 * @param {string} body
 * @param {Array<{ id: number, name: string, url: string, created_at?: string }>} files
 * @returns {{ text: string, entries: Array<{ file: object, path: string }> }}
 */
export function withFiles(body, files) {
  const taken = new Set();
  const entries = files.map((file) => ({ file, path: `files/${uniqueName(safeFileName(file.name, `file-${file.id}`), taken)}` }));
  const pathOf = new Map(entries.map((e) => [e.file.id, e.path]));
  const text = String(body ?? '').replace(/(?<![\w/.-])api\/note-files\/(\d+)(?!\d)/g,
    (whole, id) => (pathOf.has(Number(id)) ? markdownPath(pathOf.get(Number(id))) : whole));
  return { text, entries };
}

/* ---------------------------------- ZIP ----------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** A ZIP's and a PNG's checksum (drawing.js puts its strokes in a PNG's chunk with it). */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A date as MS-DOS writes it in a ZIP: local time, two seconds apart, from 1980. */
function dosTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) && date.getFullYear() >= 1980 ? date : new Date(1980, 0, 1);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    day: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * A ZIP of the entries as they are (stored, not compressed: pictures and PDFs
 * are compressed already, and a note is small), names in UTF-8.
 * @param {Array<{ name: string, data: Uint8Array|string, date?: Date }>} entries
 * @returns {Uint8Array}
 */
export function zip(entries) {
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data;
    const crc = crc32(data);
    const { time, day } = dosTime(entry.date ?? new Date());
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);                    // version needed: 2.0
    local.setUint16(6, 0x0800, true);                // the name is UTF-8
    local.setUint16(8, 0, true);                     // stored
    local.setUint16(10, time, true);
    local.setUint16(12, day, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), name, data);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, 0x0800, true);
    central.setUint16(10, 0, true);
    central.setUint16(12, time, true);
    central.setUint16(14, day, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, data.length, true);
    central.setUint32(24, data.length, true);
    central.setUint16(28, name.length, true);
    central.setUint32(42, offset, true);
    directory.push(new Uint8Array(central.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const directorySize = directory.reduce((n, part) => n + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...directory, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
