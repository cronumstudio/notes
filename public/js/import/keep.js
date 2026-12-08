/**
 * Google Keep, from a Google Takeout: one JSON per note, its pictures next to it (Takeout/Keep/,
 * a folder whose name each language writes its own way, so notes are told by their shape, not by
 * where they are). The person gives the Takeout's .zip, or the folder's files.
 *
 * What comes: the title and the text (rich text when the export has it), a checklist as one
 * (`- [x]`, nesting is not exported), labels as tags, pinned, the dates, links' previews as links,
 * pictures and drawings. Archived notes come too, with a tag saying so (`labels.archived`), in the notebook `labels.notebook`. Notes
 * in the trash are left out. Colours, reminders (Keep moved them to Google Tasks), voice
 * recordings and who a note was shared with are counted as staying behind.
 *
 * Read with obsidian-importer's Keep importer in mind (MIT, github.com/obsidianmd/obsidian-importer):
 * the field names, and that an attachment's name may differ from the file's in its extension.
 */
import { md5 } from './md5.js';
import { htmlToMarkdown, plainToMarkdown, escapeText } from './to-markdown.js';
import { kindOf, uniqueRefs } from './bundle.js';

/** Whether a JSON is a Keep note: what every one of them has. */
export const isKeepNote = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && ('textContent' in value || 'listContent' in value || 'textContentHtml' in value)
  && ('createdTimestampUsec' in value || 'userEditedTimestampUsec' in value || 'isTrashed' in value);

/** Microseconds since 1970, as Keep writes them, as an instant; null for none or nonsense. */
export function fromUsec(value) {
  const ms = Math.floor(Number(value) / 1000);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  return date.getUTCFullYear() >= 1970 && date.getUTCFullYear() <= 2200 ? date.toISOString() : null;
}

const stem = (name) => name.replace(/\.[^./]*$/, '').toLowerCase();

/** The files by where they are, to find a note's attachments: next to it first, then anywhere. */
function fileIndex(files) {
  const byPath = new Map();
  const byName = new Map();
  const byStem = new Map();
  for (const file of files) {
    byPath.set(`${file.dir}/${file.name}`, file);
    if (!byName.has(file.name)) byName.set(file.name, file);
    const key = `${file.dir}/${stem(file.name)}`;
    if (!byStem.has(key)) byStem.set(key, file);
  }
  return (dir, name) => byPath.get(`${dir}/${name}`) ?? byStem.get(`${dir}/${stem(name)}`) ?? byName.get(name) ?? null;
}

/**
 * The notes of a Takeout of Keep. `files`: [{ path, name, dir, blob(), text() }] (zip.js, or the
 * files chosen). → { notebook, uploads, report }: one notebook (the bundle's), the pictures to
 * send once their notes are made, and what was found and what stays behind, counted.
 */
export async function readKeep(files, { labels = {}, onProgress = null } = {}) {
  const find = fileIndex(files);
  const report = {
    found: 0, notes: 0, trashed: 0, archived: 0, archivedRefs: [], pinned: 0, checklists: 0, labels: 0, files: 0,
    lost: { colors: 0, reminders: 0, audio: 0, files: 0, shared: 0, missing: 0 },
  };
  const tags = new Set();
  const notes = [];
  const uploads = [];
  const refs = uniqueRefs();
  const jsons = files.filter((file) => file.name.toLowerCase().endsWith('.json'));
  // The same note twice (the same Takeout chosen twice, or two that overlap) comes once.
  const read = new Set();
  let done = 0;
  for (const file of jsons) {
    onProgress?.(done += 1, jsons.length);
    let raw;
    let source;
    try {
      source = await file.text();
      raw = JSON.parse(source);
    } catch {
      continue;
    }
    if (!isKeepNote(raw)) continue;
    const same = md5(source);
    if (read.has(same)) continue;
    read.add(same);
    report.found += 1;
    if (raw.isTrashed) {
      report.trashed += 1;
      continue;
    }
    const created = String(raw.createdTimestampUsec ?? '');
    const ref = refs(/^\d{6,40}$/.test(created) ? `keep-${created}` : `keep-${md5(file.path)}`);
    const parts = [];
    if (Array.isArray(raw.listContent) && raw.listContent.length) {
      report.checklists += 1;
      parts.push(raw.listContent
        .map((item) => `- [${item?.isChecked ? 'x' : ' '}] ${escapeText(String(item?.text ?? '').replace(/\s+/g, ' ').trim())}`.trimEnd())
        .join('\n'));
    }
    const html = typeof raw.textContentHtml === 'string' ? raw.textContentHtml.trim() : '';
    const text = html ? htmlToMarkdown(html) : plainToMarkdown(raw.textContent ?? '');
    if (text) parts.push(text);
    const links = (Array.isArray(raw.annotations) ? raw.annotations : [])
      .filter((link) => /^https?:\/\//i.test(String(link?.url ?? '')))
      .map((link) => `- [${escapeText(String(link.title || link.url).replace(/\s+/g, ' ').trim())}](${String(link.url).replace(/[()\s]/g, encodeURIComponent)})`);
    if (links.length) parts.push(links.join('\n'));
    for (const attachment of Array.isArray(raw.attachments) ? raw.attachments : []) {
      const name = String(attachment?.filePath ?? '').split('/').pop();
      if (!name) continue;
      const kind = kindOf(attachment.mimetype, name);
      if (kind === 'audio') {
        report.lost.audio += 1;
        continue;
      }
      if (!kind) {
        report.lost.files += 1;
        continue;
      }
      const found = find(file.dir, name);
      if (!found) {
        report.lost.missing += 1;
        continue;
      }
      const fileRef = `f${md5(`${ref}|${name}`).slice(0, 30)}`;
      parts.push(`${kind === 'image' ? '!' : ''}[${escapeText(name)}](import-file:${fileRef})`);
      uploads.push({ note: ref, ref: fileRef, name, blob: () => found.blob() });
      report.files += 1;
    }
    if (raw.color && raw.color !== 'DEFAULT') report.lost.colors += 1;
    if ((Array.isArray(raw.tasks) && raw.tasks.length) || raw.reminders) report.lost.reminders += 1;
    if (Array.isArray(raw.sharees) && raw.sharees.some((person) => !person?.isOwner)) report.lost.shared += 1;
    const noteTags = (Array.isArray(raw.labels) ? raw.labels : []).map((label) => String(label?.name ?? '').trim()).filter(Boolean);
    for (const tag of noteTags) tags.add(tag.toLowerCase());
    if (raw.isArchived) {
      report.archived += 1;
      report.archivedRefs.push(ref);
      if (labels.archived) noteTags.push(labels.archived);
    }
    if (raw.isPinned) report.pinned += 1;
    const createdAt = fromUsec(raw.createdTimestampUsec);
    notes.push({
      ref,
      title: String(raw.title ?? '').replace(/\s+/g, ' ').trim(),
      body: parts.join('\n\n'),
      created_at: createdAt,
      updated_at: fromUsec(raw.userEditedTimestampUsec) ?? createdAt,
      pinned: Boolean(raw.isPinned),
      tags: noteTags,
    });
  }
  report.notes = notes.length;
  report.labels = tags.size;
  // The oldest first, as they were written: the notebook's numbers follow.
  notes.sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
  return {
    notebook: { ref: 'google-keep-notes', name: labels.notebook, notes },
    uploads,
    report,
  };
}
