/**
 * The dialogs of Notes, on the kit's (a sheet from the bottom on a phone):
 * a notebook's name, colour and group, a group's, a note's tags, moving a note, and its
 * earlier versions with what each one changed, who has a notebook, a group or a
 * note, its public page, its files, and one's own templates.
 */
import { el, clear } from '../suite/dom.js';
import { t, shortStamp } from '../suite/i18n.js';
import { api, errorMessage, Offline } from '../suite/api.js';
import { icon } from '../suite/icons.js';
import { openDialog, formDialog, field, toast, deleteDialog } from '../suite/ui.js';
import { renderMarkdown, parseMarkdown } from '../suite/markdown.js';
import { state, ownGroups } from './state.js';
import { notebookName } from './views.js';
import { diff, words, blocksOf, compareBlocks, WORDED } from './diff.js';
import { fileSize } from '../suite/images.js';
import { fileAt, linkFiles, viewPictures } from './files.js';
import { publicDialog as kitPublicDialog } from '../suite/public-page.js';
import { colorPicker } from '../suite/pickers.js';
import { suggestedColor } from '../suite/palette.js';

const fail = (err) => {
  toast(errorMessage(err), { error: true });
  return false;
};

/**
 * A form that waits for its Save (a notebook, a group, a template): the kit's, as in every module.
 * Enter in a field or Ctrl/Cmd+Enter saves, one save at a time, what is written isn't lost to a tap
 * outside or Escape, and a refusal is said inside it, which stays open to be corrected. A plan's
 * limit is said in the kit's notice instead, whose plans link ("See plans") leads to the plans: a form's own
 * error line has no way there. `submit` is the Save button's word.
 */
function openForm({ title, content, submit, onSubmit, onClose }) {
  return formDialog({
    title,
    content,
    actions: [{ label: t('kit.cancel') }, { label: submit, primary: true, submit: true }],
    onSubmit: async (form) => {
      try {
        return await onSubmit(form);
      } catch (err) {
        if (err?.status !== 402) throw err;
        return fail(err);
      }
    },
    onClose,
  });
}

/**
 * The colour of a notebook or a group: the kit's palette, the same as in every module
 * (suite/pickers.js), each colour named in words. One from before that the palette no longer has
 * (Notes had twelve of its own) is kept, offered first. → { node, value() }.
 */
const colorChoice = (initial) => colorPicker({ value: initial, label: t('notebooks.color') });

/** A choice among the person's own groups, "No group" first; null when they have none. */
function groupSelect(groupId) {
  if (!ownGroups().length) return null;
  return el('select', { class: 'kit-input' },
    el('option', { value: '', text: t('kit.group.none') }),
    ...ownGroups().map((g) => el('option', { value: String(g.id), text: g.name, selected: g.id === groupId })));
}

/**
 * A notebook's name, colour and group; `notebook` null makes a new one, in
 * `groupId` if given. → the notebook, or null.
 */
export function notebookDialog(notebook = null, { groupId = null } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const name = el('input', { class: 'kit-input', maxlength: '80', value: notebook ? notebook.name : '', autocomplete: 'off' });
    const color = colorChoice(notebook?.color || suggestedColor(state.notebooks.map((nb) => nb.color)));
    const inbox = Boolean(notebook?.is_inbox);
    const group = inbox ? null : groupSelect(notebook ? notebook.group_id : groupId);
    const save = async () => {
      const body = inbox ? { color: color.value() } : { name: name.value, color: color.value() };
      // Its group is each person's own: sent only when it changes, as anyone with the notebook may.
      const chosen = group && group.value ? Number(group.value) : null;
      if (group && (!notebook || chosen !== (notebook.group_id ?? null))) body.group_id = chosen;
      result = notebook ? await api.patch(`/api/notebooks/${notebook.id}`, body) : await api.post('/api/notebooks', body);
      return true;
    };
    openForm({
      title: notebook ? t('notebooks.edit') : t('notebooks.new'),
      content: el('div', { class: 'kit-stack' },
        inbox ? null : field(t('fields.name'), name),
        field(t('notebooks.color'), color.node),
        group ? field(t('groups.label'), group) : null),
      submit: notebook ? t('kit.save') : t('notebooks.create'),
      onSubmit: save,
      onClose: () => resolve(result),
    });
    if (!inbox) setTimeout(() => name.focus(), 50);
  });
}

