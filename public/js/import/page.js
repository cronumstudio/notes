/**
 * Settings › Bring from other apps: Google Keep (a Takeout), Evernote (.enex files), Notion (its
 * "Markdown & CSV" export), Apple Notes, Obsidian, Bear, Simplenote, and any folder of Markdown or
 * text files; read by this browser (keep.js, enex.js, notion.js, simplenote.js,
 * markdown-folder.js) and sent to the server (server/import.js) through bundle.js.
 *
 * In four steps, each drawn whole in the section:
 *
 * 1. Each app with how to get its export out, and the buttons that choose the files (or a folder).
 * 2. The files read, as far as they go.
 * 3. What was found, what the server says it would do (a dry run: how much is new, what an
 *    earlier import already brought, whether the plan has room) and what stays behind. When the
 *    plan has no room for so many notebooks, they can all come as one.
 * 4. The import, a notebook or a piece of one per request, then the pictures and PDFs; and what
 *    arrived. Importing again later brings only what is new (server/import.js, notes_import_refs).
 */
import { el, clear, append } from '../../suite/dom.js';
import { t } from '../../suite/i18n.js';
import { api, errorMessage } from '../../suite/api.js';
import { expandFiles, dryRun, runImport, runId, fitBody, oneNotebook, filesByKind, comingCounts } from './bundle.js';
import { MAX_ENTRIES } from './zip.js';
import { readKeep } from './keep.js';
import { readEnex } from './enex.js';
import { readNotion } from './notion.js';
import { readSimplenote } from './simplenote.js';
import { readMarkdownFolder } from './markdown-folder.js';

const button = (text, onClick, kind = 'primary') => el('button', {
  type: 'button', class: `kit-btn${kind ? ` kit-btn--${kind}` : ''}`, text, onClick,
});
const hint = (text) => el('p', { class: 'kit-hint', text });
const n = (key, count) => t(key, { n: count });

/** Pictures and PDFs counted apart, as words: "one picture and 2 PDFs". */
function filesWords({ pictures, pdfs }) {
  if (pictures && pdfs) return t('import.n.picturesAndPdfs', { pictures: n('import.n.pictures', pictures), pdfs: n('import.n.pdfs', pdfs) });
  return pdfs ? n('import.n.pdfs', pdfs) : n('import.n.pictures', pictures);
}

/** What a table of properties is headed with, and the tag of archived notes. */
const labels = (notebook) => ({
  notebook, property: t('import.property'), value: t('fields.value'), archived: t('import.keep.archivedTag'),
});

/** A reader of folders of Markdown, for an app that writes them (markdown-folder.js). */
const markdownApp = (key, app, { accept = '.zip,.md,.markdown,.txt,.html,.htm', fixedName = false } = {}) => ({
  key,
  accept,
  folder: true,
  async read(files, onProgress) {
    const { notebooks, uploads, report, rootName, folder, folderRef } = await readMarkdownFolder(files, {
      app, fixedName, labels: labels(t(`import.${key}.title`)), onProgress,
    });
    return { notebooks, uploads, report, group: null, name: rootName, folder, folderRef };
  },
});

/** The apps: how each export is read, where its notes go, what it calls its things. */
const SOURCES = {
  'google-keep': {
    key: 'keep',
    accept: '.zip,.json,.jpg,.jpeg,.png,.gif,.webp',
    trashKey: 'import.lost.trashed',
    async read(files, onProgress) {
      const { notebook, uploads, report } = await readKeep(files, { labels: { notebook: t('import.keep.title'), archived: t('import.keep.archivedTag') }, onProgress });
      return { notebooks: notebook.notes.length ? [notebook] : [], uploads, report, group: null };
    },
  },
  evernote: {
    key: 'evernote',
    accept: '.enex,.zip',
    async read(files, onProgress) {
      const { notebooks, uploads, report } = await readEnex(files, {
        labels: { encrypted: t('import.evernote.encrypted'), source: t('import.evernote.source') }, onProgress,
      });
      return { notebooks, uploads, report, group: { name: 'Evernote' } };
    },
  },
  notion: {
    key: 'notion',
    accept: '.zip',
    // A big export is a .zip of .zip files, its parts: they are opened too.
    nested: true,
    lostAlways: ['import.notion.comments', 'import.notion.synced', 'import.notion.formulas'],
    async read(files, onProgress) {
      const { notebooks, uploads, report } = await readNotion(files, { labels: labels(t('import.notion.title')), onProgress });
      return { notebooks, uploads, report, group: null, name: t('import.notion.title') };
    },
  },
  'apple-notes': markdownApp('appleNotes', 'apple-notes', { fixedName: true }),
  obsidian: markdownApp('obsidian', 'obsidian'),
  bear: markdownApp('bear', 'bear', { accept: '.bear2bk,.zip,.md,.markdown,.txt,.textbundle', fixedName: true }),
  simplenote: {
    key: 'simplenote',
    accept: '.zip,.json,.txt',
    async read(files, onProgress) {
      const { notebooks, uploads, report } = await readSimplenote(files, { labels: labels(t('import.simplenote.title')), onProgress });
      return { notebooks, uploads, report, group: null };
    },
  },
  markdown: markdownApp('markdown', 'markdown'),
};

