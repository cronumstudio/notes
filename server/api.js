/**
 * Notes' REST API. Signing in and out, the account, plans, MCP tokens,
 * connected apps, the live channel (/api/events) and the admin's routes are
 * the suite's: createApp() in index.js registers them, with NOTES_PREFS below
 * for what the browser sees of an account. Every rule is in store.js.
 *
 * Writes the web kit's outbox sends may arrive twice after a cut: the suite
 * answers a repeated Idempotency-Key with the first answer (idempotency.js).
 */
import { languageFor, translator } from './i18n.js';
import { builtInTemplates, longDate, isDay } from './templates.js';
import { suite } from './platform.js';
import {
  createRouter, readJson, sendJson, str, oneOf, idOrNull, badRequest, requireUser, idParam,
} from './suite/http.js';
import {
  listNotebooks, deletedNotebooks, createNotebook, updateNotebook, deleteNotebook, restoreNotebook, purgeNotebook,
  listNotes, getNote, createNote, updateNote, deleteNote, restoreNote, purgeNote, emptyTrash, trashDaysOf, purgeableOf,
  listVersions, getVersion, restoreVersion, listTags, setNoteTags, searchNotes, SORTS,
  sharing, pendingShares, sharedNotesCount, sharingOverview,
  sharesFor, setAddressPermission, withdrawAddressOffer,
  ownTemplates, saveTemplate, updateTemplate, deleteTemplate, dailyNote, templatesAllowed,
  listGroups, createGroup, updateGroup, deleteGroup, reorderGroups, setNotebookGroup, reorderNotebooks,
} from './store.js';
import { saveFile, filesOf, fileAccess, deleteFile, replacedFile, placeFile, noteStorageFor } from './files.js';
import { publicRoutes, publicFile } from './public-page.js';
import { publicHeaders } from './suite/public-page.js';
import { importNotes, linkFiles } from './import.js';

export const api = createRouter();

/**
 * Notes' preferences in the one `users.prefs` (suite-core prefs.js): how lists
 * are sorted. The suite serves GET and PATCH /api/me with them and shows the
 * account (publicUser with has_password, auth_provider, prefs); it keeps the
 * shared keys (lang, lang_seen, and tz: the zone a daily note or a template's
 * {date} is read in, templates.js) and leaves the other modules' keys of the
 * row as they are.
 */
export const NOTES_PREFS = {
  defaults: { sort: 'updated' },
  normalize: (raw) => ({ sort: SORTS.includes(raw.sort) ? raw.sort : 'updated' }),
};

/**
 * What a person deletes from the web goes in the audit log, as what an assistant does
 * goes there as mcp.tool: who, when, which notebook or group, from where; never its name or its notes.
 * Sharing, its permissions and the public page are the kit's (sharing.js, public-page.js).
 */
const recordDeletion = (ctx, user, action, targetType, targetId) => suite.audit?.record({
  action, actor: user, req: ctx.req, targetType, targetId, meta: { module: 'notes' },
});

/* --------------------------------- profile -------------------------------- */

/*
 * The account (GET and PATCH /api/me, with NOTES_PREFS) is the suite's. A
 * password sent there is refused (use_me_password): POST /api/me/password is
 * the one way to change it, with the sign-in brake and the audit.
 */

/* -------------------------------- notebooks ------------------------------- */

api.get('/api/notebooks', async (ctx) => {
  const user = requireUser(ctx);
  // With the invitations not yet answered (the sidebar shows them above the rest), the person's groups and
  // how many notes are shared with them one by one (Shared with me). `invitations` keeps only notebooks, as
  // a tab with the code of before reads them; `all_invitations` has groups and notes too, each with its `kind`.
  const pending = pendingShares(user.id);
  sendJson(ctx.res, 200, {
    notebooks: listNotebooks(user.id),
    deleted: deletedNotebooks(user.id),
    invitations: pending.filter((invitation) => invitation.kind === 'notebook'),
    all_invitations: pending,
    groups: listGroups(user.id),
    shared_notes: sharedNotesCount(user.id),
  });
});

