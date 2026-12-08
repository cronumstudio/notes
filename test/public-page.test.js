/**
 * A note's public page (server/public-page.js): its notebook's owner turns a link on, anyone with
 * it reads the note —never its versions, tags, notebook or anyone else's name—, turned off it stops
 * working, and a note that changes hands loses it. Its files through the token: only that note's,
 * only those its text shows. Embedding it in another site is Pro's (the common feature `embed`).
 *
 *   npm test (node --test test/public-page.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHarness, startApp, client as kitClient } from '../server/suite/tools/test-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// A database of its own, made when the server's modules are imported.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-public-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { accounts, run } = await import('../server/platform.js');
const store = await import('../server/store.js');
const pub = await import('../server/public-page.js');

const eva = accounts.create({ username: 'eva', password: 'eva-secret-1', email: 'eva@example.com', displayName: 'Eva', emailVerified: true });
const leo = accounts.create({ username: 'leo', password: 'leo-secret-1', email: 'leo@example.com', displayName: 'Leo', emailVerified: true });
const ana = accounts.create({ username: 'ana', password: 'ana-secret-1', email: 'ana@example.com', displayName: 'Ana', emailVerified: true });

const trip = store.createNotebook(eva.id, { name: 'Secret trip' });
store.shareNotebook(eva.id, trip.id, { email: 'leo@example.com', permission: 'edit' });
store.acceptShare(leo.id, trip.id);
const plan = store.createNote(eva.id, {
  notebookId: trip.id,
  body: '# Lisbon plan\n\n- [x] Flights\n- [ ] Hotel\n\nSee [the budget](#/notebook/3/n/9) and ![map](api/note-files/1).',
});
store.setNoteTags(eva.id, plan.id, ['private-tag']);
// Leo writes in it: his name is never on the page, though he changed it last.
const written = store.updateNote(leo.id, plan.id, { body: `${plan.body}\n\nLeo was here.` });
const tokenOf = (url) => new URL(url).searchParams.get('p');
const status = (fn) => {
  try {
    fn();
    return 200;
  } catch (err) {
    return err.status;
  }
};

test('off by default: nobody sees anything, and only its owner has the link', () => {
  assert.equal(store.getNote(eva.id, plan.id).public_url, null);
  assert.equal(store.getNote(leo.id, plan.id).public_url, undefined, 'an editor of its notebook never gets the key');
  assert.equal(status(() => pub.publicView('A'.repeat(32))), 404);
  assert.equal(status(() => pub.publicView('../etc')), 404);
});

test('turned on by its owner: a link, the same each time, and the note it shows', () => {
  const { url, since, embed } = pub.openPublic(eva.id, plan.id);
  assert.match(url, /^http:\/\/127\.0\.0\.1:1\/shared\.html\?p=[A-Za-z0-9_-]{32}$/);
  assert.ok(since && embed === true, 'without PLANS, embedding is allowed');
  assert.equal(pub.openPublic(eva.id, plan.id).url, url);
  assert.equal(store.getNote(eva.id, plan.id).public_url, url);

  const page = pub.publicView(tokenOf(url));
  assert.equal(page.note.title, 'Lisbon plan');
  assert.equal(page.note.owner, 'Eva');
  assert.equal(page.note.body, written.body);
  assert.equal(page.note.updated_at, written.updated_at);
  assert.equal(pub.publicView(tokenOf(url), { embed: true }).note.title, 'Lisbon plan');
  // What is never public: the notebook, tags, versions, who else wrote, ids, the token, emails
  // (the text aside: it is what was published, and its words are the owner's).
  const text = JSON.stringify({ ...page, note: { ...page.note, body: null } });
  assert.doesNotMatch(text, /Secret trip|private-tag|Leo"|leo@|eva@|notebook|version|public_token|"id"/);
  assert.deepEqual(Object.keys(page), ['note']);
});

test('only its notebook’s owner turns it on or off', () => {
  // An editor of the notebook, and someone the note itself was shared with to edit.
  store.shareNote(eva.id, plan.id, { email: 'ana@example.com', permission: 'edit' });
  store.acceptNoteShare(ana.id, plan.id);
  for (const someone of [leo, ana]) {
    assert.equal(status(() => pub.openPublic(someone.id, plan.id)), 403);
    assert.equal(status(() => pub.closePublic(someone.id, plan.id)), 403);
  }
  assert.equal(store.getNote(ana.id, plan.id).public_url, undefined);
  // Someone who doesn't see it at all: as if it didn't exist.
  const own = store.createNote(ana.id, { body: '# Ana’s' });
  assert.equal(status(() => pub.openPublic(eva.id, own.id)), 404);
});

test('turned off, the link stops working; on again, it is a new one', () => {
  const before = pub.openPublic(eva.id, plan.id).url;
  pub.closePublic(eva.id, plan.id);
  assert.equal(status(() => pub.publicView(tokenOf(before))), 404);
  assert.equal(store.getNote(eva.id, plan.id).public_url, null);
  const after = pub.openPublic(eva.id, plan.id).url;
  assert.notEqual(after, before);
  assert.equal(pub.publicView(tokenOf(after)).note.title, 'Lisbon plan');
});

test('in the trash it shows nothing; restored, the same link again', () => {
  const { url } = pub.openPublic(eva.id, plan.id);
  store.deleteNote(eva.id, plan.id);
  assert.equal(status(() => pub.publicView(tokenOf(url))), 404);
  store.restoreNote(eva.id, plan.id);
  assert.equal(pub.publicView(tokenOf(url)).note.title, 'Lisbon plan');
});

test('its files: only that note’s, only those its text shows', () => {
  const at = new Date().toISOString();
  const add = (noteId) => Number(run(`INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at)
    VALUES (?, 'x/none.png', 'p.png', 'image/png', 1, ?, ?)`, noteId, eva.id, at).lastInsertRowid);
  const other = store.createNote(eva.id, { notebookId: trip.id, body: '# Other' });
  const shown = add(plan.id);
  const kept = add(plan.id);
  const elsewhere = add(other.id);
  const note = store.getNote(eva.id, plan.id);
  store.updateNote(eva.id, plan.id, { body: `${note.body}\n\n![photo](api/note-files/${shown})\n\n[stray](api/note-files/${elsewhere})` });
  const token = tokenOf(pub.openPublic(eva.id, plan.id).url);
  assert.equal(pub.publicFile(token, shown).id, shown);
  assert.equal(status(() => pub.publicFile(token, kept)), 404, 'kept in its Files but not in its text');
  assert.equal(status(() => pub.publicFile(token, elsewhere)), 404, 'another note’s, though this text names it');
  assert.equal(status(() => pub.publicFile(token, 'x')), 404);
  assert.equal(status(() => pub.publicFile('B'.repeat(32), shown)), 404);
});

test('a note that changes hands loses its page', () => {
  const { url } = pub.openPublic(eva.id, plan.id);
  // Moved by its owner into a notebook of Leo's she may write in: Leo didn't publish it.
  const leos = store.createNotebook(leo.id, { name: 'Leo’s' });
  store.shareNotebook(leo.id, leos.id, { email: 'eva@example.com', permission: 'edit' });
  store.acceptShare(eva.id, leos.id);
  store.updateNote(eva.id, plan.id, { notebookId: leos.id });
  assert.equal(status(() => pub.publicView(tokenOf(url))), 404);
  assert.equal(store.getNote(leo.id, plan.id).public_url, null);
});

/* ------------------------------ plans, over HTTP ------------------------------ */

