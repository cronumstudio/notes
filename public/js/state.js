/**
 * What the page knows and where it comes from: the server when there is
 * signal, this device's copy (IndexedDB, the kit's local.js) when there is
 * not. Every change that must not be lost goes through the kit's outbox: it is
 * kept on the device first and sent once, in order, when it can be.
 *
 * Saves of a note's text say which version they start from. Each one counts
 * one version more on the server, so a browser that queued several saves
 * offline chains them (version, version + 1…) and only a save from someone
 * else in between is a conflict.
 *
 * Without signal nothing waits for the server. A request gives up after a
 * while (`PATIENCE_MS`); a screen shows this device's copy when the server is
 * slow to answer (`PROMPT_MS`), and the server's own when it comes; once the
 * signal is known to be gone, reads go to the copy and changes to the outbox
 * at once, and a light question to the server now and then (`askServer`)
 * finds out when it is back.
 *
 * On start the page is drawn from the copy before the server answers, when it
 * is the copy of the person who used this device last (`fromDevice`, device.js).
 */
import { api, Offline, setPatience } from '../suite/api.js';
import { openLocal, LOCAL_PATIENCE_MS } from '../suite/local.js';
import { createOutbox, sendWhileAway, tempId, isTempId } from '../suite/outbox.js';
import { watchSignal } from '../suite/signal.js';
import { titleOf, plainText } from '../suite/markdown.js';
import { listKey } from './device.js';
import { placeSaved, readAgain } from './notices.js';
import { sendLeftBehind } from './left-behind.js';
import { createKeptDrawings, isDrawing, DRAWINGS } from './kept-drawings.js';

/**
 * The device's store: the copy, the outbox and the drawings. An IndexedDB that doesn't open in the
 * kit's patience (it can hang) is as if there were none: the start goes on without the copy instead
 * of waiting for good, and nothing else waits for it until it opens.
 */
export const local = openLocal('notes', ['notes', 'notebooks', DRAWINGS], { patience: LOCAL_PATIENCE_MS });

/** An IndexedDB request, as a promise. */
const asked = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

/**
 * One reading of a store of the device in one transaction of a connection of its own: what the
 * kit's local.js (suite-core 0.260) has no way to ask, `keys` without the values and several
 * values at once. Its database is `<app>-local`; opened as it is (no version: never an upgrade).
 * `work(objectStore)` makes its requests at once, with no await in between.
 */
async function readDirect(store, work) {
  const db = await new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open('notes-local');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('local_store_blocked'));
  });
  try {
    // Another tab upgrading lets this one go at once, as the kit's own connection does.
    db.onversionchange = () => db.close();
    if (!db.objectStoreNames.contains(store)) return null;
    return await work(db.transaction(store, 'readonly').objectStore(store));
  } finally {
    db.close();
  }
}

/**
 * The keys of a store of the device, without its values: `entries` reads and clones every one.
 * Where there is no IndexedDB (the tests' memoryLocal), the keys of `entries`; once the kit has
 * `keys`, that.
 */
export async function keysOf(store) {
  if (typeof local.keys === 'function') return local.keys(store);
  if (!globalThis.indexedDB) return (await local.entries(store)).map(([key]) => key);
  return (await readDirect(store, (s) => asked(s.getAllKeys()))) ?? [];
}

/** The values of these keys of a store, in their order (undefined: none), read together. */
async function valuesOf(store, keys) {
  if (!keys.length) return [];
  if (!globalThis.indexedDB) return Promise.all(keys.map((key) => local.get(store, key).catch(() => undefined)));
  return (await readDirect(store, (s) => Promise.all(keys.map((key) => asked(s.get(key)))))) ?? keys.map(() => undefined);
}

/**
 * How many notes this device keeps whole, to open them without a signal: the ones opened last.
 * Every note opened stayed until the person signed out, and the copy only grew.
 */
export const KEPT_NOTES = 200;
/** Which notes the copy keeps, the last opened first: in `meta`, as the kit's outbox keeps its own there. */
const KEPT_KEY = 'kept-notes';
let keeping = Promise.resolve();

/**
 * A note opened: first among those kept, and past KEPT_NOTES the ones opened longest ago go,
 * unless a change of theirs still waits to be sent (their copy is the person's own text). A copy
 * kept before this list existed joins it at the end, as opened longest ago.
 */
export function keptNow(id) {
  if (isTempId(id)) return keeping;
  keeping = keeping.then(async () => {
    const [before, keys] = await Promise.all([local.get('meta', KEPT_KEY).catch(() => null), keysOf('notes')]);
    const known = new Set(keys.map(String).filter((key) => key.startsWith('note:')).map((key) => key.slice(5)));
    const listed = (Array.isArray(before) ? before : []).map(String).filter((other) => known.has(other) && other !== String(id));
    const ids = [String(id), ...listed, ...[...known].filter((other) => other !== String(id) && !listed.includes(other))];
    if (ids.length > KEPT_NOTES) {
      const waiting = new Set((await local.entries('outbox').catch(() => [])).map(([, op]) => String(changedThing(op))));
      for (const old of ids.slice(KEPT_NOTES)) {
        if (!waiting.has(old)) await local.delete('notes', `note:${old}`);
      }
      const kept = [...ids.slice(0, KEPT_NOTES), ...ids.slice(KEPT_NOTES).filter((old) => waiting.has(old))];
      await local.put('meta', KEPT_KEY, kept);
    } else {
      await local.put('meta', KEPT_KEY, ids);
    }
  }).catch(() => {});
  return keeping;
}