/** The person's own tags on a note: written, or picked from the ones they have. → the tags, or null. */
export function tagsDialog(note) {
  return new Promise((resolve) => {
    let result = null;
    const chosen = new Map((note.tags || []).map((tag) => [tag.name.toLowerCase(), tag.name]));
    const input = el('input', { class: 'kit-input', placeholder: t('tags.placeholder'), autocomplete: 'off', enterkeyhint: 'done' });
    const picked = el('div', { class: 'tag-choice' });
    const paint = () => {
      clear(picked);
      const names = new Map([...state.tags.map((tag) => [tag.name.toLowerCase(), tag.name]), ...chosen]);
      for (const [key, name] of [...names].sort((a, b) => a[1].localeCompare(b[1]))) {
        picked.append(el('button', {
          type: 'button', class: 'kit-chip note-tag', 'aria-pressed': String(chosen.has(key)), text: `#${name}`,
          onClick: () => { if (chosen.has(key)) chosen.delete(key); else chosen.set(key, name); paint(); },
        }));
      }
      if (!names.size) picked.append(el('p', { class: 'kit-hint', text: t('tags.none') }));
    };
    const addTyped = () => {
      for (const word of input.value.split(',').map((w) => w.trim().replace(/^#+/, '')).filter(Boolean)) {
        chosen.set(word.toLowerCase(), word);
      }
      input.value = '';
      paint();
    };
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ',') {
        ev.preventDefault();
        addTyped();
      }
    });
    paint();
    openDialog({
      title: t('tags.title'),
      content: el('div', { class: 'kit-stack' }, field(t('tags.add'), input, t('tags.hint')), picked),
      actions: [{ label: t('kit.cancel') }, {
        label: t('kit.save'), primary: true,
        onClick: async () => {
          addTyped();
          try {
            result = (await api.put(`/api/notes/${note.id}/tags`, { tags: [...chosen.values()] })).tags;
            return true;
          } catch (err) {
            return fail(err);
          }
        },
      }],
      keepTyped: true,
      onClose: () => resolve(result),
    });
    setTimeout(() => input.focus(), 50);
  });
}

/**
 * Another notebook for a note, among those the person can write in. → its id, or null. `title`: the
 * dialog's, for a copy taken there instead (main.js takeCopy).
 */
export function moveDialog(note, { title = null } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const { close } = openDialog({
      title: title || t('notes.moveTo'),
      content: el('div', { class: 'kit-list' }, ...state.notebooks.filter((nb) => nb.role !== 'view').map((nb) => el('button', {
        type: 'button', class: 'kit-list__row move-row', 'aria-current': nb.id === note.notebook_id ? 'true' : null,
        onClick: () => { result = nb.id; close(); },
      }, nb.is_inbox ? icon('inbox') : el('span', { class: 'swatch', style: `background:${nb.color || 'var(--app)'}` }),
      el('span', { class: 'kit-list__text', text: notebookName(nb) }),
      nb.id === note.notebook_id ? icon('check') : null))),
      actions: [{ label: t('kit.cancel') }],
      onClose: () => resolve(result),
    });
  });
}

/** A group's name and colour; `group` null makes a new one. → the group, or null. */
export function groupDialog(group = null) {
  return new Promise((resolve) => {
    let result = null;
    const name = el('input', { class: 'kit-input', maxlength: '80', value: group ? group.name : '', autocomplete: 'off' });
    const color = colorChoice(group?.color || suggestedColor(state.groups.map((g) => g.color)));
    const save = async () => {
      const body = { name: name.value, color: color.value() };
      result = group ? await api.patch(`/api/notebook-groups/${group.id}`, body) : await api.post('/api/notebook-groups', body);
      return true;
    };
    openForm({
      title: group ? t('kit.group.edit') : t('kit.group.new'),
      content: el('div', { class: 'kit-stack' },
        group ? null : el('p', { class: 'kit-hint', text: t('groups.hint') }),
        field(t('fields.name'), name),
        field(t('notebooks.color'), color.node)),
      submit: group ? t('kit.save') : t('notebooks.create'),
      onSubmit: save,
      onClose: () => resolve(result),
    });
    setTimeout(() => name.focus(), 50);
  });
}

