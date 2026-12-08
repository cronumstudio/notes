/**
 * What Notes draws inside the kit's frame: the sidebar (views, notebooks,
 * tags; the trash is at its foot, the frame's), the list of notes with its
 * search, and the open note, written where it reads (the editor; locked when
 * it can't be changed). Every action goes back to main.js through `app`, which
 * knows the routes and the data.
 */
import { el, clear } from '../suite/dom.js';
import { t, formatDateTime, shortStamp } from '../suite/i18n.js';
import { dayKey } from '../suite/days.js';
import { icon } from '../suite/icons.js';
import { navItem, navSection, navFold, navGroup, setCurrent, sharedMark } from '../suite/shell.js';
import { blank, moreButton, saveState, trashKeeps, searchTitle, searchBlank, highlight } from '../suite/ui.js';
import { makeDraggable, redrawInPlace } from '../suite/drag.js';
import { rowSwipe, keepSwipe, trashAction } from '../suite/swipe.js';
import { titleOf } from '../suite/markdown.js';
import { isTempId } from '../suite/outbox.js';
import { linksRow } from '../suite/links.js';
import { inApp, can } from '../suite/native.js';
import { tellNotYours } from '../suite/ownership.js';
import { invitationCards as kitInvitationCards } from '../suite/invitation.js';
import { state, isOffline } from './state.js';
import { place } from './place.js';

/**
 * The editor (editor.js: Tiptap, about 500 KB, and the drawings) comes the first time a note opens,
 * not with the list: whoever only reads the list never loads it. renderNote() needs it loaded, so
 * whoever shows a note awaits this first; it starts on its own once the list is drawn.
 */
let createEditor = null;
/** The editor's module, once loaded: the drawing open over a note is reached through it. */
let editorKit = null;
let editorLoading = null;
export function loadEditor() {
  // Not loaded yet, and newer code at the helm (Work's shell shows its notice of the new version):
  // the new copy's editor would meet this page's old modules. The note
  // waits for the notice's reload instead of opening half made.
  if (!editorLoading && place.lateCode()) return new Promise(() => {});
  editorLoading ??= import('./editor.js').then((m) => {
    editorKit = m;
    createEditor = m.createEditor;
  })
    .catch((err) => { editorLoading = null; throw err; });
  return editorLoading;
}

/* --------------------------------- words ---------------------------------- */

export const notebookName = (nb) => (!nb ? '' : nb.is_inbox ? t('notebooks.inbox') : nb.name);

/**
 * When, short: the time today, the short date before (with the year when it isn't this one). The
 * kit's, as every module writes it.
 */
export const when = (iso) => shortStamp(iso);

/** The words of a search the results mark: its filters (notebook:Trabajo, is:pinned) aren't in the notes. */
const searchedWords = (query) => String(query || '').split(/\s+/).filter((word) => word && !word.includes(':')).join(' ');