// The hosted catalog (PLANS=cronum-work): the link is Free's, embedding Pro's. A port of the range
// these tests may use (4620–4629).
test('Over HTTP with the suite’s plans: Free links, Pro embeds; the headers; the files', async (t) => {
  const { check, assertPassed } = createHarness();
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
    prefix: 'notes-public-http-', port: 4620,
    env: { PLANS: 'cronum-work', ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' },
  });
  t.after(() => app.stop());
  check('Starts with PLANS=cronum-work', !app.down, `${app.down}\n${app.log.slice(-2000)}`);
  assertPassed('The server did not start');
  const BASE = app.base;
  const client = () => kitClient(BASE, { cookieName: 'notes_sid', headers: { Origin: BASE } });
  const admin = client();
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  const person = async (username) => {
    const made = await admin('POST', '/api/admin/users', { username, display_name: username.toUpperCase(), password: `${username}-secret-1` });
    const browser = client();
    await browser('POST', '/api/auth/login', { username, password: `${username}-secret-1` });
    return { id: made.data?.id ?? made.data?.user?.id, browser };
  };
  const free = await person('fay');
  const pro = await person('pia');
  const anyone = (url) => fetch(`${BASE}${url}`).then(async (res) => ({ status: res.status, headers: res.headers, data: await res.json().catch(() => null) }));
  const unkept = (res) => res.headers.get('cache-control') === 'no-store' && res.headers.get('x-robots-tag') === 'noindex';

  // Free: a picture in a note, and the page.
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  const note = (await free.browser('POST', '/api/notes', { body: '# Fay’s page' })).data;
  const picture = await fetch(`${BASE}/api/notes/${note.id}/files?name=dot.png`, {
    method: 'POST', headers: { Origin: BASE, Cookie: free.browser.cookie, 'Content-Type': 'image/png' }, body: PNG,
  }).then((res) => res.json());
  await free.browser('PATCH', `/api/notes/${note.id}`, { body: `# Fay’s page\n\n![dot](${picture.url})` });
  const opened = await free.browser('POST', `/api/notes/${note.id}/public`, {});
  const token = new URL(opened.data?.url || 'http://x/').searchParams.get('p');
  check('Free turns the page on (publish), and is told it can’t embed it',
    opened.status === 200 && opened.data.embed === false && /\/shared\.html\?p=/.test(opened.data.url), JSON.stringify(opened.data));
  const page = await anyone(`/api/public/${token}`);
  check('Anyone reads it, without a session, kept by nobody and listed by no search engine',
    page.status === 200 && page.data.note?.title === 'Fay’s page' && page.data.note.owner === 'FAY' && unkept(page), JSON.stringify(page.data));
  const framed = await anyone(`/api/public/${token}?embed=1`);
  check('…but embedded it is refused: 403 embed_not_allowed, with the same headers',
    framed.status === 403 && framed.data?.error === 'embed_not_allowed' && unkept(framed), JSON.stringify([framed.status, framed.data]));
  const file = await fetch(`${BASE}/api/public/${token}/files/${picture.id}`);
  const bytes = Buffer.from(await file.arrayBuffer());
  check('Its picture comes through the token, as it is, kept by nobody',
    file.status === 200 && file.headers.get('content-type') === 'image/png' && bytes.equals(PNG) && unkept(file)
    && file.headers.get('x-content-type-options') === 'nosniff', `${file.status} ${file.headers.get('cache-control')}`);
  check('…while its own address still needs a session', (await fetch(`${BASE}/${picture.url}`)).status === 401);

  // Pro, by a grant: embedding.
  const granted = await admin('POST', '/api/admin/grants', { subject_id: pro.id, plan: 'pro' });
  const proNote = (await pro.browser('POST', '/api/notes', { body: '# Pia’s page' })).data;
  const proOpened = await pro.browser('POST', `/api/notes/${proNote.id}/public`, {});
  const proToken = new URL(proOpened.data?.url || 'http://x/').searchParams.get('p');
  const proFramed = await anyone(`/api/public/${proToken}?embed=1`);
  check('On Pro the page embeds', granted.status === 201 && proOpened.data?.embed === true
    && proFramed.status === 200 && proFramed.data.note?.title === 'Pia’s page' && unkept(proFramed),
  JSON.stringify([granted.status, proOpened.data, proFramed.status]));

  // Turned off: the page and its picture go at once.
  await free.browser('DELETE', `/api/notes/${note.id}/public`);
  check('Turned off, the page and its files answer 404',
    (await anyone(`/api/public/${token}`)).status === 404 && (await fetch(`${BASE}/api/public/${token}/files/${picture.id}`)).status === 404);

  // Any site may frame the public page, and only it (module.js embeds).
  const shared = await fetch(`${BASE}/shared.html`);
  const home = await fetch(`${BASE}/`);
  check('Its public page may be framed by any site, and nothing else of it',
    shared.status === 200 && /frame-ancestors \*/.test(shared.headers.get('content-security-policy'))
    && shared.headers.get('x-frame-options') === null
    && /frame-ancestors 'none'/.test(home.headers.get('content-security-policy')), shared.headers.get('content-security-policy'));
  assertPassed();
});
