/**
 * A drawing isn't lost when it can't go up. The sheet closed before knowing, and a failed upload
 * (no signal, 10 files in Free, the storage full) took the strokes with it, with nothing kept
 * anywhere. Now the sheet waits for the answer, and without a signal the
 * drawing waits on the device as a change of the queue.
 *
 *   npm test (node --test test/kept-drawings.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createKeptDrawings, deliverDrawing, isDrawing, fileIdOf, DRAWINGS } from '../public/js/kept-drawings.js';
import { sendLeftBehind } from '../public/js/left-behind.js';
import { sendWhileAway } from '../server/suite/web/outbox.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const uncommented = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-kept-drawings-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts, db } = await import('../server/platform.js');
const store = await import('../server/store.js');
const files = await import('../server/files.js');
const { createOutbox } = await import('../server/suite/web/outbox.js');
const { memoryLocal } = await import('../server/suite/web/local.js');
const { entitlements } = await import('../server/platform.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const drawing = (name = 'Drawing 1.png') => new File([PNG], name, { type: 'image/png' });
const STROKES = { width: 300, height: 200, strokes: [{ tool: 'pen', points: [[1, 2, 0.5]] }] };

/* --------------------------------- the sheet --------------------------------- */

test('the sheet goes only once the drawing has been taken', async () => {
  const log = [];
  let answer;
  const pending = new Promise((resolve) => { answer = resolve; });
  const going = deliverDrawing({
    save: async () => { log.push('saving'); await pending; log.push('saved'); },
    file: drawing(), data: STROKES,
    close: (result) => log.push(['close', result.data]),
    stay: () => log.push('stay'),
  });
  assert.deepEqual(log, ['saving'], 'still open while it goes');
  answer();
  assert.equal(await going, true);
  assert.deepEqual(log, ['saving', 'saved', ['close', STROKES]]);
});

test('a save that fails leaves the sheet open, with the reason and every stroke', async () => {
  for (const reason of ['No connection', 'too_many_files', 'plan_limit']) {
    let closed = false;
    let told = null;
    const went = await deliverDrawing({
      save: async () => { throw new Error(reason); },
      file: drawing(), data: STROKES,
      close: () => { closed = true; },
      stay: (error) => { told = error.message; },
    });
    assert.equal(went, false);
    assert.equal(closed, false, 'the sheet stays');
    assert.equal(told, reason);
  }
});