export const state = {
  config: null,
  user: null,
  notebooks: [],
  deletedNotebooks: [],
  /** What was offered to the person, not answered yet: notebooks, groups and notes, each with its `kind` (store.js pendingShares). */
  invitations: [],
  /** The person's own groups of notebooks, in their order, then those shared with them (store.js listGroups). */
  groups: [],
  /** How many notes were shared with the person one by one: Shared with me shows when there is one. */
  sharedNotes: 0,
  tags: [],
  /** Templates to start a note from: the built-in ones in the person's language, then their own. */
  templates: [],
  /** Whether the plan offers templates (Pro): without it, neither the chips nor saving one show. */
  templatesAllowed: false,
  /** What the list shows: { view: 'all'|'pinned'|'shared'|'notebook'|'tag'|'trash'|'search', id } */
  route: { view: 'all', id: null, note: null },
  query: '',
  notes: [],
  /** Whether the server has more notes in this list than are in `notes` (GET /api/notes `has_more`): loadMore() asks for them. */
  hasMore: false,
  loadingMore: false,
  /** The list `notes` came from, to know a refresh of the same one. */
  listFor: null,
  /**
   * What the trash's list says besides its notes (GET /api/notes?trash=1): how long it keeps them,
   * by the plan (`days`, null until it is emptied; undefined while the server hasn't said), and how
   * much of it is the person's to empty (`purgeable`: { notes, notebooks }; null, not said).
   */
  trash: { days: undefined, purgeable: null },
  offline: false,
};

/** The person's own groups, without those shared with them: where they may put a notebook. */
export const ownGroups = () => state.groups.filter((group) => !group.shared_with_me);

const listeners = new Set();
/** `fn(what)` on every change of what is shown, until `signal` is aborted (main.js unmount). */
export const subscribe = (fn, { signal } = {}) => {
  if (signal?.aborted) return;
  listeners.add(fn);
  signal?.addEventListener('abort', () => listeners.delete(fn), { once: true });
};
export const notify = (what) => { for (const fn of listeners) fn(what); };

/**
 * How long a request waits before it counts as no signal. With a weak one a
 * request, and the screen, waited up to a minute for the browser to give up.
 */
const PATIENCE_MS = 8000;

/** How long a screen waits for the server before it shows the copy this device has. */
const PROMPT_MS = 700;

/** Offline, the server is asked whether it is back: first after a moment, then less often. */
const PROBE_FIRST_MS = 3000;
const PROBE_MAX_MS = 30000;

/** Whether the signal is known to be gone: the browser says so, or the last request found none. */
export const isOffline = () => state.offline || globalThis.navigator?.onLine === false;

const setOffline = (offline) => {
  if (offline) watchForSignal();
  if (state.offline !== offline) {
    state.offline = offline;
    notify('offline');
  }
};
/** No signal, found by the start's question of who is signed in (main.js whoIsIn). */
export const markOffline = () => setOffline(true);

/**
 * The question is the kit's (signal.js), as every module asks it: Notes' `/version` through its
 * client, where an error the server answered is a server that can be reached; asked only while
 * Notes is on the page (closeState stops it).
 */
const probe = watchSignal({
  ask: () => api.get('/version'),
  answered: (err) => !(err instanceof Offline),
  onBack: () => setOffline(false),
  active: () => onPage,
  firstMs: PROBE_FIRST_MS,
  maxMs: PROBE_MAX_MS,
});

function watchForSignal() {
  // Notes off the page (closeState): nothing is asked any more.
  probe.lost();
}

/** Offline, asks now whether the signal is back (the browser says it is, a change was made). */
export function checkSignal() {
  if (state.offline) probe.check();
}

/*
 * The start's first reads, asked together with who is signed in instead of after it: `readEarly` asks them, the first `fetched` of each path takes its answer,
 * and `dropEarly` forgets those nobody took (another person, nobody, or another route).
 */
const early = new Map();
export function readEarly(paths) {
  for (const path of paths) {
    if (early.has(path)) continue;
    const answer = api.get(path);
    answer.catch(() => {});
    early.set(path, answer);
  }
}
export const dropEarly = () => early.clear();
const get = (path) => {
  const answer = early.get(path);
  if (!answer) return api.get(path);
  early.delete(path);
  return answer;
};

/** What the server answers, kept on the device; no signal marks the app offline. */
const fetched = (path, store, key) => get(path).then((data) => {
  setOffline(false);
  local.put(store, key, data).catch(() => {});
  return data;
}, (err) => {
  if (err instanceof Offline) setOffline(true);
  throw err;
});

const settle = (promise) => promise.then((data) => ({ data }), (error) => ({ error }));
const pause = (ms) => new Promise((resolve) => { setTimeout(() => resolve(null), ms); });

/**
 * A read. Offline: the copy this device has, at once. Online: the server's
 * answer, unless it takes longer than PROMPT_MS and there is a copy; then the
 * copy, and `onLate(data)` with the server's answer when it comes, if it
 * differs. Without a copy the server is waited for (PATIENCE_MS at most), and
 * without an answer it is `fallback` — at once when offline is already known,
 * and the server asked whether it is back.
 */
async function read(path, key, fallback = null, { onLate = null } = {}) {
  const copy = await local.get('notes', key).catch(() => null);
  if (isOffline()) {
    setOffline(true);
    if (copy == null) checkSignal();
    return copy ?? fallback;
  }
  const network = settle(fetched(path, 'notes', key));
  const first = copy == null ? await network : await Promise.race([network, pause(PROMPT_MS)]);
  if (first?.error) {
    if (first.error instanceof Offline) return copy ?? fallback;
    throw first.error;
  }
  if (first) return first.data;
  // The server is slow: the copy now, its answer when it comes.
  network.then(({ data }) => {
    if (data !== undefined && onLate && JSON.stringify(data) !== JSON.stringify(copy)) onLate(data);
  });
  return copy;
}

