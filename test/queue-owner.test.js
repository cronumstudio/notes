/**
 * Whose the changes waiting on a device are, and that nothing waiting goes before the server has
 * said who is signed in. A session can end without signing out (it expires, «sign out everywhere»,
 * an admin) with changes still waiting in Notes' queue, and someone else sign in on the same
 * browser. The claim (device.js claimCopy, the kit's createDeviceCopy) lets that queue go when it
 * isn't the new person's; but the queue listened to the browser's `online` from the moment Notes
 * was put on the page and its changes didn't say whose they were, so the signal coming back while
 * the new person was signing in sent the other person's changes with the new session, before the
 * claim had decided. Now nothing goes until the claim (state.js adoptQueue), each change keeps whose
 * it is (the kit's outbox `owner`) and the device whose the queue is (`meta.outbox-owner`).
 *
 * state.js runs here as in the browser, on the kit's memoryLocal and a fake network (browser-state.js).
 *
 *   npm test (node --test test/queue-owner.test.js for this alone)
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { page, freshState, newDevice } from './browser-state.js';

// device.js imports the kit from ../suite/, which browser-state.js finds: so it comes after it.
const { claimCopy } = await import('../public/js/device.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const uncommented = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');

const ana = { id: 3, name: 'Ana', prefs: {} };
const ben = { id: 8, name: 'Ben', prefs: {} };
const anasNote = () => ({ id: 5, version: 2, body: 'before', notebook_id: 1 });

// The window, as the browser has it: the kit's outbox listens to its `online` from the moment Notes
// is put on the page (state.js openState).
const win = new EventTarget();
globalThis.addEventListener = win.addEventListener.bind(win);
globalThis.removeEventListener = win.removeEventListener.bind(win);

/** The signal back: the browser says so (`online`), and Notes sends what waits (main.js back). */
async function signalBack(app) {
  page.online = true;
  win.dispatchEvent(new Event('online'));
  return app.flush({ force: true });
}

/** What reached the server, other than reads: `METHOD /path`, in order. */
const writes = () => page.sent.filter((r) => !r.route.startsWith('GET ')).map((r) => r.route);
const queue = async (local) => (await local.entries('outbox')).map(([, op]) => op);

/** Ana's app on this device, without a signal: the copy claimed for her, and one change she left waiting. */
async function anaLeftAChange(local) {
  page.online = false;
  const hers = await freshState();
  hers.openState();
  await claimCopy(local, ana);
  hers.adoptQueue(ana);
  await hers.saveBody(anasNote(), 'Ana’s words, written offline');
  hers.closeState();
}

test.afterEach(() => page.reset());

test('Ana’s change left waiting never goes with Ben’s session, though the signal comes back before the claim', async () => {
  // Ana's device: her copy, and a change she left waiting without a signal, kept as Notes kept
  // them before they said whose they were. Then her session ended without signing out.
  const local = await newDevice();
  await claimCopy(local, ana);
  await local.put('outbox', '0000000001-0000', {
    id: 'ana-1', method: 'PATCH', path: '/api/notes/5', body: { body: 'Ana’s words, written offline', version: 2 }, ts: 1,
  });

  // Ben signs in on the same browser: Notes is put on the page, and its question of who is signed in
  // is on its way. The server would take the change as his: Ana shared note 5 with him.
  page.online = false;
  const app = await freshState();
  app.openState();
  page.serve('PATCH /api/notes/5', () => ({ id: 5, version: 3 }));

  // The signal comes back right then.
  await signalBack(app);
  assert.deepEqual(writes(), [], 'nothing waiting goes before the claim');

  // The server says it is Ben: the claim lets Ana's queue go, with the rest of her copy.
  assert.equal(await claimCopy(local, ben), 'all');
  assert.deepEqual(await queue(local), []);
  app.adoptQueue(ben);
  await signalBack(app);
  assert.deepEqual(writes(), [], 'nor after it');

  // What Ben writes is his, and goes.
  page.serve('PATCH /api/notes/9', () => ({ id: 9, version: 2 }));
  assert.equal(await app.saveBody({ id: 9, version: 1, body: '', notebook_id: 2 }, 'Ben’s words'), true);
  assert.deepEqual(writes(), ['PATCH /api/notes/9']);
  app.closeState();
});

test('each change keeps whose it is and the device whose the queue is: one of another account is let go, never sent', async () => {
  const local = await newDevice();
  await anaLeftAChange(local);
  assert.deepEqual((await queue(local)).map((op) => op.owner), ['3'], 'her change says it is hers');
  assert.equal(await local.get('meta', 'outbox-owner'), 3, 'and the device, that the queue is');

  const app = await freshState();
  app.openState();
  page.serve('PATCH /api/notes/5', () => ({ id: 5, version: 3 }));
  await signalBack(app);
  assert.deepEqual(writes(), [], 'Ben signing in, the signal back: nothing goes before the claim');
  assert.equal(await claimCopy(local, ben), 'all');
  assert.equal(await local.get('meta', 'outbox-owner'), 8, 'the queue is Ben’s now');
  app.adoptQueue(ben);

  // A tab of Ana's still open saves once more, after the claim: her change, let go and never sent.
  await local.put('outbox', '0000000009-0000', {
    id: 'ana-late', method: 'PATCH', path: '/api/notes/5', body: { body: 'one more', version: 3 }, owner: '3', ts: 9,
  });
  await signalBack(app);
  assert.deepEqual(writes(), []);
  assert.deepEqual(await queue(local), [], 'it leaves the queue');
  app.closeState();

  // Nor while Notes is away, when Cronum Work's shell brings its copy up to date (left-behind.js).
  await local.put('outbox', '0000000010-0000', {
    id: 'ana-later', method: 'PATCH', path: '/api/notes/5', body: { body: 'and another', version: 3 }, owner: '3', ts: 10,
  });
  page.serve('GET /api/notebooks', () => ({ notebooks: [] }));
  page.serve('GET /api/tags', () => ({ tags: [] }));
  await app.refreshCopy({ user: ben });
  assert.deepEqual(writes(), []);
});

