/**
 * Notion, from its "Markdown & CSV" export (Settings › Export all workspace content, or a page's
 * ••• › Export): a .zip, a big one holding its parts as more zips (`Export-…-Part-1.zip`, opened
 * by bundle.js expandFiles). Each page is `Title <id>.md`, its id 32 hex digits; a page with pages
 * under it has a folder of the same name; a database is `Name <id>.csv` (and `…_all.csv`, with
 * every property) with a folder of the same name holding a page per row.
 *
 * - **Pages** become notes, titled by their own `# heading`. The tree becomes notebooks as a
 *   folder of Markdown does (markdown-folder.js placeNotes): a page with pages under it is a
 *   notebook with them, one with deeper pages a group; what is deeper says where it was under its
 *   title. Pages with nothing under them, at the top, go in a notebook named `labels.notebook`.
 * - **Databases** become a notebook each, each row a note with its properties in a small table at
 *   the top (from the CSV: Notion writes them under the row's title too, and those lines go). A
 *   column of tags gives the note its tags; "Created time" and "Last edited time" its dates.
 *   Exported without "Create folders for subpages", every file is side by side: a database's rows
 *   are then the pages next to its CSV that it names, and they come once, as its rows.
 * - **Callouts** (`<aside>`) come as quotes, **toggles** (`<details>`) as their title in bold with
 *   what they held below it, **to-dos** as Notes' checklists, which they already are.
 * - **Links between pages** are found by their id. Notes has no link from one note to another,
 *   so their words stay and they are counted; so are relations, whose pages are said by name.
 * - Pictures and PDFs come as the note's files; other files stay behind, counted, their names in
 *   the text. Comments, synced blocks (their content comes, once each place) and formulas (their
 *   values as exported come) are said in the preview, as Notion's Markdown export has no more.
 *
 * Read with notion2obsidian (MIT, github.com/bitbonsai/notion2obsidian) and obsidian-importer's
 * Notion importer (MIT, github.com/obsidianmd/obsidian-importer) in mind: the ids in names, the
 * parts of a big export, the `_all.csv`, and how callouts are written.
 */
import { md5 } from './md5.js';
import { escapeText } from './to-markdown.js';
import { uniqueRefs, readText, kindOf } from './bundle.js';
import {
  fileIndex, noteContext, convertMarkdown, placeNotes, propertiesTable, takeTitle, dateOf, newReport,
  belowRoot, readHtml, itemOf, loose, MAX_TEXT_BYTES, MAX_HTML_BYTES,
} from './markdown-folder.js';

/** What systems leave in folders, and hidden files: never a page. */
const JUNK = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)|(^|\/)\.[^/]/i;
const ID = /^(.*?)[ -]?([0-9a-f]{32})$/i;
const PAGE = /\.(md|html?)$/i;

/** A name of Notion's, without its id: → { title, id } (id null when it has none). */
export function splitId(stem) {
  const match = ID.exec(stem.trim());
  if (!match) return { title: stem.trim(), id: null };
  return { title: match[1].trim() || 'Untitled', id: match[2].toLowerCase() };
}

const stemOf = (name) => name.replace(/\.[^./]+$/, '');
/** A folder's name as a notebook's: without its id. */
const folderTitle = (name) => splitId(name).title;

/* ----------------------------------- CSV ------------------------------------ */

/** A CSV's records (RFC 4180: quotes, quotes doubled, line breaks inside quotes), empty lines left out. */
export function readCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let fresh = true;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
    } else if (c === '"' && fresh) {
      quoted = true;
      fresh = false;
    } else if (c === ',') {
      row.push(field);
      field = '';
      fresh = true;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      fresh = true;
    } else {
      field += c;
      fresh = false;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((record) => record.some((value) => value.trim()));
}

/* ---------------------------------- dates ----------------------------------- */

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/**
 * A date as Notion's export writes it, as an instant: "November 18, 2026 3:45 PM" (or "Nov 18"),
 * "2026/11/18 15:45", "18/11/2026", ISO; of a range ("… → …"), its start. Without a zone, this
 * device's. null for what it isn't.
 */
