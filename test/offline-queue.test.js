/**
 * What was done without a signal, and what the page showed of it: a note made offline lost after
 * the app started again offline, "Saving…" for good after a letter typed and taken back, what was typed since the last pause
 * wiped by a conflict, drafts painting an old text over the server's after left-behind
 * sent it, a note made offline waiting for Notes to be opened again, and a
 * drawing done after its note closed under the sheet. And forms that keep what is
 * written from a tap outside.
 *
 * state.js runs here as in the browser, on the kit's memoryLocal and a fake network (browser-state.js).
 *
 *   npm test (node --test test/offline-queue.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { page, freshState, newDevice } from './browser-state.js';
import { createConflictCopies } from '../public/js/conflict-copies.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const uncommented = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');
const LANGUAGES = ['en', 'es', 'fr', 'de', 'it'];
const STROKES = { v: 1, width: 300, height: 200, strokes: [{ tool: 'pen', color: '#000', size: 2, points: [1, 2, 0.5] }] };

/** The app started on this device for user 1, Notes on the page; `online` as the signal is. */
async function started({ online = true, device = null } = {}) {
  page.online = online;
  const local = device ?? await newDevice();
  await local.put('meta', 'owner', 1);
  const app = await freshState();
  app.openState();
  app.state.user = { id: 1, prefs: {} };
  // The copy claimed for them (main.js start): the queue sends.
  app.adoptQueue(app.state.user);
  return { app, local };
}

const queue = async (local) => (await local.entries('outbox')).map(([, op]) => op);

test.afterEach(() => page.reset());

/* --------------------------------- made offline --------------------------------- */

test('the drafts of notes made offline come back from the queue: texts, pinned, notebook, the trash', async () => {
  const { app } = await started();
  const ops = [
    { method: 'POST', path: '/api/notes', body: { notebook_id: 3, body: '', client_ref: 'tmp-a' }, tempId: 'tmp-a', ts: 1000 },
    { method: 'PATCH', path: '/api/notes/tmp-a', body: { body: '# Metro\n\nline 5', version: 1 }, ts: 2000 },
    { method: 'PATCH', path: '/api/notes/tmp-a', body: { body: '# Metro\n\nline 5 and 6', version: 2 }, ts: 3000 },
    { method: 'PATCH', path: '/api/notes/tmp-a', body: { pinned: true }, ts: 3500 },
    { method: 'PATCH', path: '/api/notes/12', body: { body: 'another note', version: 7 }, ts: 3600 },
    { method: 'POST', path: '/api/notes', body: { notebook_id: 3, body: '# Gone' }, tempId: 'tmp-b', ts: 4000 },
    { method: 'DELETE', path: '/api/notes/tmp-b', ts: 4100 },
    { method: 'POST', path: '/api/notes', body: { notebook_id: 3, body: '# Back' }, tempId: 'tmp-c', ts: 5000 },
    { method: 'DELETE', path: '/api/notes/tmp-c', ts: 5100 },
    { method: 'POST', path: '/api/notes/tmp-c/restore', ts: 5200 },
    { method: 'PATCH', path: '/api/notes/tmp-c', body: { notebook_id: 8 }, ts: 5300 },
    { method: 'POST', path: '/api/notes', body: { body: '' }, tempId: 'tmp-d', ts: 6000 },
    { method: 'DELETE', path: '/api/notes/tmp-d', ts: 6100 },
    { method: 'DELETE', path: '/api/trash/notes/tmp-d', ts: 6200 },
  ];
  const drafts = new Map(app.draftsFromQueue(ops).map((draft) => [draft.id, draft]));
  assert.deepEqual([...drafts.keys()], ['tmp-a', 'tmp-c'], 'trashed and thrown away ones are not there; one brought back is');
  const metro = drafts.get('tmp-a');
  assert.equal(metro.body, '# Metro\n\nline 5 and 6');
  assert.equal(metro.version, 3, 'as saveBody counts: each save one more');
  assert.equal(metro.title, 'Metro');
  assert.equal(metro.excerpt, 'line 5 and 6');
  assert.equal(metro.pinned, true);
  assert.equal(metro.notebook_id, 3);
  assert.equal(metro.fresh, true);
  assert.equal(metro.updated_at, new Date(3500).toISOString());
  assert.equal(drafts.get('tmp-c').notebook_id, 8);
  app.closeState();
});

