/**
 * Notes' start-up, routes and actions.
 *
 * The frame, sign-in, Settings, the live channel and the new-version notice
 * are the suite's web kit (/suite/); Notes draws its sidebar, list and note
 * inside (views.js). Routes live in the address's hash, so the phone's back
 * button works without the server knowing them:
 *
 *   #/all  #/pinned  #/shared  #/trash                  the list
 *   #/notebook/3  #/tag/4
 *   …/n/12                                              with a note open
 *   #/new                                               a new note (the icon's shortcut)
 *
 * Importing it does nothing: mount() draws Notes into a root and answers how to put it away,
 * on its own page (boot.js) or in a window of Cronum Work's one-document shell, whose routes
 * are the window's (place.js).
 */
import { el } from '../suite/dom.js';
import { t, loadLanguage, savedLanguage, listFormat, reportLanguage } from '../suite/i18n.js';
import { api, errorMessage, Offline, ApiError, SessionExpired } from '../suite/api.js';
import { createShell } from '../suite/shell.js';
import { signIn, signOut, confirmEmailFromLink } from '../suite/signin.js';
import { connectLive } from '../suite/live.js';
import { reportTimeZone } from '../suite/time-zone.js';
import { tidyAddress } from '../suite/update.js';
import { applyAppTheme, followSystemTheme, watchAppVersion } from '../suite/app-start.js';
import { toast, confirmDialog, deleteDialog, undoToast, menu, offlineBanner } from '../suite/ui.js';
import { moving, confirmGive } from '../suite/ownership.js';
import { at, BASE } from '../suite/base.js';
import { isTempId } from '../suite/outbox.js';
import { createConflictCopies } from './conflict-copies.js';
import { isDrawing, fileIdOf } from './kept-drawings.js';
import { mountOf } from '../suite/links.js';
import {
  state, ownGroups, subscribe, local, outbox, drawings, flush, loadNotebooks, loadTemplates, loadList, loadMore, loadNote, newNote, saveBody, changeNote,
  trashNote, discardNote, setOutboxHandlers, forgetDrafts, readStart, checkSignal, fromDevice, keptNote, forgetShown, openState, closeState,
  savedHere, showSaved, isOffline, queued, forgetDraft, realIdOf, drawingFor, dropInvitation, readEarly, dropEarly, startReads, markOffline,
  adoptQueue,
} from './state.js';
import { readAgain } from './notices.js';
import { keptCopy, claimCopy, drawable, whoOffline } from './device.js';
import { initSidebarDrag } from './sidebar-drag.js';
import {
  renderNav, createList, renderNote, renderNoNote, refreshLinks, when, notebookName, today, offered, loadEditor,
  pauseNote, resumeNote, drawingOpen, closeDrawing, forgetViews,
} from './views.js';
import {
  notebookDialog, groupDialog, groupPickDialog, tagsDialog, moveDialog, historyDialog, shareDialog, filesDialog, templateDialog,
  publicDialog,
} from './dialogs.js';
import { prepare, fileAt, linkFiles } from './files.js';
import { fileSize, uploadLimit } from '../suite/images.js';
import { safeFileName, frontMatter, withFiles, zip } from './export.js';
import { renderMarkdown } from '../suite/markdown.js';
import { place, placeIn, placeGone } from './place.js';

const APP = { id: 'notes', name: 'Notes', icon: '/icons/favicon.svg?v=1' };

// In Cronum Work, another module's Settings may send the person here, to one of Notes' sections
// (`?settings=`): read off the address on mount, opened once the server has said who it is and
// what this installation is (state.config, which says it is Cronum Work).
// Settings (theirs and the kit's, ~140 KB) load only when they open, so only then is the kit's read.
let askedSettings = null;

/** A section of Settings, as the kit names them (suite settings.js): never more than a word of the address. */
const SECTION = /^[a-z][a-z0-9-]{0,40}$/;
/** The section of Settings a route of Notes asks for (`?settings=templates#/all`), or null. */
function sectionOf(route) {
  const text = String(route || '');
  const head = text.slice(0, text.indexOf('#') < 0 ? text.length : text.indexOf('#'));
  const id = head.startsWith('?') ? new URLSearchParams(head).get('settings') : null;
  return id && SECTION.test(id) ? id : null;
}

let shell = null;
let list = null;
let live = null;
let updates = null;
/** The open note: what renderNote() returned. */
let current = null;
/** The open note if it is `note` (its own copy, or the list's from its row), else null. */
const openAs = (note) => (current && String(current.note.id) === String(note.id) ? current : null);
/** The next note opened starts in the editor (a new one). */
let openEditing = false;
/** A save the server hasn't confirmed after this long says it is kept on the device. */
const SLOW_SAVE_MS = 1200;
/** How long printing waits for a note's pictures still loading. */
const PRINT_WAIT_MS = 3000;
/** Drawn from this device's copy, the server not asked yet who is signed in (start, device.js). */
let unconfirmed = false;
/** The templates asked on start: a note opened with the app waits for them, to offer them. */
let templatesReady = Promise.resolve();
/** Every listener, timer and watcher of one mount goes with unmount(), through this one signal. */
let listening = null;
/** The routes watched, apart: what was drawn from the device's copy and undrawn stops watching them. */
let routing = null;
/** Its window put away in Cronum Work (pause): live notices wait for resume() instead of drawing. */
let paused = false;
let missed = false;
/** The editor asked for when the browser is idle, after the start: not asked if Notes goes before. */
let idleAsk = null;

/* ---------------------------------- theme --------------------------------- */

/**
 * `data-theme` resolved to light or dark, and the choice saved for the next start (theme.js), the
 * kit's way (app-start.js). In Cronum Work's shell the page's theme is the shell's, the same for
 * every window: one chosen in Notes' Settings is told to it, when it is another than the shell's.
 * The account's own Notes applies only on its own page: in a window the shell has it already, and
 * the copy's may be older than the shell's.
 */
const applyTheme = (theme) => applyAppTheme('notes', theme, { embedded: place.embedded, services: place.services, ifOther: true });

/* --------------------------------- routes --------------------------------- */

const ROUTE = /^#\/(all|pinned|shared|trash|notebook\/(\d+)|tag\/(\d+))?(?:\/n\/([\w-]+))?\/?$/;

function parseHash() {
  if (/^#\/new\/?$/.test(place.hash)) return { create: true };
  const match = place.hash.match(ROUTE);
  if (!match) return { view: 'all', id: null, note: null };
  const [, where = 'all', notebook, tag, note = null] = match;
  if (notebook) return { view: 'notebook', id: Number(notebook), note };
  if (tag) return { view: 'tag', id: Number(tag), note };
  return { view: where, id: null, note };
}

function hashFor({ view = 'all', id = null, note = null }) {
  const base = view === 'notebook' || view === 'tag' ? `#/${view}/${id}` : `#/${view}`;
  return note ? `${base}/n/${note}` : base;
}

const sameRoute = (a, b) => a.view === b.view && (a.id ?? null) === (b.id ?? null);

/**
 * A drawing's sheet open over the note, and the route moves on (Back in the phone app is a step back
 * in the history, and nothing turned it into the sheet's own cancel): the note closed under the
 * sheet, whose «Done» then went up to the note's Files and nowhere in its text. Now the sheet goes,
 * as one that goes without an answer does (its strokes held on the
 * device and offered back at once), and the note stays where it was, its route a step forward again.
 * → whether it was so.
 */
function backFromSheet(next) {
  if (!current || !drawingOpen()) return false;
  if (!next.create && sameRoute(next, state.route) && String(next.note ?? '') === String(current.note.id)) return false;
  closeDrawing();
  place.hash = hashFor({ ...state.route, note: current.note.id });
  offerHeldDrawings();
  return true;
}

async function onRoute() {
  const next = parseHash();
  if (backFromSheet(next)) return;
  if (next.create) {
    // The icon's "New note" opening the app comes before any list: then it is made in all notes.
    place.replace(hashFor({ ...(state.route.view ? state.route : { view: 'all' }), note: null }));
    await app.create();
    return;
  }
  const listChanged = !sameRoute(next, state.route);
  const noteChanged = String(next.note ?? '') !== String(state.route.note ?? '');
  if (noteChanged) await leaveNote();
  state.route = next;
  if (listChanged) {
    state.query = '';
    // Another list starts at its top: the rows keep their place only while it stays the same.
    shell.list.scrollTop = 0;
    await loadList().catch(failed);
  } else {
    list.render();
  }
  renderNav(shell, app);
  if (noteChanged || !current) await showNote(next.note);
}

/** The window's name in Cronum Work: the open note's first line, or the app's. */
const windowTitle = () => (current ? current.title() || t('notes.untitled') : APP.name);
let titled = null;

/**
 * The window's name changed, once the note is on screen (or none is): the shell's tab follows. It
 * asked when the route moved, before the note came, and stayed one note behind.
 */
function retitle() {
  const title = windowTitle();
  if (title === titled) return;
  titled = title;
  place.retitle();
}

/**
 * Leaving a note: what is being written is saved; a new note left empty goes,
 * unless it was just sent to the trash (it is already gone, and undo brings it back),
 * or a drawing is on its way into it: open on its sheet, kept on this device without a
 * signal, or held from a sheet that went without an answer. The drawing is what it holds.
 */
async function leaveNote() {
  if (!current) return;
  const { note } = current;
  const drawing = drawingOpen();
  current.flush();
  current = null;
  retitle();
  if (note.fresh && !note.deleted_at && !note.body.trim() && !drawing && !(await drawingFor(note.id))) {
    await discardNote(note);
    await refresh();
  }
}

async function showNote(id) {
  if (!id) {
    current = null;
    renderNoNote(shell, app);
    shell.showList();
    retitle();
    return;
  }
  let note = null;
  try {
    // The server slower than the device's copy: its note replaces the copy when it comes.
    [note] = await Promise.all([
      loadNote(id, { onLate: (fresh) => { if (fresh && current && String(current.note.id) === String(fresh.id)) current.update(fresh); } }),
      templatesReady,
      loadEditor(),
    ]);
  } catch (err) {
    failed(err);
  }
  // Another note was opened while this one came: a slow answer drew it under the other's address
  // and its row marked. Its own id, or the real one it got, only.
  const asked = String(state.route.note ?? '');
  if (asked !== String(id) && asked !== String(note?.id ?? '')) return;
  if (!note) {
    // Without a signal only this device's copy can say: a note it hasn't kept isn't gone.
    toast(t(isOffline() ? 'notes.notOnDevice' : 'notes.notFound'), { error: true });
    app.closeNote();
    return;
  }
  // A note made offline that the server made while Notes was away: its route by its own id now.
  if (String(note.id) !== String(id) && String(state.route.note ?? '') === String(id)) {
    state.route = { ...state.route, note: String(note.id) };
    place.replace(hashFor(state.route));
  }
  current = renderNote(shell, { ...note }, app, { editing: openEditing });
  openEditing = false;
  shell.showDetail();
  list.render();
  retitle();
  // What the server wouldn't take of this note, still on this device.
  for (const [key, kept] of await drawings.refusedIn(note.id).catch(() => [])) {
    if (key !== reopening) offerRefused(key, kept);
    else if (current?.editing) current.editor.drawAgain(kept, () => drawings.forget(key));
  }
  reopening = null;
  await offerHeldDrawings();
}

/** What sheets that went without an answer left of the open note, still on this device. */
async function offerHeldDrawings() {
  if (!current) return;
  for (const [key, kept] of await drawings.heldIn(current.note.id).catch(() => [])) offerHeld(key, kept);
}

/* ---------------------------------- data ---------------------------------- */

/**
 * One's own notebook put in a group someone else shares with one becomes that
 * group's owner's (store.js giveNotebookToGroup): asked first, with a red button, as
 * it can't be taken back by the person alone. Anywhere else it is only placed. → whether to go on.
 */
function mayGive(notebook, groupId) {
  const group = state.groups.find((g) => g.id === groupId);
  if (!group?.shared_with_me || notebook.owner) return Promise.resolve(true);
  const owner = group.owner?.name || '';
  return confirmDialog(t('groups.giveConfirm', { name: notebookName(notebook), owner, group: group.name }), {
    title: t('groups.giveTitle', { owner }), confirm: t('groups.give'),
    // Its shares and its notes' go with it (they were the person's to give): those they reached lose them, unless the group brings it.
    detail: notebook.shared || notebook.notes_shared ? t('groups.giveUnshares') : null,
  });
}

const failed = (err) => {
  // Drawn from the copy, a session that has ended says so once, with the sign-in: not on every read.
  if (err instanceof Offline || (unconfirmed && err instanceof SessionExpired)) return;
  toast(errorMessage(err), { error: true });
};

/** A file made in the page, downloaded under a name. */
function saveAs(name, blob) {
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: name });
  place.root.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Sidebar and list again (counts, titles, order). Right after a move to another list (app.go: the
 * route is set, onRoute comes after), that list loads with the move: the one left isn't asked for
 * again, which a notebook just deleted would answer with a 404.
 */