/**
 * What the app needs to start (its settings, who is signed in): from the
 * server, or the copy kept when offline. Never the copy only because the
 * server is slow: a session that ended must not open on this device's copy.
 */
export async function readStart(path, key) {
  if (!isOffline()) {
    try {
      return await fetched(path, 'meta', key);
    } catch (err) {
      if (!(err instanceof Offline)) throw err;
    }
  }
  setOffline(true);
  return local.get('meta', key).catch(() => null);
}

/* -------------------------------- loading --------------------------------- */

const putNotebooks = (data) => {
  state.notebooks = data.notebooks || [];
  state.deletedNotebooks = data.deleted || [];
  // Every kind, each with its own (`invitations` keeps only notebooks, for a tab of before 0.28.0).
  state.invitations = data.all_invitations || [];
  state.groups = data.groups || [];
  state.sharedNotes = data.shared_notes || 0;
};
const putTags = (data) => { state.tags = data.tags || []; };

/** What an invitation offers, as one key: its kind and the id of what it offers (`note:40`). */
const offerKey = (invitation) => {
  const kind = invitation?.kind || 'notebook';
  return `${kind}:${invitation?.[kind]?.id}`;
};

/**
 * An invitation gone meanwhile (taken back, or what it offered deleted): its card leaves the
 * sidebar at once, instead of staying there to be pressed again until the next reload.
 */
export function dropInvitation(invitation) {
  const key = offerKey(invitation);
  state.invitations = (state.invitations || []).filter((i) => offerKey(i) !== key);
  notify('nav');
}

export async function loadNotebooks() {
  const late = (put) => (data) => { put(data); notify('nav'); };
  const [notebooks, tags] = await Promise.all([
    read('/api/notebooks', 'notebooks', {
      notebooks: state.notebooks, deleted: state.deletedNotebooks, all_invitations: state.invitations, groups: state.groups,
      shared_notes: state.sharedNotes,
    }, { onLate: late(putNotebooks) }),
    read('/api/tags', 'tags', { tags: state.tags }, { onLate: late(putTags) }),
  ]);
  putNotebooks(notebooks);
  putTags(tags);
  notify('nav');
}

const putTemplates = (data) => {
  state.templates = data.templates || [];
  state.templatesAllowed = data.allowed !== false;
};

export async function loadTemplates() {
  putTemplates(await read('/api/note-templates', 'templates', { templates: state.templates }, { onLate: putTemplates }));
}

/**
 * What this device kept of the sidebar, the templates and the list of `route`,
 * put on the page's state without asking the server (device.js): the app drawn
 * at once on start. → whether there was enough to draw: the notebooks and that list.
 */
export async function fromDevice(route) {
  const kept = (key) => local.get('notes', key).catch(() => null);
  const [notebooks, tags, templates, listed] = await Promise.all([kept('notebooks'), kept('tags'), kept('templates'), kept(listKey(route)), queuedDrafts()]);
  if (!notebooks || !listed) return false;
  putNotebooks(notebooks);
  if (tags) putTags(tags);
  if (templates) putTemplates(templates);
  state.notes = mergePending(listed.notes || []);
  state.hasMore = Boolean(listed.has_more);
  return true;
}

/** A note as this device kept it, without asking the server: null if it has none. One made here offline, as the queue has it. */
export async function keptNote(id) {
  if (!isTempId(id)) return local.get('notes', `note:${id}`).catch(() => null);
  await queuedDrafts();
  return drafts.get(String(id)) || null;
}

/** What was drawn from the copy, gone: the session had ended, or someone else is signed in. */
export function forgetShown() {
  Object.assign(state, {
    user: null, notebooks: [], deletedNotebooks: [], invitations: [], groups: [], sharedNotes: 0, tags: [], templates: [],
    templatesAllowed: false, notes: [], hasMore: false, listFor: null, query: '', route: { view: 'all', id: null, note: null },
    trash: { days: undefined, purgeable: null },
  });
}

const listPath = ({ view, id }, user = state.user) => {
  const sort = user?.prefs?.sort || 'updated';
  if (view === 'notebook') return `/api/notes?notebook=${id}&sort=${sort}`;
  if (view === 'tag') return `/api/notes?tag=${id}&sort=${sort}`;
  if (view === 'pinned') return `/api/notes?pinned=1&sort=${sort}`;
  if (view === 'shared') return `/api/notes?shared=1&sort=${sort}`;
  if (view === 'trash') return '/api/notes?trash=1';
  return `/api/notes?sort=${sort}`;
};

/**
 * What the start reads first for `route` (readEarly): the sidebar, the templates, and with `user`
 * (whose sort the list follows) the list and the note open in it.
 */
export function startReads(route, user = null) {
  const paths = ['/api/notebooks', '/api/tags', '/api/note-templates'];
  if (user && !route.create) paths.push(listPath(route, user));
  if (user && route.note != null && !route.create && !isTempId(route.note)) paths.push(`/api/notes/${route.note}`);
  return paths;
}

/** Most notes asked for again on a refresh of a list the person had scrolled down (pages of the server's size). */
const PAGE_REFILL_MAX = 1000;

