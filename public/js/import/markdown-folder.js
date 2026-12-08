/**
 * A folder of notes in Markdown, chosen whole or as a .zip: an Obsidian vault, what Apple Notes'
 * "Export as Markdown", Bear and Simplenote write, and any other folder of .md, .txt and .html
 * files. Notion's export is one too, with more to it (notion.js uses what is here).
 *
 * - **Notes**: each .md (and .markdown), .txt (plain text) and .html file, and each TextBundle
 *   (Bear's `.textbundle`, a folder with its text, its pictures and its dates). Its title is the
 *   front matter's `title`, else its first line when that is a `# heading` or says the file's name,
 *   else the file's name.
 * - **Front matter** (YAML between `---` lines) gives the title, the tags (`tags`, `tag`) and the
 *   dates (`created`, `updated` and their usual other names); what else it says comes in a small
 *   table at the top of the note. Without dates there, the file's own dates.
 * - **Tags**: those of the front matter and `#tags` in the text (`#nested/tag` too; Bear's
 *   `#two words#`); the text keeps them.
 * - **Folders** become notebooks (placeNotes): the folder all is in names what is at its root.
 * - **Pictures and PDFs** a note shows or links to (`![](a.png)`, `![[a.png]]`, an `<img>`), and
 *   those in a folder of the note's own name next to it (or a TextBundle's `assets/`), come as its
 *   files; any other file is counted as staying behind, its name in the text.
 * - **Links between notes** (`[[Note]]`, `[x](Other%20note.md)`, `![[Note]]`): Notes has no link
 *   from one note to another, so their words stay and they are counted.
 * - Obsidian's own marks: callouts (`> [!tip] Title`) as quotes with their title in bold,
 *   `==highlights==` in bold (Notes' editor has none), `%%comments%%` and `^block-ids` left out,
 *   and its `.obsidian/` and `.trash/` (counted) skipped, as any hidden folder.
 * - Bear's own marks: `~underline~` as plain words (Notes has no underline), the comment it writes
 *   after a picture (`<!-- {"width":388} -->`) left out, and a note whose first line is an empty
 *   heading named by its first line of text.
 *
 * Read with obsidian-importer's Markdown, TextBundle and Bear importers in mind (MIT,
 * github.com/obsidianmd/obsidian-importer): how a vault's links are found, and TextBundle's layout.
 */
import { md5 } from './md5.js';
import { parseMarkup, find, textOf } from './markup.js';
import { treeToMarkdown, plainToMarkdown, escapeText } from './to-markdown.js';
import { kindOf, uniqueRefs, readText, placeLine } from './bundle.js';

/** The files that are notes. */
const NOTE_FILE = /\.(md|markdown|mdown|mkd|txt|text|html?)$/i;
const MARKDOWN = /\.(md|markdown|mdown|mkd)$/i;
const HTML = /\.html?$/i;
/** The most a note's file may be: past it, it is counted and left. A note keeps 200,000 characters anyway. */
export const MAX_TEXT_BYTES = 10 * 1024 ** 2;
/** An HTML file may carry its pictures in it (`data:`): more room. */
export const MAX_HTML_BYTES = 50 * 1024 ** 2;
/** What systems leave in folders, never a note nor a file of one. */
const JUNK = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini|@eaDir|\$RECYCLE\.BIN)(\/|$)/i;
/** A hidden file or folder: Obsidian's settings, its trash, git's. */
const HIDDEN = /(^|\/)\.[^/]/;
const TRASH = /(^|\/)\.trash\//i;
/** A TextBundle: a folder that is one note. */
const BUNDLE = /\.(textbundle|textpack)$/i;
/** Files that only say things about the export, never notes. */
const META = /^(info|tags|backup|manifest)\.json$/i;

/* ------------------------------- front matter ------------------------------- */

