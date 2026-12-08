/**
 * The start's first reads (state.js readEarly): with someone likely
 * signed in, main.js asks the sidebar, the templates, the list and the open note together with the
 * question of who it is, not after its answer. The reads after it take those answers instead of
 * asking again, each once; what nobody took is forgotten (dropEarly). And the install's settings
 * (/api/auth/config) are asked when something needs them, not on every start.
 *
 *   npm test (node --test test/start-reads.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { page, freshState } from './browser-state.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const asked = (route) => page.sent.filter((s) => `${s.route}${s.url.includes('?') ? `?${s.url.split('?')[1]}` : ''}` === route).length;

test.afterEach(() => page.reset());

async function started() {
  const app = await freshState();
  app.openState();
  page.serve('GET /api/notebooks', () => ({ notebooks: [{ id: 3, name: 'Inbox' }], groups: [] }));
  page.serve('GET /api/tags', () => ({ tags: [{ name: 'red' }] }));
  page.serve('GET /api/note-templates', () => ({ templates: [] }));
  page.serve('GET /api/notes', () => ({ notes: [{ id: 12, title: 'Metro' }], has_more: false }));
  page.serve('GET /api/notes/12', () => ({ id: 12, title: 'Metro', body: '# Metro', version: 3 }));
  return app;
}

test('what the start reads first: the sidebar and the templates, and with the person their list (in their sort) and the note open', async () => {
  const app = await started();
  const route = { view: 'notebook', id: 3, note: 12 };
  assert.deepEqual(app.startReads(route, null), ['/api/notebooks', '/api/tags', '/api/note-templates'], 'without knowing whose, not the list');
  assert.deepEqual(app.startReads(route, { id: 1, prefs: { sort: 'title' } }),
    ['/api/notebooks', '/api/tags', '/api/note-templates', '/api/notes?notebook=3&sort=title', '/api/notes/12']);
  assert.deepEqual(app.startReads({ view: 'all', id: null, note: 'tmp-a' }, { id: 1, prefs: {} }),
    ['/api/notebooks', '/api/tags', '/api/note-templates', '/api/notes?sort=updated'], 'a note made here offline is not asked');
  assert.deepEqual(app.startReads({ view: 'all', id: null, note: null, create: true }, { id: 1, prefs: {} }),
    ['/api/notebooks', '/api/tags', '/api/note-templates'], '«New note» from the icon: the note is made, no list yet');
  app.closeState();
});

test('read ahead, each is asked once: the reads after it take its answer, and keep it on the device', async () => {
  const app = await started();
  const user = { id: 1, prefs: {} };
  app.readEarly(app.startReads({ view: 'all', id: null, note: 12 }, user));
  for (const route of ['GET /api/notebooks', 'GET /api/tags', 'GET /api/note-templates', 'GET /api/notes?sort=updated', 'GET /api/notes/12']) {
    assert.equal(asked(route), 1, `${route} asked ahead`);
  }
  app.state.user = user;
  app.state.route = { view: 'all', id: null, note: 12 };
  await Promise.all([app.loadNotebooks(), app.loadTemplates(), app.loadList(), app.loadNote(12)]);
  for (const route of ['GET /api/notebooks', 'GET /api/tags', 'GET /api/note-templates', 'GET /api/notes?sort=updated', 'GET /api/notes/12']) {
    assert.equal(asked(route), 1, `${route} not asked again`);
  }
  assert.deepEqual(app.state.notebooks.map((nb) => nb.id), [3]);
  assert.deepEqual(app.state.notes.map((n) => n.id), [12]);
  assert.deepEqual(await app.local.get('notes', 'notebooks'), { notebooks: [{ id: 3, name: 'Inbox' }], groups: [] }, 'kept on the device as any read');
  // Taken once: the next read asks the server again.
  await app.loadNotebooks();
  assert.equal(asked('GET /api/notebooks'), 2);
  app.closeState();
});

test('what nobody took is forgotten (someone else, nobody, another route): the read after it asks the server', async () => {
  const app = await started();
  app.readEarly(['/api/notebooks', '/api/tags']);
  app.dropEarly();
  app.state.user = { id: 1, prefs: {} };
  await app.loadNotebooks();
  assert.equal(asked('GET /api/notebooks'), 2, 'the one read ahead, and the read itself');
  // Taken off the page (closeState), the same.
  app.readEarly(['/api/note-templates']);
  app.closeState();
  app.openState();
  await app.loadTemplates();
  assert.equal(asked('GET /api/note-templates'), 2);
  app.closeState();
});

test('main.js: who is signed in and the first reads go together; the install settings only when needed', () => {
  const main = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  const start = main.slice(main.indexOf('async function start()'), main.indexOf('/* ------------------------------ on the page'));
  assert.ok(start.indexOf('const me = whoIsIn();') < start.indexOf('readEarly(startReads(') && start.indexOf('readEarly(startReads(') < start.indexOf('await me;'),
    'the reads go after the question, before its answer');
  assert.ok(start.indexOf("dropEarly();") > start.indexOf('await me;'), 'what is not the person\'s is forgotten');
  assert.doesNotMatch(start, /readStart\('\/api\/auth\/config'/, 'no install settings on every start');
  // Signing in, a file and Settings ask them (needConfig); with nobody known here, with the question.
  assert.match(start, /else needConfig\(\);/);
  assert.match(start, /signIn\(\{ app: [^}]*\}, config: await needConfig\(\) \}\)/);
  assert.match(main, /maxBytes: uploadLimit\(await needConfig\(\)\)/);
  assert.match(main, /await Promise\.all\(\[import\('\.\/settings\.js'\), needConfig\(\)\]\)/);
});