export async function loadList() {
  const route = { ...state.route };
  const query = state.query;
  await queuedDrafts();
  // On a refresh of the same list, as many notes as the person had scrolled to are asked for again,
  // so a change elsewhere doesn't throw the list back to its first page.
  const same = state.listFor && state.listFor.query === query && sameList(state.listFor.route, route);
  const had = same ? state.notes.filter((n) => !isTempId(n.id)).length : 0;
  // Only while the list is still the one asked for: a slow answer for the notebook left drew its
  // list under the title of the one opened after it.
  const still = () => state.query === query && sameList(state.route, route);
  // What was written offline and not sent yet is on the list too.
  const show = (notes, more = false, data = null) => {
    if (!still()) return;
    if (route.view === 'trash' && data) state.trash = { days: data.days, purgeable: data.purgeable ?? null };
    state.notes = mergePending(notes || []);
    state.hasMore = Boolean(more);
    state.listFor = { route, query };
    notify('list');
  };
  // The server's answer after the copy: only while the list is still the one it was asked for.
  const onLate = (data) => show(data.notes, data.has_more, data);
  try {
    if (query.trim()) {
      const data = await read(`/api/search?q=${encodeURIComponent(query)}`, `search:${query}`, null, { onLate });
      show(data ? data.notes : await searchOffline(query));
    } else {
      // The copy kept for offline is the first page only (what `read` stores); the pages after it are not kept.
      const data = await read(listPath(route), listKey(route), { notes: [] }, { onLate });
      let notes = data.notes || [];
      let more = Boolean(data.has_more);
      while (more && notes.length < Math.min(had, PAGE_REFILL_MAX) && !isOffline()) {
        try {
          const next = await api.get(pagePath(route, notes.length));
          notes = notes.concat(next.notes || []);
          more = Boolean(next.has_more);
        } catch { break; }
      }
      show(notes, more, data);
    }
  } catch (err) {
    // The first list failed (its notice says why): it was asked for, so the list stops saying it is
    // on its way (views.js, the kit's loading place while `listFor` is null).
    if (!state.listFor && still()) {
      state.listFor = { route, query };
      notify('list');
    }
    throw err;
  }
}

const pagePath = (route, offset) => `${listPath(route)}${listPath(route).includes('?') ? '&' : '?'}offset=${offset}`;

/**
 * The next page of the list on screen, added after the notes it has (the list's sentinel row asks
 * for it when it comes into view). → whether it added any. Nothing without signal, in a search
 * (not paged) or when the server said there is no more.
 */
export async function loadMore() {
  if (!state.hasMore || state.loadingMore || state.query.trim() || isOffline()) return false;
  const route = { ...state.route };
  const query = state.query;
  const mine = state.notes.filter((n) => !isTempId(n.id));
  state.loadingMore = true;
  try {
    const data = await api.get(pagePath(route, mine.length));
    // Another list was opened meanwhile: this page is not for it.
    if (state.query !== query || !sameList(state.route, route)) return false;
    const seen = new Set(mine.map((n) => String(n.id)));
    const added = (data.notes || []).filter((n) => !seen.has(String(n.id)));
    state.notes = mergePending([...mine, ...added]);
    state.hasMore = Boolean(data.has_more) && added.length > 0;
    notify('list');
    return added.length > 0;
  } catch (err) {
    if (err instanceof Offline) setOffline(true);
    return false;
  } finally {
    state.loadingMore = false;
  }
}

const sameList = (a, b) => a.view === b.view && String(a.id ?? '') === String(b.id ?? '');

/** Without signal, a search over the notes this device has seen. */
async function searchOffline(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const seen = await local.entries('notes').catch(() => []);
  return seen.filter(([key]) => String(key).startsWith('note:')).map(([, note]) => note)
    .filter((note) => words.every((w) => `${note.title}\n${note.body}`.toLowerCase().includes(w)));
}

/**
 * A note whole: from the server, or the device's copy. `onLate(note)`: the
 * server's, when the device's was shown because the server was slow.
 */
export async function loadNote(id, { onLate = null } = {}) {
  if (isTempId(id)) {
    await queuedDrafts();
    if (drafts.has(String(id))) return drafts.get(String(id));
    // Made on the server meanwhile, while Notes was away (left-behind.js): the note by its own id.
    const real = await realIdOf(id);
    return real == null ? null : loadNote(real, { onLate });
  }
  const withDraft = (note) => {
    const draft = drafts.get(String(id));
    return note && draft && ahead(note, draft) ? { ...note, ...draft } : note;
  };
  const note = await read(`/api/notes/${id}`, `note:${id}`, null, { onLate: onLate && ((data) => onLate(withDraft(data))) });
  if (note) keptNow(id);
  return withDraft(note);
}

/* -------------------------------- writing --------------------------------- */

/**
 * Notes changed on this device and not yet confirmed by the server, by id:
 * what the screen shows of them until the server's own copy arrives.
 */
const drafts = new Map();

/**
 * Whether a draft is newer than the note the server sent. A draft's version is the one its last
 * save makes (saveBody), so a note at that version or later already has it, or someone else's
 * text came after it (and the save waiting is a conflict, with its copy): the draft is old then.
 * Drafts outlived what left-behind.js sent while Notes was away, and opening Notes again painted
 * an old text and an old version over the server's, which the next save made a conflict.
 */
const ahead = (note, draft) => !(Number(note?.version) >= Number(draft?.version));

/** The note's draft let go: the server's text is the one now (a conflict, main.js onConflict). */
export const forgetDraft = (id) => { drafts.delete(String(id)); };

/**
 * Provisional ids made real, to the real ones: a route may still name one, a window of Cronum Work
 * put away while left-behind.js sent its creation. Kept on the device too (`made:tmp-…`), for a page
 * opened again on that route.
 */