/**
 * The group the person keeps a notebook in, or none; a new group can be made
 * from here. → { groupId } (null: none), or null when nothing was chosen.
 */
export function groupPickDialog(notebook) {
  return new Promise((resolve) => {
    let result = null;
    const row = (label, picture, groupId) => el('button', {
      type: 'button', class: 'kit-list__row move-row', 'aria-current': (notebook.group_id ?? null) === groupId ? 'true' : null,
      onClick: () => { result = { groupId }; close(); },
    }, picture, el('span', { class: 'kit-list__text', text: label }), (notebook.group_id ?? null) === groupId ? icon('check') : null);
    const { close } = openDialog({
      title: t('groups.chooseFor', { name: notebookName(notebook) }),
      content: el('div', { class: 'kit-list' },
        row(t('kit.group.none'), icon('minus'), null),
        ...ownGroups().map((g) => row(g.name, el('span', { class: 'swatch', style: `background:${g.color || 'var(--kit-muted)'}` }), g.id)),
        // One's own notebook may also go to a group shared with one to edit: it becomes its owner's (main.js mayGive).
        ...(notebook.owner ? [] : state.groups.filter((g) => g.shared_with_me && g.role === 'edit').map((g) => row(
          t('groups.ofOwner', { name: g.name, owner: g.owner?.name || '' }),
          el('span', { class: 'swatch', style: `background:${g.color || 'var(--kit-muted)'}` }), g.id))),
        el('button', {
          type: 'button', class: 'kit-list__row move-row',
          onClick: () => { result = { groupId: 'new' }; close(); },
        }, icon('plus'), el('span', { class: 'kit-list__text', text: t('kit.group.new') }))),
      actions: [{ label: t('kit.cancel') }],
      onClose: () => resolve(result),
    });
  });
}

/* ------------------------------ what changed ------------------------------ */

/** A note's text as the kit draws it, its pictures and files read from Notes' base (files.js). */
const drawNote = (source) => linkFiles(renderMarkdown(source, { resolveImage: fileAt }));

/** One block of a note's tree, drawn by the kit: an item as a list of one, numbered as it was. */
function drawBlock(block) {
  const node = block.kind === 'item'
    ? { type: 'list', ordered: block.ordered, start: block.number, items: [block.node] }
    : block.node;
  return [...drawNote({ type: 'document', children: [node] }).childNodes];
}

/** The words of the texts under `root`, each with its text node. */
function wordsIn(root) {
  const out = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const word of words(node.data)) out.push({ ...word, node });
  }
  return out;
}

/** Words taken out, as they were written: those of one text node together, with their spaces. */
function said(taken) {
  const runs = [];
  for (const word of taken) {
    const run = runs.at(-1);
    if (run && run.node === word.node) run.end = word.end;
    else runs.push({ node: word.node, start: word.start, end: word.end });
  }
  return runs.map((run) => run.node.data.slice(run.start, run.end)).join(' ');
}

/** A text node again, with the words written marked <ins> and those taken out put back in a <del>. */
function spliceText(node, edits) {
  edits.sort((x, y) => x.at - y.at || (x.del != null ? -1 : 1));
  const text = node.data;
  const parts = [];
  let pos = 0;
  for (const edit of edits) {
    if (edit.at > pos) parts.push(text.slice(pos, edit.at));
    pos = Math.max(pos, edit.at);
    if (edit.del == null) {
      parts.push(el('ins', { text: text.slice(edit.at, edit.end) }));
      pos = edit.end;
      continue;
    }
    // A space between the words taken out and the ones beside them, unless it was punctuation.
    const spaced = /[\p{L}\p{N}]/u.test(edit.del);
    if (edit.after && spaced) parts.push(' ');
    parts.push(el('del', { text: edit.del }));
    if (!edit.after && spaced) parts.push(' ');
  }
  parts.push(text.slice(pos));
  node.replaceWith(...parts.filter((part) => part !== ''));
}