test('a note made offline is on the list and opens after the app starts again offline', async () => {
  const first = await started({ online: false });
  const made = await first.app.newNote({ body: '' });
  const note = { ...made };
  await first.app.saveBody(note, '# Underground\n\nwritten on the train');
  first.app.closeState();
  assert.equal((await queue(first.local)).length, 2, 'all of it in the queue');

  // The phone let go of the app; it opens again, still without a signal: nothing in memory.
  const { app } = await started({ online: false, device: first.local });
  await app.loadList();
  const row = app.state.notes.find((n) => n.id === made.id);
  assert.ok(row, 'on the list');
  assert.equal(row.title, 'Underground');
  const opened = await app.loadNote(made.id);
  assert.equal(opened?.body, '# Underground\n\nwritten on the train', 'and it opens with every word');
  assert.equal(opened.version, 2);
  assert.equal((await app.keptNote(made.id))?.body, opened.body, 'drawn from the device on start too');
  assert.equal(await app.loadNote('tmp-never-made'), null);
  app.closeState();
});

test('a change of another account is no draft here', async () => {
  const device = await newDevice();
  await device.put('outbox', 'k1', { method: 'POST', path: '/api/notes', body: { body: '# Theirs' }, tempId: 'tmp-x', owner: 2, ts: 1 });
  const { app } = await started({ online: false, device });
  assert.equal(await app.loadNote('tmp-x'), null);
  app.closeState();
});

test('offline, a note this device hasn’t kept says so, not that it is gone; in every language', () => {
  const main = uncommented(read('public', 'js', 'main.js'));
  const showNote = main.slice(main.indexOf('async function showNote('), main.indexOf('async function offerHeldDrawings('));
  assert.match(showNote, /toast\(t\(isOffline\(\) \? 'notes\.notOnDevice' : 'notes\.notFound'\), \{ error: true \}\);/);
  assert.match(main, /route\.note \? keptNote\(route\.note\) : null/, 'one made offline is drawn from the device on start');
  for (const lang of LANGUAGES) {
    const catalog = JSON.parse(read('public', 'i18n', `${lang}.json`));
    assert.ok(catalog['notes.notOnDevice'], `${lang}: notes.notOnDevice`);
    assert.notEqual(catalog['notes.notOnDevice'], catalog['notes.notFound']);
  }
  assert.equal(JSON.parse(read('public', 'i18n', 'es.json'))['notes.notOnDevice'], 'Esta nota no está en este dispositivo.');
});

/* -------------------------- drafts after left-behind --------------------------- */

test('what left-behind sent leaves no draft: Notes opened again shows the server’s text, at its version', async () => {
  const { app } = await started({ online: false });
  const note = { id: 12, version: 4, body: 'before', notebook_id: 3 };
  await app.saveBody(note, 'what I wrote on closing');
  app.closeState();

  // The signal back, Notes away: the shell brings its copy up to date, and that sends the queue.
  page.online = true;
  page.serve('PATCH /api/notes/12', () => ({ id: 12, version: 5 }));
  page.serve('GET /api/notebooks', () => ({ notebooks: [] }));
  page.serve('GET /api/tags', () => ({ tags: [] }));
  await app.refreshCopy({ user: { id: 1, prefs: {} } });
  assert.deepEqual(page.sent.filter((r) => r.route.startsWith('PATCH')).map((r) => r.body), [{ body: 'what I wrote on closing', version: 4 }]);

  // The note changed elsewhere since (the computer, the person's AI); Notes opens again in the same page.
  page.serve('GET /api/notes/12', () => ({ id: 12, version: 9, body: 'changed on the computer', notebook_id: 3 }));
  app.openState();
  const opened = await app.loadNote(12);
  assert.equal(opened.body, 'changed on the computer');
  assert.equal(opened.version, 9, 'the next save starts from it: no conflict');
  app.closeState();
});