const renamed = new Map();
const MADE = 'made:';

/** The real id of a note made offline, once the server made it; null while it hasn't. */
export async function realIdOf(provisional) {
  if (renamed.has(provisional)) return renamed.get(provisional);
  return local.get('notes', `${MADE}${provisional}`).catch(() => null);
}

/**
 * A note made offline is on the server now: what this device keeps of it under its provisional id
 * follows its real one, whichever queue sent it (the outbox with Notes on the page, left-behind.js
 * with it away): its draft, the versions this tab saved, the strokes its sheets hold, and where its
 * provisional id leads (a route of Notes' window may still name it). The queue's own changes were
 * already pointed at it (the kit's outbox.js).
 */
async function madeReal({ tempId: provisional, id, answer = null }) {
  const draft = drafts.get(provisional);
  drafts.delete(provisional);
  if (draft) drafts.set(String(id), { ...draft, id, number: answer?.number ?? draft.number ?? null, version: draft.version || 1 });
  if (ownVersions.has(provisional)) {
    ownVersions.set(String(id), ownVersions.get(provisional));
    ownVersions.delete(provisional);
  }
  renamed.set(provisional, id);
  await Promise.all([
    drawings.created(provisional, id).catch(() => {}),
    local.put('notes', `${MADE}${provisional}`, id).catch(() => {}),
  ]);
}

/** A change of the queue on a note made here offline: its path, `/api/notes/tmp-…` (and `/restore`), or the trash's. */
const ON_PROVISIONAL = /^\/api\/(trash\/)?notes\/(tmp-[\w-]+)(\/restore)?$/;

/**
 * The notes made here offline, as the queue keeps them: each creation (`POST /api/notes` with its
 * provisional id) and what was done to it after, in order: its texts (saveBody, which counts one
 * version per save), pinned, its notebook, to the trash and back, gone for good. → their drafts.
 * Nothing here reads the page or the network: the test gives it a queue.
 */
export function draftsFromQueue(ops) {
  const made = new Map();
  const trashed = new Map();
  const when = (ts) => new Date(Number.isFinite(ts) ? ts : Date.now()).toISOString();
  for (const op of ops) {
    if (op.method === 'POST' && op.path === '/api/notes' && isTempId(op.tempId)) {
      made.set(op.tempId, {
        id: op.tempId, notebook_id: op.body?.notebook_id ?? null, number: null, body: op.body?.body ?? '', version: 1, pinned: false,
        tags: [], created_at: when(op.ts), updated_at: when(op.ts), deleted_at: null, role: 'owner', notebook: null, fresh: true,
      });
      continue;
    }
    const [, forGood, id, restore] = ON_PROVISIONAL.exec(op.path) || [];
    if (!id) continue;
    if (forGood) {
      made.delete(id);
      trashed.delete(id);
    } else if (restore) {
      if (trashed.has(id)) made.set(id, { ...trashed.get(id), deleted_at: null });
      trashed.delete(id);
    } else if (op.method === 'DELETE') {
      if (made.has(id)) trashed.set(id, made.get(id));
      made.delete(id);
    } else if (op.method === 'PATCH' && made.has(id)) {
      const note = made.get(id);
      const change = op.body || {};
      if (typeof change.body === 'string') {
        note.body = change.body;
        // From the version it started from, as saveBody counts: the one it makes is one more.
        note.version = Number.isInteger(change.version) ? change.version + 1 : note.version + 1;
      }
      if ('pinned' in change) note.pinned = Boolean(change.pinned);
      if ('notebook_id' in change) note.notebook_id = change.notebook_id;
      note.updated_at = when(op.ts);
    }
  }
  return [...made.values()].map(summaryOf);
}

/**
 * The drafts of the notes made here offline, made again from the queue once per mount (openState):
 * they lived only in memory, and a phone that let go of the app in the background and opened it
 * again without a signal had lost them from the list, and a route to one said it was gone, while
 * the queue still had every word. One already in memory is newer than
 * the queue, or as new: it stays. Only the changes of whoever is signed in, when a change says whose.
 */
let draftsRead = null;
function queuedDrafts() {
  draftsRead ??= local.entries('outbox').catch(() => []).then((entries) => {
    const who = state.user?.id;
    const ops = [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, op]) => op).filter((op) => op.owner == null || (who != null && String(op.owner) === String(who)));
    for (const draft of draftsFromQueue(ops)) {
      if (!drafts.has(draft.id)) drafts.set(draft.id, { ...draft, notebook: state.notebooks.find((nb) => nb.id === draft.notebook_id) || null });
    }
  });
  return draftsRead;
}

function mergePending(notes) {
  const out = notes.map((n) => {
    const draft = drafts.get(String(n.id));
    return draft && ahead(n, draft) ? { ...n, ...summaryOf(draft) } : n;
  });
  for (const [id, draft] of drafts) {
    if (isTempId(id) && !out.some((n) => String(n.id) === id) && fitsRoute(draft)) out.unshift(summaryOf(draft));
  }
  return out;
}

const fitsRoute = (note) => {
  const { view, id } = state.route;
  if (state.query.trim() || view === 'trash' || view === 'tag' || view === 'shared') return false;
  if (view === 'notebook') return note.notebook_id === id;
  if (view === 'pinned') return note.pinned;
  return true;
};