async function refresh() {
  const moving = !sameRoute(parseHash(), state.route);
  const [notebooks, listed] = await Promise.allSettled([loadNotebooks(), moving ? null : loadList()]);
  if (notebooks.status === 'rejected') {
    failed(notebooks.reason);
    return;
  }
  // The list of a notebook just lost fails to load: not worth a word, it is left.
  if (leaveLost()) return;
  if (listed.status === 'rejected') failed(listed.reason);
}

/**
 * A notebook the person no longer has (they left it, or its owner took it back
 * or deleted it): what was open of it closes, rather than failing on every read.
 * → whether something closed.
 */
function leaveLost() {
  if (state.offline) return false;
  const has = (id) => state.notebooks.some((nb) => nb.id === id);
  if (state.route.view === 'notebook' && !has(state.route.id)) {
    app.go({ view: 'all' });
    return true;
  }
  // A note shared on its own is not in any notebook of the person's: it is read again instead.
  if (current && !isTempId(current.note.id) && !current.note.deleted_at && !current.note.owner && !has(current.note.notebook_id)) {
    app.closeNote();
    return true;
  }
  return false;
}

/**
 * An invitation answered without signal: only the server takes the answer, so nothing is tried and
 * the sidebar is drawn again, its buttons greyed out (views.js invitationCards). → whether it was.
 */
function answerOffline() {
  if (!isOffline()) return false;
  toast(t('kit.offline.actions'), { error: true });
  if (shell) renderNav(shell, app);
  return true;
}

/**
 * An invitation gone meanwhile (taken back, or what it offered deleted or in the trash: 404): its
 * card leaves the sidebar at once, saying so, instead of staying there to be pressed again. → whether it was.
 */
function invitationGone(err, invitation) {
  if (!(err instanceof ApiError) || err.status !== 404) return false;
  dropInvitation(invitation);
  toast(t('errors.no_pending_invitation'), { error: true });
  return true;
}

/** The list alone again: a note's text changed somewhere, which changes nothing in the sidebar. */
async function refreshList() {
  try {
    await loadList();
  } catch (err) {
    if (!leaveLost()) failed(err);
  }
}

let soon = null;
/** Whether the refresh on its way reads the sidebar too, or only the list (`listOnly` every time it was asked). */
let soonNav = false;
/** The same, a moment later: many changes in a row reload once. Put away, once it is back (resume). */
function refreshSoon({ listOnly = false } = {}) {
  if (!listOnly) soonNav = true;
  clearTimeout(soon);
  // A save finished after Notes was taken off the page: nothing to draw.
  if (!listening || listening.signal.aborted) return;
  if (paused) {
    missed = true;
    return;
  }
  soon = setTimeout(() => {
    soon = null;
    const nav = soonNav;
    soonNav = false;
    if (nav) refresh();
    else refreshList();
  }, 400);
}

/**
 * The open note again from the server, unless someone is writing it here.
 * `start`: the note drawn from the device's copy on start, which the person
 * may no longer have: then it closes, as when it is opened.
 */
async function reloadCurrent({ start = false } = {}) {
  if (!current || String(current.note.id).startsWith('tmp-')) return;
  const id = String(current.note.id);
  const still = () => current && String(current.note.id) === id;
  try {
    // A server slower than the copy: its note comes later, over the copy, while it is still open.
    const fresh = await loadNote(id, { onLate: (late) => { if (late && still()) current.update(late); } });
    if (fresh && still()) current.update(fresh);
  } catch (err) {
    if (start && still() && err instanceof ApiError && (err.status === 404 || err.status === 403)) {
      toast(t('notes.notFound'), { error: true });
      app.closeNote();
      return;
    }
    failed(err);
  }
}

/** "Meeting (conflict copy, 5 Oct 14:02)": the first line says what it is (`what`: its text's key). */
function conflictText(body, what = 'conflict.copy') {
  const lines = String(body).split('\n');
  const first = lines.findIndex((l) => l.trim());
  const suffix = ` (${t(what, { when: when(new Date().toISOString()) })})`;
  if (first < 0) return t(what, { when: when(new Date().toISOString()) });
  lines[first] = lines[first].replace(/\s*$/, suffix);
  return lines.join('\n');
}

/**
 * The texts the server refused for good (403, 404: the note gone, or no longer the person's to
 * write in), each kept in a note of their Inbox, "Meeting (not saved, 5 Oct 14:02)", with a notice
 * and a way to open it; later saves of the same chain go to that copy (conflict-copies.js). They
 * went with a notice only, and the note said "Saved" right after.
 */
let droppedError = null;
const droppedCopies = createConflictCopies({
  make: (notebookId, body) => newNote({ body }),
  update: (id, body, version) => outbox.add({ method: 'PATCH', path: `/api/notes/${id}`, body: { body, version } }),
  told: (copy) => toast(t('dropped.copied', { reason: errorMessage(droppedError) }), {
    error: true, action: { label: t('conflict.open'), onClick: () => app.open(copy.id) }, duration: 10000,
  }),
});
/** The notes a save of which was just refused: the save waiting on it says so, not "Saved" (app.saveBody). */
const refusedSaves = new Set();
/** A queued change that is a note's text, and its note's id; null for any other. */
const textSave = (op) => (op?.method === 'PATCH' && typeof op.body?.body === 'string' ? /^\/api\/notes\/([^/]+)$/.exec(op.path)?.[1] ?? null : null);

/** The conflict copies of this run: later saves of the same text go to its copy (conflict-copies.js). */
const conflictCopies = createConflictCopies({
  make: (notebookId, body) => newNote({ notebookId, body }),
  update: (id, body, version) => outbox.add({ method: 'PATCH', path: `/api/notes/${id}`, body: { body, version } }),
  told: (copy) => toast(t('conflict.copied'), { action: { label: t('conflict.open'), onClick: () => app.open(copy.id) }, duration: 10000 }),
});

/** How long a drawing's upload is waited for, the sheet open, before it counts as no signal and stays on the device. */
const DRAWING_WAIT_MS = 45_000;

/** The refused drawing to open when its note comes up (app.openRefusedDrawing). */
let reopening = null;

/** A drawing kept here that the server wouldn't take: said, with a way back to it. */
function offerRefused(key, kept, reason = null) {
  toast(reason ? t('drawing.refused', { reason }) : t('drawing.waiting'), {
    error: true,
    duration: 15000,
    action: { label: t('drawing.openAgain'), onClick: () => app.openRefusedDrawing(key, kept) },
  });
}