const unquote = (value) => {
  const text = value.trim();
  if (text.startsWith('"') && text.endsWith('"') && text.length > 1) {
    try {
      return JSON.parse(text);
    } catch {
      return text.slice(1, -1);
    }
  }
  if (text.startsWith("'") && text.endsWith("'") && text.length > 1) return text.slice(1, -1).replace(/''/g, "'");
  return text.replace(/\s+#.*$/, '');
};

/** `[a, "b, c"]` as ['a', 'b, c']. */
function flowList(text) {
  const items = [];
  let current = '';
  let quote = null;
  for (const c of text.slice(1, -1)) {
    if (quote) {
      current += c;
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      current += c;
    } else if (c === ',') {
      items.push(current);
      current = '';
    } else current += c;
  }
  items.push(current);
  return items.map(unquote).filter((item) => item !== '');
}

/**
 * The little of YAML front matter is written in: `key: value` at the start of a line, a list as
 * `[a, b]` or as `- a` lines under its key, quoted or plain values, a `|` or `>` block. A map inside
 * a map is no property of a note: null. → { key: string | string[] | null }, keys as written.
 */
export function readYaml(source) {
  const data = {};
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^([^\s#:-][^:]*?|"[^"]*"|'[^']*')\s*:(?:[ \t]+(.*?))?\s*$/.exec(lines[i]);
    if (!match) continue;
    const key = unquote(match[1]);
    const value = match[2] ?? '';
    const indented = [];
    while (i + 1 < lines.length && (/^[ \t]+\S/.test(lines[i + 1]) || /^-\s/.test(lines[i + 1]) || !lines[i + 1].trim())) {
      if (!lines[i + 1].trim() && !/^[ \t]+\S|^-\s/.test(lines[i + 2] ?? '')) break;
      indented.push(lines[i + 1]);
      i += 1;
    }
    if (/^[|>][+-]?$/.test(value)) {
      const block = indented.map((line) => line.trim());
      data[key] = value[0] === '|' ? block.join('\n').trim() : block.join(' ').replace(/\s+/g, ' ').trim();
    } else if (value.startsWith('[') && value.endsWith(']')) {
      data[key] = flowList(value);
    } else if (value) {
      data[key] = unquote(value);
    } else if (indented.length && indented.every((line) => !line.trim() || /^\s*-(\s|$)/.test(line))) {
      data[key] = indented.filter((line) => line.trim()).map((line) => unquote(line.replace(/^\s*-\s*/, ''))).filter(Boolean);
    } else {
      data[key] = indented.length ? null : '';
    }
  }
  return data;
}

/** Front matter at the top of a text: → { data (null without), body (the rest) }. */
export function frontMatter(text) {
  const match = /^﻿?---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(text);
  if (!match) return { data: null, body: text };
  return { data: readYaml(match[1]), body: text.slice(match[0].length) };
}

/* ---------------------------------- dates ---------------------------------- */

/**
 * A date as people's files write it, as an instant: ISO with or without its zone (without one,
 * this device's), with a space for the T, a day alone (its start, here), seconds or
 * milliseconds since 1970. null for nonsense, or before 1970 or after 2200.
 */
export function dateOf(value) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  let ms = NaN;
  if (/^\d{10}$/.test(text)) ms = Number(text) * 1000;
  else if (/^\d{13}$/.test(text)) ms = Number(text);
  else {
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(text);
    if (match) {
      const [, y, mo, d, h = '0', mi = '0', s = '0', frac = '0', zone] = match;
      const msPart = Number(frac.slice(0, 3).padEnd(3, '0'));
      if (zone) {
        const offset = zone.toUpperCase() === 'Z' ? 'Z' : `${zone.slice(0, 3)}:${zone.slice(-2)}`;
        ms = Date.parse(`${y}-${mo}-${d}T${h.padStart(2, '0')}:${mi}:${s.padStart(2, '0')}.${String(msPart).padStart(3, '0')}${offset}`);
      } else {
        const local = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), msPart);
        ms = local.getMonth() === Number(mo) - 1 ? local.getTime() : NaN;
      }
    }
  }
  if (!Number.isFinite(ms)) return null;
  const year = new Date(ms).getUTCFullYear();
  return year >= 1970 && year <= 2200 ? new Date(ms).toISOString() : null;
}

/** A file's own date (zip.js or the file chosen, milliseconds), as an instant; never one ahead of now. */
const fileDate = (ms) => (Number.isFinite(ms) && ms > 0 && ms <= Date.now() + 86_400_000 ? dateOf(Math.round(ms)) ?? null : null);

const CREATED = ['created', 'created_at', 'createdat', 'creation_date', 'date created', 'date_created', 'created time', 'date'];
const UPDATED = ['updated', 'updated_at', 'updatedat', 'modified', 'modified_at', 'lastmod', 'last_modified', 'date modified', 'date_modified', 'last edited time', 'last updated'];
/** Keys of front matter that are about the file, not the note: never in its table. */
const NOT_SHOWN = ['title', 'tags', 'tag', 'aliases', 'alias', 'cssclasses', 'cssclass', 'notebook', ...CREATED, ...UPDATED];

/* ------------------------------ the note's text ----------------------------- */

/**
 * A folder's name as told apart from another's, for the refs of what comes from it: case, marks,
 * numbers and spaces aside, so that "My notes (2)" or "Notes 2026-12-05" is the folder it was
 * before. Only numbers, or nothing: '' (no folder named).
 */
export const folderKey = (name) => String(name ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}]+/gu, ' ').trim();

/** Names as people see them, to tell a title from a file's name: case, spaces and marks set aside. */
export const loose = (text) => String(text ?? '').normalize('NFC').toLowerCase().replace(/[\s_]+/g, ' ')
  .replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();

/**
 * The note's title and the text under it. `named`: the title it has elsewhere (front matter);
 * `stem`: its file's name. The first line is the title when it is a `# heading`, or when it says
 * the file's name (the apps that name a file after its note's first line); the file's name is.
 */