api.post('/api/notebooks', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 201, createNotebook(user.id, {
    name: body.name, color: body.color, icon: body.icon, group_id: idOrNull(body.group_id, 'group_id'),
  }));
});

/** One's own notebooks in the order they are dragged to in the sidebar. */
api.post('/api/notebooks/reorder', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 200, { notebooks: reorderNotebooks(user.id, body.ids) });
});

/**
 * Its name, colour and icon are its owner's (its place among their own: /reorder); its
 * group (`group_id`, null for none) is anyone's who has it: each person's own.
 */
api.patch('/api/notebooks/:id', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const id = idParam(ctx);
  const own = ['name', 'color', 'icon'].some((key) => body[key] !== undefined);
  let notebook = null;
  if (own || body.group_id === undefined) {
    notebook = updateNotebook(user.id, id, { name: body.name, color: body.color, icon: body.icon });
  }
  if (body.group_id !== undefined) notebook = setNotebookGroup(user.id, id, idOrNull(body.group_id, 'group_id'));
  sendJson(ctx.res, 200, notebook);
});

api.delete('/api/notebooks/:id', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx);
  deleteNotebook(user.id, id);
  recordDeletion(ctx, user, 'notebook.delete', 'notebook', id);
  sendJson(ctx.res, 200, { ok: true });
});

api.post('/api/notebooks/:id/restore', async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, restoreNotebook(user.id, idParam(ctx)));
});

/* --------------------------------- sharing -------------------------------- */

/*
 * Offering a notebook, a group or a single note, changing what someone may do,
 * taking it back or leaving it, and accepting it: 15 routes the suite's
 * sharing.js makes from store.js' kinds, with the paths and answers they always
 * had, and /api/sharing/people (the people one already shares with, either way:
 * the share dialog offers them by name, `user_id`).
 *
 *   GET    /api/notebooks/:id/shares            who has it: { role, owner, shares }
 *   POST   /api/notebooks/:id/shares            offer by email or `user_id`, or change: { share, invited }
 *   PATCH  /api/notebooks/:id/shares/:userId    what they may do: the share
 *   DELETE /api/notebooks/:id/shares/:userId    the owner takes it back; anyone else declines or leaves (their own id)
 *   POST   /api/notebooks/:id/accept            accepts, optionally straight into one of the person's groups (`group_id`)
 *
 * and the same under /api/notebook-groups/:id and /api/notes/:id.
 *
 * An offer by email waits under its address (store.js, offers by address): the owner's GET
 * lists it like any other, with a negative `user.id` that PATCH and DELETE take, and the
 * people for the chips, the engine's, leave out whoever was only offered something.
 */
const KIND_OF_PATH = { notebooks: 'notebook', 'notebook-groups': 'group', notes: 'note' };
const kindOf = (pattern) => KIND_OF_PATH[pattern.split('/')[2]];
/** The offer by address a negative id in the path names, or null for an account's id. */
const addressOfferIn = (ctx) => {
  const target = Number(ctx.params.userId);
  return Number.isSafeInteger(target) && target < 0 ? -target : null;
};
sharing.routes({
  ...api,
  get: (pattern, handler) => api.get(pattern, !pattern.endsWith('/shares') ? handler : async (ctx) => {
    const user = requireUser(ctx);
    sendJson(ctx.res, 200, sharesFor(kindOf(pattern), user.id, idParam(ctx)));
  }),
  patch: (pattern, handler) => api.patch(pattern, async (ctx) => {
    const offerId = addressOfferIn(ctx);
    if (offerId == null) return handler(ctx);
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    sendJson(ctx.res, 200, setAddressPermission(kindOf(pattern), user.id, idParam(ctx), offerId, body.permission));
    return undefined;
  }),
  delete: (pattern, handler) => api.delete(pattern, async (ctx) => {
    const offerId = addressOfferIn(ctx);
    if (offerId == null) return handler(ctx);
    const user = requireUser(ctx);
    withdrawAddressOffer(kindOf(pattern), user.id, idParam(ctx), offerId);
    sendJson(ctx.res, 200, { ok: true });
    return undefined;
  }),
}, { user: requireUser, id: idParam });