/** As the server makes a note's title and excerpt (store.js deriveTitle, excerptOf), so a row put right here reads as its own. */
const TITLE_MAX = 300;
const EXCERPT_MAX = 160;
function excerptOf(body) {
  const lines = String(body ?? '').split('\n');
  // The title's line: the first with words (an empty line may be written "&nbsp;").
  const first = lines.findIndex((l) => titleOf(l));
  const rest = first < 0 ? '' : lines.slice(first + 1).join('\n');
  const text = plainText(rest.slice(0, 4 * EXCERPT_MAX)).replace(/\s+/g, ' ').trim();
  return text.length > EXCERPT_MAX ? `${text.slice(0, EXCERPT_MAX - 1).trimEnd()}…` : text;
}

const summaryOf = (note) => ({
  ...note,
  title: titleOf(note.body || '').slice(0, TITLE_MAX),
  excerpt: excerptOf(note.body),
});

let handlers = {
  onConflict: () => {}, onDropped: () => {}, onCount: () => {}, onCreated: () => {}, isOpen: () => false, onDrawing: () => false, onSent: () => {},
};
export const setOutboxHandlers = (next) => { handlers = { ...handlers, ...next }; };

/**
 * The changes waiting to be sent: the kit's outbox, made when Notes is put on the page (main.js
 * mount, through openState) and stopped when it is taken off. Made on import, it listened to the
 * window's `online` from then on, also in a page that only imported Notes to mount it later.
 *
 * Stopped, it is still there: it no longer listens nor sends, but a change made as Notes goes (the
 * open note saved on unmount, a send that was under way) is kept on the device, in the same queue
 * the next mount sends. Emptied, a save made then would throw and be lost.
 */
export let outbox = null;

/** Drawings kept on this device without a signal, each with its change in the queue (kept-drawings.js). */
export const drawings = createKeptDrawings({
  local,
  add: (op) => outbox.add(op),
  upload: (path, blob, options) => api.upload(path, blob, options),
  isOpen: (noteId) => handlers.isOpen(noteId),
  place: (noteId, stored, kept) => handlers.onDrawing(noteId, stored, kept),
});

/** Whether Notes is on the page (between openState and closeState): only then is anything sent or asked. */
let onPage = false;

/** What a waiting change is about: its note (by its provisional id until it is created), else the change itself. */
const changedThing = (op) => op.tempId || op.path.match(/\/notes\/([^/?]+)/)?.[1] || op.id;

/**
 * Whose the queue is sent for: the account the server said is signed in, once this device's copy is
 * theirs (main.js start, after device.js claimCopy), or without a signal the person whose copy it is.
 * Until then nothing waiting goes. The window's `online` comes whenever it likes, also while someone
 * signs in on a device where another account's changes wait: the claim lets those go, and they were
 * sent with the new session when the signal came back first. The kit's outbox asks it for every
 * change (`owner`): each one keeps whose it is, and another account's is never sent. As text: the
 * shell's id and the server's are the same account.
 */
let sender = null;

/** The queue is `user`'s from now on (main.js start, once the copy is claimed): what waits goes, theirs only. */
export function adoptQueue(user) {
  sender = user?.id == null ? null : String(user.id);
}

/**
 * How many notes have changes waiting, not how many changes: a note written offline saves many
 * times, and the person made one change to one note. The kit's outbox counts changes.
 */
let counted = 0;
async function countNotes() {
  const asked = ++counted;
  const ops = await outbox?.pending().catch(() => null);
  if (!ops || asked !== counted) return;
  handlers.onCount(new Set(ops.map(changedThing)).size);
}

const makeOutbox = () => createOutbox({
  local,
  // Nothing goes before the claim, and only the changes of whoever it was for (adoptQueue).
  owner: () => sender,
  // Whether a change went or found no signal tells whether the app is offline.
  send: (op) => (isDrawing(op) ? drawings.send(op) : api.write(op.method, op.path, op.body, { key: op.id })).then((answer) => {
    setOffline(false);
    return answer;
  }, (err) => {
    if (err instanceof Offline) setOffline(true);
    throw err;
  }),
  onConflict: (event) => handlers.onConflict(event),
  onDropped: (event) => handlers.onDropped(event),
  onCount: () => { countNotes(); },
  onCreated: async (event) => {
    await madeReal(event);
    handlers.onCreated(event);
  },
});

/**
 * What Notes left in its queue when it was taken off the page, sent without it (left-behind.js), for
 * `owner`: who the server says is signed in, else whose this device's copy is (device.js
 * `meta.owner`, written once the server said so). With nothing left waiting the drafts go too:
 * what they held is the server's now.
 */
async function leftBehind(owner = null) {
  const who = owner ?? await local.get('meta', 'owner').catch(() => null);
  const done = await sendLeftBehind({
    sendAway: sendWhileAway, local, owner: who, write: (method, path, body, options) => api.write(method, path, body, options), onCreated: madeReal,
  }).catch(() => false);
  // Unless Notes came back on the page meanwhile: its outbox and its drafts are its own.
  if (done && !onPage) drafts.clear();
  return done;
}

/** Notes put on the page: how long a request waits, and the outbox, which sends as soon as the signal is back. */
export function openState() {
  setPatience(PATIENCE_MS);
  if (onPage) return;
  // Someone else may have signed in since the mount before: this one claims again before anything goes.
  sender = null;
  // The one of the mount before, stopped, is let go: this one listens to the window's `online`.
  outbox = makeOutbox();
  // The drafts of the notes made offline, read again from the queue when this mount first needs them.
  draftsRead = null;
  onPage = true;
}

/** Notes taken off the page: the outbox stops listening, and nobody asks the server whether it is back. */
export function closeState() {
  dropEarly();
  outbox?.stop();
  onPage = false;
  probe.stop();
  clearTimeout(retry.timer);
  Object.assign(retry, { timer: null, wait: PROBE_FIRST_MS });
}

