/**
 * Simplenote, from the notes.zip its web and desktop apps export (Settings › Tools › Export notes):
 * `source/notes.json` holds every note, `{ activeNotes: [...], trashedNotes: [...] }`, each with its
 * `content` (its first line the title), `tags`, `pinned`, `markdown` and its dates. The .txt files
 * next to it say the same with less: they are read only when there is no notes.json
 * (markdown-folder.js).
 *
 * Plain notes come as text that reads the same (plainToMarkdown); those written in Markdown as
 * they are. Notes in the trash, and who a note was shared with or published to, stay behind,
 * counted. The shape of notes.json was read from Simplenote's own exporter
 * (github.com/Automattic/simplenote-electron, lib/utils/export).
 */
import { md5 } from './md5.js';
import { plainToMarkdown } from './to-markdown.js';
import { uniqueRefs, readText } from './bundle.js';
import { readMarkdownFolder, takeTitle, dateOf, newReport } from './markdown-folder.js';

/** Whether a JSON is Simplenote's export: what every one of them has. */
const isExport = (value) => value !== null && typeof value === 'object' && Array.isArray(value.activeNotes);

/**
 * The notes of a Simplenote export (`files` as zip.js gives them). `labels.notebook` names their
 * notebook. → { notebooks, uploads, report }.
 */
export async function readSimplenote(files, { labels = {}, onProgress = null } = {}) {
  let data = null;
  for (const file of files.filter((one) => one.name.toLowerCase() === 'notes.json')) {
    try {
      const value = JSON.parse(await readText(file));
      if (isExport(value)) {
        data = value;
        break;
      }
    } catch {
      // Not this one.
    }
  }
  if (!data) {
    return readMarkdownFolder(files.filter((file) => !/(^|\/)trash\//i.test(file.path)), {
      app: 'simplenote', labels, fixedName: true, onProgress,
    });
  }
  const report = newReport(files.unsafe || 0);
  report.trashed = Array.isArray(data.trashedNotes) ? data.trashedNotes.length : 0;
  const refs = uniqueRefs();
  const notes = [];
  data.activeNotes.forEach((raw, i) => {
    onProgress?.(i + 1, data.activeNotes.length);
    if (!raw || typeof raw.content !== 'string') return;
    report.found += 1;
    const id = String(raw.id ?? '');
    const text = raw.content.replace(/\r\n?/g, '\n');
    const markdown = raw.markdown === true ? text : plainToMarkdown(text);
    // Its first line is its title, as in Notes; one that is a list item stays one (the title is then Notes' own).
    const taken = takeTitle(markdown, { stem: text.split('\n').find((line) => line.trim()) ?? '' });
    const { title, body } = taken.body === markdown ? { title: '', body: markdown } : taken;
    const tags = (Array.isArray(raw.tags) ? raw.tags : []).map((tag) => String(tag).trim()).filter(Boolean);
    for (const tag of tags) report.tagNames.add(tag.toLowerCase());
    if (raw.publicURL || (Array.isArray(raw.collaboratorEmails) && raw.collaboratorEmails.length)) report.lost.shared = (report.lost.shared || 0) + 1;
    const created = dateOf(raw.creationDate);
    notes.push({
      ref: refs(/^[\w-]{8,60}$/.test(id) ? `sn-${id}` : `sn-${md5(id || text)}`),
      title: title.replace(/\s+/g, ' ').trim(),
      body,
      created_at: created,
      updated_at: dateOf(raw.lastModified) ?? created,
      pinned: raw.pinned === true,
      tags,
    });
  });
  report.notes = notes.length;
  report.tags = report.tagNames.size;
  notes.sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
  return {
    notebooks: notes.length ? [{ ref: 'simplenote-notes', name: labels.notebook || 'Simplenote', stack: null, notes }] : [],
    uploads: [],
    report,
  };
}