/** The entities the editor writes, as the reader sees them. */
const ENTITIES = { nbsp: ' ', lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** A search snippet, with what matched marked — nodes, never HTML. */
function snippetNodes(snippet) {
  const out = [];
  // The snippet is the note's source: its Markdown marks, escapes and entities go, the words stay.
  const words = String(snippet)
    .replace(/(^|\n)[ \t]*(#{1,6}|[-*+]|\d+[.)]|>)[ \t]+(\[[ xX]\][ \t]+)?/g, '$1')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .replace(/&(nbsp|lt|gt|amp|quot|apos);/g, (_, name) => ENTITIES[name])
    .replace(/\s+/g, ' ');
  for (const [i, part] of words.split(/\u0002|\u0003/).entries()) {
    // Marked as the kit marks what a search found in every module (ui.js highlight).
    if (part) out.push(i % 2 ? el('mark', { class: 'kit-mark', text: part }) : part);
  }
  return out;
}

const colorOf = (nb) => nb?.color || 'var(--app)';

/** A template's text for today: `{date}` written out in the person's language. */
const withToday = (body) => String(body).replaceAll('{date}', formatDateTime(new Date().toISOString(), { dateStyle: 'full' }));

/** Today here, as YYYY-MM-DD: the day of the daily note, the kit's day as every module counts it. */
export function today() {
  return dayKey(new Date());
}

/* --------------------------------- sidebar -------------------------------- */

/**
 * The sidebar, drawn again whole on every change, as in Tasks. The kit keeps it
 * still while that happens (redrawInPlace, drag.js): while something is carried
 * it is not touched, since the rows under the pointer and the gap between them
 * would go, and the drag with them; it is drawn once it is let go. And it keeps
 * how far it was scrolled: emptied, it went back to the top, so a long sidebar
 * jumped on every drop, and again with the live notice that follows it.
 * The trash at its foot (main.js createShell's `foot`) is a view of its own:
 * marked as the place open while it shows, as an entry is.
 */
export function renderNav(shell, app) {
  redrawInPlace(shell.nav, () => {
    drawNav(shell.nav, app);
    // On a phone the sidebar is a closed drawer: its ☰ says an invitation waits there.
    shell.setMark?.((state.invitations || []).length);
    const trash = shell.foot?.trash;
    if (trash && !state.query && state.route.view === 'trash') setCurrent(shell.nav, trash);
    else trash?.removeAttribute('aria-current');
  });
}

function drawNav(nav, app) {
  clear(nav);
  const { route } = state;
  const count = (n) => (n ? n : null);
  const total = state.notebooks.reduce((sum, nb) => sum + nb.note_count, 0);
  const pinned = state.notebooks.reduce((sum, nb) => sum + nb.pinned_count, 0);
  const item = (props, target) => {
    const node = navItem({ ...props, current: !state.query && route.view === target.view && (route.id ?? null) === (target.id ?? null), onClick: () => app.go(target) });
    return node;
  };
  // The kit's entry: its colour, the kit's shared mark (whose it is, in its words, when it is someone
  // else's), its name told to a pointer, and its menu, the same as its «…», with a right-click or a
  // long press (a long press that picked it up is a drag, sidebar-drag.js; let go where it was, the menu).
  const notebookItem = (nb) => item({
    label: notebookName(nb),
    title: notebookName(nb),
    ...(nb.is_inbox ? { iconName: 'inbox' } : { color: colorOf(nb) }),
    count: count(nb.note_count),
    shared: nb.owner ? { owner: nb.owner.name || '?' } : nb.shared ? true : null,
    menu: () => notebookOptions(app, nb),
    // A note from the list can be dropped here (createList); the notebook itself is dragged too (sidebar-drag.js),
    // and in Cronum Work to another window's item, which it links with (`ref`, as the links name it).
    data: { drop: '', notebook: nb.id, ref: `notes:notebook:${nb.id}`, title: notebookName(nb) },
  }, { view: 'notebook', id: nb.id });
  // A notebook in one of the person's groups shows in it, theirs or shared with them; one a shared
  // group brings, in that group unless they keep it in one of theirs.
  const groupIds = new Set(state.groups.map((g) => g.id));
  const loose = state.notebooks.filter((nb) => !groupIds.has(nb.group_id));
  const shared = loose.filter((nb) => nb.owner);
  // Invitations go first: a notebook, a group or a note offered shows up only once it is answered.
  nav.append(...invitationCards(app));
  nav.append(
    item({ label: t('nav.all'), iconName: 'notes', count: count(total) }, { view: 'all' }),
    item({ label: t('nav.pinned'), iconName: 'pin', count: count(pinned) }, { view: 'pinned' }),
    // The notes shared with the person one by one, when there are any (or it is the list open).
    ...(state.sharedNotes || route.view === 'shared'
      ? [item({ label: t('nav.shared'), iconName: 'users', count: count(state.sharedNotes) }, { view: 'shared' })] : []),
    // Today's note, made the first time it is opened: a way to it, like New note, not a view of its own.
    // The sun, in yolk, as every module's today (web-kit.md, which icon for what).
    navItem({ label: t('nav.today'), iconName: 'sun', now: true, onClick: () => app.today() }),
    navSection(t('nav.notebooks')),
    // Where each notebook is kept, by group ('' none, 'shared' those shared with the person): where it is dropped.
    // A notebook or a group is made at the sidebar's foot (main.js createShell), not here among them.
    el('div', { class: 'nav-notebooks', 'data-notebooks-of': '' }, loose.filter((nb) => !nb.owner).map(notebookItem)),
    ...state.groups.map((group) => groupBlock(group, state.notebooks.filter((nb) => nb.group_id === group.id), notebookItem, app)));
  if (shared.length) nav.append(navSection(t('nav.sharedNotebooks')), el('div', { class: 'nav-notebooks', 'data-notebooks-of': 'shared' }, shared.map(notebookItem)));
  // The tags fold under their heading, closed until the person opens them (kept on the device),
  // and open while one of them is the list open.
  if (state.tags.length) {
    nav.append(navFold({
      label: t('nav.tags'), key: 'notes.tags.open', keep: route.view === 'tag',
      children: state.tags.map((tag) => item({ label: tag.name, iconName: 'tag', count: count(tag.count) }, { view: 'tag', id: tag.id })),
    }));
  }
}

/**
 * A notebook's options, in every module's order: its settings, its group, the order of the list
 * when it is the one open (the one in use ticked), sharing, and deleting it last. The same in its
 * «…» (the list's head) and in its sidebar entry's menu (a right-click, a long press).
 */
export function notebookOptions(app, notebook) {
  const { view, id } = state.route;
  const open = !notebook || (view === 'notebook' && id === notebook.id);
  const sort = state.user?.prefs?.sort || 'updated';
  const owner = notebook?.role === 'owner';
  // The Inbox is its owner's to edit, never to share, put in a group or delete.
  const inbox = Boolean(notebook?.is_inbox);
  return [
    owner ? { label: t('notebooks.edit'), iconName: 'edit', onClick: () => app.editNotebook(notebook) } : null,
    // Its group is each person's own, also of a notebook shared with them; the Inbox stays above them.
    notebook && !inbox ? { label: t('groups.choose'), iconName: 'folder', onClick: () => app.chooseGroup(notebook) } : null,
    'separator',
    ...(open ? ['updated', 'created', 'title'].map((key) => ({
      label: t(`sort.${key}`), iconName: 'sort', current: sort === key, onClick: () => app.setSort(key),
    })) : []),
    'separator',
    // Its owner shares it; whoever it is shared with sees who has it.
    notebook && !(owner && inbox)
      ? { label: t(owner ? 'kit.share.action' : 'kit.share.people'), iconName: 'users', onClick: () => app.shareNotebook(notebook) } : null,
    'separator',
    owner && !inbox ? { label: t('notebooks.delete'), iconName: 'trash', danger: true, onClick: () => app.deleteNotebook(notebook) } : null,
  ];
}

/** The groups folded on this device: a convenience of each screen, kept in its browser. */
const FOLDED_KEY = 'notes.groups.folded';

function foldedGroups() {
  try {
    const ids = JSON.parse(localStorage.getItem(FOLDED_KEY) || '[]');
    return new Set(Array.isArray(ids) ? ids : []);
  } catch {
    return new Set();
  }
}

function setFolded(id, folded) {
  const ids = foldedGroups();
  if (folded) ids.add(id);
  else ids.delete(id);
  try {
    localStorage.setItem(FOLDED_KEY, JSON.stringify([...ids]));
  } catch { /* private window: it opens unfolded next time */ }
}

/**
 * A group of notebooks in the sidebar, the kit's (navGroup), as every module's:
 * the chevron folds it, the name opens its menu (app.groupMenu, where a new
 * notebook in it is made); its notebooks go under it. Folded, it shows how many
 * notes it holds. The heading picks the group up, and a notebook dropped on it
 * goes into the group: the way into an empty or a folded one (sidebar-drag.js,
 * by the data-* below). A group someone shares with the person shows after
 * theirs with its owner's name; its menu only says who has it and leaves it,
 * and it isn't picked up. Shared to edit, one's own notebook dropped on it
 * becomes its owner's, there (store.js giveNotebookToGroup); to read, the drag
 * says so.
 */
function groupBlock(group, notebooks, notebookItem, app) {
  const theirs = Boolean(group.shared_with_me);
  return navGroup({
    name: group.name, color: group.color || null,
    count: notebooks.reduce((sum, nb) => sum + nb.note_count, 0) || null,
    open: !foldedGroups().has(group.id),
    // The notebook open stays in sight: its group shows it even if it was folded.
    keep: state.route.view === 'notebook' && notebooks.some((nb) => nb.id === state.route.id),
    onToggle: (open) => setFolded(group.id, !open),
    onName: (event, name) => app.groupMenu(name, group),
    extra: [group.shared ? sharedMark() : null,
      theirs ? el('small', { class: 'nav-owner', text: t('groups.sharedBy', { name: group.owner?.name || '' }) }) : null],
    empty: t('groups.empty'),
    children: notebooks.map(notebookItem),
    data: theirs ? null : { group: group.id },
    headData: { groupDrop: group.id },
    bodyData: theirs ? { sharedNotebooks: group.id } : { notebooksOf: group.id },
  });
}

/** What an invitation offers, whatever its kind: its name, its colour and, for a group or a note, what it is. */
export function offered(invitation) {
  if (invitation.kind === 'group') return { name: invitation.group.name, color: invitation.group.color, what: t('invite.group') };
  if (invitation.kind === 'note') return { name: invitation.note.title || t('notes.untitled'), color: invitation.note.color, what: t('invite.note') };
  return { name: invitation.notebook.name, color: invitation.notebook.color, what: null };
}

/**
 * The invitations waiting for an answer, at the sidebar's top: the kit's cards (suite
 * invitation.js, docs/web-kit.md rule 10), with what each offers. Until one is accepted nothing of
 * it is seen: only what it is called and who offers it. Without signal they stay in sight with
 * their buttons greyed out and one line saying why: only the server takes the answer (drawn again
 * when the signal goes or comes back, main.js onSignal).
 */
export function invitationCards(app) {
  const waiting = state.invitations || [];
  if (!waiting.length) return [];
  return [kitInvitationCards(waiting.map((invitation) => {
    const thing = offered(invitation);
    return {
      from: invitation.owner, name: thing.name, color: colorOf(thing), what: thing.what, permission: invitation.permission,
      onAccept: () => app.acceptInvitation(invitation),
      onDecline: () => app.declineInvitation(invitation),
    };
  }), { offline: isOffline() })];
}

/* ---------------------------------- list ---------------------------------- */

/**
 * The list pane, built once. Its head is the kit's (shell.head): the view's name and its «…», with
 * ☰ where the sidebar isn't beside it. A new note is the frame's floating +, over the list at every
 * width (createShell's `create`), with room left for it under the last row (app.css .note-list).
 * The search is the kit's too, the sidebar's first line (shell.search): what is typed there comes
 * to search(), and the field keeps the focus while the rows change.
 */
export function createList(shell, app) {
  /** What the search field holds, told by the kit as every module's is (`onSearch`: a moment after the last key, at once with Enter). */
  const search = (text) => app.search(text);
  const rows = el('div', { class: 'note-list', role: 'list' });
  // A note picked up from the list goes to the notebook it is dropped on in the sidebar.
  const noteOf = (row) => state.notes.find((note) => String(note.id) === row.dataset.note);
  const notebookOf = (id) => state.notebooks.find((nb) => String(nb.id) === String(id));
  makeDraggable(rows, {
    items: '[data-note]',
    canDrag: (row) => {
      const note = noteOf(row);
      // A note shared on its own stays in its owner's notebook, which isn't among the person's.
      const notebook = note && notebookOf(note.notebook_id);
      return Boolean(notebook) && notebook.role !== 'view';
    },
    label: (row) => noteOf(row)?.title || t('notes.untitled'),
    check: (row, place) => {
      const note = noteOf(row);
      const target = notebookOf(place.dataset.notebook);
      if (!note || !target) return null;
      const name = notebookName(target);
      if (target.id === note.notebook_id) return { ok: false, text: t('notes.dropHere', { name }) };
      if (target.role === 'view') return { ok: false, text: t('notes.dropReadOnly', { name }) };
      return { ok: true, text: t('notes.dropTo', { name }) };
    },
    onDrop: (row, place) => {
      const note = noteOf(row);
      if (note) app.moveNoteTo(note, notebookOf(place.dataset.notebook).id);
    },
  });
  // The last row of a list with more notes on the server: when it comes into view the next page is asked for.
  const more = el('div', { class: 'note-list__more', 'aria-hidden': 'true' });
  const watcher = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((seen) => { if (seen.some((entry) => entry.isIntersecting)) app.loadMore(); },
      { root: shell.list, rootMargin: '0px 0px 400px 0px' })
    : null;
  const head = shell.head({});
  // The «…» goes straight into the kit's place for it, as in every module's head.
  const actions = head.element.querySelector('.kit-head__actions');
  // The trash's line of how long it keeps things: outside the list of rows, for a screen reader.
  const keeps = el('p', { class: 'kit-hint trash-keeps' });
  keeps.hidden = true;
  // A search's results under their heading with how many, as the kit's searchSection has it in
  // every module; hidden outside a search.
  const foundWord = el('span', { text: t('search.notes') });
  const foundCount = el('span', { class: 'kit-results__count' });
  const found = el('h2', { class: 'kit-group-title kit-results__title note-list__found', hidden: true }, foundWord, foundCount);
  clear(shell.list);
  shell.list.append(head.element, keeps, found, rows);

  function viewTitle() {
    const { view, id } = state.route;
    if (state.query.trim()) return searchTitle();
    if (view === 'notebook') return notebookName(state.notebooks.find((nb) => nb.id === id)) || t('nav.notebooks');
    if (view === 'tag') return `#${state.tags.find((tag) => tag.id === id)?.name ?? ''}`;
    return t(`nav.${view}`);
  }

  /**
   * The view's one button, «…», as every module's head has it. The trash's empties it, there only
   * while it holds something the person may delete for good (the server's count, store.js
   * purgeableOf, or else the rows it marks `can_purge`; their notebooks are all theirs); the
   * others' sort the list and, in a notebook, hold its options.
   */
  function headActions() {
    clear(actions);
    if (state.route.view === 'trash') {
      const own = state.trash?.purgeable;
      const mayEmpty = own ? own.notes + own.notebooks > 0
        : state.notes.some((note) => note.can_purge) || state.deletedNotebooks.length > 0;
      if (mayEmpty) {
        actions.append(moreButton([{ label: t('kit.trash.emptyAction'), iconName: 'trash', danger: true, onClick: () => app.emptyTrash() }]));
      }
      return;
    }
    actions.append(moreButton(listOptions));
  }

  /** The list's «…», read as it opens: a notebook's options (notebookOptions), the order alone for any other view. */
  function listOptions() {
    const { view, id } = state.route;
    return notebookOptions(app, view === 'notebook' ? state.notebooks.find((nb) => nb.id === id) : null);
  }

  function noteRow(note) {
    // A note shared on its own brings its notebook with it (store.js sharedNotes).
    const nb = state.notebooks.find((n) => n.id === note.notebook_id) || note.notebook;
    const showNotebook = state.route.view !== 'notebook' || state.query;
    // What is in the trash goes back with Restore, not by dragging.
    const carried = !(state.route.view === 'trash' && !state.query);
    // The note as Cronum Work's links name it (its id, never its #number): dropped on another
    // window's item, it links with it. Not one the server hasn't named yet, nor one in the trash.
    const ref = carried && !note.deleted_at && !isTempId(note.id) ? `notes:note:${note.id}` : null;
    const row = el('button', {
      type: 'button', class: 'note-row kit-list-row', role: 'listitem',
      'data-note': carried ? String(note.id) : null,
      'data-ref': ref, 'data-title': ref ? note.title || t('notes.untitled') : null,
      'aria-current': String(note.id) === String(state.route.note) ? 'true' : null,
      onClick: () => app.open(note.id),
    },
    el('span', { class: 'note-row__title' }, note.pinned ? icon('pin', { className: 'note-row__pin' }) : null,
      el('span', {}, state.query.trim() && note.title ? highlight(note.title, searchedWords(state.query)) : [note.title || t('notes.untitled')]),
      note.shared || note.owner ? icon('users', { className: 'note-row__shared' }) : null),
    note.snippet ? el('span', { class: 'note-row__text' }, ...snippetNodes(note.snippet))
      : note.excerpt ? el('span', { class: 'note-row__text', text: note.excerpt }) : null,
    el('span', { class: 'note-row__meta' },
      el('time', { datetime: note.deleted_at || note.updated_at, text: when(note.deleted_at || note.updated_at) }),
      showNotebook && nb ? el('span', { class: 'note-row__notebook' },
        el('span', { class: 'swatch', style: `background:${colorOf(nb)}` }), notebookName(nb)) : null,
      note.owner ? el('span', { text: t('notes.sharedBy', { name: note.owner.name }) }) : null,
      // In the trash, who sent it there (store.js summaryOf), as Tasks' trash says it.
      note.deleted_at && note.deleted_by?.name ? el('span', { text: t('trash.deletedBy', { name: note.deleted_by.name }) }) : null,
      ...(note.tags || []).slice(0, 3).map((tag) => el('span', { class: 'note-row__tag', text: `#${tag.name}` }))));
    noteSwipe(row, note, nb);
    return row;
  }

  /**
   * A finger across a note's row, as in every module (the kit's rowSwipe): to the left to the
   * trash, with Undo; to the right pinned or not, its words read as the swipe starts. The row is a
   * button and slides itself, the colour beside it. Only where its note's detail offers the same
   * (renderNote): a row doesn't say its role, so its notebook's stands for it, and it says who wrote
   * it (store.js serializeSummary), so whoever edits sends theirs to the trash from here as well as
   * the owner (deleteNote). One in the trash, or only to read, keeps the finger and does nothing.
   */
  function noteSwipe(row, note, nb) {
    const role = note.role || nb?.role;
    if (note.deleted_at || !role || role === 'view') return keepSwipe(row);
    return rowSwipe(row, {
      content: row,
      // For whoever edits, always: someone else's note says whom to ask, as the server would
      // (not_yours), instead of the swipe doing nothing.
      left: [trashAction(() => (mayTrash(note, role) ? app.trash(note) : tellNotYours(ownerNameOf(note, nb))))],
      right: () => [{ label: t(note.pinned ? 'notes.swipeUnpin' : 'notes.pin'), iconName: 'pin', tone: 'accent', run: () => app.togglePin(note) }],
    });
  }

  /**
   * The rows drawn last, by note, with what each showed: a row whose note shows the same is kept as
   * it is instead of built again. Every pause in typing redrew every row loaded, up to hundreds of
   * them, for the one whose words changed.
   */
  let drawn = new Map();
  function shownOf(note) {
    const nb = state.notebooks.find((n) => n.id === note.notebook_id) || note.notebook;
    return JSON.stringify([
      note.title, note.excerpt, note.snippet, note.pinned, note.shared, note.owner?.name, note.role, note.created_by?.id, note.deleted_by?.name,
      note.deleted_at, note.updated_at, when(note.deleted_at || note.updated_at), (note.tags || []).slice(0, 3).map((tag) => tag.name),
      nb ? [nb.id, notebookName(nb), colorOf(nb), nb.role] : null, String(note.id) === String(state.route.note),
      // The words searched too: the title marks them (highlight), and a row kept from «rec» kept
      // «Rec» marked once «receta» was typed.
      state.route.view, state.query.trim(), state.user?.id,
    ]);
  }
  function keptRows(notes) {
    const next = new Map();
    const out = notes.map((note) => {
      const key = String(note.id);
      const shown = shownOf(note);
      const was = drawn.get(key);
      const row = was && was.shown === shown ? was.row : noteRow(note);
      next.set(key, { shown, row });
      return row;
    });
    drawn = next;
    return out;
  }

  /**
   * A notebook in the trash: back with its Restore, or for good with its notes (asking first, as a
   * note's), never by a swipe, which does nothing on it.
   */
  function deletedNotebookRow(nb) {
    const row = el('div', { class: 'note-row note-row--static', role: 'listitem' },
      el('span', { class: 'note-row__title' }, icon('folder'), el('span', { text: notebookName(nb) })),
      el('span', { class: 'note-row__text', text: t('trash.notebookHolds', { n: nb.note_count }) }),
      el('span', { class: 'note-row__meta' },
        el('time', { datetime: nb.deleted_at, text: when(nb.deleted_at) }),
        el('button', { type: 'button', class: 'kit-link', text: t('kit.restore'), onClick: () => app.restoreNotebook(nb) }),
        nb.can_purge === false ? null
          : el('button', { type: 'button', class: 'kit-link kit-link--danger', text: t('kit.deleteForever'), onClick: () => app.purgeNotebook(nb) })));
    keepSwipe(row);
    return row;
  }

  function render() {
    head.setTitle(viewTitle());
    const field = shell.search;
    if (field && field.value !== state.query && document.activeElement !== field) field.value = state.query;
    headActions();
    // Drawn again whole, as the sidebar: the kit keeps it scrolled where it was, and leaves the
    // rows alone while one of them is carried to a notebook or swiped (redrawInPlace, drag.js).
    redrawInPlace(rows, () => {
      clear(rows);
      const trash = state.route.view === 'trash' && !state.query;
      if (trash) rows.append(...state.deletedNotebooks.map(deletedNotebookRow));
      rows.append(...keptRows(state.notes));
      const searching = Boolean(state.query.trim());
      found.hidden = !searching || !rows.childElementCount;
      foundCount.textContent = String(rows.childElementCount);
      // How long the trash keeps what it holds, above its rows, by the plan the server said (rule 20
      // of the kit's web-kit.md); an empty trash says it in its blank instead.
      const days = state.trash?.days;
      keeps.hidden = !trash || !rows.childElementCount || days === undefined;
      keeps.textContent = keeps.hidden ? '' : trashKeeps(days);
      // Nothing asked for yet (the start): the kit's loading place, never «no notes» while they come.
      if (!rows.childElementCount) rows.append(state.listFor ? emptyList() : blank({ loading: true }));
      watcher?.disconnect();
      if (state.hasMore && !state.query.trim()) {
        rows.append(more);
        watcher?.observe(more);
      }
    });
  }

  function emptyList() {
    // The kit's blank for a search, with Notes' own hint: its filters.
    if (state.query.trim()) return searchBlank(state.query, t('search.noneHint'));
    if (state.route.view === 'trash') {
      const days = state.trash?.days;
      return blank({ iconName: 'trash', title: t('trash.emptyTitle'), text: days === undefined ? null : trashKeeps(days) });
    }
    if (state.route.view === 'pinned') return blank({ iconName: 'pin', title: t('list.noPinned'), text: t('list.noPinnedHint') });
    if (state.route.view === 'shared') return blank({ iconName: 'users', title: t('list.noShared'), text: t('list.noSharedHint') });
    return blank({ iconName: 'notes', title: t('list.emptyTitle'), text: t('list.emptyHint'), action: { label: t('notes.new'), iconName: 'plus', onClick: () => app.create() } });
  }

  return {
    render,
    search,
    /** The list let go (Notes taken off the page): no search waiting, nothing watched. */
    destroy() {
      watcher?.disconnect();
    },
  };
}

/* ---------------------------------- note ---------------------------------- */

/** The editor of the note on screen: one at a time, let go when another note opens. */
let openEditor = null;

/**
 * In Cronum Work, what the open note is linked with in the other modules (the
 * kit's Linked row, suite-core links.js). One row for the detail, kept across
 * its redraws; on its own Notes never shows it, and a note not yet on the
 * server or in the trash has none.
 */
let linked = null;
let linkedRef = null;
function linkedRow(note) {
  linked ??= linksRow();
  const ref = note.deleted_at || isTempId(note.id) ? null : `notes:note:${note.id}`;
  if (ref !== linkedRef) {
    linkedRef = ref;
    linked.show(ref, note.title || '');
  } else linked.setTitle(note.title || '');
  return linked.element;
}

/** A link changed elsewhere (the live channel's `links`), or here: the row reads again if it is this note's. */
export function refreshLinks(events = null) {
  linked?.refresh(events);
}

/**
 * Notes' window put away in Cronum Work (main.js pause): the open note saved and its caret let go,
 * a drawing open over it no longer following the screen. resumeNote() takes the drawing up again.
 */
export function pauseNote() {
  openEditor?.blur();
  editorKit?.pauseDrawing();
}
export const resumeNote = () => editorKit?.resumeDrawing();
export const drawingOpen = () => Boolean(editorKit?.drawingOpen());
/** The drawing open goes as one that goes without an answer: what is on it held on the device, offered back (main.js onRoute). */
export const closeDrawing = () => editorKit?.closeDrawing();

/**
 * Notes taken off the page (main.js unmount): a drawing open goes, what is on it staying held on the
 * device for its note to offer back; the open note's editor goes, saving first, and so does its Linked row.
 */
export function forgetViews() {
  editorKit?.closeDrawing();
  openEditor?.destroy();
  openEditor = null;
  linked = null;
  linkedRef = null;
}

/**
 * Nothing open: on a computer, the right half says what to do. Without a button: «Nota nueva» is
 * the floating + already, and the list's own empty place when there are none (web-kit.md rule 14,
 * one such button per screen).
 */
export function renderNoNote(shell, app) {
  openEditor?.destroy();
  openEditor = null;
  clear(shell.detail);
  shell.detail.append(el('div', { class: 'note-none' },
    blank({ iconName: 'notes', title: t('notes.noneOpen'), text: t('notes.noneOpenHint') })));
}

/**
 * Whether this device can print a note (main.js print()). The print dialog is
 * the browser's, and an iPhone or iPad ignores it in a web app installed on its
 * home screen (`navigator.standalone`, also the top window's in a host's split
 * view); in the suite's phone app it needs the app to print, which it says with
 * a `print` capability (native.js). Elsewhere it opens.
 */
export function printable(win = globalThis.window) {
  if (inApp(win)) return can('print', win);
  let installed = Boolean(win?.navigator?.standalone);
  try { installed ||= Boolean(win?.top?.navigator?.standalone); } catch { /* another site's frame */ }
  return !installed;
}

/**
 * Whether the person may send a note to the trash: its owner, whoever wrote it, or one just made here
 * (store.js deleteNote). Anyone else who edits is told whose it is instead (tellNotYours).
 */
const mayTrash = (note, role) => role === 'owner' || isTempId(note.id) || note.created_by?.id === state.user?.id;
/** Whose a note is, by name: whoever shared it alone, else its notebook's owner (one shared with the person). */
const ownerNameOf = (note, nb) => note.owner?.name ?? nb?.owner?.name ?? '';

/**
 * The open note, in the editor: written straight away when it can be, locked
 * when it can't (read-only, in the trash). Returns what main.js needs to keep
 * it in step: the editor, and `update(note)` for a newer copy from the server.
 * `editing`: a new note, whose caret is put in it at once.
 */
export function renderNote(shell, note, app, { editing = false } = {}) {
  openEditor?.destroy();
  openEditor = null;
  clear(shell.detail);
  const notebookOf = () => state.notebooks.find((nb) => nb.id === note.notebook_id) || note.notebook;
  const trashed = Boolean(note.deleted_at);
  const canEdit = !trashed && note.role !== 'view';
  // A note shared on its own stays in its owner's notebook (store.js updateNote): whoever has it,
  // to edit or to read, may take a copy of it instead.
  const canMove = canEdit && !note.owner;
  // The trash for whoever edits: their own note goes, someone else's says whom to ask (noteOptions).
  const canTrash = canEdit;
  const saving = saveState(state.offline ? 'offline' : 'saved');
  /**
   * Where the note's saves stand, as the app last said (main.js saveBody, uploadFiles, back): what
   * shows again when typing comes to nothing to save, a letter typed and taken back before the pause.
   * Each key shows «Saving…», and only a save said otherwise: it stayed for good.
   */
  let standing = state.offline ? 'offline' : 'saved';
  const body = el('div', { class: 'note-body' });
  const foot = el('footer', { class: 'note-foot' });

  const pinButton = el('button', {
    type: 'button', class: 'kit-icon-btn', onClick: () => app.togglePin(note),
  }, icon('pin'));
  /** The pin as the note is: again after a change, here or from its row. */
  const paintPin = () => {
    const words = t(note.pinned ? 'notes.unpin' : 'notes.pin');
    pinButton.setAttribute('aria-pressed', String(Boolean(note.pinned)));
    pinButton.setAttribute('aria-label', words);
    pinButton.title = words;
  };
  paintPin();

  /**
   * The note's «…» (the kit's moreButton), read as it opens, in every module's order: the note's
   * own actions, sharing, its public page and, last and in red, the trash, at once with Undo
   * (main.js trash). Sharing and the public page wait until the server has named a new note.
   */
  function noteOptions() {
    const named = !trashed && !isTempId(note.id);
    return [
      { label: t('notes.tags'), iconName: 'tag', onClick: () => app.editTags(note) },
      canMove ? { label: t('notes.move'), iconName: 'folder', onClick: () => app.moveNote(note) } : null,
      named && note.owner ? { label: t('notes.takeCopy'), iconName: 'copy', onClick: () => app.takeCopy(note) } : null,
      { label: t('notes.history'), iconName: 'history', onClick: () => app.history(note) },
      { label: t('files.title'), iconName: 'clip', onClick: () => app.noteFiles(note) },
      { label: t('notes.download'), iconName: 'download', onClick: () => app.download(note) },
      printable() ? { label: t('notes.print'), iconName: 'print', onClick: () => app.print(note) } : null,
      state.templatesAllowed ? { label: t('templates.save'), iconName: 'copy', onClick: () => app.saveTemplate(note) } : null,
      // Its notebook's owner shares it on its own; whoever it was shared with sees who has it, and may leave it.
      named && (note.role === 'owner' || note.owner)
        ? { label: t(note.role === 'owner' ? 'kit.share.action' : 'kit.share.people'), iconName: 'users', onClick: () => app.shareNote(note) } : null,
      // A link anyone may open, read only: its notebook's owner turns it on (server public-page.js).
      named && note.role === 'owner' ? { label: t('kit.public.action'), iconName: 'globe', onClick: () => app.publicPage(note) } : null,
      'separator',
      canTrash ? {
        label: t('notes.delete'), iconName: 'trash', danger: true,
        onClick: () => (mayTrash(note, note.role) ? app.trash(note) : tellNotYours(ownerNameOf(note, notebookOf()))),
      } : null,
    ];
  }

  const notebookButton = el('button', {
    type: 'button', class: 'note-notebook', disabled: !canMove, title: canMove ? t('notes.move') : null,
    onClick: () => app.moveNote(note),
  });
  /** The notebook the note is in: again after a move. */
  const paintNotebook = () => {
    const notebook = notebookOf();
    notebookButton.replaceChildren(notebook?.is_inbox ? icon('inbox') : el('span', { class: 'swatch', style: `background:${colorOf(notebook)}` }),
      el('span', { text: notebookName(notebook) }));
  };
  paintNotebook();
  // The kit's head over a detail, the same in every module: ← on a phone, × last where the list is
  // beside it, both closing the note as Escape does (main.js onBack); no title of its own, the
  // note's first line is it; then its notebook, its pin and its «…».
  const head = shell.head({
    pane: 'detail', title: null,
    lead: [notebookButton, canEdit ? saving.node : null],
    actions: [canEdit ? pinButton : null, moreButton(noteOptions)],
  });

  const tags = el('div', { class: 'note-tags' });
  const paintTags = () => {
    clear(tags);
    for (const tag of note.tags || []) {
      tags.append(el('button', { type: 'button', class: 'kit-chip note-tag', text: `#${tag.name}`, onClick: () => app.go({ view: 'tag', id: tag.id }) }));
    }
  };

  const paintFoot = () => {
    clear(foot);
    const parts = [];
    if (note.number) parts.push(`#${note.number}`);
    if (note.updated_by?.name && note.updated_by.id !== state.user?.id) parts.push(t('notes.changedBy', { name: note.updated_by.name, when: when(note.updated_at) }));
    else parts.push(t('notes.changed', { when: when(note.updated_at) }));
    if (note.owner) parts.push(t('notes.sharedBy', { name: note.owner.name }));
    if (note.role === 'view') parts.push(t('notes.readOnly'));
    foot.textContent = parts.join(' · ');
  };

  const editor = createEditor({
    value: note.body,
    editable: canEdit,
    onChange: (text) => {
      // What "+ Link › Add to…" proposes is the title as it is now.
      linked?.setTitle(titleOf(text));
      return app.saveBody(note, text);
    },
    onInput: () => {
      saving.set('saving');
      paintStarters();
    },
    onSettled: () => saving.set(standing),
    toTasks: (text) => app.sendToTasks(note, text),
    // Pictures and PDFs, for whoever may write in it.
    onFiles: canEdit ? (files) => app.uploadFiles(note, files) : null,
    onDrawing: canEdit ? (file, options) => app.saveDrawing(note, file, options) : null,
    onDrawingAway: canEdit ? (stored, options) => app.placeDrawing(note, stored, options) : null,
    onSheet: canEdit ? (sheet) => app.holderOf(note, sheet) : null,
    onFileGone: canEdit ? (url, options) => app.dropNoteFile(note, url, options) : null,
  });
  openEditor = editor;
  if (editor.bar) head.element.append(editor.bar);
  body.append(editor.element);
  // In Cronum Work, for someone who uses Tasks there: "Send to Tasks" on a checkbox line.
  if (canEdit) app.usesTasks().then((on) => { if (openEditor === editor) editor.offerTasks(on); });
  const paintEmpty = () => {
    body.querySelector('.note-empty')?.remove();
    if (!canEdit && !note.body.trim()) body.append(el('p', { class: 'note-empty', text: t('notes.empty') }));
  };
  // A note with nothing written yet offers the templates to start from; the first word hides them.
  const starters = canEdit && state.templates.length ? el('div', { class: 'note-starters' },
    el('span', { class: 'note-starters__label', text: t('templates.start') }),
    ...state.templates.map((template) => el('button', {
      type: 'button', class: 'kit-chip note-tag note-starter', text: template.name,
      onClick: () => {
        editor.fill(withToday(template.body));
        paintStarters();
      },
    }))) : null;
  // Asked on every key: read off the document (editor.blank), never by writing the whole note out as Markdown.
  function paintStarters() {
    if (starters) starters.hidden = !editor.blank;
  }

  const trashBanner = trashed ? el('div', { class: 'kit-notice note-trashed' },
    el('span', { text: t('trash.noteIn') }),
    el('button', { type: 'button', class: 'kit-btn kit-btn--small', text: t('kit.restore'), onClick: () => app.restore(note) }),
    // For good only its owner: whoever edits it sends it here, and its owner can bring it back.
    note.role === 'owner' ? el('button', { type: 'button', class: 'kit-btn kit-btn--small kit-btn--danger-quiet', text: t('kit.deleteForever'), onClick: () => app.purge(note) }) : null) : null;

  // What it is linked with in the other modules of Cronum Work, under its tags.
  shell.detail.append(el('article', { class: 'note', 'aria-label': note.title || t('notes.untitled') },
    head.element, trashBanner, tags, linkedRow(note), starters, body, foot));
  paintTags();
  paintFoot();
  paintEmpty();
  paintStarters();
  if (editing && canEdit) editor.focus();

  return {
    note,
    editor,
    editing: canEdit,
    setSaving: (s) => {
      standing = s;
      saving.set(s);
    },
    /** A newer copy: its text replaces what is shown unless someone is writing here right now. */
    update(next, { force = false } = {}) {
      // `force`: the server's text wins (a conflict, a version brought back). A copy asked for
      // before the last save here and answered after it is older than what is shown: left.
      if (!force && next.version < note.version) return;
      const writingHere = !force && editor.pending;
      Object.assign(note, { ...next, body: writingHere ? note.body : next.body, version: writingHere ? note.version : next.version });
      paintPin();
      paintNotebook();
      paintTags();
      paintFoot();
      if (!writingHere) editor.setValue(note.body);
      paintEmpty();
      linkedRow(note);
    },
    /** The server named a new note: its links can be asked for now. */
    relink: () => linkedRow(note),
    title: () => titleOf(editor.value),
    flush: () => editor.flush(),
  };
}