/** Whether this browser lets a folder be chosen (not every phone does). */
const canChooseFolder = () => typeof HTMLInputElement !== 'undefined' && 'webkitdirectory' in HTMLInputElement.prototype;

/**
 * What can't come over, as lines: only those there is something to say about. `files`: the
 * pictures and PDFs of the notes that come, by kind (filesByKind).
 */
function lostLines(report, room, app = {}, files = null) {
  const lost = report.lost || {};
  const lines = [];
  if (report.trashed) lines.push(n(app.trashKey || 'import.lost.inTrash', report.trashed));
  for (const key of ['colors', 'reminders', 'audio', 'files', 'unlinked', 'others', 'missing', 'links', 'shared', 'encrypted', 'locked', 'tooBig', 'unsafe']) {
    if (lost[key]) lines.push(n(`import.lost.${key}`, lost[key]));
  }
  if (report.relations) lines.push(n('import.lost.relations', report.relations));
  for (const key of app.lostAlways || []) lines.push(t(key));
  if (files && files.pictures + files.pdfs && room?.attachments === false) lines.push(t('import.lost.noFiles', { files: filesWords(files) }));
  else if (report.files && room?.files_per_note != null) lines.push(t('import.lost.perNote', { max: room.files_per_note }));
  for (const name of report.refused || []) lines.push(t('import.lost.refused', { name }));
  return lines;
}

/** What a failure says: the files' own trouble in words, anything else as the server put it. */
function failureText(err) {
  const code = err?.code ?? '';
  if (code === 'zip_too_many') return t('import.tooMany', { max: MAX_ENTRIES.toLocaleString() });
  if (code === 'zip_encrypted') return t('import.zipLocked');
  if (/^(not_a_zip|zip_|not_enex)/.test(code)) return t('import.badFile');
  return errorMessage(err);
}