export function notionDate(value) {
  const text = String(value ?? '').split('→')[0].replace(/^@/, '').replace(/\(.*?\)/g, '').trim();
  if (!text) return null;
  const iso = dateOf(text);
  if (iso) return iso;
  const time = (rest) => {
    const match = /^(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?$/i.exec(rest.trim());
    if (!rest.trim()) return [0, 0, 0];
    if (!match) return null;
    let hours = Number(match[1]);
    const half = match[4]?.[0].toLowerCase();
    if (half === 'p' && hours < 12) hours += 12;
    if (half === 'a' && hours === 12) hours = 0;
    return [hours, Number(match[2]), Number(match[3] ?? 0)];
  };
  const make = (y, m, d, rest) => {
    const at = time(rest);
    if (!at || m < 0 || m > 11) return null;
    const when = new Date(y, m, d, ...at);
    return when.getMonth() === m ? dateOf(when.getTime()) : null;
  };
  let match = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})(.*)$/.exec(text);
  if (match) {
    const month = MONTHS.findIndex((name) => name.startsWith(match[1].toLowerCase()));
    return month < 0 ? null : make(Number(match[3]), month, Number(match[2]), match[4]);
  }
  match = /^(\d{4})\/(\d{1,2})\/(\d{1,2})(.*)$/.exec(text);
  if (match) return make(Number(match[1]), Number(match[2]) - 1, Number(match[3]), match[4]);
  match = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})(.*)$/.exec(text);
  if (match) return make(Number(match[3]), Number(match[2]) - 1, Number(match[1]), match[4]);
  return null;
}

/* ------------------------------- the text ---------------------------------- */

/**
 * What Notion writes in HTML inside its Markdown, as Notes' own: a callout (`<aside>`, its icon
 * an `<img>` of notion.so or an emoji first) as a quote; a toggle (`<details>`, `<summary>`) as
 * its title in bold and what it held after it; a line break inside a line as a space. Code is
 * left as it is.
 */
export function notionBlocks(text) {
  const out = [];
  let fence = null;
  let aside = 0;
  // Inside a callout: whether it said something yet, and whether a blank line waits after it.
  let said = false;
  let gap = false;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(raw);
    if (fence) {
      out.push(aside ? `> ${raw}` : raw);
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length) fence = null;
      continue;
    }
    if (mark) fence = mark[1];
    let line = raw;
    if (!fence) {
      if (/^\s*<aside>\s*$/i.test(line)) {
        if (!aside) {
          said = false;
          gap = false;
        }
        aside += 1;
        continue;
      }
      if (/^\s*<\/aside>\s*$/i.test(line)) {
        aside = Math.max(0, aside - 1);
        out.push('');
        continue;
      }
      line = line.replace(/<aside>|<\/aside>/gi, '');
      if (/^\s*<\/?details[^>]*>\s*$/i.test(line)) {
        out.push('');
        continue;
      }
      line = line
        .replace(/<summary[^>]*>([\s\S]*?)<\/summary>/gi, (all, inner) => {
          const words = inner.replace(/<[^>]+>/g, '').trim();
          return words ? `**${words}**` : '';
        })
        .replace(/<\/?details[^>]*>/gi, '')
        .replace(/<img\s[^>]*src="https:\/\/www\.notion\.so\/icons\/[^"]*"[^>]*\/?>/gi, '')
        .replace(/<br\s*\/?>/gi, ' ');
    }
    if (aside) {
      if (!line.trim()) {
        gap = said;
        continue;
      }
      if (gap) out.push('>');
      out.push(`> ${line.trimEnd()}`);
      said = true;
      gap = false;
    } else out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** Lines `Name: value` right under a row's title, as Notion writes its properties: → { rows, body }. */