/** Marks in the drawing of a block (`now`) the words written since `was`, and puts back those taken out. */
function markWords(was, now) {
  const before = wordsIn(was);
  const after = wordsIn(now);
  const edits = new Map();
  const add = (node, edit) => {
    if (!edits.has(node)) edits.set(node, []);
    edits.get(node).push(edit);
  };
  let taken = [];
  let written = null;
  for (const step of diff(before.map((w) => w.text), after.map((w) => w.text))) {
    if (step.op === 'del') {
      taken.push(before[step.a]);
      continue;
    }
    const word = after[step.b];
    if (taken.length) {
      add(word.node, { at: word.start, del: said(taken) });
      taken = [];
      written = null;
    }
    if (step.op === 'same') {
      written = null;
    } else if (written && written.node === word.node && !word.node.data.slice(written.end, word.start).trim()) {
      written.end = word.end;
    } else {
      written = { node: word.node, at: word.start, end: word.end };
      add(word.node, written);
    }
  }
  if (taken.length) {
    const last = after.at(-1);
    if (last) add(last.node, { at: last.end, del: said(taken), after: true });
    else (now.querySelector('p, li, h1, h2, h3, h4, h5, h6, blockquote') || now).append(el('del', { text: said(taken) }));
  }
  for (const [node, list] of edits) spliceText(node, list);
}

/**
 * The text `after` with what changed since `before` marked: blocks written in
 * green, blocks taken out struck through where they were, and in an edited
 * paragraph, heading or item, its words. → [the drawing, whether anything changed].
 */
function drawChanges(before, after) {
  const box = el('div', { class: 'kit-md changes' });
  let changed = false;
  for (const entry of compareBlocks(blocksOf(parseMarkdown(before)), blocksOf(parseMarkdown(after)))) {
    if (entry.status !== 'same') changed = true;
    if (entry.status === 'changed' && !WORDED.has(entry.block.kind)) {
      // A table or a piece of code: as it was, then as it is.
      box.append(el('div', { class: 'change change--del' }, drawBlock(entry.before)),
        el('div', { class: 'change change--ins' }, drawBlock(entry.block)));
      continue;
    }
    const piece = el('div', { class: `change change--${entry.status}` }, drawBlock(entry.block));
    if (entry.status === 'changed') markWords(el('div', {}, drawBlock(entry.before)), piece);
    box.append(piece);
  }
  return [box, changed];
}

/** When a version was saved: the time today, the day and time before (the kit's). */
const stamp = (iso) => shortStamp(iso, { time: true });

const MARKS_KEY = 'notes.history.marks';

/**
 * Earlier versions of a note: read one, with what it changed from the one
 * before it marked, and bring it back. The text as it is now heads the list,
 * so what was changed last is seen too. The server sends them a page at a
 * time: the list ends with a row that brings the older ones. → the restored
 * note, or null.
 */