/**
 * What waits, sent again later when a send stopped with the signal there: the server answered
 * 502 or 503 (a deploy, a restart) or was busy, and the kit's outbox waits for another try. Nothing
 * else tried again, the browser's `online` doesn't come as the network never went: the last save
 * of a note stayed on the device until the next change or the next start, saying "sending…".
 *Each try waits longer, as the probe does; once all is sent,
 * `onSent` lets the page say so.
 */
const retry = { timer: null, wait: PROBE_FIRST_MS };
function retryLater() {
  if (!onPage || retry.timer) return;
  retry.timer = setTimeout(async () => {
    retry.timer = null;
    if (await flush()) handlers.onSent();
  }, retry.wait);
  retry.wait = Math.min(retry.wait * 2, PROBE_MAX_MS);
}

/**
 * Sends what waits; → true when nothing is left. Offline it tries nothing and
 * asks whether the signal is back; `force` sends anyway (the signal is back).
 */
export async function flush({ force = false } = {}) {
  // Notes off the page (closeState): what goes cleanly goes now, the rest on the next start.
  if (!onPage) return leftBehind();
  // The outbox of this mount, also if Notes is taken off (or put on again) while it sends.
  const box = outbox;
  if (!force && isOffline()) {
    setOffline(true);
    checkSignal();
    return (await box.count()) === 0;
  }
  // Before the claim nothing goes, nor is tried again later: what waits may be someone else's.
  if (sender == null) return (await box.count()) === 0;
  try {
    await box.flush();
  } catch { /* it waits for the next try */ }
  const left = await box.count();
  if (!left) {
    drafts.clear();
    retry.wait = PROBE_FIRST_MS;
  } else if (!isOffline() && box === outbox) retryLater();
  return left === 0;
}

/** A new note, at once on the screen; the server names it when it gets it. */
export async function newNote({ notebookId = null, body = '' } = {}) {
  const id = tempId();
  const now = new Date().toISOString();
  const notebook = state.notebooks.find((nb) => nb.id === notebookId) || state.notebooks.find((nb) => nb.is_inbox);
  const draft = {
    id, notebook_id: notebook?.id ?? null, number: null, body, version: 1, pinned: false, tags: [],
    created_at: now, updated_at: now, deleted_at: null, role: 'owner', notebook: notebook || null, fresh: true,
  };
  drafts.set(id, summaryOf(draft));
  await outbox.add({ method: 'POST', path: '/api/notes', body: { notebook_id: draft.notebook_id, body, client_ref: id }, tempId: id });
  flush();
  return drafts.get(id);
}

/** The last text put in the queue, until it is in: a conflict waits for it, never for its send (main.js onConflict). */
let queuing = Promise.resolve();
export const queued = () => queuing;

/**
 * A new text for a note: queued from the version it starts from, and the next one expected. Up to
 * its outbox.add nothing waits: whatever calls it has the change made, with its text and version,
 * by the time it goes on (main.js onConflict replaces the text right after).
 */
export async function saveBody(note, body) {
  const base = note.version;
  note.version = base + 1;
  // Its notice will come back to this tab too: known before it is sent, as it may come before the answer.
  ownVersions.set(String(note.id), note.version);
  note.body = body;
  note.updated_at = new Date().toISOString();
  drafts.set(String(note.id), summaryOf({ ...note }));
  const adding = outbox.add({ method: 'PATCH', path: `/api/notes/${note.id}`, body: { body, version: base } });
  queuing = adding.then(() => {}, () => {});
  await adding;
  // The device's copy too: offline, the note opens again as it was left, also after a restart.
  if (!isTempId(note.id)) local.put('notes', `note:${note.id}`, { ...note }).catch(() => {});
  return flush();
}

/** Any other change to a note (pinned, notebook): it doesn't count a version. */
export async function changeNote(note, changes) {
  Object.assign(note, changes);
  await outbox.add({ method: 'PATCH', path: `/api/notes/${note.id}`, body: changes });
  return flush();
}

export async function trashNote(note) {
  drafts.delete(String(note.id));
  await outbox.add({ method: 'DELETE', path: `/api/notes/${note.id}` });
  return flush();
}

/** A note left empty when it was just made: it goes without passing through the trash. */
export async function discardNote(note) {
  drafts.delete(String(note.id));
  await outbox.add({ method: 'DELETE', path: `/api/notes/${note.id}` });
  await outbox.add({ method: 'DELETE', path: `/api/trash/notes/${note.id}` });
  return flush();
}

/**
 * The latest version of each note this tab saved (or queued) a text for. A live notice of a text
 * at that version or before is this tab's own save coming back (notices.js readAgain): nothing to
 * read again. One of someone else's that got there first made this tab's save a conflict, and the
 * conflict brings their text (main.js onConflict).
 */
const ownVersions = new Map();

/** Whether this tab saved, or is saving, that version of a note's text. */
export const savedHere = (noteId, version) => version <= (ownVersions.get(String(noteId)) ?? -Infinity);

/**
 * A text of a note saved here: its row in the list shows it at once, where the server would put it,
 * without asking for the list again (notices.js placeSaved), and the device's copy of the list too.
 * → false when only the server can say: in a search (its order and matches are the server's), or
 * when placeSaved can't tell.
 */
