/**
 * Someone else's copy is never drawn for whoever Cronum Work's shell knows is signed in. The
 * session of whoever used the browser last can end without signing out (it
 * expires, «sign out everywhere», an admin) with their copy kept in `notes-local`; the next person
 * signing in to Work saw that copy, notebooks, list and open note, until Notes' own question to the
 * server came back, and without a signal Notes took the last person (`meta.user`) as who is in.
 * And a device whose IndexedDB never opens isn't waited for: the start goes on without the copy.
 *
 *   npm test (node --test test/accounts-devices.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { memoryLocal, openLocal } from '../server/suite/web/local.js';
// place.js and device.js import the kit from ../suite/: found on disk here, so they come after it.
import '../server/suite/tools/web-resolve.mjs';

const { keptCopy, claimCopy, drawable, whoOffline } = await import('../public/js/device.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const uncommented = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');

const ana = { id: 3, name: 'Ana', prefs: { lang: 'es', sort: 'title' } };
const ben = { id: 8, name: 'Ben', prefs: {} };

/** A device Ana used last: her copy, and a change she left waiting. */
async function anasDevice() {
  const local = memoryLocal();
  await claimCopy(local, ana);
  await local.put('notes', 'notebooks', { notebooks: [{ id: 1, name: 'Ana’s' }] });
  await local.put('notes', 'list:all:', { notes: [{ id: 5, title: 'Ana’s plan' }] });
  await local.put('outbox', 'k1', { method: 'PATCH', path: '/api/notes/5', body: { body: 'hers', version: 2 } });
  return local;
}

test('the copy is drawn only when the shell knows nobody else is signed in', async () => {
  const local = await anasDevice();
  const kept = await keptCopy(local);
  assert.equal(kept.user.id, ana.id);
  assert.equal(drawable(kept, ben), null, 'Ben signed in to Work: Ana’s copy isn’t drawn for him');
  assert.equal(drawable(kept, { ...ana, prefs: {} }), kept, 'the same person: drawn at once, as before');
  assert.equal(drawable(kept, { id: '3' }), kept, 'an id as text is the same id');
  assert.equal(drawable(kept, null), kept, 'on Notes’ own page, or before the shell knows: as before');
  assert.equal(drawable(kept, { id: null }), kept);
  assert.equal(drawable(null, ben), null);

  // The server's answer then claims the device for Ben: Ana's copy goes whole, her queue too.
  assert.equal(await claimCopy(local, ben), 'all');
  assert.equal(await local.get('notes', 'list:all:'), undefined);
  assert.deepEqual(await local.entries('outbox'), []);
});

test('without a signal, who is in is the shell’s person when it knows one', async () => {
  const local = await anasDevice();
  assert.deepEqual(await whoOffline(local, null), { user: ana, kept: true }, 'Notes on its own: whoever used this device last');
  assert.deepEqual(await whoOffline(local, { id: 3, name: 'Ana' }), { user: ana, kept: true }, 'the same person: her own, with her preferences');
  assert.deepEqual(await whoOffline(local, ben), { user: ben, kept: false }, 'someone else: him, and the copy is claimed for him');
  assert.deepEqual(await whoOffline(memoryLocal(), ben), { user: ben, kept: false }, 'Notes never opened here: not the sign-in, which needs a signal');
  assert.deepEqual(await whoOffline(memoryLocal(), null), { user: null, kept: true });
});

test('main.js asks the shell before drawing the copy and when there is no signal', async () => {
  const main = uncommented(read('public', 'js', 'main.js'));
  const start = main.slice(main.indexOf('async function start()'), main.indexOf('/* ------------------------------ on the page'));
  assert.match(start, /const kept = drawable\(await keptCopy\(local\), place\.services\?\.user\?\.\(\) \?\? null\);/);
  assert.ok(start.indexOf('drawable(await keptCopy(local)') < start.indexOf('drawFromDevice(kept)'), 'before anything is drawn');
  assert.match(start, /if \(fromCopy\) local\.put\('meta', 'user', user\)\.catch\(\(\) => \{\}\);\s*else if \(\(await claimCopy\(local, user\)\) === 'all'\) forgetDrafts\(\);/,
    'a copy that wasn’t the same person’s is claimed, and what Notes holds of it in memory goes too');
  const who = main.slice(main.indexOf('const whoIsIn = '), main.indexOf('async function dropPreloaded('));
  assert.match(who, /return whoOffline\(local, place\.services\?\.user\?\.\(\) \?\? null\);/);
  // What it asks is the shell's own services, in a window; none on its own page, nor once Notes is taken off it.
  const { place, placeIn, placeGone } = await import('../public/js/place.js');
  const services = { user: () => ({ id: 7 }) };
  placeIn({ route: () => '', navigate() {}, onRoute() {}, active: () => true, services }, {}, null);
  assert.equal(place.services, services, 'only the shell’s services');
  placeGone();
  assert.equal(place.services, null);
  placeIn(null, null, null);
  assert.equal(place.services, null);
});

test('a device that never opens: what the start waits for gives up in the kit’s patience, not for good', async () => {
  // Asked to open, it never answers: no success, no error, no `blocked`.
  const hung = openLocal('notes', ['notes', 'notebooks'], { indexedDB: { open: () => ({}) }, patience: 60 });
  const at = Date.now();
  assert.equal(await keptCopy(hung), null, 'nothing to draw from it');
  assert.equal(await claimCopy(hung, ben), null, 'the claim isn’t waited for: it is settled once the device opens');
  assert.deepEqual(await whoOffline(hung, null), { user: null, kept: true });
  assert.deepEqual(await whoOffline(hung, ben), { user: ben, kept: false });
  assert.ok(Date.now() - at < 1000, `in its patience (${Date.now() - at} ms)`);
  assert.match(read('public', 'js', 'state.js'), /openLocal\('notes', \['notes', 'notebooks', DRAWINGS\], \{ patience: LOCAL_PATIENCE_MS \}\)/,
    'Notes’ store has the kit’s patience');
});