api.get('/api/sharing/people', async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, { people: sharing.peopleOf(user.id) });
});

/** Everything the person shares and everything shared with them: Settings › Sharing. */
api.get('/api/sharing', async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, sharingOverview(user.id));
});

/* ----------------------------- notebook groups ---------------------------- */

api.post('/api/notebook-groups', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 201, createGroup(user.id, { name: body.name, color: body.color, icon: body.icon }));
});

api.post('/api/notebook-groups/reorder', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 200, { groups: reorderGroups(user.id, body.ids) });
});

api.patch('/api/notebook-groups/:id', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 200, updateGroup(user.id, idParam(ctx), { name: body.name, color: body.color, icon: body.icon }));
});

/** The group goes, and its notebooks to the trash with their notes. */
api.delete('/api/notebook-groups/:id', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx);
  deleteGroup(user.id, id);
  recordDeletion(ctx, user, 'group.delete', 'group', id);
  sendJson(ctx.res, 200, { ok: true });
});

/* ---------------------------------- notes --------------------------------- */

const listLimit = (ctx) => {
  const limit = Number(ctx.query.get('limit') ?? 200);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw badRequest('field_invalid', { field: 'limit' });
  return limit;
};

api.get('/api/notes', async (ctx) => {
  const user = requireUser(ctx);
  const q = ctx.query;
  const limit = listLimit(ctx);
  // One more than asked for tells whether there is another page, without counting them all.
  const found = listNotes(user.id, {
    notebookId: idOrNull(q.get('notebook'), 'notebook'),
    tagId: idOrNull(q.get('tag'), 'tag'),
    pinned: q.get('pinned') === '1',
    trash: q.get('trash') === '1',
    // Shared with me: notes shared with the person one by one.
    shared: q.get('shared') === '1',
    sort: oneOf(q.get('sort') || undefined, SORTS, 'sort', 'updated'),
    limit: limit + 1,
    offset: Math.max(0, Number(q.get('offset')) || 0),
  });
  const notes = found.slice(0, limit);
  // The trash says how long it keeps things, by the person's plan (null: until it is emptied), and
  // how much of it emptying it would take: their own only (purgeableOf), as Tasks' trash does.
  if (q.get('trash') === '1') {
    sendJson(ctx.res, 200, { notes, has_more: found.length > limit, days: trashDaysOf(user), purgeable: purgeableOf(user.id) });
    return;
  }
  sendJson(ctx.res, 200, { notes, has_more: found.length > limit });
});

api.post('/api/notes', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 201, createNote(user.id, {
    notebookId: idOrNull(body.notebook_id, 'notebook_id'),
    body: body.body,
    clientRef: body.client_ref ?? null,
    pinned: Boolean(body.pinned),
    tags: body.tags ?? null,
  }));
});

api.get('/api/notes/:id', async (ctx) => {
  const user = requireUser(ctx);
  // From the trash too, to read what is about to be restored.
  sendJson(ctx.res, 200, getNote(user.id, idParam(ctx), { deleted: null }));
});

/**
 * Its text, pinned, or its notebook. Someone else's note taken out of its owner's notebooks is
 * refused (403 not_yours, `copy: true` in the answer); sent again with `copy: true`, a copy goes
 * there instead and is the answer (`copied_from`), the note staying where it was.
 */
api.patch('/api/notes/:id', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 200, updateNote(user.id, idParam(ctx), {
    body: body.body,
    baseVersion: body.version ?? null,
    pinned: body.pinned,
    notebookId: body.notebook_id === undefined ? undefined : idOrNull(body.notebook_id, 'notebook_id'),
    copy: body.copy === true,
  }));
});