export async function historyDialog(note) {
  let versions;
  let current;
  let more = false;
  try {
    [versions, current] = await Promise.all([
      api.get(`/api/notes/${note.id}/versions`).then((data) => {
        more = Boolean(data.has_more);
        return data.versions;
      }),
      api.get(`/api/notes/${note.id}`),
    ]);
  } catch (err) {
    fail(err);
    return null;
  }
  return new Promise((resolve) => {
    let result = null;
    const preview = el('div', { class: 'history-preview' });
    const list = el('div', { class: 'kit-list history-list' });
    const canEdit = note.role !== 'view' && !note.deleted_at;
    let marks = true;
    try { marks = localStorage.getItem(MARKS_KEY) !== 'off'; } catch { /* private mode */ }
    const marksBox = el('input', { type: 'checkbox', checked: marks });
    const hint = el('p', { class: 'kit-hint history-hint' });
    const shown = el('div', { class: 'history-text' });
    preview.append(el('label', { class: 'kit-check history-marks' }, marksBox, el('span', { text: t('history.marks') })), hint, shown);

    // The rows, newest first: now, then each version. Each is compared with the one below it.
    const rows = [
      { id: null, created_at: current.updated_at, edited_by: current.updated_by, body: current.body },
      ...versions,
    ];
    const bodies = new Map();
    const bodyOf = async (row) => {
      if (row.body != null) return row.body;
      if (!bodies.has(row.id)) bodies.set(row.id, api.get(`/api/versions/${row.id}`).then((full) => full.body));
      return bodies.get(row.id);
    };
    let restore = null;
    let selected = 0;
    let asked = 0;
    const draw = async () => {
      const ask = ++asked;
      const row = rows[selected];
      const older = rows[selected + 1];
      try {
        const [text, before] = await Promise.all([bodyOf(row), older ? bodyOf(older) : null]);
        if (ask !== asked) return;
        clear(shown);
        if (marks && older) {
          const [drawing, changed] = drawChanges(before, text);
          shown.append(drawing);
          hint.textContent = t(changed ? 'history.marksHint' : 'history.unchanged');
        } else {
          shown.append(drawNote(text));
          // The last one shown, with older ones still to bring, isn't the oldest kept.
          hint.textContent = marks && !more ? t('history.oldest') : '';
        }
        hint.hidden = !hint.textContent;
        restore = row.id ? row : null;
        dialogButtons.restore.disabled = !canEdit || !restore;
      } catch (err) {
        fail(err);
      }
    };
    marksBox.addEventListener('change', () => {
      marks = marksBox.checked;
      try { localStorage.setItem(MARKS_KEY, marks ? 'on' : 'off'); } catch { /* private mode */ }
      draw();
    });
    const rowOf = (version, i) => {
      const row = el('button', { type: 'button', class: 'kit-list__row' },
        icon(version.id ? 'clock' : 'edit'),
        el('span', { class: 'kit-list__text' },
          el('span', { text: version.id ? stamp(version.created_at) : t('history.current') }),
          el('small', { text: version.edited_by?.name || '' })));
      row.addEventListener('click', () => {
        for (const r of list.children) r.removeAttribute('aria-current');
        row.setAttribute('aria-current', 'true');
        selected = i;
        draw();
      });
      return row;
    };
    rows.forEach((version, i) => list.append(rowOf(version, i)));
    // The next page, after the last row shown; the row that asks for it goes once there are no more.
    const older = el('button', { type: 'button', class: 'kit-list__row', hidden: !more },
      icon('chevron-down'), el('span', { class: 'kit-list__text', text: t('history.older') }));
    older.addEventListener('click', async () => {
      older.disabled = true;
      try {
        const page = await api.get(`/api/notes/${note.id}/versions?before=${rows.at(-1).id}`);
        more = Boolean(page.has_more);
        for (const version of page.versions) {
          rows.push(version);
          older.before(rowOf(version, rows.length - 1));
        }
        older.hidden = !more;
        draw();
      } catch (err) {
        fail(err);
      } finally {
        older.disabled = false;
      }
    });
    list.append(older);
    const content = versions.length
      ? el('div', { class: 'history' }, list, preview)
      : el('p', { class: 'kit-hint', text: t('history.none') });
    const { dialog } = openDialog({
      title: t('history.title'),
      wide: true,
      content,
      actions: [{ label: t('kit.close') }, ...(versions.length && canEdit ? [{
        label: t('history.restore'), primary: true,
        onClick: async () => {
          if (!restore) return false;
          try {
            result = await api.post(`/api/versions/${restore.id}/restore`);
            toast(t('history.restored'));
            return true;
          } catch (err) {
            return fail(err);
          }
        },
      }] : [])],
      onClose: () => resolve(result),
    });
    const dialogButtons = { restore: dialog.querySelector('.kit-btn--primary') || { disabled: true } };
    dialogButtons.restore.disabled = true;
    // The latest earlier version first, as before; now is the row above it.
    if (versions.length) list.children[1].click();
  });
}

/* --------------------------------- sharing -------------------------------- */

/** Where each kind of thing shared answers, under /api/. */
const SHARE_PATHS = { notebook: 'notebooks', group: 'notebook-groups', note: 'notes' };

/**
 * The words a notebook, a group and a note have of their own: leaving it (what goes with it, in
 * its gender) and, for a group and a note, what accepting brings. The rest are the kit's, the same
 * in every module (`kit.share.*`, docs/web-kit.md rule 10).
 */