export function takeTitle(body, { named = null, stem = '' } = {}) {
  const lines = body.split('\n');
  let first = 0;
  while (first < lines.length && !lines[first].trim()) first += 1;
  const line = lines[first] ?? '';
  const heading = /^#\s+(.+?)\s*#*\s*$/.exec(line);
  // A plain line's break (`\` at its end, plainToMarkdown's) is no part of a title.
  const plain = line.replace(/^#{1,6}\s+/, '').replace(/\\$/, '').trim();
  const rest = () => lines.slice(first + 1).join('\n').replace(/^\s*\n/, '');
  if (named) {
    const same = Boolean(plain) && loose(plain) === loose(named);
    return { title: escapeText(named.trim()), body: same ? rest() : body };
  }
  if (heading) return { title: heading[1], body: rest() };
  const name = loose(stem);
  const said = loose(plain);
  if (said && name && !/^(```|~~~|\||>|[-*+]\s|\d+[.)]\s)/.test(line.trim())
    && (said === name || (name.length >= 8 && said.startsWith(name)) || (said.length >= 8 && name.startsWith(said)))) {
    return { title: plain, body: rest() };
  }
  return { title: escapeText(stem.trim()), body };
}

/**
 * Its tags: front matter's (a list, or one text of names apart by commas or spaces) and the
 * `#tags` of its text, Bear's `#two words#` too when `multiWord`. Never a heading (`# x`), a
 * number (`#12`), a colour (`#ff8800`), nor a piece of an address or a word (`C#`, `a.com/#x`).
 */
const TAG = /(^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_][\p{L}\p{N}_/-]*)/gu;
const MULTI_TAG = /(^|\s)#([\p{L}\p{N}_][^#\n]*?[^\s#])#(?=\s|$)/gu;
const COLOUR = /^(?=[0-9a-f]*\d)([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function tagsIn(text, into, { multiWord = false } = {}) {
  let rest = text;
  if (multiWord) {
    rest = rest.replace(MULTI_TAG, (all, lead, name) => {
      if (/\s/.test(name)) into.add(name.replace(/\s+/g, ' '));
      else return all;
      return lead;
    });
  }
  for (const match of rest.matchAll(TAG)) {
    const name = match[2].replace(/[/-]+$/, '');
    if (name && !COLOUR.test(name)) into.add(name);
  }
}

export function frontTags(data) {
  const out = [];
  for (const key of ['tags', 'tag']) {
    const value = data?.[key];
    if (Array.isArray(value)) out.push(...value);
    else if (typeof value === 'string') out.push(...value.split(value.includes(',') ? ',' : /\s+/));
  }
  return out.map((tag) => String(tag).trim().replace(/^#+/, '')).filter(Boolean);
}

/** A cell of a table as Markdown says it literally, on one line. */
const cell = (value) => escapeText(String(value).replace(/\s+/g, ' ').trim()).replace(/\|/g, '\\|');

/**
 * Properties as a small table at the top of a note: `rows` [[name, value]], the empty ones left
 * out; `labels.property` and `labels.value` head its columns. '' with none.
 */
export function propertiesTable(rows, labels = {}) {
  const kept = rows.filter(([name, value]) => String(name ?? '').trim() && String(value ?? '').trim());
  if (!kept.length) return '';
  return [
    `| ${cell(labels.property || 'Property')} | ${cell(labels.value || 'Value')} |`,
    '| --- | --- |',
    ...kept.map(([name, value]) => `| ${cell(name)} | ${cell(value)} |`),
  ].join('\n');
}

/** Front matter's other properties as table rows: lists apart by commas, a [[link]] its words. */
function otherProperties(data, used) {
  if (!data) return [];
  const skip = new Set([...NOT_SHOWN, ...used].map((key) => key.toLowerCase()));
  return Object.entries(data)
    .filter(([key, value]) => !skip.has(key.toLowerCase()) && value != null)
    .map(([key, value]) => [key, (Array.isArray(value) ? value.join(', ') : String(value)).replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')]);
}

/* -------------------------------- the files -------------------------------- */

const extOf = (name) => (/\.([^./]+)$/.exec(name)?.[1] ?? '').toLowerCase();
const stemOf = (name) => name.replace(/\.[^./]+$/, '');
const decode = (text) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** `path` joined to `dir` as a place inside the export; null when it climbs out of it. */
export function joinPath(dir, path) {
  const parts = dir ? dir.split('/') : [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/');
}

/**
 * The files of an export by where they are, to find what a note names: its path from the note's
 * folder, from the export's root, then its name anywhere (Obsidian finds a note by its name alone;
 * of several, the nearest), and a note's name without `.md`. `extra(target)` may find one more way.
 */
export function fileIndex(items, { extra = null } = {}) {
  const byPath = new Map();
  const byName = new Map();
  const byStem = new Map();
  const add = (map, key, item) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  };
  for (const item of items) {
    byPath.set(item.path.toLowerCase(), item);
    add(byName, item.name.toLowerCase(), item);
    if (item.isNote) add(byStem, stemOf(item.name).toLowerCase(), item);
  }
  const nearest = (list, dir) => {
    if (!list?.length) return null;
    if (list.length === 1) return list[0];
    const score = (item) => {
      const a = item.dir.split('/');
      const b = dir.split('/');
      let same = 0;
      while (same < a.length && same < b.length && a[same].toLowerCase() === b[same].toLowerCase()) same += 1;
      return same * 1000 - a.length;
    };
    return [...list].sort((x, y) => score(y) - score(x))[0];
  };
  return {
    items,
    resolve(target, dir) {
      const clean = decode(target.replace(/[?#].*$/, '')).trim();
      if (!clean) return null;
      const name = clean.split('/').pop().toLowerCase();
      for (const path of [joinPath(dir, clean), joinPath('', clean)]) {
        if (path == null) continue;
        const found = byPath.get(path.toLowerCase()) ?? byPath.get(`${path}.md`.toLowerCase());
        if (found) return found;
      }
      return extra?.(clean, dir) || nearest(byName.get(name), dir) || nearest(byStem.get(name), dir) || null;
    },
  };
}

/* ------------------------------ what a text says ----------------------------- */

const WEB = /^(https?:|mailto:)/i;
const OTHER_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** Another app's address of a note: what stays of it is its words, counted as a link. */
const APP_LINK = /^(obsidian|bear|notion|evernote|onenote|joplin|notes|applenotes):/i;
const MD_LINK = /(!?)\[((?:[^[\]\\\n]|\\.|\[(?:[^[\]\\\n]|\\.)*\])*)\]\(\s*(<[^<>\n]*>|(?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*)(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)/g;
const WIKI_EMBED = /!\[\[([^[\]\n]+?)\]\]/g;
const WIKI = /\[\[([^[\]\n]+?)\]\]/g;
const HIGHLIGHT = /(^|[^=])==(?=[^\s=])([^=\n]*?[^\s=])==(?!=)/g;
/**
 * What Bear writes after a picture or a file it shows, in an HTML comment (`<!-- {"width":388} -->`,
 * `<!-- {"embed":"true"} -->`): never seen in a note, so left out. For every app, not only Bear:
 * Bear's Markdown export may come as any folder of Markdown, and no app shows such a comment.
 */
const SHOWN_AS = /[ \t]*<!--[ \t]*\{[^\n]*?\}[ \t]*-->/g;
/** Bear's underline (`~words~`, its strikethrough is `~~words~~`): Notes has none, so the words stay plain. */
const UNDERLINE = /(^|[^~\\])~(?=[^\s~])([^~\n]*?[^\s~\\])~(?!~)/g;
/** A heading with no words, as an untitled Bear note starts. */
const EMPTY_HEADING = /^#{1,6}[ \t]*(?:\n+|$)/;
const BLOCK_ID = /\s+\^[A-Za-z0-9-]+\s*$/;
const CALLOUT = /^(\s*(?:>\s*)+)\[!([\w-]+)\][+-]?[ \t]*(.*)$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

/** `inner` of a [[…]]: its target and its words (`Note#Heading|words`, `\|` inside a table). */
function splitWiki(inner) {
  const [target, ...words] = inner.split(/\\?\|/);
  return { target: target.trim(), words: words.join('|').trim() };
}

/** The words a link to a note leaves: its own, else the note's name and the heading it named. */
const wikiWords = (target, words) => words || target.replace(/#\^.*$/, '').split('#').filter(Boolean).map((part) => part.trim()).join(' › ');

/** `fn` on the parts of a line outside `code spans`. */
function outsideCode(line, fn) {
  let out = '';
  let i = 0;
  while (i < line.length) {
    const tick = line.indexOf('`', i);
    if (tick < 0) {
      out += fn(line.slice(i));
      break;
    }
    out += fn(line.slice(i, tick));
    let n = 0;
    while (line[tick + n] === '`') n += 1;
    let close = -1;
    for (let j = tick + n; j < line.length; j += 1) {
      if (line[j] !== '`') continue;
      let m = 0;
      while (line[j + m] === '`') m += 1;
      if (m === n) {
        close = j;
        break;
      }
      j += m;
    }
    if (close < 0) {
      out += line.slice(tick, tick + n);
      i = tick + n;
    } else {
      out += line.slice(tick, close + n);
      i = close + n;
    }
  }
  return out;
}

/**
 * A note's Markdown as Notes keeps it, what it names found among the export's files (`ctx`,
 * noteContext): code (fenced or in a line) left as it is.
 */
export function convertMarkdown(text, ctx) {
  const out = [];
  let fence = null;
  let comment = false;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = raw;
    const mark = FENCE.exec(line);
    if (fence) {
      out.push(line);
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !line.slice(mark[0].length).trim()) fence = null;
      continue;
    }
    if (ctx.comments) {
      if (comment) {
        const end = line.indexOf('%%');
        if (end < 0) continue;
        comment = false;
        line = line.slice(end + 2);
        if (!line.trim()) continue;
      }
      const before = line;
      // A comment and the spaces before it: what follows keeps its own.
      line = outsideCode(line, (part) => part.replace(/[ \t]*%%[^\n]*?%%/g, ''));
      if (line !== before) line = line.trimEnd();
      const open = outsideCode(line, (part) => part.replace(/%%/g, '\u0003')).indexOf('\u0003');
      if (open >= 0) {
        comment = true;
        line = line.slice(0, open);
        if (!line.trim()) continue;
      }
    }
    if (mark) {
      fence = mark[1];
      out.push(line);
      continue;
    }
    if (ctx.callouts) line = line.replace(CALLOUT, (all, lead, type, title) => `${lead}**${title.trim() || type[0].toUpperCase() + type.slice(1)}**`);
    out.push(outsideCode(line, (part) => convertText(part, ctx)));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function convertText(text, ctx) {
  let part = text.replace(SHOWN_AS, '');
  if (ctx.app === 'bear') part = part.replace(UNDERLINE, '$1$2');
  part = part
    .replace(WIKI_EMBED, (all, inner) => {
      const { target, words } = splitWiki(inner);
      return ctx.embed(target, words) ?? all;
    })
    .replace(WIKI, (all, inner) => {
      const { target, words } = splitWiki(inner);
      return ctx.wiki(target, words) ?? all;
    })
    .replace(MD_LINK, (all, bang, label, dest) => ctx.link(bang, label, dest) ?? all)
    .replace(HIGHLIGHT, '$1**$2**');
  if (ctx.blockIds) part = part.replace(BLOCK_ID, '');
  tagsIn(part, ctx.tags, { multiWord: ctx.multiWordTags });
  return part;
}

/**
 * What a note's text needs to name the export's files: `index` (fileIndex), where the note is
 * (`dir`) and its ref; `uploads` and `report` take what comes and what stays. `noteTitle(item)`
 * gives a note's words for a link to it; `web(label, href)` may say what a web link becomes.
 */
export function noteContext({ index, ref, dir, uploads, report, tags, app = 'markdown', noteTitle = (item) => stemOf(item.name), web = null }) {
  const placed = new Map();
  const place = (item, label) => {
    const kind = kindOf('', item.name);
    item.used = true;
    if (kind !== 'image' && kind !== 'pdf') {
      if (!item.counted) report.lost[kind === 'audio' ? 'audio' : 'files'] += 1;
      item.counted = true;
      return label || `*${escapeText(item.name)}*`;
    }
    let fileRef = placed.get(item);
    if (!fileRef) {
      fileRef = `f${md5(`${ref}|${item.path}`).slice(0, 30)}`;
      placed.set(item, fileRef);
      uploads.push({ note: ref, ref: fileRef, name: item.name, blob: () => item.file.blob() });
      report.files += 1;
    }
    return `${kind === 'image' ? '!' : ''}[${label || escapeText(item.name)}](import-file:${fileRef})`;
  };
  const toNote = (item, words) => {
    report.lost.links += 1;
    return words || escapeText(noteTitle(item));
  };
  const missing = (name, words, isPicture) => {
    if (isPicture) {
      report.lost.missing += 1;
      return words || `*${escapeText(name)}*`;
    }
    report.lost.links += 1;
    return words || escapeText(name);
  };
  return {
    tags,
    app,
    comments: app === 'obsidian' || app === 'markdown',
    callouts: app === 'obsidian' || app === 'markdown',
    blockIds: app === 'obsidian' || app === 'markdown',
    multiWordTags: app === 'bear',
    /** A file of the export as the note's own, where it is put in the text. */
    attach: (item, label = '') => place(item, label),
    embed(target, words) {
      const found = index.resolve(target, dir);
      if (found?.isNote) return toNote(found, escapeText(words));
      if (found) return place(found, /^\d+(x\d+)?$/.test(words) ? '' : escapeText(words));
      return missing(target.split('/').pop(), escapeText(words), Boolean(kindOf('', target)));
    },
    wiki(target, words) {
      const found = index.resolve(target, dir);
      const said = escapeText(wikiWords(target, words));
      if (found && !found.isNote) return place(found, said);
      if (found) return toNote(found, said);
      return missing(target, said, false);
    },
    link(bang, label, dest) {
      const href = dest.startsWith('<') ? dest.slice(1, -1) : dest.replace(/\\(.)/g, '$1');
      // One of the files this import brings, put there just now.
      if (href.startsWith('import-file:')) return null;
      if (WEB.test(href)) {
        // A picture elsewhere is a link in Notes: nothing in a note makes the reader's browser call another site.
        if (bang) return `[${label || escapeText(href)}](${href.replace(/[()\s<>]/g, encodeURIComponent)})`;
        return web ? web(label, href) : null;
      }
      if (OTHER_SCHEME.test(href) && !/^[a-z]:[\\/]/i.test(href)) {
        if (APP_LINK.test(href)) report.lost.links += 1;
        return label || escapeText(href);
      }
      // Within the note itself (`#heading`): Notes reads that as its own address.
      if (!href || href.startsWith('#')) return label;
      const found = index.resolve(href, dir);
      if (found?.isNote) return toNote(found, label);
      if (found) return place(found, label);
      const name = decode(href.replace(/[?#].*$/, '')).split('/').pop();
      return missing(name, label, bang === '!' || (!NOTE_FILE.test(name) && Boolean(kindOf('', name))));
    },
  };
}

/* ------------------------------ where they go ------------------------------ */

/**
 * The notebooks of notes found in folders. `entries`: [{ note, folders, database? }], `folders`
 * the folders a note is in, outermost first, below the export's root; `database` (Notion's) the
 * place in them of the folder that is its own notebook.
 *
 * - Notes at the root go in a notebook named `rootName`.
 * - A folder with notes and no folder of notes inside is a notebook.
 * - A folder with folders of notes inside is a group (a stack, as Evernote's): its own notes in a
 *   notebook of its name, each folder inside a notebook; deeper folders go in that one, the line
 *   under each note's title saying where they were (placeLine).
 * - A database is a notebook always, in the group of the folder it is in, if any.
 * - The notebooks in no group go in one named `rootName` when there are two or more.
 * - `scope` (folderKey) names the folder in each notebook's ref, its ref without it as `was`.
 *
 * → [{ ref, name, stack, notes }], in the folders' order.
 */
export function placeNotes(entries, { rootName, refPrefix = 'nb', scope = '' }) {
  const deep = new Set();
  for (const { folders, database } of entries) {
    if (folders.length >= 2 && (database == null || database >= 1)) deep.add(folders[0].toLowerCase());
  }
  const books = new Map();
  const bookFor = (key, name, stack) => {
    const id = key.toLowerCase();
    if (!books.has(id)) books.set(id, { key, name, stack, notes: [] });
    return books.get(id);
  };
  for (const [i, { note, folders, database, rank }] of entries.entries()) {
    let book;
    let below;
    if (database != null) {
      const at = folders.slice(0, database + 1);
      book = bookFor(`db:${at.join('/')}`, at[at.length - 1], at.length >= 2 ? at[0] : undefined);
      below = folders.slice(database + 1);
    } else if (!folders.length) {
      book = bookFor('', rootName, undefined);
      below = [];
    } else if (deep.has(folders[0].toLowerCase())) {
      const at = folders.slice(0, 2);
      book = bookFor(at.join('/'), at[at.length - 1], folders[0]);
      below = folders.slice(2);
    } else {
      book = bookFor(folders[0], folders[0], undefined);
      below = folders.slice(1);
    }
    const placed = below.length ? { ...note, body: `${placeLine(below)}\n\n${note.body}`.trimEnd() } : note;
    book.notes.push({ note: placed, order: [rank ?? Infinity, i] });
  }
  const free = [...books.values()].filter((book) => book.stack === undefined);
  // In the folders' order (a database where its folder is), and each notebook's notes in theirs: a
  // database's rows as its table has them (`rank`), the rest as they came.
  const path = (book) => book.key.replace(/^db:/, '');
  const sorted = [...books.values()].sort((a, b) => path(a).localeCompare(path(b), undefined, { numeric: true, sensitivity: 'base' }));
  return sorted.map((book) => ({
    ref: `${refPrefix}-${md5(scope ? `${scope}|${book.key.toLowerCase()}` : book.key.toLowerCase())}`,
    ...(scope ? { was: `${refPrefix}-${md5(book.key.toLowerCase())}` } : {}),
    name: book.name,
    stack: book.stack === undefined ? (free.length >= 2 ? rootName : null) : book.stack,
    notes: book.notes.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1]).map(({ note }) => note),
  }));
}

/* ------------------------------- the export -------------------------------- */

/**
 * The files below the folder all of them are in, and that folder's name: a vault zipped, a
 * folder chosen. → { root, items } (root null when there is none).
 */
export function belowRoot(files, { keep = () => false } = {}) {
  const firsts = new Set(files.map((file) => file.path.split('/')[0]));
  const nested = files.every((file) => file.path.includes('/'));
  const [only] = firsts;
  if (firsts.size === 1 && nested && !BUNDLE.test(only) && !keep(only)) {
    return { root: only, items: files.map((file) => ({ file, path: file.path.slice(only.length + 1) })) };
  }
  return { root: null, items: files.map((file) => ({ file, path: file.path })) };
}

/** An item of the export: a file, where it is below the root, and what it is. */
export function itemOf({ file, path }) {
  const parts = path.split('/');
  const name = parts.pop();
  return { file, path, name, dir: parts.join('/'), isNote: NOTE_FILE.test(name) };
}

/** A data: picture inside an HTML note, as a file of its own (an item, as fileIndex has them). */
function dataPicture(src, n) {
  const match = /^data:(image\/(png|jpe?g|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(src);
  if (!match) return null;
  const clean = match[3].replace(/\s+/g, '');
  const binary = atob(clean.slice(0, clean.length - (clean.length % 4)));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const ext = match[2].toLowerCase() === 'jpeg' ? 'jpg' : match[2].toLowerCase();
  const blob = new Blob([bytes], { type: match[1].toLowerCase() });
  return { name: `picture-${n}.${ext}`, path: `:data:${n}:${md5(bytes)}`, dir: '', isNote: false, file: { blob: async () => blob } };
}

/** An HTML note's text: its body as Markdown, its pictures and links through `ctx` (noteContext). → { title, body }. */
export function readHtml(html, ctx) {
  const tree = parseMarkup(html);
  const title = textOf(find(tree, 'title')).replace(/\s+/g, ' ').trim();
  const body = find(tree, 'body');
  let pictures = 0;
  const text = treeToMarkdown(body ? body.children : tree, {
    image: (attrs) => {
      const src = String(attrs.src ?? '').trim();
      const alt = escapeText(String(attrs.alt ?? '').replace(/\s+/g, ' ').trim());
      if (src.startsWith('data:')) {
        const item = dataPicture(src, pictures += 1);
        return item ? ctx.attach(item, alt) : '';
      }
      if (!src || WEB.test(src)) return null;
      return ctx.link('!', alt, `<${src}>`);
    },
    link: (href, words) => ctx.link('', words, `<${href}>`),
  });
  return { title, body: text };
}

/** A TextBundle's info.json, as Bear writes it: its dates, and whether it is trashed, archived or encrypted. */
async function bundleInfo(item) {
  if (!item) return {};
  try {
    const json = JSON.parse(await readText(item.file));
    const bear = json?.['net.shinyfrog.bear'] ?? json ?? {};
    return {
      created: dateOf(bear.creationDate), updated: dateOf(bear.modificationDate),
      trashed: Boolean(bear.trashed), archived: Boolean(bear.archived), encrypted: Boolean(bear.encrypted), pinned: Boolean(bear.pinned),
    };
  } catch {
    return {};
  }
}

/**
 * A new report: what was found, and what stays behind, counted. `archivedRefs`: the refs of the
 * archived notes, for the preview to count those that come (comingCounts in bundle.js).
 */
export const newReport = (unsafe = 0) => ({
  found: 0, notes: 0, files: 0, trashed: 0, tags: 0, archived: 0, archivedRefs: [], tagNames: new Set(),
  lost: { links: 0, audio: 0, files: 0, missing: 0, unlinked: 0, others: 0, tooBig: 0, unsafe, locked: 0 },
});

/**
 * The notes of a folder of Markdown (`files` as zip.js gives them, or the files of a folder
 * chosen). `app`: 'markdown', 'obsidian', 'apple-notes', 'bear' or 'simplenote', for what each
 * writes its own way. `labels.notebook` names the notebook of what is at the root, when the
 * folder everything is in doesn't (and always for the apps that have no folders of their own:
 * `fixedName`); `labels.property`/`value` head a note's table of properties; `labels.archived`
 * tags Bear's archived notes. → { notebooks, uploads, report, rootName, folder, folderRef }: `folder`
 * the name of the folder its refs say (null when they say none), `folderRef` a short ref of it.
 */
export async function readMarkdownFolder(files, { app = 'markdown', labels = {}, fixedName = false, onProgress = null } = {}) {
  const report = newReport(files.unsafe || 0);
  const usable = [];
  for (const file of files) {
    if (JUNK.test(file.path)) continue;
    if (HIDDEN.test(file.path)) {
      if (TRASH.test(file.path) && NOTE_FILE.test(file.name)) report.trashed += 1;
      continue;
    }
    usable.push(file);
  }
  const { root, items: placedItems } = belowRoot(usable);
  const archiveName = usable[0]?.archive ? usable[0].archive.replace(/\.[^.]+$/, '') : null;
  const rootName = (!fixedName && (root || archiveName)) || labels.notebook || 'Markdown';
  // The folder chosen names the refs, so that two folders with a note at the same place are two
  // notes; each ref goes with the one it had before (`was`), when the folder was not in them, for
  // the server to know what came then (server/import.js). Not for the apps with one library of
  // notes (Bear, Apple Notes), whose exports are named by the day.
  const folder = !fixedName && (app === 'markdown' || app === 'obsidian') ? root || archiveName : null;
  const scope = folderKey(folder);
  const items = placedItems.map(itemOf);

  // TextBundles: the folder is the note, its text inside, its pictures in assets/.
  const bundles = new Map();
  for (const item of items) {
    const parts = item.path.split('/');
    const at = parts.findIndex((part) => BUNDLE.test(part));
    if (at < 0) continue;
    const dir = parts.slice(0, at + 1).join('/');
    if (!bundles.has(dir)) bundles.set(dir, { dir, text: null, info: null });
    const bundle = bundles.get(dir);
    item.bundle = bundle;
    if (parts.length === at + 2 && /^text\.(md|markdown|txt)$/i.test(item.name)) bundle.text = item;
    else if (parts.length === at + 2 && /^info\.json$/i.test(item.name)) bundle.info = item;
    item.isNote = false;
  }
  for (const bundle of bundles.values()) if (bundle.text) bundle.text.isNote = true;

  const index = fileIndex(items);
  const notes = items.filter((item) => item.isNote)
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
  const uploads = [];
  const refs = uniqueRefs();
  const oldRefs = uniqueRefs();
  const entries = [];
  const byItem = new Map();
  let done = 0;
  for (const item of notes) {
    onProgress?.(done += 1, notes.length);
    const isHtml = HTML.test(item.name);
    if ((item.file.size ?? 0) > (isHtml ? MAX_HTML_BYTES : MAX_TEXT_BYTES)) {
      report.lost.tooBig += 1;
      continue;
    }
    report.found += 1;
    const bundleDir = item.bundle?.dir ?? null;
    const info = item.bundle ? await bundleInfo(item.bundle.info) : {};
    if (info.trashed) {
      report.trashed += 1;
      continue;
    }
    if (info.encrypted) {
      report.lost.locked += 1;
      continue;
    }
    const where = bundleDir ? bundleDir.split('/').slice(0, -1) : item.dir ? item.dir.split('/') : [];
    const stem = bundleDir ? stemOf(bundleDir.split('/').pop()) : stemOf(item.name);
    const was = `md-${md5(item.path.toLowerCase())}`;
    const ref = scope ? refs(`md-${md5(`${scope}|${item.path.toLowerCase()}`)}`) : refs(was);
    const tags = new Set();
    const ctx = noteContext({
      index, ref, dir: item.dir, uploads, report, tags, app,
      noteTitle: (target) => (target.bundle ? stemOf(target.bundle.dir.split('/').pop()) : stemOf(target.name)),
    });
    const text = await readText(item.file);
    let title;
    let body;
    let data = null;
    if (isHtml) {
      const html = readHtml(text, ctx);
      ({ title, body } = takeTitle(html.body, { named: html.title || null, stem }));
      tagsIn(textOf({ children: parseMarkup(text) }), tags);
    } else if (MARKDOWN.test(item.name) || /^text\.(md|markdown)$/i.test(item.name)) {
      const parsed = frontMatter(text.replace(/^﻿/, ''));
      data = parsed.data;
      const named = typeof data?.title === 'string' && data.title.trim() ? data.title : null;
      const converted = convertMarkdown(parsed.body, ctx);
      // Bear's title is its note's first line. When that is an empty heading, the note has no title
      // of its own: its first line of text is its title here, as it is in Bear (server/import.js),
      // never its file's name (a date then).
      if (app === 'bear' && !named && EMPTY_HEADING.test(converted)) ({ title, body } = { title: '', body: converted.replace(EMPTY_HEADING, '') });
      else ({ title, body } = takeTitle(converted, { named, stem }));
    } else {
      const plain = plainToMarkdown(text);
      ({ title, body } = takeTitle(plain, { stem }));
      // Simplenote names a file after its note's first line: when that line is no title (a list's
      // first item), the note has none of its own, as in Simplenote.
      if (app === 'simplenote' && body === plain) title = '';
      tagsIn(text, tags, { multiWord: app === 'bear' });
    }
    for (const tag of frontTags(data)) tags.add(tag);
    if (info.archived) {
      report.archived += 1;
      report.archivedRefs.push(ref);
      if (labels.archived) tags.add(labels.archived);
    }
    const createdKey = data && CREATED.find((key) => key in data && dateOf(data[key]));
    const updatedKey = data && UPDATED.find((key) => key in data && dateOf(data[key]));
    const table = propertiesTable(otherProperties(data, [createdKey, updatedKey].filter(Boolean)), labels);
    const created = (createdKey ? dateOf(data[createdKey]) : null) ?? info.created ?? fileDate(item.file.created);
    const updated = (updatedKey ? dateOf(data[updatedKey]) : null) ?? info.updated ?? fileDate(item.file.modified);
    const note = {
      ref,
      ...(scope ? { was: oldRefs(was) } : {}),
      title: title.replace(/\s+/g, ' ').trim(),
      body: [table, body].filter(Boolean).join('\n\n'),
      created_at: created && updated && created > updated ? updated : created,
      updated_at: updated ?? created,
      pinned: Boolean(info.pinned),
      tags: [...tags],
    };
    for (const tag of note.tags) report.tagNames.add(tag.toLowerCase());
    const entry = { note, folders: where, ctx };
    entries.push(entry);
    byItem.set(bundleDir ?? item.path, entry);
  }

  // Pictures and PDFs no note shows: those in a TextBundle, or in a folder named as a note next to
  // it (as Bear and Notion keep a note's files), come at the end of that note; others are counted.
  for (const item of items) {
    if (item.isNote || item.used || item.counted || (item.bundle && item === item.bundle.info) || META.test(item.name)) continue;
    const kind = kindOf('', item.name);
    const owner = item.bundle ? byItem.get(item.bundle.dir)
      : byItem.get(`${item.dir}.md`) ?? byItem.get(`${item.dir}.markdown`) ?? byItem.get(`${item.dir}.txt`) ?? byItem.get(`${item.dir}.html`);
    if (owner && (kind === 'image' || kind === 'pdf')) {
      owner.note.body = `${owner.note.body}\n\n${owner.ctx.attach(item)}`.trim();
      continue;
    }
    if (kind === 'image' || kind === 'pdf') report.lost.unlinked += 1;
    else report.lost[kind === 'audio' ? 'audio' : 'others'] += 1;
    item.counted = true;
  }

  report.notes = entries.length;
  report.tags = report.tagNames.size;
  const notebooks = placeNotes(entries, { rootName, refPrefix: 'mdb', scope });
  return { notebooks, uploads, report, rootName, folder: scope ? folder : null, folderRef: scope ? md5(scope).slice(0, 16) : null };
}