api.delete('/api/notes/:id', async (ctx) => {
  const user = requireUser(ctx);
  deleteNote(user.id, idParam(ctx));
  sendJson(ctx.res, 200, { ok: true });
});

api.post('/api/notes/:id/restore', async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, restoreNote(user.id, idParam(ctx)));
});

/** The person's note of a day (the browser's today), made the first time: the day written out is its title. */
api.post('/api/notes/daily', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const day = isDay(body.date) ? body.date : null;
  const { note, created } = dailyNote(user.id, { day, title: day ? longDate(day, languageFor(ctx.req, user)) : '' });
  sendJson(ctx.res, created ? 201 : 200, note);
});

api.put('/api/notes/:id/tags', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 200, { tags: setNoteTags(user.id, idParam(ctx), body.tags) });
});

/* --------------------------------- trash ---------------------------------- */

api.delete('/api/trash/notes/:id', async (ctx) => {
  const user = requireUser(ctx);
  purgeNote(user.id, idParam(ctx));
  sendJson(ctx.res, 200, { ok: true });
});

api.delete('/api/trash/notebooks/:id', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx);
  purgeNotebook(user.id, id);
  recordDeletion(ctx, user, 'notebook.purge', 'notebook', id);
  sendJson(ctx.res, 200, { ok: true });
});

api.delete('/api/trash', async (ctx) => {
  const user = requireUser(ctx);
  const removed = emptyTrash(user.id);
  recordDeletion(ctx, user, 'trash.empty', null, null);
  sendJson(ctx.res, 200, { removed });
});

/* ---------------------------------- files --------------------------------- */

/**
 * A picture or a PDF for a note: the file goes as the raw body and its name in
 * the query, without multipart (the reason is in suite/uploads.js).
 *
 *   POST /api/notes/12/files?name=photo.jpg
 */
api.post('/api/notes/:id/files', async (ctx) => {
  const user = requireUser(ctx);
  const replaces = Number(ctx.query.get('replaces'));
  sendJson(ctx.res, 201, await saveFile(ctx.req, {
    userId: user.id, noteId: idParam(ctx), name: ctx.query.get('name'), replaces: Number.isInteger(replaces) && replaces > 0 ? replaces : null,
  }));
});

/** A note's files, and to its notebook's owner the storage they use of what their plan allows. */
api.get('/api/notes/:id/files', async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, { files: filesOf(user.id, idParam(ctx)), storage: noteStorageFor(user, idParam(ctx)) });
});

/**
 * The file, to whoever sees its note (also in the trash: what is in it is read
 * before deciding). Served by the suite: the type it is, nosniff, revalidated.
 */
api.get('/api/note-files/:id', async (ctx) => {
  const user = requireUser(ctx);
  const { file } = fileAccess(user.id, idParam(ctx));
  suite.uploads.serve(ctx.req, ctx.res, file, { download: ctx.query.get('download') === '1' });
});

/** A drawing's earlier copy, given up as it is drawn again: it goes once nothing names it (files.js). */
api.post('/api/note-files/:id/replaced', async (ctx) => {
  const user = requireUser(ctx);
  replacedFile(user.id, idParam(ctx));
  sendJson(ctx.res, 200, { ok: true });
});

/** A drawing kept on a device without a signal, up now, at the end of a note nobody has open there. */
api.post('/api/note-files/:id/place', async (ctx) => {
  const user = requireUser(ctx);
  placeFile(user.id, idParam(ctx));
  sendJson(ctx.res, 200, { ok: true });
});

api.delete('/api/note-files/:id', async (ctx) => {
  const user = requireUser(ctx);
  deleteFile(user.id, idParam(ctx));
  sendJson(ctx.res, 200, { ok: true });
});

/* ------------------------------- public page ------------------------------ */