const OWN_WORDS = new Set(['leave', 'leaveConfirm', 'hint']);

/** Which key the kit's share dialog says for its `key`, for a `kind` of thing. */
export function shareWord(kind, key) {
  if (!OWN_WORDS.has(key)) return `kit.share.${key}`;
  return kind === 'notebook' ? `share.${key}` : `share.${kind}.${key}`;
}

/**
 * Who has a notebook, a group or a note (`kind`): the kit's share dialog
 * (suite/share.js, which started here) with Notes' words. Its owner offers it
 * by email or to the people they already share with, to read or to edit,
 * changes what each person may do and takes it back; anyone else sees who has
 * it and may leave what was shared with them. → 'left' when the person left
 * it, else null. The dialog's code (with the kit's people.js) comes when it
 * first opens, not with Notes' start.
 */
export async function shareDialog(thing, { kind = 'notebook' } = {}) {
  const words = (key) => shareWord(kind, key);
  const name = kind === 'notebook' ? notebookName(thing) : kind === 'note' ? thing.title || t('notes.untitled') : thing.name;
  let kitShareDialog;
  try {
    ({ shareDialog: kitShareDialog } = await import('../suite/share.js'));
  } catch {
    // Its code didn't come: no signal, and nothing of sharing works without it anyway.
    fail(new Offline());
    return null;
  }
  return kitShareDialog({
    base: `/api/${SHARE_PATHS[kind]}/${thing.id}`,
    name,
    me: state.user?.id,
    words,
    // The people one already shares with: chips under the email, offered by id (`user_id`).
    people: '/api/sharing/people',
    // What a group or a note brings to whoever accepts it.
    hint: kind === 'notebook' ? null : t(words('hint')),
  });
}

/* ------------------------------- public page ------------------------------ */

/**
 * A note's public page, for its owner (server public-page.js): the kit's dialog (suite
 * public-page.js), with what a note's page shows and hides in Notes' words. `onChange(url)` hears
 * each turn, the link or null, and a page found turned off on another device.
 */
export function publicDialog(note, { onChange = null } = {}) {
  return kitPublicDialog({
    base: `/api/notes/${note.id}/public`,
    name: note.title || t('notes.untitled'),
    url: note.public_url || null,
    words: { what: 'public.what', shows: 'public.shows', hides: 'public.hides', onText: 'public.onText', embedText: 'public.embedText' },
    onChange,
  });
}

/* ---------------------------------- files --------------------------------- */

/**
 * A note's pictures and PDFs: what each takes, opened, or deleted for good
 * (and taken out of the note: `forget(url)`), with the storage used of what
 * the plan allows. With the note's `text`, those it no longer shows say so:
 * deleting them frees their room and changes nothing in the note.
 */