test('finish() in drawing.js hands the drawing over and has no other way to close with it', () => {
  const code = uncommented(read('public', 'js', 'drawing.js'));
  const finish = code.slice(code.indexOf('async function finish()'), code.indexOf("sheet.addEventListener('cancel'"));
  assert.match(finish, /await deliverDrawing\(\{/);
  assert.doesNotMatch(finish, /close\(\{ file:/, 'never closes first');
  assert.match(finish, /done\.disabled = false;/, '«Done» works again');
  assert.match(finish, /stage\.inert = true;/, 'nothing drawn while it goes: it would go with the sheet');
  const editor = uncommented(read('public', 'js', 'editor.js'));
  assert.match(editor, /save: async \(file, strokes\) => \{\s*stored = await onDrawing\(asIs\(file\), \{ data: strokes, was \}\);/);
  const main = uncommented(read('public', 'js', 'main.js'));
  assert.match(main, /if \(!\(err instanceof Offline\)\) throw new Error\(/, 'what isn’t a lost signal reaches the sheet, with its words');
  assert.match(main, /await drawings\.keep\(note\.id, file, \{ data, was \}\);/, 'no signal: on the device');
});

test('a new text for each thing said, in the five languages', () => {
  for (const language of ['en', 'es', 'fr', 'de', 'it']) {
    const texts = JSON.parse(read('public', 'i18n', `${language}.json`));
    for (const key of ['saving', 'notSaved', 'kept', 'notKept', 'refused', 'waiting', 'openAgain']) {
      assert.ok(texts[`drawing.${key}`], `${language}: drawing.${key}`);
    }
    assert.match(texts['drawing.notSaved'], /\{reason\}/);
    assert.match(texts['drawing.refused'], /\{reason\}/);
    assert.ok(texts['drawing.notSaved'].includes(texts['drawing.done']), `${language}: the button by its name`);
  }
});

test('the worker keeps the new files', () => {
  const worker = read('public', 'sw.js');
  assert.match(worker, /'js\/kept-drawings\.js'/);
  assert.match(worker, /'js\/conflict-copies\.js'/);
});

/* --------------------------- kept on the device ------------------------------ */

/** The real outbox on the kit's memory store, with kept drawings as the app wires them. */
function device({ upload, open = false, place = () => true } = {}) {
  const local = memoryLocal();
  const dropped = [];
  const box = createOutbox({
    local,
    locks: null,
    send: (op) => (isDrawing(op) ? kept.send(op) : Promise.resolve({ ok: true, sent: op.path })),
    onDropped: (event) => dropped.push(event),
  });
  const kept = createKeptDrawings({ local, add: (op) => box.add(op), upload, isOpen: () => open, place });
  return { local, box, kept, dropped };
}

test('without a signal it stays on the device, picture and strokes, as a change that waits', async () => {
  const { Offline } = await import('../server/suite/web/api.js');
  const uploads = [];
  const { local, box, kept } = device({ upload: async (at, blob, options) => { uploads.push(at); throw new Offline(); } });
  await kept.keep(12, drawing(), { data: STROKES });
  const [[, entry]] = await local.entries(DRAWINGS);
  assert.deepEqual(Buffer.from(entry.bytes), PNG, 'the picture, whole');
  assert.deepEqual(entry.data, STROKES);
  assert.equal(await box.count(), 1, 'counted as any change: asked about before signing out');
  await box.flush();
  assert.equal(uploads.length, 1);
  assert.equal(await box.count(), 1, 'still no signal: it waits');
  assert.equal((await local.entries(DRAWINGS)).length, 1, 'and the drawing with it');
});

test('with the signal back it goes up with a key, and the open note takes it', async () => {
  const uploads = [];
  const placed = [];
  const { local, box, kept } = device({
    open: true,
    upload: async (at, blob, options) => {
      uploads.push({ at, bytes: Buffer.from(await blob.arrayBuffer()), type: blob.type, key: options.key });
      return { id: 40, url: 'api/note-files/40', name: 'Drawing 1.png', mime: 'image/png' };
    },
    place: (noteId, stored, entry) => { placed.push({ noteId, stored: stored.id, data: entry.data }); return true; },
  });
  await kept.keep(12, drawing(), { data: STROKES });
  const [op] = await box.pending();
  await box.flush();
  assert.deepEqual(uploads, [{ at: `/api/notes/12/files?name=Drawing%201.png`, bytes: PNG, type: 'image/png', key: op.id }], 'the same key if it goes twice');
  assert.deepEqual(placed, [{ noteId: '12', stored: 40, data: STROKES }]);
  assert.equal(await box.count(), 0);
  assert.equal((await local.entries(DRAWINGS)).length, 0, 'let go of once the server has it');
});

test('drawn over another with the note open, the earlier copy is named; with the note closed, it goes at the end', async () => {
  const was = { src: 'api/note-files/9', pos: 3 };
  const seen = [];
  const upload = async (at) => { seen.push(at); return { id: 41, url: 'api/note-files/41' }; };
  const open = device({ open: true, upload });
  await open.kept.keep(12, drawing(), { data: STROKES, was });
  await open.box.flush();
  assert.match(seen[0], /&replaces=9$/);

  seen.length = 0;
  const closed = device({ open: false, upload, place: () => assert.fail('no editor to put it in') });
  await closed.kept.keep(12, drawing(), { data: STROKES, was });
  await closed.box.flush();
  assert.doesNotMatch(seen[0], /replaces/);
  assert.equal(await closed.box.count(), 0);
});

test('a note nobody has open here gets it after the saves that wait for that note', async () => {
  const sent = [];
  const local = memoryLocal();
  const box = createOutbox({
    local,
    locks: null,
    send: (op) => {
      if (isDrawing(op)) return kept.send(op);
      sent.push(op.path);
      return Promise.resolve({});
    },
  });
  const kept = createKeptDrawings({
    local,
    add: (op) => box.add(op),
    upload: async () => { sent.push('upload'); return { id: 50, url: 'api/note-files/50' }; },
    isOpen: () => false,
    place: () => assert.fail('nobody has it open'),
  });
  await box.add({ method: 'PATCH', path: '/api/notes/12', body: { body: 'before', version: 5 } });
  await kept.keep(12, drawing(), { data: STROKES });
  await box.add({ method: 'PATCH', path: '/api/notes/12', body: { body: 'after', version: 6 } });
  await box.flush();
  assert.deepEqual(sent, ['/api/notes/12', 'upload', '/api/notes/12', '/api/note-files/50/place'], 'its place at the end of the queue: no conflict with what waited');
});

test('a drawing in a new note follows the note’s real id', async () => {
  const uploads = [];
  const local = memoryLocal();
  const box = createOutbox({
    local,
    locks: null,
    send: (op) => (isDrawing(op) ? kept.send(op) : Promise.resolve({ id: 88 })),
  });
  const kept = createKeptDrawings({ local, add: (op) => box.add(op), upload: async (at) => { uploads.push(at); return { id: 1 }; } });
  await box.add({ method: 'POST', path: '/api/notes', body: { body: '' }, tempId: 'tmp-abc' });
  await kept.keep('tmp-abc', drawing('Sketch.png'), { data: STROKES });
  await box.flush();
  assert.deepEqual(uploads, ['/api/notes/88/files?name=Sketch.png']);
  assert.equal((await local.entries(DRAWINGS)).length, 0);
});

test('refused when it finally goes, the queue moves on and the drawing stays, marked, for its note to offer', async () => {
  const refusal = Object.assign(new Error('too_many_files'), { status: 400, code: 'too_many_files' });
  const { local, box, kept, dropped } = device({ upload: async () => { throw refusal; } });
  const key = await kept.keep(12, drawing(), { data: STROKES });
  await box.flush();
  assert.equal(await box.count(), 0, 'it doesn’t block what comes after');
  assert.equal(dropped.length, 1);
  assert.equal(await kept.refused(dropped[0].op, refusal), key);
  const [[foundKey, entry]] = await kept.refusedIn(12);
  assert.equal(foundKey, key);
  assert.deepEqual(entry.data, STROKES, 'the strokes are still here');
  assert.equal(entry.refused, 'too_many_files');
  assert.deepEqual(await kept.refusedIn(13), [], 'only for its own note');
  await kept.forget(key);
  assert.equal((await local.entries(DRAWINGS)).length, 0, 'gone only when someone decides');
});

test('sent twice after a cut answer, a drawing already let go of does nothing', async () => {
  let uploads = 0;
  const { local, kept } = device({ upload: async () => { uploads += 1; return { id: 1 }; } });
  const answer = await kept.send({ id: 'op', path: '/api/notes/12/files?name=a.png', body: { drawing: 'none' } });
  assert.deepEqual(answer, {});
  assert.equal(uploads, 0);
  assert.equal((await local.entries(DRAWINGS)).length, 0);
});

test('what Notes leaves in the queue goes without it, but a kept drawing waits for Notes: it needs its page', async () => {
  const rows = new Map([
    ['k001', { id: 'a', method: 'PATCH', path: '/api/notes/12', body: { body: 'x', version: 3 } }],
    ['k002', { id: 'b', method: 'POST', path: '/api/notes/12/files?name=a.png', body: { drawing: 'd1' } }],
    ['k003', { id: 'c', method: 'PATCH', path: '/api/notes/12', body: { body: 'y', version: 4 } }],
  ]);
  const local = { entries: async () => [...rows.entries()], delete: async (store, key) => { rows.delete(key); } };
  const sent = [];
  const done = await sendLeftBehind({
    sendAway: sendWhileAway, local, owner: 1, locks: null, online: () => true, write: async (method, at) => { sent.push(at); return {}; },
  });
  assert.equal(done, false);
  assert.deepEqual(sent, ['/api/notes/12'], 'stops there: nothing posts its key as if it were the file');
  assert.equal(rows.size, 2);
});

test('fileIdOf reads only a file’s own address', () => {
  assert.equal(fileIdOf('api/note-files/12'), 12);
  assert.equal(fileIdOf('https://x/api/note-files/12'), null);
  assert.equal(fileIdOf('api/note-files/12?download=1'), null);
  assert.equal(fileIdOf(undefined), null);
});

/* ---------------------------------- the server ------------------------------- */

const eva = accounts.create({ username: 'eva', password: 'eva-secret-1', email: 'eva@example.com' });
const ben = accounts.create({ username: 'ben', password: 'ben-secret-1', email: 'ben@example.com' });
const upload = (userId, noteId, name, options = {}) => files.saveFile(Readable.from([PNG]), { userId, noteId, name, ...options });

/** Free's cap of files per note, in a test without plans: the limit asked for is the one given. */
async function withCap(max, work) {
  const original = entitlements.limit;
  entitlements.limit = (user, feature) => (feature === 'files.per_note' ? max : original.call(entitlements, user, feature));
  try {
    return await work();
  } finally {
    entitlements.limit = original;
  }
}

test('a drawing drawn again in a full note fits: its earlier copy makes way, and it is the note’s own file', async () => {
  await withCap(2, async () => {
    const note = store.createNote(eva.id, { body: '# Full' });
    const first = await upload(eva.id, note.id, 'one.png');
    const second = await upload(eva.id, note.id, 'two.png');
    await assert.rejects(upload(eva.id, note.id, 'three.png'), /too_many_files/, 'full, as before');
    const redrawn = await upload(eva.id, note.id, 'two again.png', { replaces: second.id });
    assert.equal(redrawn.note_files.count, 2);
    assert.deepEqual(files.filesOf(eva.id, note.id).map((f) => f.id), [first.id, redrawn.id], 'the earlier copy out of the Files, at once');
    assert.ok(db.prepare('SELECT replaced_at FROM note_files WHERE id = ?').get(second.id).replaced_at, 'kept while a version names it');
  });
});

test('`replaces` makes no room with a file of another note, one given up already, or none', async () => {
  await withCap(1, async () => {
    const full = store.createNote(eva.id, { body: '# Full' });
    const other = store.createNote(eva.id, { body: '# Other' });
    await upload(eva.id, full.id, 'one.png');
    const elsewhere = await upload(eva.id, other.id, 'elsewhere.png');
    await assert.rejects(upload(eva.id, full.id, 'two.png', { replaces: elsewhere.id }), /too_many_files/, 'another note’s file');
    assert.equal(db.prepare('SELECT replaced_at FROM note_files WHERE id = ?').get(elsewhere.id).replaced_at, null, 'and it is left alone');
    await assert.rejects(upload(eva.id, full.id, 'two.png', { replaces: 99999 }), /too_many_files/, 'no such file');
    const gone = await files.saveFile(Readable.from([PNG]), { userId: eva.id, noteId: other.id, name: 'x.png', replaces: elsewhere.id });
    await assert.rejects(upload(eva.id, other.id, 'y.png', { replaces: elsewhere.id }), /too_many_files/, 'given up already: it no longer counts');
    assert.ok(gone.id);
  });
});

test('`replaces` is no way into someone else’s note', async () => {
  const hers = store.createNote(eva.id, { body: '# Hers' });
  const file = await upload(eva.id, hers.id, 'one.png');
  await assert.rejects(upload(ben.id, hers.id, 'two.png', { replaces: file.id }), (err) => err.status === 404 || err.status === 403);
  assert.equal(db.prepare('SELECT replaced_at FROM note_files WHERE id = ?').get(file.id).replaced_at, null);
});

test('placeFile puts it at the end of its note’s text, for whoever writes in it', async () => {
  const note = store.createNote(eva.id, { body: '# Trip\n\nSome text' });
  const file = await upload(eva.id, note.id, 'Drawing 1.png');
  assert.throws(() => files.placeFile(ben.id, file.id), (err) => err.status === 404 || err.status === 403);
  files.placeFile(eva.id, file.id);
  const body = store.getNote(eva.id, note.id).body;
  assert.ok(body.endsWith(`![Drawing 1.png](${file.url})\n`), body);
  assert.ok(body.startsWith('# Trip\n\nSome text'), 'what was there stays');
});

test('a new note starts at the version a conflict copy’s first save counts from', () => {
  const copy = store.createNote(eva.id, { body: 'Copy' });
  assert.equal(copy.version, 1);
  const updated = store.updateNote(eva.id, copy.id, { body: 'Copy again', baseVersion: 1 });
  assert.equal(updated.version, 2);
  assert.throws(() => store.updateNote(eva.id, copy.id, { body: 'stale', baseVersion: 1 }), /note_conflict/);
});