// A note's public page: a link anyone may open, read only (public-page.js). Its owner turns it on
// and off; `GET /api/public/:token[?embed=1]` is the page's, refused (403 embed_not_allowed) to an
// owner whose plan doesn't embed, kept by nobody and listed by no search engine.
publicRoutes(api, { user: requireUser, id: (ctx) => idParam(ctx) });

/**
 * A picture or a PDF the page shows, through its token: the app's own address for it needs a
 * session. Served by the suite as the other one (its type, nosniff, its name), but kept by
 * nobody: the suite's `private, no-cache` gives way to no-store, which writeHead would otherwise
 * put back over what was set before it.
 */
api.get('/api/public/:token/files/:fileId', async (ctx) => {
  publicHeaders(ctx.res);
  const file = publicFile(ctx.params.token, ctx.params.fileId);
  const writeHead = ctx.res.writeHead.bind(ctx.res);
  ctx.res.writeHead = (status, headers = {}) => writeHead(status, { ...headers, 'Cache-Control': 'no-store' });
  suite.uploads.serve(ctx.req, ctx.res, file);
});

/* -------------------------------- versions -------------------------------- */

api.get('/api/notes/:id/versions', async (ctx) => {
  const user = requireUser(ctx);
  // A page at a time (`?before=<the last version id shown>` for the next), with has_more.
  const before = ctx.query.get('before');
  sendJson(ctx.res, 200, listVersions(user.id, idParam(ctx), { page: true, before: before || null }));
});

api.get('/api/versions/:id', async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, getVersion(user.id, idParam(ctx)));
});

api.post('/api/versions/:id/restore', async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, restoreVersion(user.id, idParam(ctx)));
});

/* -------------------------------- templates ------------------------------- */

/** The built-in templates in the person's language, then their own; none when the plan has no templates. */
api.get('/api/note-templates', async (ctx) => {
  const user = requireUser(ctx);
  const allowed = templatesAllowed(user.id);
  sendJson(ctx.res, 200, {
    allowed,
    templates: allowed ? [...builtInTemplates(translator(languageFor(ctx.req, user))), ...ownTemplates(user.id)] : [],
  });
});

/** Keeps a text as one of the person's templates; one of the same name gets the new text. */
api.post('/api/note-templates', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const { template, replaced } = saveTemplate(user.id, { name: body.name, body: body.body });
  sendJson(ctx.res, replaced ? 200 : 201, { ...template, replaced });
});

api.patch('/api/note-templates/:id', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 200, updateTemplate(user.id, idParam(ctx), { name: body.name, body: body.body }));
});

api.delete('/api/note-templates/:id', async (ctx) => {
  const user = requireUser(ctx);
  deleteTemplate(user.id, idParam(ctx));
  sendJson(ctx.res, 200, { ok: true });
});

/* ------------------------------ from other apps ----------------------------- */

/**
 * Notebooks and notes from another app, read by the browser (public/js/import/): what would
 * happen with `dry_run`, then for real (import.js). Their pictures and PDFs go up after, through
 * the note's own route, and are named in its text with /api/import/files.
 */
api.post('/api/import', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 200, importNotes(user, body, { req: ctx.req }));
});

api.post('/api/import/files', async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, linkFiles(user, await readJson(ctx.req)));
});

/* ---------------------------------- tags ---------------------------------- */

api.get('/api/tags', async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, { tags: listTags(user.id) });
});

/* --------------------------------- search --------------------------------- */

api.get('/api/search', async (ctx) => {
  const user = requireUser(ctx);
  const q = str(ctx.query.get('q') ?? '', { field: 'q', max: 500 });
  // One more than asked for tells whether there are more than the 100 at most it gives.
  const limit = Math.min(listLimit(ctx), 100);
  const found = searchNotes(user.id, q, { limit: limit + 1 });
  sendJson(ctx.res, 200, { notes: found.slice(0, limit), has_more: found.length > limit });
});