/** A drawing left half done: said each time its note opens, until it is done or left on its sheet. */
function offerHeld(key, kept) {
  if (!current?.editing || drawingOpen()) return;
  toast(t('drawing.held'), {
    duration: 15000,
    action: { label: t('drawing.goOn'), onClick: () => app.goOnDrawing(key, kept) },
  });
}

/** What the outbox says (state.js), handed to it on mount. */
const outboxHandlers = {
  async onConflict({ op, error }) {
    // The note was already made and has left our reach: nothing to keep, nothing to show.
    if (error?.code === 'client_ref_taken') { refreshSoon(); return; }
    const theirs = error?.data?.note;
    const mine = op.body?.body;
    if (!theirs || mine === undefined) return;
    const open = current && String(current.note.id) === String(theirs.id) ? current : null;
    if (open) {
      // What was typed since the last pause is saved before their text replaces it: it starts from a
      // version the server no longer has, so it gets its own 409 after this one and goes to the same
      // copy (it was wiped, and Ctrl+Z can't bring back a text set from the server). The
      // save is made at once, its text and version taken, and only its outbox.add is waited for
      // below: the rest of it waits for this queue to finish, and this queue for this handler.
      open.flush();
      open.update(theirs, { force: true });
    }
    // The server's text is the note's now, and this one goes to the copy: its draft would paint it over theirs.
    forgetDraft(theirs.id);
    await conflictCopies.keep({
      noteId: theirs.id, notebookId: theirs.notebook_id, version: op.body.version, queuedAt: op.ts, text: () => conflictText(mine),
    });
    await queued();
    refreshSoon();
  },
  async onDropped({ op, error }) {
    // Said here why: not among the changes the banner says arrived.
    signalBanner?.dropped();
    const key = isDrawing(op) ? await drawings.refused(op, error).catch(() => null) : null;
    const noteId = key ? null : textSave(op);
    if (key) offerRefused(key, null, errorMessage(error));
    else if (noteId) {
      refusedSaves.add(String(noteId));
      if (current && String(current.note.id) === String(noteId)) current.setSaving('error');
      droppedError = error;
      await droppedCopies.keep({
        noteId, notebookId: null, version: op.body.version, queuedAt: op.ts, text: () => conflictText(op.body.body, 'dropped.copy'),
      });
    } else toast(t('kit.offline.dropped', { reason: errorMessage(error) }), { error: true });
    refreshSoon();
  },
  isOpen: (noteId) => Boolean(current?.editing) && String(current.note.id) === String(noteId),
  /** Everything waiting went, sent again later (state.js retryLater): the open note says it is saved. */
  onSent() {
    if (current?.editing && !current.editor?.pending && !refusedSaves.has(String(current.note.id))) current.setSaving('saved');
  },
  onDrawing(noteId, stored, kept) {
    return Boolean(current?.editing) && String(current.note.id) === String(noteId) && current.editor.putDrawing(stored, kept.data, kept.was);
  },
  onCount(n) {
    state.pending = n;
    paintOffline();
  },
  // What this device keeps of it (its draft, its sheets' strokes) already follows it (state.js madeReal).
  onCreated({ tempId, id, answer }) {
    conflictCopies.created(tempId, id);
    droppedCopies.created(tempId, id);
    if (current && current.note.id === tempId) {
      current.note.id = id;
      current.note.number = answer?.number ?? current.note.number;
      state.route = { ...state.route, note: String(id) };
      place.replace(hashFor(state.route));
      current.relink();
    }
    refreshSoon();
  },
};

/**
 * Without a signal, the kit's banner (offlineBanner, the same in every module): at once when the
 * browser says the signal went, changes waiting or not, as what is read may be old; with how many
 * wait and "Try again", which asks the server now. Back online, how many are being sent, and a
 * notice once they all arrived. Made on mounting, gone on putting Notes away.
 */
let signalBanner = null;
function paintOffline(again = false) {
  signalBanner?.paint(again);
}
function watchOffline(signal) {
  signalBanner = offlineBanner({
    shell: () => shell,
    pending: () => state.pending || 0,
    offline: () => state.offline,
    retry: () => checkSignal(),
    announce: true,
  });
  signal.addEventListener('abort', () => { signalBanner?.stop(); signalBanner = null; });
}
/** The signal is back: what waits goes, and what is shown is asked for again. */
async function back() {
  const sent = await flush({ force: true });
  if (sent && current?.editing && !current.editor?.pending) current.setSaving('saved');
  paintOffline();
  refresh();
  reloadCurrent();
}

/** The signal lost or back, as state.js finds out. */
function onSignal(what) {
  if (what !== 'offline') return;
  paintOffline();
  // The invitations' buttons greyed out, or not any more (views.js invitationCards).
  if (shell) renderNav(shell, app);
  if (!state.offline && shell) back();
}

/** The browser says the signal is gone: the banner, and the invitations' buttons greyed out. */
function onOfflineEvent() {
  paintOffline();
  if (shell) renderNav(shell, app);
}

/** The browser thinks the signal is back: the server is asked; if it answers, back() follows. */
function onOnline() {
  if (state.offline) checkSignal();
  else {
    if (shell) renderNav(shell, app);
    back();
  }
}

/* ------------------------------ Cronum Work ------------------------------- */

/** Tasks, as the host lists it, when this person uses it: asked once, and again when their modules change. */
let tasksHere = null;
async function onModules() {
  tasksHere = null;
  const on = await app.usesTasks();
  current?.editor.offerTasks(on);
}

/* --------------------------------- actions -------------------------------- */