test('a draft still waiting shows over an older text, never over a newer one', async () => {
  const { app } = await started({ online: false });
  const note = { id: 30, version: 2, body: 'v2', notebook_id: 3 };
  await app.saveBody(note, 'mine, waiting');
  // The signal back, as Notes' question to the server finds it (state.js askServer).
  page.online = true;
  app.state.offline = false;
  page.serve('GET /api/notes/30', () => ({ id: 30, version: 2, body: 'v2', notebook_id: 3 }));
  assert.equal((await app.loadNote(30)).body, 'mine, waiting', 'the server hasn’t got it yet');
  page.serve('GET /api/notes/30', () => ({ id: 30, version: 3, body: 'someone else’s', notebook_id: 3 }));
  assert.equal((await app.loadNote(30)).body, 'someone else’s', 'the server has passed it: the waiting save is a conflict, with its copy');
  app.closeState();
  const state = uncommented(read('public', 'js', 'state.js'));
  assert.match(state, /if \(done && !onPage\) drafts\.clear\(\);/, 'left-behind with nothing left lets go of the drafts');
});

/* ------------------------- made offline, sent while away ------------------------- */

test('a note made offline goes while Notes is away, and everything this device keeps of it follows its real id', async () => {
  const first = await started({ online: false });
  const made = await first.app.newNote({ body: '' });
  const note = { ...made };
  await first.app.saveBody(note, '# Trip\n\nday one');
  await first.app.drawings.hold('sheet-1', made.id, STROKES);
  first.app.closeState();

  page.online = true;
  page.serve('POST /api/notes', () => ({ id: 77, number: 3, version: 1, body: '' }));
  page.serve('PATCH /api/notes/77', () => ({ id: 77, version: 2 }));
  page.serve('GET /api/notebooks', () => ({ notebooks: [] }));
  page.serve('GET /api/tags', () => ({ tags: [] }));
  await first.app.refreshCopy({ user: { id: 1, prefs: {} } });

  assert.deepEqual(page.sent.filter((r) => !r.route.startsWith('GET')).map((r) => r.route), ['POST /api/notes', 'PATCH /api/notes/77']);
  assert.equal((await queue(first.local)).length, 0, 'nothing waits for Notes');
  assert.equal(first.app.savedHere(77, 2), true, 'its save coming back as a notice is known as this tab’s');
  assert.deepEqual((await first.app.drawings.heldIn(77)).map(([key]) => key), ['sheet-1'], 'the strokes a sheet holds follow it');
  assert.equal(await first.app.realIdOf(made.id), 77);

  // Notes back on the page, its window still on the provisional route: the note opens by its real id.
  page.serve('GET /api/notes/77', () => ({ id: 77, version: 2, body: '# Trip\n\nday one', notebook_id: 3 }));
  first.app.openState();
  const opened = await first.app.loadNote(made.id);
  assert.equal(opened.id, 77);
  assert.equal(opened.body, '# Trip\n\nday one');
  first.app.closeState();

  // And after the page started again on that route.
  const again = await freshState();
  assert.equal(await again.realIdOf(made.id), 77);
});

test('a drawing kept for it still waits for Notes, pointed at the real id', async () => {
  const device = await newDevice();
  await device.put('outbox', 'k1', { id: 'a', method: 'POST', path: '/api/notes', body: { body: '' }, tempId: 'tmp-q', ts: 1 });
  await device.put('outbox', 'k2', { id: 'b', method: 'POST', path: '/api/notes/tmp-q/files?name=d.png', body: { drawing: 'd1' }, ts: 2 });
  const { app } = await started({ online: true, device });
  app.closeState();
  page.serve('POST /api/notes', () => ({ id: 91, number: 1, version: 1 }));
  page.serve('GET /api/notebooks', () => ({ notebooks: [] }));
  page.serve('GET /api/tags', () => ({ tags: [] }));
  await app.refreshCopy({ user: { id: 1, prefs: {} } });
  assert.deepEqual((await queue(device)).map((op) => op.path), ['/api/notes/91/files?name=d.png']);
  assert.equal(page.sent.some((r) => r.route.includes('/files')), false, 'its picture is Notes’ own to send');
});

/* ---------------------------- what a conflict wiped ----------------------------- */