/** The section's body: drawn again at each step. */
export function importSection() {
  const body = el('div', { class: 'kit-settings__block notes-import' });
  const show = (...nodes) => {
    clear(body);
    append(body, ...nodes.filter(Boolean));
  };

  const working = (text, done = null, total = null) => show(
    el('p', { class: 'notes-import__working', text }),
    el('progress', { class: 'notes-import__progress', max: total || 1, ...(total ? { value: done ?? 0 } : {}) }),
  );

  /** A hidden file input that reads what it is given as `source`. */
  const picker = (source, props) => {
    const input = el('input', {
      type: 'file', multiple: true, hidden: true, ...props,
      onChange: () => {
        const files = [...input.files];
        input.value = '';
        if (files.length) read(source, files);
      },
    });
    return input;
  };

  function start() {
    const folders = canChooseFolder();
    show(el('div', { class: 'notes-import__apps' }, Object.entries(SOURCES).map(([source, app]) => {
      const files = picker(source, { accept: app.accept });
      const folder = app.folder && folders ? picker(source, { webkitdirectory: true }) : null;
      return el('details', { class: 'notes-import__app' },
        el('summary', { class: 'notes-import__name', text: t(`import.${app.key}.title`) }),
        el('div', { class: 'notes-import__how' },
          el('p', { class: 'kit-settings__text', text: t(`import.${app.key}.how`) }),
          el('div', { class: 'notes-import__actions' },
            button(t(`import.${app.key}.choose`), () => files.click(), ''),
            folder ? button(t('import.chooseFolder'), () => folder.click(), '') : null)),
        files, folder);
    })), hint(t('import.again')));
  }

  async function read(source, chosen) {
    const app = SOURCES[source];
    working(t('import.reading'));
    let found;
    try {
      const files = await expandFiles(chosen, { nested: Boolean(app.nested) });
      found = await app.read(files, (done, total) => working(t('import.reading'), done, total));
    } catch (err) {
      failure(err);
      return;
    }
    for (const notebook of found.notebooks) for (const note of notebook.notes) note.body = fitBody(note.body);
    if (!found.notebooks.some((nb) => nb.notes.length)) {
      show(el('p', { text: t(`import.${app.key}.empty`) }), ...lostLines(found.report, null, app).map(hint),
        el('div', { class: 'notes-import__actions' }, button(t('kit.back'), start, '')));
      return;
    }
    preview(source, found);
  }

  async function preview(source, found) {
    const app = SOURCES[source];
    const base = { source, import_id: runId(), ...(found.group ? { group: found.group } : {}), ...(found.folder ? { folder: found.folder } : {}) };
    const { report } = found;
    working(t('import.checking'));
    let sum;
    try {
      sum = await dryRun(api, base, found.notebooks);
    } catch (err) {
      failure(err);
      return;
    }
    // The files of the notes that come: not those of notes a former import brought.
    const coming = filesByKind(found.uploads.filter((file) => sum.coming.has(file.note)));
    const files = coming.pictures + coming.pdfs;
    const counted = comingCounts(found, sum.coming);
    const lost = lostLines(report, sum.room, app, coming);
    const go = button(t('import.go'), () => run(base, found, sum.room));
    go.disabled = Boolean(sum.limits) || (!sum.notes && !sum.notebooks);
    // No room for so many notebooks, but for one: all of them in one, each note saying where it was.
    const asOne = sum.limits && found.notebooks.length > 1 && sum.limits.current < sum.limits.limit
      ? button(t('import.oneNotebook'), () => preview(source, {
        ...found,
        // A folder's notebook of its own: another folder brought so isn't put in it.
        notebooks: oneNotebook(found.notebooks, {
          ref: found.folderRef ? `${source}-all-${found.folderRef}` : `${source}-all`,
          was: found.folderRef ? `${source}-all` : null,
          name: found.name || t(`import.${app.key}.title`),
        }),
      }))
      : null;
    show(
      el('p', { class: 'notes-import__lead', text: t('import.found', { notes: n('import.n.notes', report.notes), notebooks: n('import.n.notebooks', found.notebooks.length) }) }),
      el('p', { class: 'notes-import__big', text: t('import.willAdd', { notes: n('import.n.notes', sum.notes), notebooks: n('import.n.newNotebooks', sum.notebooks) }) }),
      files ? hint(t('import.withFiles', { files: filesWords(coming) })) : null,
      counted.archived ? hint(t('import.keep.archived', { n: counted.archived, tag: t('import.keep.archivedTag') })) : null,
      counted.tasks ? hint(n('import.evernote.tasks', counted.tasks)) : null,
      counted.databases ? hint(n('import.notion.databases', counted.databases)) : null,
      sum.skipped ? hint(n('import.alreadyHere', sum.skipped)) : null,
      sum.limits ? el('p', { class: 'notes-import__warn', text: t('import.planLimit', sum.limits) }) : null,
      asOne ? hint(t('import.oneNotebookHint')) : null,
      lost.length ? el('details', { class: 'notes-import__lost' },
        el('summary', { text: t('import.stays') }),
        el('ul', {}, lost.map((line) => el('li', { text: line })))) : null,
      hint(t(`import.${app.key}.where`)),
      el('div', { class: 'notes-import__actions' }, asOne ?? go, button(t('kit.cancel'), start, '')),
    );
  }

  async function run(base, found, room) {
    let done;
    try {
      done = await runImport(api, base, found.notebooks, found.uploads, {
        room,
        progress: (step, at, total, name) => working(step === 'files' ? t('import.files') : t('import.importing', { name: name ?? '' }), at, total),
      });
    } catch (err) {
      failure(err, { partly: true });
      return;
    }
    show(
      el('p', { class: 'notes-import__big', text: t('import.done', { notes: n('import.n.notes', done.notes), notebooks: n('import.n.newNotebooks', done.notebooks) }) }),
      done.files ? hint(t('import.doneFiles', { files: filesWords(done) })) : null,
      done.filesFailed + done.filesOver ? el('p', { class: 'notes-import__warn', text: n('import.filesFailed', done.filesFailed + done.filesOver) }) : null,
      done.skipped ? hint(n('import.alreadyHere', done.skipped)) : null,
      hint(t('import.again')),
      el('div', { class: 'notes-import__actions' }, button(t('kit.back'), start, '')),
    );
  }

  function failure(err, { partly = false } = {}) {
    show(
      el('p', { class: 'notes-import__warn', text: failureText(err) }),
      partly ? hint(t('import.partly')) : null,
      el('div', { class: 'notes-import__actions' }, button(t('kit.back'), start, '')),
    );
  }

  start();
  return body;
}