export function showSaved(note) {
  if (state.query.trim()) return false;
  const { title, excerpt } = summaryOf(note);
  const row = { id: note.id, title, excerpt, version: note.version, updated_at: note.updated_at };
  const next = placeSaved(state.notes, row, { sort: state.user?.prefs?.sort || 'updated', hasMore: state.hasMore });
  if (!next) return false;
  if (next === state.notes) return true;
  state.notes = next;
  notify('list');
  const key = listKey(state.route);
  local.get('notes', key).then((copy) => {
    const at = copy?.notes?.findIndex((n) => String(n.id) === String(note.id)) ?? -1;
    if (at < 0) return undefined;
    copy.notes[at] = { ...copy.notes[at], ...row };
    return local.put('notes', key, copy);
  }).catch(() => {});
  return true;
}

/** Forgets what this device keeps: signing out leaves nothing for the next person. */
export function forgetDrafts() {
  drafts.clear();
  ownVersions.clear();
  renamed.clear();
}

/**
 * Whether a drawing on this device still goes into a note: one kept without a signal (its change
 * waits in the queue) or the strokes a sheet holds. A new note left empty isn't thrown away then
 * (main.js leaveNote): the drawing is what it holds.
 */
export async function drawingFor(noteId) {
  const [ops, held] = await Promise.all([local.entries('outbox').catch(() => []), drawings.heldIn(noteId).catch(() => [])]);
  return held.length > 0 || ops.some(([, op]) => isDrawing(op) && op.path.startsWith(`/api/notes/${noteId}/files`));
}

/* ---------------------- the copy kept fresh from elsewhere --------------------- */

/** Most lists of the copy read again at once: one per view the person opened on this device. */
const FRESH_LISTS_MAX = 12;
/** The views whose lists are read again; a search, the trash or a tag waits for Notes to open. */
const FRESH_VIEWS = new Set(['all', 'pinned', 'shared', 'notebook']);

const routeOfKey = (key) => {
  const [, view, id = ''] = /^list:(\w+):(.*)$/.exec(key) || [];
  return view ? { view, id: id === '' ? null : Number(id) } : null;
};

/**
 * Brings this device's copy up to date without drawing anything: what Cronum Work asks of Notes
 * while it isn't on screen (its shell, fresh.js), so Notes opened later without a signal shows the
 * notes as they are, and a note changed elsewhere isn't edited from an old version (a conflict
 * copy when the signal is back).
 *
 * `events`: the live notices that came while Notes was away (notices.js readAgain): what they name
 * is read again. None: the sidebar, the lists the copy keeps, and every note kept whose version
 * moved on the server. Only into the copy of whoever is signed in (`user`, device.js
 * `meta.owner`), only with a signal, and never over a note with changes still waiting to be sent:
 * its copy is the person's own text.
 */
export async function refreshCopy({ user, events = null } = {}) {
  if (user?.id == null || globalThis.navigator?.onLine === false) return;
  const owner = await local.get('meta', 'owner').catch(() => null);
  if (owner == null || String(owner) !== String(user.id)) return;
  // What Notes left waiting when it was taken off the page goes first: with a signal it is due now.
  if (!onPage) await leftBehind(user.id);
  // The copy's keys, not its values: those of the notes it compares are read one by one below.
  const kept = new Set((await keysOf('notes').catch(() => [])).map(String));
  const waiting = new Set((await local.entries('outbox').catch(() => [])).map(([, op]) => String(changedThing(op))));
  const keep = (path, key) => api.get(path).then((data) => local.put('notes', key, data).then(() => data));

  const notes = new Set();
  let nav = !events;
  let lists = [...kept].filter((key) => FRESH_VIEWS.has(routeOfKey(key)?.view));
  if (events) {
    const again = readAgain(events);
    nav = again.nav;
    const notebooks = new Set(events.map(({ data }) => data?.notebook_id).filter((id) => id != null).map(String));
    for (const { data } of events) if (data?.note_id != null) notes.add(String(data.note_id));
    // Only the lists a change can be in: every note's, and its notebook's.
    lists = again.list ? lists.filter((key) => {
      const route = routeOfKey(key);
      return route.view !== 'notebook' || notebooks.has(String(route.id));
    }) : [];
  }

  if (nav) await Promise.all([keep('/api/notebooks', 'notebooks'), keep('/api/tags', 'tags')]);
  const sort = user.prefs?.sort || 'updated';
  const rows = [];
  for (const key of lists.slice(0, FRESH_LISTS_MAX)) {
    const route = routeOfKey(key);
    const path = listPath(route).replace(/sort=\w+/, `sort=${sort}`);
    rows.push(...((await keep(path, key)).notes || []));
  }
  // A note kept whose row says the server has a newer text.
  // The notes kept that the lists name, each once at its newest version, read from the copy together.
  const newest = new Map();
  for (const row of rows) {
    const id = String(row.id);
    if (notes.has(id) || !kept.has(`note:${id}`)) continue;
    if (!newest.has(id) || Number(row.version) > newest.get(id)) newest.set(id, Number(row.version));
  }
  const compared = [...newest];
  const copies = await valuesOf('notes', compared.map(([id]) => `note:${id}`)).catch(() => []);
  compared.forEach(([id, version], i) => {
    if (copies[i] && version > Number(copies[i].version)) notes.add(id);
  });
  for (const id of notes) {
    if (!kept.has(`note:${id}`) || waiting.has(id)) continue;
    await keep(`/api/notes/${id}`, `note:${id}`).catch((err) => {
      // Gone (trashed for good, or no longer shared): its copy goes too.
      if (err?.status === 404 || err?.status === 403) return local.delete('notes', `note:${id}`);
      throw err;
    });
  }
  // The server answered all of it: Notes opened next reads from it, not from the copy as when it
  // was put away without a signal (until its question to the server, seconds later, found it back).
  if (!onPage) state.offline = false;
}