/** What the views call. */
const app = {
  /** The next page of the list, when its last row comes into view (state.js loadMore). */
  loadMore: () => loadMore(),

  go(target) {
    const hash = hashFor({ ...target, note: null });
    const searching = Boolean(state.query);
    state.query = '';
    if (place.hash !== hash) place.hash = hash;
    else if (searching) app.search('');
  },
  open(id) {
    place.hash = hashFor({ ...state.route, note: id });
  },
  closeNote() {
    place.hash = hashFor({ ...state.route, note: null });
  },

  async create() {
    const { view, id } = state.route;
    const here = view === 'notebook' ? state.notebooks.find((nb) => nb.id === id) : null;
    const draft = await newNote({ notebookId: here && here.role !== 'view' ? here.id : null });
    openEditing = true;
    // A new note shows where it was made, or in "All notes" when that is a view it can't be in.
    const route = !view || ['trash', 'tag', 'shared'].includes(view) ? { view: 'all' } : state.route;
    state.query = '';
    place.hash = hashFor({ ...route, note: draft.id });
    refreshSoon();
  },

  async saveBody(note, text) {
    current?.setSaving('saving');
    // Kept on the device at once: a server slow to answer is not "Saving…" all that time.
    const slow = setTimeout(() => { if (current?.note === note) current.setSaving('local'); }, SLOW_SAVE_MS);
    const sent = await saveBody(note, text);
    clearTimeout(slow);
    // Refused for good on the way (onDropped): not saved, whatever the queue being empty says.
    const refused = refusedSaves.delete(String(note.id));
    if (current?.note === note) {
      current.setSaving(refused ? 'error' : sent ? 'saved' : state.offline ? 'offline' : 'local');
      // Its first line may be another: the tab's name follows.
      retitle();
      if (!current.editing) current.update({ ...note });
    }
    // Saved: its row in the list shows it by itself, and its notice coming back reads nothing (notices.js).
    if (!(sent && showSaved(note))) refreshSoon({ listOnly: true });
  },

  /** Pinned or not, from its detail or its row (a swipe): the note open shows it if it is that one. */
  async togglePin(note) {
    await changeNote(note, { pinned: !note.pinned });
    // From the row it is the list's copy: the one open, if it is open, is another.
    const open = openAs(note);
    open?.update({ ...open.note, pinned: note.pinned });
    refresh();
  },

  /**
   * To the trash without a question (it comes back from there): the notice's Undo restores it. From
   * its detail, or its row (a swipe): the note closes, and opens again on Undo, only if it was open.
   */
  async trash(note) {
    const open = openAs(note);
    open?.flush();
    note.deleted_at = new Date().toISOString();
    // Not one left empty that leaving it would throw away (leaveNote): Undo brings it back.
    if (open) open.note.deleted_at = note.deleted_at;
    await trashNote(note);
    if (open) app.closeNote();
    undoToast(t('kit.trash.moved', { name: note.title || t('notes.untitled') }), async () => {
      await outbox.add({ method: 'POST', path: `/api/notes/${note.id}/restore` });
      await flush();
      refresh();
      if (open) app.open(note.id);
    });
    refresh();
  },

  /** Out of the trash, saying so (rule 20 of the kit's web-kit.md), and open where it lives again. */
  async restore(note) {
    await outbox.add({ method: 'POST', path: `/api/notes/${note.id}/restore` });
    await flush();
    await refresh();
    place.hash = hashFor({ view: 'notebook', id: note.notebook_id, note: note.id });
    toast(t('kit.trash.restored', { name: note.title || t('notes.untitled') }));
  },

  /** Out of the trash for good, which can't come back: asked first, naming it, and said once done. */
  async purge(note) {
    const name = note.title || t('notes.untitled');
    if (!await deleteDialog(name, { detail: `${t('trash.purgeConfirm')} ${t('kit.cantUndo')}` })) return;
    await outbox.add({ method: 'DELETE', path: `/api/trash/notes/${note.id}` });
    await flush();
    app.closeNote();
    refresh();
    toast(t('kit.trash.deleted', { name }));
  },

  /**
   * What is the person's in the trash, for good: with no one thing to name, the question says what
   * goes, counted by the server (store.js purgeableOf), and that what others threw away from the
   * notebooks shared with them stays, as Tasks' says it.
   */
  async emptyTrash() {
    const own = state.trash.purgeable
      || { notes: state.notes.filter((note) => note.can_purge).length, notebooks: state.deletedNotebooks.length };
    const n = own.notes + own.notebooks;
    const what = listFormat({ style: 'long', type: 'conjunction' }).format([
      ...(own.notes ? [t('kit.usage.counted.notes', { n: own.notes })] : []),
      ...(own.notebooks ? [t('kit.usage.counted.notebooks', { n: own.notebooks })] : []),
    ]);
    const kept = state.notes.some((note) => note.can_purge === false);
    const detail = [t('trash.emptyDetail', { n, what }), kept ? t('trash.emptyKeepsShared') : null, t('kit.cantUndo')]
      .filter(Boolean).join(' ');
    if (!await deleteDialog(null, { title: t('kit.trash.emptyAsk'), confirm: t('kit.trash.emptyConfirm'), detail })) return;
    try {
      const { removed } = await api.delete('/api/trash');
      app.closeNote();
      refresh();
      toast(t('kit.trash.emptied', { n: (removed?.notes || 0) + (removed?.notebooks || 0) }));
    } catch (err) {
      failed(err);
    }
  },

  /** A new notebook, in a group when it is made from that group's menu. */
  async newNotebook({ groupId = null } = {}) {
    const notebook = await notebookDialog(null, { groupId });
    if (!notebook) return;
    await loadNotebooks();
    app.go({ view: 'notebook', id: notebook.id });
  },

  /** A new group of notebooks. → the group, or null. */
  async newGroup() {
    const group = await groupDialog();
    if (group) await loadNotebooks().catch(failed);
    return group;
  },

  /**
   * What a group's name offers (views.js groupBlock), in the order of every module's «…»: edit it,
   * a notebook in it (its one way: the group has no + of its own), its place among the others,
   * share it, and delete it last. Of a group someone shares with the person: who has it, and
   * leaving it.
   */
  groupMenu(anchor, group) {
    if (group.shared_with_me) {
      menu(anchor, [
        { label: t('kit.share.people'), iconName: 'users', onClick: () => app.shareGroup(group) },
        'separator',
        { label: t('groups.leave'), iconName: 'logout', danger: true, onClick: () => app.leaveGroup(group) },
      ]);
      return;
    }
    const own = ownGroups();
    const place = own.findIndex((g) => g.id === group.id);
    menu(anchor, [
      { label: t('kit.group.edit'), iconName: 'edit', onClick: () => app.editGroup(group) },
      { label: t('groups.newNotebookIn', { name: group.name }), iconName: 'plus', onClick: () => app.newNotebook({ groupId: group.id }) },
      place > 0 ? { label: t('kit.moveUp'), iconName: 'sort', onClick: () => app.moveGroup(group, -1) } : null,
      place < own.length - 1 ? { label: t('kit.moveDown'), iconName: 'sort', onClick: () => app.moveGroup(group, 1) } : null,
      { label: t('kit.share.action'), iconName: 'users', onClick: () => app.shareGroup(group) },
      'separator',
      { label: t('kit.group.delete'), iconName: 'trash', danger: true, onClick: () => app.deleteGroup(group) },
    ]);
  },

  async editGroup(group) {
    if (await groupDialog(group)) await loadNotebooks().catch(failed);
  },

  /** One place up (-1) or down (1) among the person's groups. */
  async moveGroup(group, step) {
    const ids = ownGroups().map((g) => g.id);
    const from = ids.indexOf(group.id);
    const to = from + step;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    await app.orderGroups(ids);
  },

  /** The person's groups in this order (dragged in the sidebar, or one place up or down). */
  async orderGroups(ids) {
    try {
      await api.post('/api/notebook-groups/reorder', { ids });
    } catch (err) {
      failed(err);
    }
    // The sidebar as the server has it, also when it said no: a drag already moved it on screen.
    await loadNotebooks().catch(() => {});
  },

  /**
   * Where a notebook was dragged in the sidebar: into a group or out of them
   * (`groupId`), and the order of one's own notebooks (`order`) when it changed.
   */
  async placeNotebook(notebook, { groupId = null, order = null } = {}) {
    if (!notebook) return;
    if (!await mayGive(notebook, groupId)) {
      await loadNotebooks().catch(() => {});
      return;
    }
    try {
      if (order) await api.post('/api/notebooks/reorder', { ids: order });
      if (groupId !== (notebook.group_id ?? null)) await api.patch(`/api/notebooks/${notebook.id}`, { group_id: groupId });
    } catch (err) {
      failed(err);
    }
    await loadNotebooks().catch(() => {});
  },

  /**
   * The group goes for good, and its own notebooks to the trash with their notes: asked first, as
   * the group can't come back, saying what goes to the trash.
   */
  async deleteGroup(group) {
    const n = state.notebooks.filter((nb) => nb.group_id === group.id && nb.role === 'owner' && !nb.is_inbox).length;
    if (!await deleteDialog(group.name, { detail: n ? t('groups.deleteConfirm', { n }) : null })) return;
    try {
      await api.delete(`/api/notebook-groups/${group.id}`);
      await loadNotebooks();
      if (n) {
        app.go({ view: 'all' });
        refresh();
      }
    } catch (err) {
      failed(err);
    }
  },

  /** The group the person keeps a notebook in (theirs or shared with them), or a new one for it. */
  async chooseGroup(notebook) {
    const picked = await groupPickDialog(notebook);
    if (!picked) return;
    let { groupId } = picked;
    if (groupId === 'new') {
      const group = await groupDialog();
      if (!group) return;
      groupId = group.id;
    }
    if (groupId === (notebook.group_id ?? null)) return;
    if (!await mayGive(notebook, groupId)) return;
    try {
      await api.patch(`/api/notebooks/${notebook.id}`, { group_id: groupId });
      await loadNotebooks();
      const group = state.groups.find((g) => g.id === groupId);
      toast(group ? t('groups.movedTo', { name: notebookName(notebook), group: group.name }) : t('groups.movedOut', { name: notebookName(notebook) }));
    } catch (err) {
      failed(err);
    }
  },

  async editNotebook(notebook) {
    if (await notebookDialog(notebook)) refresh();
  },

  /** Who has a notebook: its owner shares it from here, anyone else may leave it. */
  async shareNotebook(notebook) {
    const outcome = await shareDialog(notebook);
    if (outcome === 'left') {
      toast(t('kit.share.left', { name: notebookName(notebook) }));
      // The sidebar without it, then away from its list (which no longer loads).
      await loadNotebooks().catch(failed);
      app.go({ view: 'all' });
      return;
    }
    refresh();
  },

  /** Who has a group: its owner shares it from here, whoever it is shared with may leave it. */
  async shareGroup(group) {
    const outcome = await shareDialog(group, { kind: 'group' });
    if (outcome === 'left') toast(t('kit.share.left', { name: group.name }));
    // Its notebooks go with it: what was open of them closes (leaveLost).
    refresh();
  },

  /** Leaves a group shared with the person: the notebooks it brought go with it. */
  async leaveGroup(group) {
    if (!await confirmDialog(t('share.group.leaveConfirm', { name: group.name }), {
      title: t('kit.share.leaveAsk', { name: group.name }), confirm: t('share.group.leave'),
    })) return;
    try {
      await api.delete(`/api/notebook-groups/${group.id}/shares/${state.user.id}`);
      toast(t('kit.share.left', { name: group.name }));
    } catch (err) {
      failed(err);
    }
    refresh();
  },

  /** Who has a note on its own: its notebook's owner shares it from here, whoever it is shared with may leave it. */
  async shareNote(note) {
    const outcome = await shareDialog(note, { kind: 'note' });
    if (outcome === 'left') {
      toast(t('kit.share.left', { name: note.title || t('notes.untitled') }));
      app.closeNote();
    } else if (current?.note === note) {
      // Its shared mark, when it was offered for the first time or taken back from the last one.
      reloadCurrent();
    }
    refresh();
  },

  /** A note's public page, for its owner: on or off, its link, and the code to embed it (Pro). */
  publicPage(note) {
    publicDialog(note, { onChange: (url) => { note.public_url = url; } });
  },

  /**
   * Takes up a notebook, a group or a note offered, and goes to it. Without signal nothing is
   * tried (its buttons are greyed out then: views.js invitationCards); one gone meanwhile leaves
   * the sidebar at once, saying so (invitationGone).
   */
  async acceptInvitation(invitation) {
    if (answerOffline()) return;
    const { name } = offered(invitation);
    try {
      if (invitation.kind === 'group') {
        await api.post(`/api/notebook-groups/${invitation.group.id}/accept`);
        await loadNotebooks();
        toast(t('invite.acceptedGroup', { name }));
      } else if (invitation.kind === 'note') {
        await api.post(`/api/notes/${invitation.note.id}/accept`);
        await loadNotebooks();
        toast(t('invite.acceptedNote', { name }));
        place.hash = hashFor({ view: 'shared', note: invitation.note.id });
      } else {
        await api.post(`/api/notebooks/${invitation.notebook.id}/accept`);
        await loadNotebooks();
        toast(t('invite.accepted', { name }));
        app.go({ view: 'notebook', id: invitation.notebook.id });
      }
    } catch (err) {
      if (!invitationGone(err, invitation)) toast(errorMessage(err), { error: true });
      refresh();
    }
  },

  async declineInvitation(invitation) {
    if (answerOffline()) return;
    const path = invitation.kind === 'group' ? `/api/notebook-groups/${invitation.group.id}`
      : invitation.kind === 'note' ? `/api/notes/${invitation.note.id}` : `/api/notebooks/${invitation.notebook.id}`;
    try {
      await api.delete(`${path}/shares/${state.user.id}`);
    } catch (err) {
      if (!invitationGone(err, invitation)) toast(errorMessage(err), { error: true });
    }
    refresh();
  },

  /** To the trash with its notes, without a question (store.js deleteNotebook): the notice's Undo brings them back. */
  async deleteNotebook(notebook) {
    try {
      await api.delete(`/api/notebooks/${notebook.id}`);
      app.go({ view: 'all' });
      undoToast(t('kit.trash.moved', { name: notebookName(notebook) }), () => app.restoreNotebook(notebook, { quiet: true }));
      refresh();
    } catch (err) {
      failed(err);
    }
  },

  /** Out of the trash with its notes, saying so; as the Undo of deleting it, quietly: its notice said it. */
  async restoreNotebook(notebook, { quiet = false } = {}) {
    try {
      await api.post(`/api/notebooks/${notebook.id}/restore`);
      await loadNotebooks();
      app.go({ view: 'notebook', id: notebook.id });
      if (!quiet) toast(t('kit.trash.restored', { name: notebookName(notebook) }));
    } catch (err) {
      failed(err);
    }
  },

  /**
   * A notebook in the trash, for good with its notes, from its own row as a note goes (purge): it
   * can't come back, so it asks first, naming it and what it holds, in red (rule 7 of the kit's
   * web-kit.md), and says it once done. Its owner's only: the trash shows only their notebooks.
   */
  async purgeNotebook(notebook) {
    const name = notebookName(notebook);
    const holds = notebook.note_count ? t('trash.purgeNotebookDetail', { n: notebook.note_count }) : null;
    if (!await deleteDialog(name, { detail: [holds, t('kit.cantUndo')].filter(Boolean).join(' ') })) return;
    try {
      await api.delete(`/api/trash/notebooks/${notebook.id}`);
      await loadNotebooks();
      refresh();
      toast(t('kit.trash.deleted', { name }));
    } catch (err) {
      failed(err);
    }
  },

  async editTags(note) {
    const tags = await tagsDialog(note);
    if (!tags) return;
    note.tags = tags;
    current?.update({ ...note });
    refresh();
  },

  async moveNote(note) {
    app.moveNoteTo(note, await moveDialog(note));
  },

  /**
   * Into another notebook, chosen in the dialog or dropped on the sidebar; the notice undoes it.
   * Into a notebook whose owner isn't the note's it goes straight to the server: one's own note
   * becomes theirs (asked first), and someone else's is refused, with a copy offered instead
   * (suite-core web/ownership.js; server store.js updateNote).
   */
  async moveNoteTo(note, target, { undo = true } = {}) {
    const from = note.notebook_id;
    if (!target || target === from) return;
    const ownerOf = (id) => {
      const notebook = state.notebooks.find((nb) => nb.id === id);
      return notebook ? (notebook.owner ?? { id: state.user?.id, name: null }) : null;
    };
    const [before, after] = [ownerOf(from), ownerOf(target)];
    if (before && after && before.id !== after.id) {
      app.moveAcross(note, target, { mine: before.id === state.user?.id, owner: after });
      return;
    }
    current?.flush();
    try {
      await changeNote(note, { notebook_id: target });
    } catch (err) {
      failed(err);
      return;
    }
    await refresh();
    await reloadCurrent();
    if (!undo) return;
    const notebook = state.notebooks.find((nb) => nb.id === target);
    undoToast(t('notes.moved', { name: notebookName(notebook) }), () => app.moveNoteTo(note, from, { undo: false }));
  },

  /** A move across owners (moveNoteTo): what it gives away is asked first, and a copy offered for what it can't take. */
  async moveAcross(note, target, { mine, owner }) {
    if (mine && !await confirmGive({ owner: owner.name || '', thing: note.title || t('notes.untitled') })) return;
    current?.flush();
    // What the note waits to save goes first: the move doesn't wait in the queue.
    await flush();
    if (isTempId(note.id)) {
      toast(t('errors.offline'), { error: true });
      return;
    }
    let answer;
    try {
      answer = await moving((extra) => api.patch(`/api/notes/${note.id}`, { notebook_id: target, ...extra }));
    } catch (err) {
      toast(errorMessage(err), { error: true });
      return;
    }
    if (!answer) return;
    const notebook = state.notebooks.find((nb) => nb.id === target);
    await refresh();
    if (answer.copied_from) {
      toast(t('notes.copied', { name: notebookName(notebook) }), { action: { label: t('conflict.open'), onClick: () => app.open(answer.id) } });
      return;
    }
    Object.assign(note, { notebook_id: target });
    await reloadCurrent();
    // Given away, it can't be taken back by undoing: it is no longer the person's.
    toast(t('notes.moved', { name: notebookName(notebook) }));
  },

  /**
   * A note shared on its own stays in its owner's notebook; whoever has it, to edit or to read, takes
   * a copy of it into one of theirs (store.js updateNote `copy`). The copy is
   * theirs, with its pictures and drawings, and the note stays as it is.
   */
  async takeCopy(note) {
    const target = await moveDialog(note, { title: t('notes.takeCopyTo') });
    if (!target) return;
    current?.flush();
    await flush();
    let answer;
    try {
      answer = await api.patch(`/api/notes/${note.id}`, { notebook_id: target, copy: true });
    } catch (err) {
      toast(errorMessage(err), { error: true });
      return;
    }
    const notebook = state.notebooks.find((nb) => nb.id === target);
    await refresh();
    toast(t('notes.copied', { name: notebookName(notebook) }), { action: { label: t('conflict.open'), onClick: () => app.open(answer.id) } });
  },

  async history(note) {
    const restored = await historyDialog(note);
    if (restored && current) current.update(restored, { force: true });
    if (restored) refresh();
  },

  /** In Cronum Work, whether this person uses Tasks there; on its own, never. */
  async usesTasks() {
    if (!mountOf(BASE)) return false;
    // The host's own routes, at the site's root and not Notes' (the kit's api.root, as links.js asks them).
    tasksHere ??= api.root.get('/api/modules')
      .then((data) => (data?.modules || []).find((m) => m.mount === 'tasks' && m.active && m.links?.task?.creates) || null)
      .catch(() => {
        tasksHere = null;
        return null;
      });
    return Boolean(await tasksHere);
  },

  /** A checkbox line of the note, as a task of Tasks linked with the note (Cronum Work). */
  async sendToTasks(note, text) {
    const tasks = await tasksHere;
    if (!tasks || !text) return;
    // A note just made is named by the server first.
    if (isTempId(note.id)) await flush();
    let made;
    try {
      if (isTempId(note.id)) throw new Offline();
      ({ link: made } = await api.root.post('/api/links/new', {
        from: `notes:note:${note.id}`, module: tasks.mount, type: 'task', data: { title: text }, together: false,
      }));
    } catch (err) {
      toast(errorMessage(err), { error: true });
      return;
    }
    refreshLinks();
    const url = made?.item?.url;
    toast(t('kit.links.created', { app: tasks.name }), url ? {
      action: {
        label: t('kit.links.openIn', { app: tasks.name }),
        onClick: () => {
          current?.flush();
          // In Cronum Work's shell, in Tasks' window; on its own page, by going there.
          place.open(url);
        },
      },
    } : {});
  },

  /**
   * Pictures and PDFs for a note, sent one by one (a big photo reduced first).
   * A new note gets its number from the server before anything goes in it.
   * → what was stored, { url, name, mime }, for the editor to put in. `strict`: what fails is
   * thrown, for whoever still holds the file (a drawing), instead of being said and forgotten;
   * `replaces`: the id of the file it takes the place of (files.js roomFor).
   */
  async uploadFiles(note, files, { strict = false, replaces = null, patience = undefined } = {}) {
    if (isTempId(note.id)) await flush();
    // Made by the server meanwhile, and not the note open (a sheet's note closed under it): by its own id.
    if (isTempId(note.id)) note.id = (await realIdOf(note.id)) ?? note.id;
    if (isTempId(note.id)) {
      if (strict) throw new Offline();
      toast(t('errors.offline'), { error: true });
      return [];
    }
    const stored = [];
    let failure = null;
    current?.setSaving('saving');
    for (const file of files) {
      try {
        const { blob, name } = await prepare(file, { maxBytes: uploadLimit(await needConfig()) });
        stored.push(await api.upload(`/api/notes/${note.id}/files?name=${encodeURIComponent(name)}${replaces ? `&replaces=${replaces}` : ''}`, blob, { patience }));
      } catch (err) {
        if (strict) {
          failure = err;
          break;
        }
        toast(err instanceof ApiError || err instanceof Offline ? errorMessage(err) : err.message, { error: true });
      }
    }
    current?.setSaving(state.offline ? 'offline' : 'saved');
    if (failure) throw failure;
    // Said every time: what is pasted from Word or Excel may come with a picture nobody meant to keep.
    const held = stored.at(-1)?.note_files;
    if (held) toast(t(held.max == null ? 'files.savedNoCap' : 'files.saved', { n: stored.length, count: held.count, max: held.max }));
    return stored;
  },

  /**
   * A drawing done on its sheet. Sent now, → the file stored; without a signal, a new note too,
   * kept on the device, → null, and it comes into the note when there is one (kept-drawings.js).
   * What else stops it is thrown with the words to say, and the sheet stays with the drawing.
   */
  async saveDrawing(note, file, { data, was = null }) {
    try {
      const [stored] = await app.uploadFiles(note, [file], { strict: true, replaces: fileIdOf(was?.src), patience: DRAWING_WAIT_MS });
      return stored;
    } catch (err) {
      if (!(err instanceof Offline)) throw new Error(err instanceof ApiError ? errorMessage(err) : err.message);
    }
    try {
      await drawings.keep(note.id, file, { data, was });
    } catch {
      throw new Error(t('drawing.notKept'));
    }
    toast(t('drawing.kept'), { duration: 8000 });
    return null;
  },

  /**
   * A drawing that went up once its note's editor had gone (the note closed or drawn again under
   * the sheet): into that note if it is open in an editor now, else at the end of its text from the
   * server, after what waits for that note, as a drawing kept on the device goes (kept-drawings.js),
   * and said, with a way to it. It stayed in the note's Files and nowhere in its text.
   */
  async placeDrawing(note, stored, { data = null, was = null } = {}) {
    if (outboxHandlers.onDrawing(note.id, stored, { data, was })) return;
    await outbox.add({ method: 'POST', path: `/api/note-files/${stored.id}/place`, body: {} });
    flush();
    // Notes taken off the page meanwhile: said, with nowhere to open it from.
    const here = listening && !listening.signal.aborted;
    toast(t('drawing.placed'), { duration: 10000, ...(here ? { action: { label: t('drawing.openNote'), onClick: () => app.open(note.id) } } : {}) });
  },

  /** A drawing the server refused, on its sheet again in its note: saved or left there, it stops being offered. */
  async openRefusedDrawing(key, kept = null) {
    const drawing = kept || await drawings.get(key).catch(() => null);
    if (!drawing) return;
    if (!current || String(current.note.id) !== String(drawing.note)) {
      // The note opens by its route, and the sheet with it (showNote).
      reopening = key;
      app.open(drawing.note);
      return;
    }
    if (current.editing) current.editor.drawAgain(drawing, () => drawings.forget(key));
  },

  /** What keeps a sheet's strokes on this device while it is open (kept-drawings.js). `key`: the ones it goes on with. */
  holderOf(note, { key = null, was = null } = {}) {
    const held = key ?? drawings.newSheet();
    return (strokes) => (strokes ? drawings.hold(held, note.id, strokes, was) : drawings.forget(held)).catch(() => {});
  },

  /** A drawing left half done, on its sheet again in its note. */
  goOnDrawing(key, kept) {
    if (current?.editing && !drawingOpen() && String(current.note.id) === kept.note) current.editor.drawAgain(kept, null, key);
  },

  /**
   * A picture replaced or deleted in the note, that its text shows nowhere else: its file goes
   * too, from Files, if the person says so (the text has changed already, either way). An address
   * that isn't one of this note's files is left alone. `ask: false`, a drawing's earlier copy
   * that the one just drawn replaces (or a drawing erased): it is given up without a word, and
   * the server keeps it while the note's versions still show it (files.js replacedFile).
   */
  async dropNoteFile(note, url, { ask = true } = {}) {
    const id = Number(/^api\/note-files\/(\d+)$/.exec(url)?.[1]);
    if (!id || isTempId(note.id)) return;
    if (!ask) {
      // Offline it stays: one more file in the note, nothing lost.
      api.post(`/api/note-files/${id}/replaced`).catch(() => {});
      return;
    }
    try {
      const file = (await api.get(`/api/notes/${note.id}/files`)).files.find((f) => f.id === id);
      // Someone else's, sent by someone else: theirs to delete (server files.js deleteFile), so not offered.
      if (!file || (note.role !== 'owner' && file.user?.id !== state.user?.id)) return;
      // Gone for good (files.js deleteFile), so asked; its own question, as the picture already left the text.
      const sure = await deleteDialog(file.name, {
        title: t('files.goneTitle'), text: t('files.goneConfirm', { name: file.name, size: fileSize(file.size) }),
      });
      if (!sure) return;
      await api.delete(`/api/note-files/${file.id}`);
      toast(t('files.deleted'));
    } catch (err) {
      failed(err);
    }
  },

  /** A note's files: what each takes, opened or deleted; one deleted leaves the open note too. */
  async noteFiles(note) {
    const open = current?.note === note ? current : null;
    await filesDialog(note, { forget: (url) => open?.editor.forget(url), text: open ? open.editor.value : note.body });
  },

  /** Today's note: opened, and made the first time (the server writes the day as its title). */
  async today() {
    try {
      const note = await api.post('/api/notes/daily', { date: today() });
      state.query = '';
      place.hash = hashFor({ view: 'all', note: note.id });
      refreshSoon();
    } catch (err) {
      toast(errorMessage(err), { error: true });
    }
  },

  /** The note's text as one of the person's templates, under a name they give. */
  async saveTemplate(note) {
    const body = current?.note === note ? current.editor.value : note.body;
    const name = current?.note === note ? current.title() : note.title;
    if (await templateDialog({ name: name || '', body })) loadTemplates().catch(failed);
  },

  /**
   * The note as a file (export.js): its Markdown with its front matter, a .md
   * when it has no files and a .zip with them in files/ when it has. Without a
   * connection its files can't be fetched, and the text goes alone, saying so.
   */
  async download(note) {
    const open = current?.note === note ? current : null;
    const body = open ? open.editor.value : note.body;
    const title = open?.title() || note.title || t('notes.untitled');
    const name = safeFileName(title);
    const notebook = state.notebooks.find((nb) => nb.id === note.notebook_id) || note.notebook;
    const head = frontMatter({
      title, notebook: notebookName(notebook), tags: (note.tags || []).map((tag) => tag.name),
      created: note.created_at, updated: note.updated_at,
    });
    let files = [];
    if (!isTempId(note.id)) {
      try {
        files = (await api.get(`/api/notes/${note.id}/files`)).files;
      } catch (err) {
        if (!(err instanceof Offline)) return failed(err);
        if (/api\/note-files\/\d/.test(body)) toast(t('notes.downloadTextOnly'));
      }
    }
    if (!files.length) {
      saveAs(`${name}.md`, new Blob([head + body], { type: 'text/markdown;charset=utf-8' }));
      return;
    }
    const { text, entries } = withFiles(body, files);
    try {
      // Each file from the address the note shows it at, read from Notes' base (files.js).
      const fetched = await Promise.all(entries.map(async ({ file, path }) => {
        const res = await fetch(fileAt(file.url), { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`file ${file.id}: ${res.status}`);
        return { name: path, data: new Uint8Array(await res.arrayBuffer()), date: new Date(file.created_at) };
      }));
      const date = new Date(note.updated_at || Date.now());
      saveAs(`${name}.zip`, new Blob([zip([{ name: `${name}.md`, data: head + text, date }, ...fetched])], { type: 'application/zip' }));
    } catch {
      toast(t('notes.downloadFailed'), { error: true });
    }
  },

  /**
   * Print, or save as PDF from the browser's print dialog: the note alone, as
   * the kit draws Markdown, with its pictures, on the light theme. It goes
   * into the page while the dialog is open (css/app.css, @media print).
   *
   * The dialog is asked for in the same tap whenever it can be: Safari on the
   * iPhone ignores a print() that comes after waiting. Only pictures still
   * loading are waited for, PRINT_WAIT_MS at most. The kit draws pictures lazy,
   * and a lazy picture in a hidden box never loads: these load at once.
   */
  print(note) {
    const open = current?.note === note ? current : null;
    const body = open ? open.editor.value : note.body;
    document.querySelector('.print-note')?.remove();
    // Right in the page's body, which the print styles leave alone with it (app.css); in Cronum Work's
    // shell marked as Notes', as the kit marks what it hangs there, so Notes' styles reach it.
    const sheet = el('div', { class: 'print-note', 'data-owner': place.embedded ? mountOf(BASE) : null },
      linkFiles(renderMarkdown(body, { resolveImage: fileAt })));
    const pictures = [...sheet.querySelectorAll('img')];
    for (const img of pictures) img.loading = 'eager';
    document.body.append(sheet);
    const root = document.documentElement;
    const theme = root.getAttribute('data-theme');
    const go = () => {
      root.setAttribute('data-theme', 'light');
      window.addEventListener('afterprint', () => {
        sheet.remove();
        if (theme) root.setAttribute('data-theme', theme);
      }, { once: true, signal: listening.signal });
      window.print();
    };
    const loading = pictures.filter((img) => !img.complete);
    if (!loading.length) return go();
    // One that fails stays out of the page; one that takes too long, too.
    Promise.race([
      Promise.all(loading.map((img) => new Promise((done) => {
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
      }))),
      new Promise((done) => setTimeout(done, PRINT_WAIT_MS)),
    ]).then(go);
  },

  async search(q) {
    state.query = q;
    shell.list.scrollTop = 0;
    await loadList().catch(failed);
    renderNav(shell, app);
  },

  async setSort(sort) {
    try {
      const { user } = await api.patch('/api/me', { prefs: { sort } });
      state.user = user;
      shell.list.scrollTop = 0;
      await loadList();
    } catch (err) {
      failed(err);
    }
  },
};

/* ---------------------------------- frame --------------------------------- */

function buildShell() {
  // The frame drawn before goes whole, its listeners on the page with it (the kit's destroy()).
  shell?.destroy?.();
  shell?.element.remove();
  list?.destroy();
  shell = createShell({
    panes: 'split',
    app: APP,
    // A note is made with the floating +, at every width; a notebook or a group at the sidebar's foot,
    // which keeps the trash too: a view of its own, gone to as the sidebar's entries are (app.go, as
    // in Cronum Work the hash is the window's), and marked while it shows (views.js renderNav).
    create: { label: t('notes.new'), onClick: () => app.create() },
    foot: {
      create: {
        items: () => [
          { label: t('notebooks.new'), iconName: 'book', onClick: () => app.newNotebook() },
          { label: t('kit.group.new'), iconName: 'folder', onClick: () => app.newGroup() },
        ],
      },
      trash: { onClick: () => app.go({ view: 'trash' }) },
    },
    // The sidebar's first line, reading the kit's "Search" (kit.side.search) as in every module, and "/" goes to it;
    // what is typed in it is the list's to search (createList), told by the kit as in every module.
    search: { label: t('search.label'), onSearch: (text) => list?.search(text) },
    // «n», the kit's in every module: a new note.
    onNew: () => app.create(),
    onSettings: (start) => settings(start),
    // A note's ← on a phone, its × where the list is beside it, and Escape: the list, or beside it
    // the blank of no note open. Escape with the focus on nothing only while Notes' window is in
    // front in Cronum Work (its own page always is); from the editor it is the editor's.
    onBack: () => app.closeNote(),
    active: () => place.active,
    // In Notes' root: the page on its own, its window in Cronum Work, without Work's rail, the
    // account or the version notice there, which are the shell's (a kit before it draws them all).
    root: place.root,
    embedded: place.embedded,
  });
  shell.setLive(live?.state || 'closed');
  list = createList(shell, app);
  initSidebarDrag(shell.nav, app);
  renderNav(shell, app);
  list.render();
  // A new shell: the banner drawn in it, even with the words of the last one.
  paintOffline(true);
}

/** What state.js changed, drawn again. */
function onShown(what) {
  if (!shell) return;
  if (what === 'nav') renderNav(shell, app);
  if (what === 'list') list.render();
}

/** Everything drawn again, in another language. */
async function redraw() {
  buildShell();
  if (current) await showNote(current.note.id);
  else renderNoNote(shell, app);
}

/** Another language for Notes: its texts, the built-in templates in it, and everything drawn again. */
async function relanguage(lang) {
  await loadLanguage(lang);
  await loadTemplates().catch(() => {});
  // Told while Notes still starts (no frame yet) or once it is gone: start() draws in it, or nothing is drawn.
  if (shell) await redraw();
}

async function settings(start = null) {
  // Its code comes when first opened: with newer code at the helm (Work's shell says so, and shows
  // its notice of the new version) it would come from the new copy and not open. The notice's
  // reload opens it with the new code.
  if (place.lateCode()) return;
  // The install's settings (state.config), asked the first time something needs them (needConfig).
  const [{ openNotesSettings }] = await Promise.all([import('./settings.js'), needConfig()]);
  openNotesSettings({
    app: APP, start, live, updates, applyTheme,
    // The built-in templates come in the language chosen.
    setLanguage: relanguage,
    onSignOut: () => leave(),
    onTemplates: () => loadTemplates().catch(failed),
    // Settings › Sharing changed something the sidebar shows too.
    onShared: () => refreshSoon(),
  });
}

/**
 * Signing out. In Cronum Work the kit goes through the shell's way out, which saves every window and
 * asks counting every module's changes. What goes of this device goes once the server has heard:
 * without a signal, the session still counts there, and so do the drafts and the queue.
 */
async function leave() {
  current?.flush();
  if (!place.embedded && (await outbox.count()) && !await confirmDialog(t('signOut.pending'), { confirm: t('kit.account.signOut') })) return;
  await signOut({
    local,
    ask: place.embedded,
    before: () => {
      live?.stop();
      forgetDrafts();
    },
  });
}

async function refreshUser() {
  try {
    const { user } = await api.get('/api/auth/me');
    if (!user) return;
    state.user = user;
    window.dispatchEvent(new Event('notes:user'));
  } catch { /* the next change will try again */ }
}

/* ------------------------------- the keyboard ----------------------------- */

/**
 * On a phone the keyboard slid the whole view up and the note's head with the bar out of reach:
 * the kit fits the frame to the part of the screen it leaves (keyboard.js, started by boot.js on
 * Notes' own page), and the editor puts its caret back above it, clear of the head.
 */
export const revealCaret = () => Boolean(current?.editor?.revealCaret());

/* --------------------------------- start ---------------------------------- */

const NO_CONFIG = { app: { languages: ['en'] } };

/**
 * The install's settings (/api/auth/config: how people sign in, the largest file, whether it is
 * Cronum Work), asked the first time something needs them (signing in, a file, Settings) instead of
 * on every start; without signal, the copy this device kept. Until then
 * state.config is that copy's, as the start drew with it. → state.config.
 */
let configAsked = null;
function needConfig() {
  configAsked ??= readStart('/api/auth/config', 'config').then((config) => {
    if (config) state.config = config;
    return state.config || NO_CONFIG;
  }, () => {
    configAsked = null;
    return state.config || NO_CONFIG;
  });
  return configAsked;
}

/**
 * The app as this device left it, drawn before the server answers anything
 * (device.js): the frame, the sidebar, the list of the address's view and the
 * note open in it, in the person's language. Only with a copy of that person's
 * notebooks and that list; → the language it was drawn in, or null if it wasn't.
 */
async function drawFromDevice(kept) {
  // This mount's: taken off the page meanwhile (unmount), no frame is drawn where it was.
  const { signal } = listening;
  const asked = parseHash();
  // "New note" from the icon: the list of all notes for now, the note once the server is asked.
  const route = asked.create ? { view: 'all', id: null, note: null } : asked;
  state.user = kept.user;
  state.config = kept.config || NO_CONFIG;
  const [has, language] = await Promise.all([fromDevice(route), loadLanguage(kept.user.prefs?.lang || savedLanguage())]);
  if (!has || signal.aborted) {
    forgetShown();
    return null;
  }
  state.route = { ...route };
  // One made here offline too, as the queue keeps it (state.js keptNote).
  const [note] = await Promise.all([route.note ? keptNote(route.note) : null, route.note ? loadEditor() : null]);
  // Taken off the page meanwhile (unmount): no frame is drawn where it was.
  if (signal.aborted) return null;
  unconfirmed = true;
  if (!place.embedded) applyTheme(kept.user.theme);
  buildShell();
  if (note) {
    current = renderNote(shell, { ...note }, app);
    shell.showDetail();
    list.render();
  } else if (!route.note) renderNoNote(shell, app);
  // The person may already go elsewhere: the server is asked for it as usual.
  watchRoutes();
  // For whoever measures the start (DevTools' Performance, `performance.getEntriesByName`).
  performance.mark?.('notes:drawn-from-device');
  return language;
}

/** What was drawn from the copy, gone: the session ended, or someone else is signed in here. */
function undraw() {
  routing?.abort();
  current = null;
  renderNoNote(shell, app);
  shell?.destroy?.();
  shell?.element.remove();
  list?.destroy();
  shell = null;
  list = null;
  forgetShown();
  unconfirmed = false;
}

/**
 * Who is signed in: the server's answer; without signal, whoever used this device last, unless
 * Cronum Work's shell knows someone else is (device.js whoOffline).
 */
const whoIsIn = () => api.get('/api/auth/me').then(({ user }) => ({ user, kept: false }), async (err) => {
  if (err instanceof SessionExpired) return { user: null, kept: false };
  if (!(err instanceof Offline)) throw err;
  // No signal: the reads after it go to the copy at once (the install's settings said so too when
  // they were asked on every start).
  markOffline();
  return whoOffline(local, place.services?.user?.() ?? null);
});

/**
 * In Cronum Work the host asks for what Notes reads first with the page itself
 * (`createModule().preload`). Asked while nobody was signed in, those answers
 * are 401s kept for the page's first reads of the same addresses: right after
 * signing in, the sidebar and the list would get them. They are used up here,
 * so those reads go to the server. On its own nothing is preloaded.
 */
async function dropPreloaded() {
  const ours = new URL(at('/api/'), document.baseURI).href;
  const stale = (performance.getEntriesByType?.('resource') || [])
    .filter((e) => e.initiatorType === 'link' && e.name.startsWith(ours) && (e.responseStatus ?? 401) === 401);
  await Promise.all(stale.map((e) => fetch(e.name, { credentials: 'same-origin' }).catch(() => {})));
}

/** onRoute() on every move of the route, until undrawn or taken off the page. */
function watchRoutes() {
  routing?.abort();
  routing = new AbortController();
  place.watch(onRoute, { signal: routing.signal });
}

async function start() {
  // Taken off the page meanwhile (unmount), nothing more is drawn nor asked.
  const { signal } = listening;
  // Who is signed in; this device's copy meanwhile. The install's settings only when something
  // needs them (needConfig).
  configAsked = null;
  const me = whoIsIn();
  me.catch(() => {});
  // In Cronum Work the shell already knows who is signed in: someone else's copy isn't drawn for
  // them, not even while the server answers; its answer clears it (claimCopy, below).
  const kept = drawable(await keptCopy(local), place.services?.user?.() ?? null);
  if (signal.aborted) return;
  // Someone is likely signed in (the copy's person, or the shell's): the first reads go with the
  // question of who, not after its answer. Whoever it turns out to be
  // reads them, unless it is nobody or someone else (dropEarly, below).
  const likely = kept?.user ?? place.services?.user?.() ?? null;
  state.config = kept?.config || NO_CONFIG;
  if (likely?.id != null) readEarly(startReads(parseHash(), kept?.user ?? null));
  // Nobody known here: most likely the sign-in screen, which needs them, so they go with the question.
  else needConfig();
  // The language it was drawn in (the kit's catalogs come once per page: asking again costs nothing).
  const drawnIn = kept ? await drawFromDevice(kept) : null;
  let drawn = Boolean(drawnIn);

  let { user, kept: fromCopy } = await me;
  if (signal.aborted) return;
  if (String(user?.id) !== String(likely?.id)) dropEarly();
  // The copy was someone else's, or the session ended: what it showed goes before anything else.
  if (drawn && String(user?.id) !== String(kept.user.id)) {
    undraw();
    drawn = false;
  }
  // The account's choice ('auto' follows the browser); before signing in, the one this browser keeps.
  let language = await loadLanguage(user?.prefs?.lang || savedLanguage());
  if (!user) {
    user = await signIn({ app: { ...APP, tagline: t('app.tagline') }, config: await needConfig() });
    if (signal.aborted) return;
    fromCopy = false;
    await dropPreloaded();
    if (user.prefs?.lang) language = await loadLanguage(user.prefs.lang);
  }
  if (signal.aborted) return;
  // With the browser's language in charge ('auto'), the server is told which one it resolved
  // (prefs.lang_seen): what it writes in where no browser takes part, as in every app of the
  // suite. Once per change, and never if they chose a language.
  reportLanguage(user, language, { send: (body) => api.patch('/api/me', body) });
  // The same for its time zone (prefs.tz, the kit's): the day an assistant writes in a daily note or a template.
  reportTimeZone(user);
  state.user = user;
  // The server said who it is: the copy is theirs from now on (another person's goes, device.js).
  // Without signal it stays as it is, and so does whose it is.
  if (fromCopy) local.put('meta', 'user', user).catch(() => {});
  // Someone else's copy went whole, its queue too: so do the drafts of what it held.
  else if ((await claimCopy(local, user)) === 'all') forgetDrafts();
  if (signal.aborted) return;
  if (!place.embedded) applyTheme(user.theme);
  // Only now does the queue send, and only their changes: the signal may have come back before.
  adoptQueue(user);
  // The page's address is the shell's in Cronum Work: there it tidies it, and takes a link's email.
  if (!place.embedded) {
    tidyAddress();
    confirmEmailFromLink();
  }

  templatesReady = loadTemplates().catch(() => { /* a new note just offers none */ });
  if (drawn) {
    // Drawn already: the server's answers go over the copy in place —the list keeps its scroll,
    // the open note its editor (views.js update)—, in its language if it changed meanwhile.
    unconfirmed = false;
    performance.mark?.('notes:confirmed');
    if (language !== drawnIn) await redraw();
    const showing = [refresh(), templatesReady];
    // The note drawn from the copy never went through showNote: a page closed over a drawing starts here.
    if (current) showing.push(reloadCurrent({ start: true }).then(offerHeldDrawings));
    else if (state.route.note) showing.push(showNote(state.route.note));
    await Promise.all(showing);
    if (parseHash().create) await onRoute();
  } else {
    buildShell();
    state.route = { view: null };
    watchRoutes();
    // The sidebar, the templates and the list together; a new note from the icon needs its Inbox first.
    const notebooks = loadNotebooks().catch(failed);
    if (parseHash().create) await Promise.all([notebooks, templatesReady]);
    await Promise.all([notebooks, templatesReady, onRoute()]);
  }
  // What was read ahead and not taken (the route moved meanwhile) is not taken later.
  dropEarly();
  if (signal.aborted) return;
  if (askedSettings) {
    const asked = await askedSettings;
    askedSettings = null;
    if (signal.aborted) return;
    if (asked) settings(asked);
  }
  // The editor, before anyone opens a note: opening one is then at once.
  idleAsk = (window.requestIdleCallback || ((fn) => setTimeout(fn, 1500)))(() => loadEditor().catch(() => {}));
  flush().then(() => paintOffline());

  live = connectLive({
    onChange: (received) => {
      // Its window put away: drawn once it is back (resume), as when it was away.
      if (paused) {
        missed = true;
        return;
      }
      // A link of a note changed (Cronum Work): only the open note's Linked row reads again.
      const linkChanges = received.filter((e) => e.event === 'links');
      if (linkChanges.length) refreshLinks(linkChanges);
      const events = received.filter((e) => e.event !== 'links');
      if (!events.length) return;
      // This tab's own saves coming back read nothing; a text changed elsewhere, the note (once) and the list.
      const again = readAgain(events, { open: current ? String(current.note.id) : null, mine: savedHere });
      if (again.note && !current.editor?.pending) reloadCurrent();
      if (again.list || again.nav) refreshSoon({ listOnly: !again.nav });
    },
    onResync: () => {
      if (paused) {
        missed = true;
        return;
      }
      // The live channel back means the server is: what waits goes, as Projects does.
      flush().then((sent) => { if (sent) outboxHandlers.onSent(); });
      refresh();
      reloadCurrent();
    },
    onAccount: refreshUser,
    onState: (s) => shell?.setLive(s),
  }, { events: ['links'] });
  // In Cronum Work's shell the notice of a new version is the shell's, once for every window.
  if (!place.embedded) {
    updates = watchAppVersion({ app: APP, show: (id, options) => shell.showBanner(id, options) });
  }

  // What is being written is saved when the tab goes to the background (a phone closing the app).
  // Coming back to it offline, the server is asked at once whether the signal is back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') current?.flush();
    else checkSignal();
  }, { signal });
}