test('before the claim the queue isn’t even asked to send, now or later: the sign-in screen may wait for good', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const local = await newDevice();
  await claimCopy(local, ana);
  await local.put('outbox', '0000000001-0000', { id: 'ana-1', method: 'PATCH', path: '/api/notes/5', body: { body: 'hers', version: 2 }, ts: 1 });
  page.online = false;
  const app = await freshState();
  app.openState();
  const asked = [];
  const { flush } = app.outbox;
  app.outbox.flush = () => {
    asked.push('flush');
    return flush();
  };
  await signalBack(app);
  mock.timers.tick(10 * 60 * 1000);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual(asked, [], 'nor tried again every half minute');
  assert.deepEqual(writes(), []);
  app.closeState();
});

test('Ana signing in again: her changes wait for the claim, then go', async () => {
  const local = await newDevice();
  await anaLeftAChange(local);

  const app = await freshState();
  app.openState();
  page.serve('PATCH /api/notes/5', () => ({ id: 5, version: 3 }));
  await signalBack(app);
  assert.deepEqual(writes(), [], 'not before the server has said it is her');
  assert.equal(await claimCopy(local, ana), null, 'hers: nothing goes');
  app.adoptQueue(ana);
  assert.equal(await signalBack(app), true, 'then all of it');
  assert.deepEqual(page.sent.filter((r) => r.route === 'PATCH /api/notes/5').map((r) => r.body), [{ body: 'Ana’s words, written offline', version: 2 }]);
  app.closeState();
});

test('a queue kept before its changes said whose they were is the person’s who used the device last', async () => {
  // A device as Notes left it before: Ana's copy, and a change of hers that says nobody's.
  const before = async () => {
    const local = await newDevice();
    await local.put('meta', 'user', ana);
    await local.put('meta', 'owner', 3);
    await local.put('outbox', '0000000001-0000', { id: 'old', method: 'PATCH', path: '/api/notes/5', body: { body: 'kept long ago', version: 2 }, ts: 1 });
    return local;
  };
  const bens = await before();
  assert.equal(await claimCopy(bens, ben), 'all', 'someone else signs in: it goes');
  assert.deepEqual(await queue(bens), []);
  const hers = await before();
  assert.equal(await claimCopy(hers, ana), null, 'she signs in again: it stays, hers');
  assert.equal((await queue(hers)).length, 1);
  assert.equal(await hers.get('meta', 'outbox-owner'), 3, 'and from now on the device says whose it is');
});

test('without a signal, the person whose copy this is: what she writes goes when the signal comes back', async () => {
  const local = await newDevice();
  await claimCopy(local, ana);
  page.online = false;
  const app = await freshState();
  app.openState();
  // main.js start: no signal, and whoever used this device last is in (device.js whoOffline): hers.
  app.adoptQueue(ana);
  await app.saveBody(anasNote(), 'written on the train');
  assert.deepEqual(writes(), []);
  page.serve('PATCH /api/notes/5', () => ({ id: 5, version: 3 }));
  assert.equal(await signalBack(app), true);
  assert.deepEqual(writes(), ['PATCH /api/notes/5']);
  app.closeState();
});

test('put on the page again (Cronum Work), Notes claims again before anything goes', async () => {
  const local = await newDevice();
  await claimCopy(local, ana);
  page.online = false;
  const app = await freshState();
  app.openState();
  app.adoptQueue(ana);
  await app.saveBody(anasNote(), 'written before the window closed');
  app.closeState();

  // Taken off and put on again: someone else may have signed in meanwhile.
  app.openState();
  page.serve('PATCH /api/notes/5', () => ({ id: 5, version: 3 }));
  await signalBack(app);
  assert.deepEqual(writes(), [], 'this mount hasn’t claimed yet');
  app.adoptQueue(ana);
  await signalBack(app);
  assert.deepEqual(writes(), ['PATCH /api/notes/5']);
  app.closeState();
});

test('main.js: the queue is adopted right after the claim, and the start sends nothing before it', () => {
  const main = uncommented(read('public', 'js', 'main.js'));
  const start = main.slice(main.indexOf('async function start()'), main.indexOf('/* ------------------------------ on the page'));
  const claimed = start.indexOf("else if ((await claimCopy(local, user)) === 'all') forgetDrafts();");
  const adopted = start.indexOf('adoptQueue(user);');
  assert.ok(claimed > 0 && adopted > claimed, 'after the claim (or the copy’s person, without a signal)');
  assert.match(start.slice(claimed, adopted), /if \(signal\.aborted\) return;/, 'and only for this mount: one taken off meanwhile adopts nothing for the next');
  assert.ok(start.indexOf('flush(') > adopted, 'what the start sends goes after it');
  assert.equal(main.split('adoptQueue(').length, 2, 'nowhere else');
  assert.match(uncommented(read('public', 'js', 'device.js')), /deviceCopy\(\{ stores: COPY_STORES, owner: 'owner', outbox: OUTBOX_OWNER \}\)/);
  assert.match(uncommented(read('public', 'js', 'state.js')), /owner: \(\) => sender,/);
});