test('a save is in the queue with its text and version before anything after it changes the note', async () => {
  const { app, local } = await started({ online: false });
  const note = { id: 40, version: 6, body: 'old', notebook_id: 3 };
  const saving = app.saveBody(note, 'typed since the last pause');
  // What main.js onConflict does next, at once: their text in the note.
  Object.assign(note, { body: 'theirs', version: 9 });
  await app.queued();
  const [op] = await queue(local);
  assert.deepEqual(op.body, { body: 'typed since the last pause', version: 6 });
  await saving;
  app.closeState();
});

test('on a conflict the editor is saved first, before their text and before the copy settles, so it joins that copy', async () => {
  const main = uncommented(read('public', 'js', 'main.js'));
  const handler = main.slice(main.indexOf('async onConflict('), main.indexOf('async onDropped('));
  const at = (what) => handler.indexOf(what);
  assert.ok(at('open.flush();') > 0, 'what the editor holds is saved');
  assert.ok(at('open.flush();') < at('open.update(theirs, { force: true });'), 'before their text replaces it');
  assert.ok(at('open.update(theirs, { force: true });') < at('await conflictCopies.keep('), 'nothing awaited in between: nothing typed is lost');
  assert.ok(at('await conflictCopies.keep(') < at('await queued();'), 'its outbox.add is waited for, never its send (that waits for this queue)');
  assert.doesNotMatch(handler, /await open\.flush\(\)|await current\.flush\(\)/);
  assert.match(handler, /forgetDraft\(theirs\.id\);/);

  // Why the order: the copy takes the saves queued before it was settled (conflict-copies.js).
  let clock = 0;
  const made = [];
  const updated = [];
  const copies = createConflictCopies({
    make: async (notebookId, text) => { made.push(text); return { id: 'tmp-copy', version: 1 }; },
    update: async (id, text) => { updated.push(text); },
    told: () => {},
    now: () => ++clock,
  });
  const flushedAt = ++clock;
  await copies.keep({ noteId: 40, notebookId: 3, version: 6, queuedAt: 0, text: () => 'first' });
  await copies.keep({ noteId: 40, notebookId: 3, version: 7, queuedAt: flushedAt, text: () => 'typed since' });
  assert.deepEqual([made, updated], [['first'], ['typed since']], 'one copy, brought up to date');
});

/* ---------------------------- "Saving…" for good ----------------------------- */