/* ------------------------------ on the page ------------------------------- */

/**
 * The device's copy brought up to date while Notes isn't on screen: Cronum Work's shell asks it
 * (its fresh.js, js/fresh.js here) with who is signed in and the notices that came (state.js refreshCopy). Nothing drawn.
 */
export { refreshDevice } from './fresh.js';

/**
 * Notes drawn into `root`: the whole page on its own (boot.js, without `ctx`), or a window of
 * Cronum Work's one-document shell, whose `ctx` gives the window's route, whether it has the
 * focus, and the shell's theme and language (place.js). Until it is called nothing of Notes is on
 * the page; it answers what the shell needs to put Notes away, or to take it off for good.
 */
export async function mount(root, ctx = null) {
  listening = new AbortController();
  const { signal } = listening;
  placeIn(ctx, root, signal);
  paused = false;
  missed = false;
  // Its width, not the screen's, decides its narrow layouts (app.css, @container notes).
  root.classList.add('notes-app');
  openState();
  setOutboxHandlers(outboxHandlers);
  subscribe(onSignal, { signal });
  subscribe(onShown, { signal });
  window.addEventListener('online', onOnline, { signal });
  // The banner listens to the browser's `offline` itself; onOfflineEvent greys out the invitations.
  watchOffline(signal);
  window.addEventListener('offline', onOfflineEvent, { signal });
  document.addEventListener('kit-modules', onModules, { signal });
  if (place.embedded) {
    // The language is the shell's, the same in every window: Notes follows it when it changes.
    place.services?.language?.onChange?.((lang) => relanguage(lang), { signal });
    // The shell may take the window away on its own (belt and braces: it calls unmount() first).
    ctx.signal?.addEventListener('abort', unmount, { once: true, signal });
    // Another module's Settings sent the person to one of Notes' sections (the window's route
    // `?settings=templates#/all`): opened once Notes is drawn, and the route left without it.
    if (place.asked('settings') !== null) {
      askedSettings = Promise.resolve(sectionOf(ctx.route()));
      place.replace(place.hash);
    }
  } else {
    followSystemTheme('notes', { theme: () => state.user?.theme || 'system', signal });
    askedSettings = place.asked('settings') !== null
      ? import('../suite/settings.js').then((m) => m.settingsAsked()).catch(() => null) : null;
  }

  function unmount() {
    if (signal.aborted) return;
    current?.flush();
    listening.abort();
    routing?.abort();
    clearTimeout(soon);
    (window.cancelIdleCallback || clearTimeout)(idleAsk);
    live?.stop();
    updates?.stop();
    list?.destroy();
    // The open note's editor, saved, and a drawing open over it go; then the frame, whole.
    forgetViews();
    shell?.destroy?.();
    shell?.element.remove();
    closeState();
    forgetShown();
    conflictCopies.clear();
    droppedCopies.clear();
    refusedSaves.clear();
    shell = null;
    list = null;
    live = null;
    updates = null;
    current = null;
    soon = null;
    idleAsk = null;
    tasksHere = null;
    askedSettings = null;
    unconfirmed = false;
    openEditing = false;
    paused = false;
    missed = false;
    root.classList.remove('notes-app');
    root.replaceChildren();
    // What still runs of this mount (a late answer, a toast's Undo) moves no address, the page's least.
    placeGone();
  }

  try {
    await start();
  } catch (err) {
    // In a window, the shell is told; what was put on the page goes with it.
    if (place.embedded) unmount();
    throw err;
  }

  return {
    /** The open note's title, or Notes. */
    title: () => windowTitle(),
    /** Another route of Notes (`#/notebook/3/n/55`), as a link in another window asked. */
    open(route) {
      if (signal.aborted) return;
      // A link to one of Notes' sections of Settings (`?settings=templates`), from another window:
      // opened over what Notes shows, unless the link also says where to go.
      const section = sectionOf(route);
      const at = String(route || '').indexOf('#');
      if (at >= 0 || !section) {
        const hash = at < 0 ? '#/all' : route.slice(at);
        if (place.hash !== hash) place.hash = hash;
        else onRoute();
      }
      if (section) settings(section);
    },
    /**
     * Its window put away (hidden, or a column of the shell being resized): the note saved and
     * its caret let go, a drawing over it stopped, the list's reload and live notices waiting
     * for resume(). While a window is resized nothing of Notes is drawn to its width: nothing to do.
     */
    pause({ resizing = false } = {}) {
      if (resizing || paused || signal.aborted) return;
      paused = true;
      if (soon) missed = true;
      clearTimeout(soon);
      soon = null;
      pauseNote();
    },
    resume() {
      if (!paused || signal.aborted) return;
      paused = false;
      resumeNote();
      if (!missed) return;
      missed = false;
      refresh();
      reloadCurrent();
    },
    /**
     * Before Cronum Work signs out: the open note saved, and what waits sent while there is a
     * signal (the shell waits for it a few seconds). → true when nothing is left.
     */
    async flush() {
      await current?.flush();
      return flush();
    },
    unmount,
  };
}