export async function filesDialog(note, { forget = null, text = null } = {}) {
  let data;
  try {
    data = await api.get(`/api/notes/${note.id}/files`);
  } catch (err) {
    fail(err);
    return;
  }
  const canEdit = note.role !== 'view' && !note.deleted_at;
  // A file is deleted by the note's owner or by whoever sent it (server files.js deleteFile).
  const canDelete = (file) => canEdit && (note.role === 'owner' || file.user?.id === state.user?.id);
  const box = el('div', { class: 'kit-stack' });
  const MB = 1024 * 1024;
  const isPicture = (file) => file.mime.startsWith('image/');
  // A picture opens in the kit's viewer, with the note's others beside it; a PDF in a tab of its
  // own. Each stays a link: a middle click, or one with a key held, opens a tab as before.
  const view = (file) => (ev) => {
    if (ev.button || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
    ev.preventDefault();
    const pictures = data.files.filter(isPicture).map((f) => ({ src: f.url, name: f.name }));
    viewPictures(pictures, { src: file.url });
  };
  const paint = () => {
    clear(box);
    if (!data.files.length) {
      box.append(el('p', { class: 'kit-hint', text: t('files.none') }));
    } else {
      box.append(el('div', { class: 'kit-list note-files' }, ...data.files.map((file) => el('div', { class: 'kit-list__row' },
        isPicture(file)
          ? el('img', { class: 'note-files__thumb', src: fileAt(file.url), alt: '', loading: 'lazy' })
          : el('span', { class: 'note-files__thumb note-files__thumb--doc' }, icon('notes')),
        el('a', {
          class: 'kit-list__text note-files__name', href: fileAt(file.url), target: '_blank', rel: 'noopener', title: t('files.open', { name: file.name }),
          onClick: isPicture(file) ? view(file) : null,
        },
          el('span', { text: file.name }),
          el('small', { text: [fileSize(file.size), file.user?.name, text != null && !text.includes(`(${file.url})`) ? t('files.notInNote') : null].filter(Boolean).join(' · ') })),
        canDelete(file) ? el('button', {
          type: 'button', class: 'kit-icon-btn', 'aria-label': t('files.delete', { name: file.name }), title: t('files.delete', { name: file.name }),
          onClick: async () => {
            // Gone for good (server files.js deleteFile): asked first, naming it.
            if (!await deleteDialog(file.name, { detail: t('files.deleteConfirm') })) return;
            try {
              await api.delete(`/api/note-files/${file.id}`);
              forget?.(file.url);
              data.files = data.files.filter((f) => f.id !== file.id);
              if (data.storage) data.storage.used = Math.max(0, data.storage.used - file.size);
              toast(t('files.deleted'));
              paint();
            } catch (err) {
              fail(err);
            }
          },
        }, icon('trash')) : null))));
    }
    // The storage is the notebook owner's: only they see it.
    if (!data.storage) return;
    const { used, limit } = data.storage;
    box.append(el('p', { class: 'kit-hint', text: limit == null
      ? t('files.usageNoLimit', { used: fileSize(used) })
      : t('files.usage', { used: fileSize(used), limit: fileSize(limit * MB) }) }));
  };
  paint();
  openDialog({ title: t('files.title'), content: box, actions: [{ label: t('kit.close'), primary: true }] });
}

/* -------------------------------- templates ------------------------------- */

/**
 * One of the person's own templates: a new one from a note's text (`template`
 * without id: its name is asked), or one they have, renamed and its text
 * changed. A new one with the name of one they have takes its place, as the
 * dialog warns. → the template saved, or null.
 */
export function templateDialog(template) {
  return new Promise((resolve) => {
    let result = null;
    const editing = template.id != null && !template.builtin;
    const name = el('input', { class: 'kit-input', maxlength: '80', value: template.name || '', autocomplete: 'off' });
    const body = editing ? el('textarea', { class: 'kit-input template-body', rows: '10', spellcheck: 'false' }) : null;
    if (body) body.value = template.body;
    const clash = el('p', { class: 'kit-hint template-clash', hidden: true, text: t('templates.clash') });
    const own = () => state.templates.filter((tpl) => !tpl.builtin && tpl.id !== template.id);
    const paintClash = () => {
      const typed = name.value.trim().toLowerCase();
      clash.hidden = !typed || !own().some((tpl) => tpl.name.toLowerCase() === typed);
    };
    name.addEventListener('input', paintClash);
    paintClash();
    const save = async () => {
      if (editing) {
        result = await api.patch(`/api/note-templates/${template.id}`, { name: name.value, body: body.value });
        toast(t('templates.changed', { name: result.name }));
      } else {
        result = await api.post('/api/note-templates', { name: name.value, body: template.body });
        toast(t(result.replaced ? 'templates.replaced' : 'templates.saved', { name: result.name }));
      }
      return true;
    };
    // Enter in its name saves; in its text, Enter is a new line and Ctrl/Cmd+Enter saves.
    openForm({
      title: editing ? t('templates.editTitle') : t('templates.save'),
      content: el('div', { class: 'kit-stack' },
        field(t('templates.name'), name, editing ? null : t('templates.saveHint')),
        editing ? clash : null,
        editing ? field(t('templates.text'), body, t('templates.dateHint')) : clash),
      submit: t('kit.save'),
      onSubmit: save,
      onClose: () => resolve(result),
    });
    setTimeout(() => { name.focus(); name.select(); }, 50);
  });
}