function leadingProperties(body, known = null) {
  const lines = body.split('\n');
  let at = 0;
  while (at < lines.length && !lines[at].trim()) at += 1;
  const rows = [];
  while (at < lines.length) {
    const match = /^([^:\n]{1,60}):\s(.*)$/.exec(lines[at]);
    if (!match || /^[#>|`*-]/.test(match[1]) || (known && !known.has(loose(match[1])))) break;
    rows.push([match[1].trim(), match[2].trim()]);
    at += 1;
  }
  if (!rows.length) return { rows, body };
  return { rows, body: lines.slice(at).join('\n').replace(/^\s*\n/, '') };
}

/**
 * Columns that are a row's tags, and its dates, by the names Notion gives them in its languages,
 * compared without accents (`columnKey`).
 */
const TAG_COLUMNS = new Set(['tags', 'tag', 'labels', 'label', 'etiquetas', 'etiqueta', 'etiquettes', 'schlagworter', 'etichette']);
const CREATED_COLUMNS = new Set(['created', 'created time', 'created at', 'date created', 'creado', 'fecha de creacion', 'hora de creacion', 'cree le', 'erstellt', 'erstellt am', 'creato']);
const UPDATED_COLUMNS = new Set(['last edited time', 'last edited', 'updated', 'last updated', 'ultima edicion', 'hora de la ultima edicion', 'derniere modification', 'zuletzt bearbeitet', 'ultima modifica']);
const columnKey = (name) => loose(name).normalize('NFD').replace(/\p{M}/gu, '');

/** A relation's value: "Page (Path%20<id>.md), Other (…)" as the pages' names. → { text, count }. */
function relationNames(value) {
  let count = 0;
  const text = value.replace(/([^,()]+?)\s*\(([^()]*?[0-9a-f]{32}\.(?:md|html|csv))\)/gi, (all, name) => {
    count += 1;
    return name.trim();
  }).replace(/https:\/\/www\.notion\.so\/[^\s,]*?([0-9a-f]{32})\b[^\s,]*/gi, () => {
    count += 1;
    return '';
  }).replace(/\s*,\s*(,\s*)*/g, ', ').replace(/^,\s*|,\s*$/g, '').trim();
  return { text, count };
}

/* ------------------------------- the export -------------------------------- */

/** A table's value said as words: a Markdown link its words. */
const plainValue = (value) => value.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').trim();

/**
 * The pages and databases of a Notion export (`files` as bundle.js expandFiles gives them, its
 * parts opened). `labels`: `notebook` names the notebook of the pages at the top (and the group of
 * notebooks in none); `property` and `value` head a row's table. → { notebooks, uploads, report }.
 */
export async function readNotion(files, { labels = {}, onProgress = null } = {}) {
  const report = newReport(files.unsafe || 0);
  report.databases = 0;
  report.relations = 0;
  const usable = files.filter((file) => !JUNK.test(file.path));
  const { items: placed } = belowRoot(usable, { keep: (first) => ID.test(first) });
  // The same file twice (in two parts, or a page chosen loose too) is one.
  const seen = new Set();
  const items = placed.map(itemOf).filter((item) => {
    const key = `${item.path.toLowerCase()}|${item.file.size}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const dirs = new Set();
  for (const item of items) {
    const parts = item.dir ? item.dir.split('/') : [];
    for (let i = 1; i <= parts.length; i += 1) dirs.add(parts.slice(0, i).join('/').toLowerCase());
  }

  // Databases: their CSV (the _all one, with every property, where there is one) and their rows' folder.
  const databases = new Map();
  for (const item of items) {
    if (!/\.csv$/i.test(item.name)) continue;
    const all = /_all$/i.test(stemOf(item.name));
    const stem = stemOf(item.name).replace(/_all$/i, '');
    const key = `${item.dir}/${stem}`.toLowerCase();
    const known = databases.get(key);
    item.isNote = true;
    item.isDatabase = true;
    if (!known || (all && !known.all)) {
      databases.set(key, { key, item, all, folder: item.dir ? `${item.dir}/${stem}` : stem, ...splitId(stem) });
    }
  }
  let done = 0;
  const pages = items.filter((item) => PAGE.test(item.name))
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
  const total = pages.length + databases.size;
  for (const db of databases.values()) {
    onProgress?.(done += 1, total);
    report.databases += 1;
    let records = [];
    try {
      records = readCsv(await readText(db.item.file));
    } catch {
      records = [];
    }
    const [head = [], ...rows] = records;
    db.names = head.map((name) => name.trim());
    db.known = new Set(db.names.map(loose));
    db.records = rows;
    db.rows = [];
    // Its records a page beside it already is (an export without folders: flatDatabaseOf).
    db.claimed = new Set();
  }
  /** The database whose rows' folder a page is in: the nearest one. */
  const databaseOf = (dir) => {
    let best = null;
    const at = dir.toLowerCase();
    for (const db of databases.values()) {
      const folder = db.folder.toLowerCase();
      if ((at === folder || at.startsWith(`${folder}/`)) && (!best || folder.length > best.folder.length)) best = db;
    }
    return best;
  };
  /**
   * The database a page is a row of in an export made without "Create folders for subpages": Notion
   * then puts every file side by side, a database's rows next to its CSV and no folder for them. A
   * page beside a CSV is one of its rows when the CSV names it (one page to a record) and the lines
   * under its title are the CSV's properties, or the record has none to say. → the database, or null.
   */
  const flatDatabaseOf = (dir, title, rest) => {
    const key = loose(title.replace(/\\(.)/g, '$1'));
    for (const db of databases.values()) {
      if (dirs.has(db.folder.toLowerCase()) || db.item.dir.toLowerCase() !== dir.toLowerCase()) continue;
      const at = db.records.findIndex((record, i) => !db.claimed.has(i) && loose((record[0] ?? '').trim()) === key);
      if (at < 0) continue;
      const filled = db.records[at].some((value, column) => column > 0 && value.trim());
      if (filled && !leadingProperties(rest, db.known).rows.length) continue;
      db.claimed.add(at);
      return db;
    }
    return null;
  };

  const byId = new Map();
  for (const item of items) {
    const { id } = splitId(stemOf(item.name).replace(/_all$/i, ''));
    if (id && (PAGE.test(item.name) || item.isDatabase) && !byId.has(id)) byId.set(id, item);
  }
  const index = fileIndex(items, {
    extra: (target) => byId.get(splitId(stemOf(target.split('/').pop())).id) ?? null,
  });
  const titles = new Map();
  const titleOf = (item) => titles.get(item) ?? splitId(stemOf(item.name).replace(/_all$/i, '')).title;
  /** A notion.so address of a page of this export is a link between notes: its words, counted. */
  const web = (label, href) => {
    const id = /([0-9a-f]{32})(?:[?#&]|$)/i.exec(href.replace(/-/g, ''))?.[1]?.toLowerCase();
    if (!/^https:\/\/(www\.)?notion\.so\//i.test(href) || !id || !byId.has(id)) return null;
    report.lost.links += 1;
    return label || escapeText(titleOf(byId.get(id)));
  };

  const uploads = [];
  const refs = uniqueRefs();
  const entries = [];
  const byPage = new Map();
  for (const item of pages) {
    onProgress?.(done += 1, total);
    const html = /\.html?$/i.test(item.name);
    if ((item.file.size ?? 0) > (html ? MAX_HTML_BYTES : MAX_TEXT_BYTES)) {
      report.lost.tooBig += 1;
      continue;
    }
    report.found += 1;
    const { title: named, id } = splitId(stemOf(item.name));
    const ref = refs(id ? `notion-${id}` : `notion-${md5(item.path.toLowerCase())}`);
    const tags = new Set();
    const ctx = noteContext({ index, ref, dir: item.dir, uploads, report, tags, app: 'notion', noteTitle: titleOf, web });
    const text = await readText(item.file);
    let db = databaseOf(item.dir);
    let row = db && item.dir.toLowerCase() === db.folder.toLowerCase() ? db : null;
    let beside = null;
    let title;
    let body;
    let said = [];
    if (html) {
      const read = readHtml(text, ctx);
      ({ title, body } = takeTitle(read.body, { named: read.title || null, stem: named }));
    } else {
      // The title and the properties Notion writes under a row's are taken before the text is read
      // as Markdown: their values are the CSV's (a relation's link is said there, once).
      const taken = takeTitle(notionBlocks(text), { stem: named });
      title = taken.title;
      let rest = taken.body;
      if (!db) db = row = beside = flatDatabaseOf(item.dir, title, rest);
      if (row) ({ rows: said, body: rest } = leadingProperties(rest, row.records.length ? row.known : null));
      body = convertMarkdown(rest, ctx);
    }
    titles.set(item, title.replace(/\\(.)/g, '$1'));
    const own = item.dir ? `${item.dir}/${stemOf(item.name)}` : stemOf(item.name);
    // A row beside its CSV goes where the rows in its folder would.
    const place = beside ? beside.folder : item.dir;
    const folders = place ? place.split('/').map(folderTitle) : [];
    const entry = {
      note: { ref, title, body, created_at: null, updated_at: null, pinned: false, tags: [] },
      ctx,
      tags,
      said,
      folders: db || !dirs.has(own.toLowerCase()) ? folders : [...folders, named],
      database: db ? db.folder.split('/').length - 1 : undefined,
      title,
    };
    entries.push(entry);
    byPage.set(own.toLowerCase(), entry);
    if (row) row.rows.push(entry);
  }

  // Each database's rows: their properties from its CSV, matched to their pages by title, in order.
  for (const db of databases.values()) {
    const folders = db.folder.split('/').map(folderTitle);
    const waiting = new Map();
    for (const row of db.rows) {
      const key = loose(row.title.replace(/\\(.)/g, '$1'));
      if (!waiting.has(key)) waiting.set(key, []);
      waiting.get(key).push(row);
    }
    db.records.forEach((record, i) => {
      const title = (record[0] ?? '').trim();
      let row = waiting.get(loose(title))?.shift();
      if (!row) {
        report.found += 1;
        row = {
          note: {
            ref: refs(`notion-r${md5(`${db.key}|${i}|${title}`).slice(0, 30)}`), title: escapeText(title || 'Untitled'), body: '',
            created_at: null, updated_at: null, pinned: false, tags: [],
          },
          tags: new Set(),
          said: [],
          folders,
          database: folders.length - 1,
          title,
        };
        entries.push(row);
      }
      row.rank = i;
      const properties = [];
      db.names.forEach((name, column) => {
        const value = (record[column] ?? '').trim();
        if (column === 0 || !value) return;
        const field = columnKey(name);
        if (TAG_COLUMNS.has(field)) for (const tag of value.split(',')) if (tag.trim()) row.tags.add(tag.trim());
        if (CREATED_COLUMNS.has(field)) row.note.created_at = notionDate(value) ?? row.note.created_at;
        if (UPDATED_COLUMNS.has(field)) row.note.updated_at = notionDate(value) ?? row.note.updated_at;
        const relation = relationNames(value);
        report.relations += relation.count;
        properties.push([name, relation.text]);
      });
      row.properties = properties;
    });
    // A row the CSV doesn't name (or a database without one): the properties its page says.
    for (const row of db.rows) {
      if (!row.properties) {
        row.properties = row.said.map(([name, value]) => {
          const relation = relationNames(value);
          report.relations += relation.count;
          return [name, plainValue(relation.text)];
        });
      }
    }
  }

  // Pictures and PDFs no page shows, in a page's own folder (as Notion keeps them): at the end of
  // that page; any other file is counted.
  for (const item of items) {
    if (item.isNote || item.used || item.counted) continue;
    const kind = kindOf('', item.name);
    const owner = byPage.get(item.dir.toLowerCase());
    if (owner && (kind === 'image' || kind === 'pdf')) {
      owner.note.body = `${owner.note.body}\n\n${owner.ctx.attach(item)}`.trim();
      continue;
    }
    item.counted = true;
    if (kind === 'image' || kind === 'pdf') report.lost.unlinked += 1;
    else report.lost[kind === 'audio' ? 'audio' : 'others'] += 1;
  }

  for (const entry of entries) {
    if (entry.properties?.length) entry.note.body = [propertiesTable(entry.properties, labels), entry.note.body].filter(Boolean).join('\n\n');
    entry.note.tags = [...entry.tags];
    for (const tag of entry.note.tags) report.tagNames.add(tag.toLowerCase());
    entry.note.title = entry.note.title.replace(/\s+/g, ' ').trim();
    if (entry.note.created_at && !entry.note.updated_at) entry.note.updated_at = entry.note.created_at;
    if (entry.note.updated_at && !entry.note.created_at) entry.note.created_at = entry.note.updated_at;
  }
  report.notes = entries.length;
  report.tags = report.tagNames.size;
  const notebooks = placeNotes(entries, { rootName: labels.notebook || 'Notion', refPrefix: 'nnb' });
  // The notebooks that are databases (only a database's rows go in one), for the preview to count those that bring something new.
  const rows = new Set(entries.filter((entry) => entry.database != null).map((entry) => entry.note.ref));
  report.databaseRefs = notebooks.filter((nb) => nb.notes.some((note) => rows.has(note.ref))).map((nb) => nb.ref);
  return { notebooks, uploads, report };
}