test('a pause with nothing to save says so, and the note shows again where its saves stand', () => {
  const editor = uncommented(read('public', 'js', 'editor.js'));
  const save = editor.slice(editor.indexOf('const save = () => {'), editor.indexOf("editor.on('update'"));
  assert.match(save, /if \(editor\.state\.doc === clean\) return onSettled\(\);/);
  assert.match(save, /if \(now === untouched\) return onSettled\(\);/);
  assert.match(save, /return onChange\(now\);/);
  const views = uncommented(read('public', 'js', 'views.js'));
  assert.match(views, /onSettled: \(\) => saving\.set\(standing\),/);
  assert.match(views, /setSaving: \(s\) => \{\s*standing = s;\s*saving\.set\(s\);\s*\}/, 'what the app last said: saved, kept on the device, offline');
  assert.match(views, /onInput: \(\) => \{\s*saving\.set\('saving'\);/, 'a key still shows «Saving…», without changing where the saves stand');
});

/* ------------------------- a drawing under a closed note -------------------------- */

test('a drawing stored after its editor went goes into its note, and Back closes the sheet, not the note', () => {
  const editor = uncommented(read('public', 'js', 'editor.js'));
  const drawOn = editor.slice(editor.indexOf('async function drawOn('), editor.indexOf('function draw()'));
  assert.match(drawOn, /if \(!editor\.isDestroyed\) putDrawing\(stored, data, was\);\s*else onDrawingAway\?\.\(stored, \{ data, was \}\);/);
  assert.doesNotMatch(drawOn, /result\.dropped \|\| editor\.isDestroyed/, 'no longer dropped with the editor');
  assert.match(drawOn, /late: \(answer\) => \{ if \(stored\) into\(answer\.data\); \}/, 'taken after the sheet went without an answer, too');
  const drawing = uncommented(read('public', 'js', 'drawing.js'));
  assert.match(drawing, /if \(unansweredAway && answer\?\.file\) \{\s*unansweredAway = false;\s*holder\.settled\(\);\s*late\?\.\(answer\);/);
  assert.match(uncommented(read('public', 'js', 'views.js')), /onDrawingAway: canEdit \? \(stored, options\) => app\.placeDrawing\(note, stored, options\) : null/);

  const main = uncommented(read('public', 'js', 'main.js'));
  const place = main.slice(main.indexOf('async placeDrawing('), main.indexOf('async openRefusedDrawing('));
  assert.match(place, /if \(outboxHandlers\.onDrawing\(note\.id, stored, \{ data, was \}\)\) return;/, 'the note open again: into its editor');
  assert.match(place, /outbox\.add\(\{ method: 'POST', path: `\/api\/note-files\/\$\{stored\.id\}\/place`, body: \{\} \}\)/, 'else at the end of its text, from the server');
  assert.match(place, /toast\(t\('drawing\.placed'\)/);
  const onRoute = main.slice(main.indexOf('async function onRoute('), main.indexOf('async function leaveNote('));
  assert.ok(onRoute.indexOf('if (backFromSheet(next)) return;') < onRoute.indexOf('if (next.create)'), 'before anything moves');
  const back = main.slice(main.indexOf('function backFromSheet('), main.indexOf('async function onRoute('));
  assert.match(back, /closeDrawing\(\);\s*place\.hash = hashFor\(\{ \.\.\.state\.route, note: current\.note\.id \}\);\s*offerHeldDrawings\(\);/);
  const leave = main.slice(main.indexOf('async function leaveNote('), main.indexOf('async function showNote('));
  assert.match(leave, /!drawing && !\(await drawingFor\(note\.id\)\)/, 'a new note isn’t thrown away with a drawing on its way');
  for (const lang of LANGUAGES) {
    const catalog = JSON.parse(read('public', 'i18n', `${lang}.json`));
    assert.ok(catalog['drawing.placed'] && catalog['drawing.openNote'], `${lang}: drawing.placed, drawing.openNote`);
  }
});

test('whether a drawing is on its way into a note: kept in the queue, or held from a sheet', async () => {
  const { app, local } = await started({ online: false });
  await local.put('outbox', 'k1', { method: 'POST', path: '/api/notes/5/files?name=a.png', body: { drawing: 'k' } });
  await local.put('outbox', 'k2', { method: 'PATCH', path: '/api/notes/6', body: { body: 'x', version: 1 } });
  assert.equal(await app.drawingFor(5), true);
  assert.equal(await app.drawingFor(6), false);
  await app.drawings.hold('sheet-6', 6, STROKES);
  assert.equal(await app.drawingFor(6), true);
  assert.equal(await app.drawingFor(55), false, 'not another note whose id starts the same');
  app.closeState();
});

/* -------------------------- forms keep what is written --------------------------- */

test('the forms whose text waits for a button keep it from a tap outside; lists and dialogs that save themselves don’t ask', () => {
  const dialogs = uncommented(read('public', 'js', 'dialogs.js'));
  const of = (name) => dialogs.slice(dialogs.indexOf(`export function ${name}(`), dialogs.indexOf('\nexport ', dialogs.indexOf(`export function ${name}(`) + 1));
  assert.match(of('tagsDialog'), /keepTyped: true/, 'tagsDialog');
  // The kit's form dialog keeps what is typed unless told not to: Notes' forms are its.
  for (const form of ['notebookDialog', 'groupDialog', 'templateDialog']) assert.match(of(form), /openForm\(\{/, form);
  const openForm = dialogs.slice(dialogs.indexOf('function openForm('), dialogs.indexOf('\n}\n', dialogs.indexOf('function openForm(')));
  assert.match(openForm, /return formDialog\(\{/);
  assert.doesNotMatch(openForm, /keepTyped/);
  for (const list of ['moveDialog', 'groupPickDialog', 'historyDialog', 'publicDialog', 'filesDialog']) assert.doesNotMatch(of(list), /keepTyped/, list);
  const editor = uncommented(read('public', 'js', 'editor.js'));
  const link = editor.slice(editor.indexOf('function link()'), editor.indexOf('const place = (files'));
  assert.match(link, /keepTyped: true/, 'a link’s address and words');
});
