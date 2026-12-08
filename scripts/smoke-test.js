/**
 * End-to-end smoke test, on the suite's test kit (server/suite/tools/test-kit.mjs).
 * Starts a real server on a temporary database and deletes it at the end. Notes as a module
 * of a host has a server of its own, in test/host.test.js.
 *
 *   npm test
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHarness, startServer, client as kitClient, mcp, rpc as kitRpc, sleep } from '../server/suite/tools/test-kit.mjs';
import { appChecks } from '../server/suite/tools/i18n.mjs';
import { checkConformance } from '../server/suite/tools/conformance.js';
import { parseMarkdown } from '../server/suite/web/markdown.js';
import { diff, words as wordsOfText, blocksOf, compareBlocks } from '../public/js/diff.js';
import { STANDING_INSTRUCTION } from '../server/mcp-prompts.js';
import { memoryLocal } from '../server/suite/web/local.js';
import { safeFileName, frontMatter, withFiles, zip } from '../public/js/export.js';
import { openZip } from '../server/suite/zip.js';
import { createShareBrake } from '../server/suite/share-brake.js';
// device.js imports the web kit from ../suite/, found on disk once this is in: so it is imported after it.
import '../server/suite/tools/web-resolve.mjs';

const { keptCopy, claimCopy, listKey } = await import('../public/js/device.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-test-'));
const LANGUAGES = ['en', 'es', 'fr', 'de', 'it'];
// Notes' limit of offers an hour (store.js), read and not imported: importing store.js opens a database.
const OFFERS_PER_HOUR = Number(/export const OFFERS_PER_HOUR = (\d+)/.exec(readFileSync(path.join(ROOT, 'server', 'store.js'), 'utf8'))[1]);

const { check, section, fail, finish } = createHarness();

// The server, on the DATA_DIR above: stop() leaves a folder it was given, so the end deletes it.
const server = await startServer(path.join(ROOT, 'server', 'index.js'), {
  dataDir: DATA_DIR,
  env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', PLANS: '' },
});
const BASE = server.base;

/** A browser: its own session cookie (notes_sid), JSON in and out, from Notes' own origin. */
const client = () => kitClient(BASE, { cookieName: 'notes_sid', headers: { Origin: BASE } });

/** An assistant: calls a tool with a token and returns its text. */
const assistant = (token) => mcp(BASE, token);
/** A raw JSON-RPC call to the MCP: → its JSON answer. */
const rpc = async (token, method, params = {}) => (await kitRpc(BASE, token, method, params)).json;

/** Until the server's log shows an email to `address`, or 3 s. */
async function mailed(address) {
  for (const until = Date.now() + 3000; !server.log.includes(`[mail] to ${address}`) && Date.now() < until;) await sleep(25);
}

/* --------------------------------- start ---------------------------------- */

/** The database itself, to set dates a test cannot wait for. */
const database = () => new DatabaseSync(path.join(DATA_DIR, 'notes.db'));

try {
  const down = await server.ready();
  if (down) throw new Error(`The server did not start: ${down}`);

  /* --- 0. The suite's conformance --- */
  section('0. Conformance with the suite');
  for (const r of await checkConformance({ baseUrl: BASE, username: 'admin', password: 'admin12345' })) {
    if (!r.skipped) check(`Suite: ${r.name}`, r.ok, r.detail);
  }

  /* --- 1. Accounts and preferences --- */
  section('1. Accounts and preferences');
  const admin = client();
  const login = await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  check('The administrator gets in', login.status === 200 && login.data.user.role === 'admin');
  check('The account never carries its hash', login.data.user.password_hash === undefined);
  check('Preferences start as automatic language (nothing seen yet) and last changed first',
    login.data.user.prefs.lang === 'auto' && login.data.user.prefs.lang_seen === null && login.data.user.prefs.sort === 'updated');
  const sorted = await admin('PATCH', '/api/me', { prefs: { sort: 'title' } });
  const oddSort = await admin('PATCH', '/api/me', { prefs: { sort: 'random', lang: 'es' } });
  check('The order of lists is kept; an unknown one falls back',
    sorted.data.user.prefs.sort === 'title' && oddSort.data.user.prefs.sort === 'updated' && oddSort.data.user.prefs.lang === 'es');
  const oddLanguage = await admin('PATCH', '/api/me', { prefs: { lang: 'xx' } });
  check('An unknown language is refused with a code (field_invalid, lang), and the choice stays',
    oddLanguage.status === 400 && oddLanguage.data.error === 'field_invalid' && oddLanguage.data.field === 'lang'
    && (await admin('GET', '/api/auth/me')).data.user?.prefs.lang === 'es', JSON.stringify(oddLanguage.data));
  const seen = await admin('PATCH', '/api/me', { prefs: { lang: 'auto', lang_seen: 'fr' } });
  check('The language the browser last used (lang_seen) is stored too, beside the choice and the order',
    seen.data.user?.prefs.lang === 'auto' && seen.data.user?.prefs.lang_seen === 'fr' && seen.data.user?.prefs.sort === 'updated', JSON.stringify(seen.data.user?.prefs));
  const oddSeen = await admin('PATCH', '/api/me', { prefs: { lang_seen: 'xx' } });
  check('…and "xx" is not a language it can be either (field_invalid, lang_seen)',
    oddSeen.status === 400 && oddSeen.data.field === 'lang_seen'
    && (await admin('GET', '/api/auth/me')).data.user?.prefs.lang_seen === 'fr', JSON.stringify(oddSeen.data));

  // In Cronum Work the modules share one database, so one users.prefs per person: Tasks, Projects
  // and Next keep theirs in the same row as Notes. Saving Notes' own leaves theirs as they are
  // (here put straight into the row), and /api/me still shows only Notes' own.
  const rowPrefs = (prefs) => {
    const db = database();
    try {
      if (prefs !== undefined) db.prepare("UPDATE users SET prefs = ? WHERE username = 'admin'").run(JSON.stringify(prefs));
      return JSON.parse(db.prepare("SELECT prefs FROM users WHERE username = 'admin'").get().prefs || '{}');
    } finally {
      db.close();
    }
  };
  const adminsBefore = rowPrefs();
  rowPrefs({ ...adminsBefore, elsewhere: { x: 1 }, stepAges: true });
  const ownSaved = await admin('PATCH', '/api/me', { prefs: { sort: 'title' } });
  const keptRow = rowPrefs();
  check('Saving a preference keeps the ones other modules keep in the same row (Cronum Work), and applies its own',
    ownSaved.status === 200 && ownSaved.data.user?.prefs.sort === 'title' && keptRow.sort === 'title'
    && keptRow.elsewhere?.x === 1 && keptRow.stepAges === true
    && !('elsewhere' in ownSaved.data.user.prefs) && !('stepAges' in ownSaved.data.user.prefs),
    JSON.stringify([ownSaved.data.user?.prefs, keptRow]));
  rowPrefs(adminsBefore);
  // The kit's report (i18n.js reportLanguage), as every app of the suite does.
  check('The web app tells the server the language its browser resolved while it follows "auto" (prefs.lang_seen), as every app of the suite does',
    /reportLanguage\(user, language, \{ send: \(body\) => api\.patch\('\/api\/me', body\) \}\);/.test(readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8'))
    && /lang_seen/.test(readFileSync(path.join(ROOT, 'server', 'suite', 'web', 'i18n.js'), 'utf8'))
    && /lang_seen/.test(readFileSync(path.join(ROOT, 'server', 'suite', 'prefs.js'), 'utf8')));

  // The most a file may weigh is the server's (suite-core uploads.js), told in /api/auth/config; the
  // upload hands it to the kit's photo code (suite/images.js) to warn before spending data.
  const toldMax = (await (await fetch(`${BASE}/api/auth/config`)).json())?.app?.uploads?.max_bytes;
  check('The page knows the server’s limit per file, and the upload hands it to the photo code',
    toldMax === 15 * 1024 * 1024
    // (asked the first time a file needs it: needConfig)
    && /prepare\(file, \{ maxBytes: uploadLimit\(await needConfig\(\)\) \}\)/.test(readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8')), String(toldMax));

  check('Without a session there is no API', (await fetch(`${BASE}/api/notes`)).status === 401);

  await admin('POST', '/api/admin/users', { username: 'eva', display_name: 'Eva', password: 'eva-secret-1' });
  await admin('POST', '/api/admin/users', { username: 'leo', display_name: 'Leo', password: 'leo-secret-1' });
  const eva = client();
  const leo = client();
  await eva('POST', '/api/auth/login', { username: 'eva', password: 'eva-secret-1' });
  await leo('POST', '/api/auth/login', { username: 'leo', password: 'leo-secret-1' });

  /* --- 2. Notebooks --- */
  section('2. Notebooks');
  const books = await eva('GET', '/api/notebooks');
  const inbox = books.data.notebooks?.[0];
  check('Everyone starts with an Inbox, without a name of its own',
    books.status === 200 && books.data.notebooks.length === 1 && inbox.is_inbox && inbox.name === '' && inbox.role === 'owner');
  const work = (await eva('POST', '/api/notebooks', { name: 'Work', color: '#2563EB' })).data;
  check('A notebook is made with its name and colour', work.name === 'Work' && work.color === '#2563EB' && !work.is_inbox);
  check('A colour that is not one is refused',
    (await eva('POST', '/api/notebooks', { name: 'Odd', color: 'red' })).data.error === 'field_invalid');
  check('A notebook needs a name', (await eva('POST', '/api/notebooks', { name: '  ' })).data.error === 'field_required');
  check('The Inbox keeps its name and stays',
    (await eva('PATCH', `/api/notebooks/${inbox.id}`, { name: 'Mine' })).data.error === 'inbox_fixed'
    && (await eva('DELETE', `/api/notebooks/${inbox.id}`)).data.error === 'inbox_fixed');
  const recoloured = await eva('PATCH', `/api/notebooks/${inbox.id}`, { color: '#059669' });
  check('…but it can change colour', recoloured.status === 200 && recoloured.data.color === '#059669');

  /* --- 3. Notes --- */
  section('3. Notes');
  const first = await eva('POST', '/api/notes', { body: '# Meeting with the supplier\n\nAcción: call on **Monday**\n- [ ] ask for the price' });
  check('A note without a notebook goes to the Inbox, as #1', first.status === 201 && first.data.notebook_id === inbox.id && first.data.number === 1);
  check('Its title is its first line, without the #', first.data.title === 'Meeting with the supplier');
  check('Its excerpt is what comes after, without marks',
    first.data.excerpt === 'Acción: call on Monday ask for the price', first.data.excerpt);
  check('It starts at version 1, written by whoever made it', first.data.version === 1 && first.data.created_by.name === 'Eva');
  const inWork = await eva('POST', '/api/notes', { notebook_id: work.id, body: 'Plain first line\nsecond' });
  const inWork2 = await eva('POST', '/api/notes', { notebook_id: work.id, body: '## Ideas' });
  check('Numbers count inside each notebook', inWork.data.number === 1 && inWork2.data.number === 2 && inWork2.data.title === 'Ideas');
  check('A note too long is refused with its field',
    (await eva('POST', '/api/notes', { body: 'x'.repeat(200_001) })).data.error === 'field_too_long');
  const ref = 'tmp-abcdef123456';
  const once = await eva('POST', '/api/notes', { body: 'Offline', client_ref: ref });
  const twice = await eva('POST', '/api/notes', { body: 'Offline', client_ref: ref });
  check('The same provisional id makes one note, not two', once.data.id === twice.data.id);
  // Made at run time: a fixed value here reads to a secret scanner as an API key.
  const keyed = { 'Idempotency-Key': `smoke-${Date.now()}-${process.pid}` };
  const sentOnce = await eva('POST', '/api/notes', { body: 'Sent twice' }, keyed);
  const sentAgain = await eva('POST', '/api/notes', { body: 'Sent twice' }, keyed);
  check('A write sent again with its key is done once', sentOnce.data.id === sentAgain.data.id);
  const listed = await eva('GET', '/api/notes');
  check('The list has every note, without its text', listed.data.notes.length === 5 && listed.data.notes.every((n) => n.body === undefined));
  check('Another person sees none of them',
    (await leo('GET', '/api/notes')).data.notes.length === 0
    && (await leo('GET', `/api/notes/${first.data.id}`)).status === 404
    && (await leo('PATCH', `/api/notes/${first.data.id}`, { body: 'mine' })).status === 404);

  // A list is paged: 200 notes a page, and `has_more` says whether there are more (the browser asks for the next page at the end).
  const pam = (await admin('POST', '/api/admin/users', { username: 'pam', display_name: 'Pam', password: 'pam-secret-1' })).data;
  const pamClient = client();
  await pamClient('POST', '/api/auth/login', { username: 'pam', password: 'pam-secret-1' });
  for (let i = 1; i <= 205; i++) await pamClient('POST', '/api/notes', { body: `Page note ${String(i).padStart(3, '0')}` });
  const page1 = (await pamClient('GET', '/api/notes?sort=title')).data;
  const page2 = (await pamClient('GET', '/api/notes?sort=title&offset=200')).data;
  const small = (await pamClient('GET', '/api/notes?sort=title&limit=100&offset=100')).data;
  check('A list of 205 notes: the first page has 200 and says there is more',
    page1.notes.length === 200 && page1.has_more === true, `${page1.notes.length} ${page1.has_more}`);
  check('…the next one has the other 5 and says there is no more',
    page2.notes.length === 5 && page2.has_more === false && page2.notes[0].title === 'Page note 201', `${page2.notes.length} ${page2.has_more}`);
  check('…together they are all the notes, none twice',
    new Set([...page1.notes, ...page2.notes].map((n) => n.id)).size === 205);
  check('…and a smaller page also says it, from where it is asked',
    small.notes.length === 100 && small.has_more === true && small.notes[0].title === 'Page note 101');
  check('A list that fits says there is no more, and the first page of a short one is the same as before',
    listed.data.has_more === false && Array.isArray(listed.data.notes));
  const pamId = pam.id;
  await admin('DELETE', `/api/admin/users/${pamId}`);

  /* --- 4. Saving and conflicts --- */
  section('4. Saving, conflicts and versions');
  const id = first.data.id;
  const saved = await eva('PATCH', `/api/notes/${id}`, { body: '# Meeting with the supplier\n\nAcción: call on Monday', version: 1 });
  check('A save from the current version counts one more', saved.status === 200 && saved.data.version === 2);
  const stale = await eva('PATCH', `/api/notes/${id}`, { body: 'from an old tab', version: 1 });
  check('A save from an older version is a conflict, with the note as it is now',
    stale.status === 409 && stale.data.error === 'note_conflict' && stale.data.note?.version === 2
    && stale.data.note.body.includes('Monday'), JSON.stringify(stale.data).slice(0, 200));
  const chained = await eva('PATCH', `/api/notes/${id}`, { body: '# Meeting with the supplier\n\nv3', version: 2 });
  const chained2 = await eva('PATCH', `/api/notes/${id}`, { body: '# Meeting with the supplier\n\nv4', version: 3 });
  check('Saves queued offline chain their versions', chained.data.version === 3 && chained2.data.version === 4);
  check('Saves close together by the same person keep no version', (await eva('GET', `/api/notes/${id}/versions`)).data.versions.length === 0);
  database().prepare("UPDATE notes SET updated_at = '2026-01-01T10:00:00.000Z' WHERE id = ?").run(id);
  await eva('PATCH', `/api/notes/${id}`, { body: '# Meeting with the supplier\n\nv5' });
  const versions = (await eva('GET', `/api/notes/${id}/versions`)).data.versions;
  check('Coming back after a while keeps the text before as a version', versions.length === 1 && versions[0].version === 4);
  const old = await eva('GET', `/api/versions/${versions[0].id}`);
  check('A version is read whole', old.data.body.endsWith('v4'));
  const restored = await eva('POST', `/api/versions/${versions[0].id}/restore`);
  const afterRestore = (await eva('GET', `/api/notes/${id}/versions`)).data.versions;
  check('Bringing it back keeps the current text as a version too',
    restored.data.body.endsWith('v4') && afterRestore.length === 2 && afterRestore.some((v) => v.version === 5));
  const pinned = await eva('PATCH', `/api/notes/${id}`, { pinned: true });
  check('Pinning changes neither the text nor the version', pinned.data.pinned && pinned.data.version === restored.data.version);
  check('Pinned notes go first in the list', (await eva('GET', '/api/notes')).data.notes[0].id === id
    && (await eva('GET', '/api/notes?pinned=1')).data.notes.length === 1);
  const moved = await eva('PATCH', `/api/notes/${id}`, { notebook_id: work.id });
  check('Moving a note gives it the next number there', moved.data.notebook_id === work.id && moved.data.number === 3);

  // What a version changed, as the history dialog marks it (public/js/diff.js, pure).
  let rebuilt = true;
  let shortest = true;
  for (let n = 0; n < 400; n++) {
    const pick = () => Array.from({ length: Math.floor(Math.random() * 14) }, () => 'abc'[Math.floor(Math.random() * 3)]);
    const a = pick();
    const b = pick();
    const steps = diff(a, b);
    rebuilt &&= steps.filter((x) => x.op !== 'ins').map((x) => a[x.a]).join('') === a.join('')
      && steps.filter((x) => x.op !== 'del').map((x) => b[x.b]).join('') === b.join('')
      && steps.every((x) => x.op !== 'same' || a[x.a] === b[x.b]);
  }
  shortest = diff([...'ABCABBA'], [...'CBABAC']).filter((x) => x.op !== 'same').length === 5;
  check('The comparison takes one text to the other, by the shortest way', rebuilt && shortest);
  check('Words are compared one by one, punctuation apart',
    wordsOfText('Don’t stop, ya: 12 años').map((w) => w.text).join('|') === 'Don’t|stop|,|ya|:|12|años');
  const compare = (before, after) => compareBlocks(blocksOf(parseMarkdown(before)), blocksOf(parseMarkdown(after)))
    .map((e) => `${e.status} ${e.block.kind}`).join(', ');
  const was = '# Meeting\n\nWe met the supplier on Monday.\n\n- [ ] Send the quote\n- [ ] Book the room\n\n'
    + '| a | b |\n|---|---|\n| 1 | 2 |\n\nAn old line that goes away entirely.';
  const now = '# Meeting notes\n\nWe met the supplier on Tuesday.\n\n- [x] Send the quote\n- [ ] Call Ana\n- [ ] Book the room\n\n'
    + '| a | b |\n|---|---|\n| 1 | 3 |\n\nA brand new closing paragraph here.';
  const marked = compare(was, now);
  check('Edited blocks are paired with what they were; new and gone ones stand alone', marked === [
    'changed heading', 'changed paragraph', 'changed item', 'ins item', 'same item', 'changed table',
    'del paragraph', 'ins paragraph'].join(', '), marked);
  check('An item put in a numbered list leaves the ones after it unmarked',
    compare('1. One\n2. Two\n3. Three', '1. One\n2. One and a half\n3. Two\n4. Three') === 'same item, ins item, same item, same item');
  check('The same text marks nothing', !/ins|del|changed/.test(compare(was, was)));

  /* --- 5. Tags --- */
  section('5. Tags');
  const tagged = await eva('PUT', `/api/notes/${id}/tags`, { tags: ['#client', 'Client', 'urgent '] });
  check('Tags are tidied: no #, no repeats, no spaces', tagged.data.tags.map((t) => t.name).join(',') === 'client,urgent',
    JSON.stringify(tagged.data));
  const tags = (await eva('GET', '/api/tags')).data.tags;
  check('Each tag says how many notes it has', tags.length === 2 && tags.every((t) => t.count === 1));
  check('The list filters by tag', (await eva('GET', `/api/notes?tag=${tags[0].id}`)).data.notes.length === 1);
  check('Too many tags on one note are refused',
    (await eva('PUT', `/api/notes/${id}/tags`, { tags: Array.from({ length: 31 }, (_, i) => `t${i}`) })).data.error === 'too_many_tags');

  /* --- 6. Search --- */
  section('6. Search');
  await eva('POST', '/api/notes', { notebook_id: work.id, body: '# Pedido de cables\n\nLlamar al proveedor por la acción pendiente' });
  const words = async (q, who = eva) => (await who('GET', `/api/search?q=${encodeURIComponent(q)}`)).data.notes || [];
  check('Accents don’t matter: "accion" finds "acción"', (await words('accion')).some((n) => n.title === 'Pedido de cables'));
  check('The start of a word is enough: "prove" finds "proveedor"', (await words('prove')).length === 1);
  check('Every word must be there', (await words('cables lunes')).length === 0 && (await words('cables llamar')).length === 1);
  const hit = (await words('proveedor'))[0];
  check('A result says where the words are, marked', /\u0002proveedor\u0003/.test(hit?.snippet || ''), hit?.snippet);
  check('Titles weigh more than text', (await words('meeting'))[0]?.id === id);
  check('Filters: notebook, tag and pinned',
    (await words('notebook:work')).length === 4 && (await words('notebook:inbox')).length === 2
    && (await words('tag:client')).length === 1 && (await words('is:pinned')).length === 1
    && (await words('notebook:"Wor" pedido')).length === 1);
  check('Quotes and stars typed by a person don’t break the search', (await eva('GET', `/api/search?q=${encodeURIComponent('"pedido * (')}`)).status === 200);
  check('Nobody finds someone else’s notes', (await words('proveedor', leo)).length === 0);

  /* --- 7. Sharing --- */
  section('7. Shared notebooks');
  const leoId = (await leo('GET', '/api/auth/me')).data.user.id;
  const adminId = (await admin('GET', '/api/auth/me')).data.user.id;
  const db = database();
  // Confirmed addresses: an offer by email reaches only an account that confirmed its own.
  for (const [username, email] of [['eva', 'eva@example.com'], ['leo', 'leo@example.com'], ['admin', 'admin@example.com']]) {
    db.prepare('UPDATE users SET email = ?, email_verified_at = ? WHERE username = ?').run(email, new Date().toISOString(), username);
  }
  const offer = (who, notebookId, body) => who('POST', `/api/notebooks/${notebookId}/shares`, body);
  const mailsTo = (address) => server.log.split(`[mail] to ${address}`).length - 1;
  // An address nobody has gets the answer an address with an account gets (compared with Leo's below); nothing is made or sent.
  const unknownOffer = await offer(eva, work.id, { email: 'nobody@example.com', permission: 'view' });
  check('An email with no account is answered like any other, and nothing is created or sent',
    unknownOffer.status === 200 && unknownOffer.data.invited === true && unknownOffer.data.share?.user.id === null
    && unknownOffer.data.share.user.name === 'nobody@example.com' && unknownOffer.data.share.accepted === false
    && !db.prepare('SELECT 1 FROM notebook_shares WHERE notebook_id = ?').get(work.id), JSON.stringify(unknownOffer.data));
  // 0.75.1: it waits under its address, as an offer to an account does, and nobody is told.
  const waitingRow = (await eva('GET', `/api/notebooks/${work.id}/shares`)).data.shares;
  check('…and its owner sees it waiting under the address, with no account’s id, and nobody is told',
    waitingRow.length === 1 && waitingRow[0].user.name === 'nobody@example.com' && waitingRow[0].user.id < 0
    && waitingRow[0].accepted === false && waitingRow[0].permission === 'view' && mailsTo('nobody@example.com') === 0, JSON.stringify(waitingRow));
  check('…and takes it back by that id', (await eva('DELETE', `/api/notebooks/${work.id}/shares/${waitingRow[0]?.user.id}`)).status === 200
    && (await eva('GET', `/api/notebooks/${work.id}/shares`)).data.shares.length === 0);
  check('Nobody offers a notebook to themselves, and the Inbox is no one else’s',
    (await offer(eva, work.id, { email: 'EVA@example.com' })).data.error === 'share_with_self'
    && (await offer(eva, inbox.id, { email: 'leo@example.com' })).data.error === 'inbox_not_shared');
  check('Only its owner offers it', (await offer(leo, work.id, { email: 'eva@example.com' })).status === 404);
  const offered = await offer(eva, work.id, { email: 'Leo@Example.com', permission: 'view' });
  check('Its owner offers it by email, to read', offered.status === 200 && offered.data.invited
    && offered.data.share?.user.name === 'leo@example.com' && !offered.data.share.accepted && offered.data.share.permission === 'view', JSON.stringify(offered.data));
  const shape = (r) => JSON.stringify([r.status, Object.keys(r.data), Object.keys(r.data.share), Object.keys(r.data.share.user), r.data.invited, r.data.share.accepted, r.data.share.user.id]);
  check('…the same answer, in status and shape, whether the address has an account or not (but for the address itself)',
    shape(offered) === shape(unknownOffer), `${shape(offered)} ${shape(unknownOffer)}`);
  await mailed('leo@example.com');
  check('…and they are told by email, in their language, with where to answer', mailsTo('leo@example.com') === 1
    && server.log.includes('Eva invited you to the notebook “Work”') && server.log.includes('this Notes notebook with you in Notes, so you can read its notes.')
    && server.log.includes(`View and accept: ${BASE}/`),
  server.log.slice(-600));
  const waiting = (await leo('GET', '/api/notebooks')).data;
  check('An offer is not access yet: it waits among their invitations', !waiting.notebooks.some((nb) => nb.id === work.id)
    && waiting.invitations?.length === 1 && waiting.invitations[0].notebook.id === work.id
    && waiting.invitations[0].owner?.name === 'Eva' && waiting.invitations[0].permission === 'view', JSON.stringify(waiting.invitations));
  check('…and nothing in it can be read', (await leo('GET', `/api/notes/${id}`)).status === 404);
  // Waiting behind his address, Leo's account is named by that offer only: by its id, as an id nobody has
  // (suite-core 0.260.0), or trying ids would tell the address has an account, and which.
  const byLeosId = [
    await eva('PATCH', `/api/notebooks/${work.id}/shares/${leoId}`, { permission: 'edit' }),
    await eva('DELETE', `/api/notebooks/${work.id}/shares/${leoId}`),
    await offer(eva, work.id, { user_id: leoId }),
  ];
  const byNobodysId = [
    await eva('PATCH', `/api/notebooks/${work.id}/shares/999999`, { permission: 'edit' }),
    await eva('DELETE', `/api/notebooks/${work.id}/shares/999999`),
  ];
  check('By its id, an account waiting behind its address answers as an id nobody has, and nothing changes',
    JSON.stringify(byLeosId.slice(0, 2).map((r) => [r.status, r.data])) === JSON.stringify(byNobodysId.map((r) => [r.status, r.data]))
    && byLeosId[0].status === 404 && byLeosId[2].status === 404 && byLeosId[2].data.error === 'email_not_found'
    && (await leo('GET', '/api/notebooks')).data.invitations?.[0]?.permission === 'view',
  JSON.stringify([...byLeosId, ...byNobodysId].map((r) => [r.status, r.data])));
  // Still `invited`, as an address without an account always is (suite-core 0.210.1): only the email isn't sent again.
  check('Offering it again tells nobody again', (await offer(eva, work.id, { email: 'leo@example.com', permission: 'view' })).data.invited === true
    && mailsTo('leo@example.com') === 1);
  const accepted = await leo('POST', `/api/notebooks/${work.id}/accept`);
  const leoNow = (await leo('GET', '/api/notebooks')).data;
  const sharedBook = leoNow.notebooks.find((nb) => nb.id === work.id);
  check('Accepted, it shows up, with its owner and role', accepted.status === 200 && sharedBook?.role === 'view'
    && sharedBook.owner?.name === 'Eva' && !leoNow.invitations.length);
  check('…once', (await leo('POST', `/api/notebooks/${work.id}/accept`)).data.error === 'no_pending_invitation');
  const seenByLeo = (await leo('GET', `/api/notebooks/${work.id}/shares`)).data;
  const seenByEva = (await eva('GET', `/api/notebooks/${work.id}/shares`)).data;
  // 0.98.4: an account shows by its name, also to the owner; an address only while its offer waits.
  check('Whoever has it sees who else does, by name; nobody sees their email, its owner neither', seenByLeo.owner?.name === 'Eva'
    && seenByLeo.shares[0]?.user.name === 'Leo' && seenByLeo.shares[0].user.email === undefined
    && seenByEva.role === 'owner' && seenByEva.shares[0]?.user.name === 'Leo' && !('email' in seenByEva.shares[0].user),
  JSON.stringify([seenByLeo, seenByEva]));
  check('Reading is allowed, writing is not',
    (await leo('GET', `/api/notes/${id}`)).status === 200
    && (await leo('PATCH', `/api/notes/${id}`, { body: 'x' })).data.error === 'read_only'
    && (await leo('POST', '/api/notes', { notebook_id: work.id, body: 'x' })).data.error === 'read_only');
  check('A shared note is found by its new reader', (await words('proveedor', leo)).length === 1);
  const leoTags = await leo('PUT', `/api/notes/${id}/tags`, { tags: ['mine'] });
  const evaSees = (await eva('GET', `/api/notes/${id}`)).data.tags.map((t) => t.name).join(',');
  const leoSees = (await leo('GET', `/api/notes/${id}`)).data.tags.map((t) => t.name).join(',');
  check('Tags are personal, also on a shared note', leoTags.status === 200 && evaSees === 'client,urgent' && leoSees === 'mine');
  check('Only its owner changes what someone may do',
    (await leo('PATCH', `/api/notebooks/${work.id}/shares/${leoId}`, { permission: 'edit' })).data.error === 'owner_only');
  const upgraded = await eva('PATCH', `/api/notebooks/${work.id}/shares/${leoId}`, { permission: 'edit' });
  check('…which keeps what they accepted', upgraded.status === 200 && upgraded.data.permission === 'edit' && upgraded.data.accepted);
  const leoWrites = await leo('PATCH', `/api/notes/${id}`, { body: '# Meeting with the supplier\n\nLeo was here' });
  check('With edit, they write; the note says who', leoWrites.status === 200 && leoWrites.data.updated_by.name === 'Leo');
  check('…but only the owner renames or deletes the notebook',
    (await leo('PATCH', `/api/notebooks/${work.id}`, { name: 'Leo’s' })).data.error === 'owner_only'
    && (await leo('DELETE', `/api/notebooks/${work.id}`)).data.error === 'owner_only');
  const afterLeo = (await eva('GET', `/api/notes/${id}/versions`)).data.versions;
  check('Someone else’s save keeps the text before as a version', afterLeo[0]?.edited_by?.name === 'Eva', JSON.stringify(afterLeo[0]));
  let base = leoWrites.data.version;
  for (const [who, words] of [[eva, 'Eva'], [leo, 'Leo'], [eva, 'Eva again'], [leo, 'Leo again']]) {
    base = (await who('PATCH', `/api/notes/${id}`, { body: `# Meeting with the supplier\n\n${words}`, version: base })).data.version;
  }
  const together = (await eva('GET', `/api/notes/${id}/versions`)).data.versions;
  check('…but two writing at once keep one version per session, not one per save', together.length === afterLeo.length,
    `${afterLeo.length} → ${together.length}`);
  await offer(eva, work.id, { email: 'admin@example.com' });
  check('Nobody but its owner takes it from someone else',
    (await leo('DELETE', `/api/notebooks/${work.id}/shares/${adminId}`)).data.error === 'owner_only');
  const side = (await eva('POST', '/api/notebooks', { name: 'Side' })).data;
  await offer(eva, side.id, { email: 'leo@example.com' });
  check('An invitation can be declined', (await leo('DELETE', `/api/notebooks/${side.id}/shares/${leoId}`)).status === 200
    && !(await leo('GET', '/api/notebooks')).data.invitations.length);
  await offer(eva, side.id, { email: 'leo@example.com' });
  await leo('POST', `/api/notebooks/${side.id}/accept`);
  check('…a notebook accepted can be left', (await leo('DELETE', `/api/notebooks/${side.id}/shares/${leoId}`)).status === 200
    && !(await leo('GET', '/api/notebooks')).data.notebooks.some((nb) => nb.id === side.id));
  await offer(eva, side.id, { email: 'leo@example.com' });
  await leo('POST', `/api/notebooks/${side.id}/accept`);
  check('…and its owner takes it back', (await eva('DELETE', `/api/notebooks/${side.id}/shares/${leoId}`)).status === 200
    && (await leo('GET', `/api/notebooks/${side.id}/shares`)).status === 404);
  await eva('DELETE', `/api/notebooks/${side.id}`);
  await eva('DELETE', `/api/trash/notebooks/${side.id}`);

  // A provisional id (client_ref) stays its maker's for good, but gives nothing back once the note left their reach.
  const lent = (await eva('POST', '/api/notebooks', { name: 'Lent' })).data;
  await offer(eva, lent.id, { email: 'leo@example.com', permission: 'edit' });
  await leo('POST', `/api/notebooks/${lent.id}/accept`);
  const lentRef = 'tmp-lent12345678';
  const lentNote = await leo('POST', '/api/notes', { notebook_id: lent.id, body: 'Written by Leo', client_ref: lentRef });
  const lentAgain = await leo('POST', '/api/notes', { notebook_id: lent.id, body: 'Written by Leo', client_ref: lentRef });
  check('While they can reach it, the same provisional id gives the same note', lentNote.status === 201 && lentAgain.data.id === lentNote.data.id);
  await eva('DELETE', `/api/notebooks/${lent.id}/shares/${leoId}`);
  await eva('PATCH', `/api/notes/${lentNote.data.id}`, { body: 'Eva’s secret now' });
  const lentGone = await leo('POST', '/api/notes', { notebook_id: lent.id, body: 'x', client_ref: lentRef });
  check('Once their access is withdrawn, the provisional id gives nothing back: 409 client_ref_taken, no text',
    lentGone.status === 409 && lentGone.data.error === 'client_ref_taken' && !JSON.stringify(lentGone.data).includes('secret'), JSON.stringify(lentGone.data));
  const ownRef = 'tmp-trash1234567';
  const ownNote = await leo('POST', '/api/notes', { body: 'Leo’s own', client_ref: ownRef });
  await leo('DELETE', `/api/notes/${ownNote.data.id}`);
  const ownAgain = await leo('POST', '/api/notes', { body: 'Leo’s own', client_ref: ownRef });
  check('…but their own note, in the trash, still answers to it', ownAgain.status === 200 || ownAgain.status === 201 ? ownAgain.data.id === ownNote.data.id : false, JSON.stringify(ownAgain.data));
  await eva('DELETE', `/api/notebooks/${lent.id}`);
  await eva('DELETE', `/api/trash/notebooks/${lent.id}`);

  // Someone who goes leaves the notebooks they share to whoever is in them (store.js handOverSharedNotebooks).
  const mia = (await admin('POST', '/api/admin/users', { username: 'mia', display_name: 'Mia', password: 'mia-secret-1' })).data;
  const miaClient = client();
  await miaClient('POST', '/api/auth/login', { username: 'mia', password: 'mia-secret-1' });
  const ours = (await miaClient('POST', '/api/notebooks', { name: 'Ours' })).data;
  const ourNote = (await miaClient('POST', '/api/notes', { notebook_id: ours.id, body: '# Shared plan' })).data;
  const mine = (await miaClient('POST', '/api/notebooks', { name: 'Only mine' })).data;
  db.prepare("INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'edit', 1, ?)")
    .run(ours.id, leoId, new Date().toISOString());
  const erased = await miaClient('POST', '/api/me/erase', { confirm: true, password: 'mia-secret-1' });
  const owner = db.prepare('SELECT owner_id FROM notebooks WHERE id = ?').get(ours.id)?.owner_id;
  check('Erasing one’s data passes the shared notebook, notes and all, to its editor, and the rest goes',
    erased.status === 200 && owner === leoId && (await leo('GET', `/api/notes/${ourNote.id}`)).status === 200
    && !db.prepare('SELECT 1 FROM notebooks WHERE id = ?').get(mine.id)
    && !db.prepare('SELECT 1 FROM notebook_shares WHERE notebook_id = ? AND user_id = ?').get(ours.id, leoId),
  `${erased.status} ${JSON.stringify(erased.data)} owner ${owner}`);
  const again = (await miaClient('POST', '/api/notebooks', { name: 'Ours again' })).data;
  db.prepare("INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'view', 1, ?)")
    .run(again.id, leoId, new Date().toISOString());
  await admin('DELETE', `/api/admin/users/${mia.id}`);
  check('…and so does an account deleted from the admin panel',
    db.prepare('SELECT owner_id FROM notebooks WHERE id = ?').get(again.id)?.owner_id === leoId);
  await leo('DELETE', `/api/notebooks/${ours.id}`);
  await leo('DELETE', `/api/notebooks/${again.id}`);
  db.close();

  /* --- 8. Trash --- */
  section('8. Trash');
  const doomed = inWork.data.id;
  await eva('DELETE', `/api/notes/${doomed}`);
  check('A deleted note leaves the list and waits in the trash',
    !(await eva('GET', '/api/notes')).data.notes.some((n) => n.id === doomed)
    && (await eva('GET', '/api/notes?trash=1')).data.notes.some((n) => n.id === doomed));
  check('…and is not found by search', (await words('plain first')).length === 0);
  check('It can’t be changed while there',
    (await eva('PATCH', `/api/notes/${doomed}`, { body: 'x' })).status === 404);
  await eva('POST', `/api/notes/${doomed}/restore`);
  check('Restoring brings it back as it was', (await eva('GET', `/api/notes/${doomed}`)).data.deleted_at === null);
  check('Only what is in the trash goes for good', (await eva('DELETE', `/api/trash/notes/${doomed}`)).status === 404);
  const keep = await eva('DELETE', `/api/notes/${inWork2.data.id}`);
  await eva('DELETE', `/api/notebooks/${work.id}`);
  const trashBooks = (await eva('GET', '/api/notebooks')).data;
  check('A deleted notebook goes to the trash with its notes',
    keep.status === 200 && trashBooks.deleted.some((nb) => nb.id === work.id) && !trashBooks.notebooks.some((nb) => nb.id === work.id)
    && (await eva('GET', `/api/notes/${doomed}`)).status === 404);
  await eva('POST', `/api/notebooks/${work.id}/restore`);
  check('Restoring it brings back exactly its notes, not the one deleted before',
    (await eva('GET', `/api/notes/${doomed}`)).data.deleted_at === null
    && (await eva('GET', `/api/notes/${inWork2.data.id}`)).data.deleted_at !== null);
  const emptied = await eva('DELETE', '/api/trash');
  check('Emptying the trash deletes for good', emptied.data.removed?.notes === 1
    && (await eva('GET', `/api/notes/${inWork2.data.id}`)).status === 404, JSON.stringify(emptied.data));

  /* --- 9. The assistant (MCP) --- */
  section('9. The assistant (MCP)');
  const evaToken = (await eva('POST', '/api/me/tokens', { name: 'Claude' })).data.token;
  const ai = assistant(evaToken);
  const init = await rpc(evaToken, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  const instructions = init.result?.instructions || '';
  check('The instructions fit in what Claude Code reads (2048)', instructions.length > 200 && instructions.length < 2048, String(instructions.length));
  // Connecting is not enough: an assistant uses Notes unprompted only once it has the standing
  // instruction saved, so the server offers it, once, and as the setup_notes prompt.
  check('…and offer, once and with permission, to remember to use Notes',
    instructions.includes('setup_notes') && instructions.includes(STANDING_INSTRUCTION) && Boolean(init.result?.capabilities?.prompts));
  const promptNames = (await rpc(evaToken, 'prompts/list')).result?.prompts?.map((p) => p.name).join(',');
  const setup = (await rpc(evaToken, 'prompts/get', { name: 'setup_notes', arguments: {} })).result;
  check('The setup_notes prompt asks to save the standing instruction, shown first',
    promptNames === 'setup_notes' && setup?.messages?.[0]?.content?.text?.includes(STANDING_INSTRUCTION)
    && /Show it to me\s+first/.test(setup.messages[0].content.text), promptNames);
  const servedEn = await (await fetch(`${BASE}/i18n/en.json`)).json();
  check('Settings → Your AI shows the same instruction to paste by hand',
    servedEn['settings.mcp.standingText'] === STANDING_INSTRUCTION
    && /standing: STANDING,\n {4}standingMore: STANDING_MORE,/.test(readFileSync(path.join(ROOT, 'public', 'js', 'settings.js'), 'utf8'))
    && /export const STANDING = 'settings\.mcp\.standingText';/.test(readFileSync(path.join(ROOT, 'public', 'js', 'standing.js'), 'utf8')));
  // It names Notes, not its tools: their descriptions say when each is used, and the four modules'
  // instructions together have to fit in what ChatGPT keeps.
  check('…naming Notes and none of its tools', /\bNotes\b/.test(STANDING_INSTRUCTION)
    && !/\b[a-z]+_[a-z_]+\b/.test(STANDING_INSTRUCTION), STANDING_INSTRUCTION);
  const tools = (await rpc(evaToken, 'tools/list')).result?.tools || [];
  check('The tools of phase 1 are there', ['list_notebooks', 'list_notes', 'search_notes', 'get_note', 'create_note', 'append_to_note', 'update_note']
    .every((name) => tools.some((tool) => tool.name === name)), tools.map((tool) => tool.name).join(','));
  check('Every description fits in 2048 characters', tools.every((tool) => tool.description.length < 2048));
  // The annotations are read from the tools themselves: the suite announces them once it passes them on.
  {
    const listed = spawnSync(process.execPath, ['--input-type=module', '-e',
      "const { TOOLS } = await import('./server/mcp-tools.js'); console.log('RESULT' + JSON.stringify(TOOLS.map(({ name, annotations }) => ({ name, annotations }))));"],
    { cwd: ROOT, env: { ...process.env, DATA_DIR, HOT_RELOAD: 'false' }, encoding: 'utf8' });
    const annotated = JSON.parse(listed.stdout.split('RESULT')[1] || '[]');
    // update_notebook since 0.88.0: a group shared with the user takes a notebook of theirs, giving it away.
    // tag_note since 0.108.0: remove and set take tags off with no way back (OVERWRITES).
    const destructive = ['update_note', 'update_notebook', 'tag_note', 'share_notebook', 'share_group', 'share_note', 'move_note', 'delete_note'];
    check('Every tool says what it does, in annotations', annotated.length === tools.length && annotated.every(({ annotations: a }) => a
      && typeof a.readOnlyHint === 'boolean' && typeof a.openWorldHint === 'boolean'
      && (a.readOnlyHint || (typeof a.destructiveHint === 'boolean' && typeof a.idempotentHint === 'boolean'))),
    `${annotated.length} of ${tools.length} ${listed.stderr.slice(0, 300)}`);
    const named = new Map(annotated.map((tool) => [tool.name, tool.annotations]));
    check('…the reading ones only read, and what may lose text or show it to others is destructive',
      ['list_notebooks', 'list_notes', 'search_notes', 'get_note', 'list_templates'].every((name) => named.get(name)?.readOnlyHint === true)
      && destructive.every((name) => named.get(name)?.destructiveHint === true)
      && annotated.filter((tool) => tool.annotations?.destructiveHint).length === destructive.length,
    annotated.filter((tool) => tool.annotations?.destructiveHint).map((tool) => tool.name).join(','));
    check('…and only attach_to_note and the share tools reach outside, to download a link or email an invitation',
      annotated.filter((tool) => tool.annotations?.openWorldHint).map((tool) => tool.name).sort().join(',')
        === 'attach_to_note,share_group,share_note,share_notebook');
  }
  const made = await ai('create_note', { text: '# Minutes 5 Oct\n\n## Decisions\n- Go ahead\n\n## Next steps\n- [ ] Send the quote', notebook: 'work', tags: ['minutes'] });
  check('It writes a note where it is told, by an approximate name', !made.isError && /Created #\d+ Minutes 5 Oct in Work — id \d+/.test(made.text), made.text);
  const minutesId = Number(made.text.match(/id (\d+)/)[1]);
  const searched = await ai('search_notes', { query: 'quote' });
  check('It finds it, with the words marked', searched.text.includes('Minutes 5 Oct') && searched.text.includes('**quote**'), searched.text);
  const appended = await ai('append_to_note', { note_id: minutesId, text: '- [ ] Book the room', section: 'Next steps' });
  const section1 = await ai('get_note', { note_id: minutesId, section: 'Decisions' });
  const whole = await ai('get_note', { note_id: minutesId });
  check('It adds under a heading without touching the rest',
    !appended.isError && whole.text.includes('- [ ] Send the quote\n- [ ] Book the room') && whole.text.includes('## Decisions\n- Go ahead'), whole.text);
  check('It reads one section', section1.text.includes('Go ahead') && !section1.text.includes('Send the quote'), section1.text);
  const versionNow = Number(whole.text.match(/Version (\d+)/)[1]);
  const stalePatch = await ai('update_note', { note_id: minutesId, section: 'Decisions', text: '- Wait', version: versionNow - 1 });
  check('A rewrite from an old version overwrites nothing and shows the current text',
    stalePatch.isError && stalePatch.text.includes('changed since you read it') && stalePatch.text.includes('Book the room'), stalePatch.text);
  const rewrote = await ai('update_note', { note_id: minutesId, section: 'Decisions', text: '- Wait a week', version: versionNow });
  const after = await ai('get_note', { note_id: minutesId });
  check('…and from the current one, it replaces just that section',
    !rewrote.isError && after.text.includes('## Decisions\n\n- Wait a week') && after.text.includes('Book the room'), after.text);
  const noVersion = await ai('update_note', { note_id: minutesId, text: '# Minutes 5 Oct\n\nA summary that drops the rest' });
  const afterNoVersion = await ai('get_note', { note_id: minutesId });
  check('Replacing the whole text without the version read is refused, and the note stays as it was',
    noVersion.isError && noVersion.text.includes('pass the version you read') && afterNoVersion.text === after.text, noVersion.text);
  const wholeText = ['# Minutes 5 Oct', '', '## Decisions', '- Wait a week', '', '## Next steps', '- [ ] Send the quote'].join('\n');
  const withVersion = await ai('update_note', { note_id: minutesId, text: wholeText, version: Number(afterNoVersion.text.match(/Version (\d+)/)[1]) });
  check('…with the current version it goes through', !withVersion.isError, withVersion.text);
  const ambiguous = await ai('list_notes', { notebook: 'zzz' });
  check('A notebook it can’t place comes back with the options', ambiguous.isError && ambiguous.text.includes('Options:') && ambiguous.text.includes('Inbox'), ambiguous.text);
  const byNumber = await ai('get_note', { notebook: 'inbox', number: 3 });
  check('A note can be named by notebook and number', !byNumber.isError && byNumber.text.startsWith('#3 '), byNumber.text);
  const missing = await ai('get_note', { note_id: 99999 });
  check('Someone else’s or a missing note is the same answer', missing.isError && /no such note/.test(missing.text));

  // Organising from the assistant.
  const allTools = (await rpc(evaToken, 'tools/list')).result?.tools || [];
  check('…and the ones to organise', ['create_notebook', 'update_notebook', 'move_note', 'tag_note', 'pin_note', 'delete_note', 'restore_note']
    .every((name) => allTools.some((tool) => tool.name === name)) && allTools.every((tool) => tool.description.length < 2048));
  const recipes = await ai('create_notebook', { name: 'Recipes', color: 'green' });
  const recipesAgain = await ai('create_notebook', { name: 'recipes' });
  const recipesBook = (await eva('GET', '/api/notebooks')).data.notebooks.filter((nb) => nb.name === 'Recipes');
  check('It makes a notebook with a colour by name, and never a second one with the same name',
    !recipes.isError && recipesAgain.text.includes('already has') && recipesBook.length === 1 && recipesBook[0].color === '#15803d',
    `${recipes.text} | ${recipesAgain.text}`);
  const renamed = await ai('update_notebook', { notebook: 'recip', name: 'Cooking', color: '#db2777' });
  const cooking = (await eva('GET', '/api/notebooks')).data.notebooks.find((nb) => nb.id === recipesBook[0].id);
  check('It renames and recolours it', !renamed.isError && cooking.name === 'Cooking' && cooking.color === '#DB2777', renamed.text);
  check('…but the Inbox keeps its name', (await ai('update_notebook', { notebook: 'inbox', name: 'Mine' })).isError);
  const movedByAi = await ai('move_note', { note_id: minutesId, to: 'cook' });
  check('It moves a note, which gets the next number there', !movedByAi.isError && movedByAi.text.includes('to Cooking, now #1'), movedByAi.text);
  const added = await ai('tag_note', { note_id: minutesId, tags: ['#urgent'] });
  const removed = await ai('tag_note', { note_id: minutesId, tags: ['minutes'], mode: 'remove' });
  const cleared = await ai('tag_note', { note_id: minutesId, tags: [], mode: 'set' });
  check('It adds, removes and sets tags', added.text.includes('#minutes #urgent') && removed.text.includes('#urgent') && !removed.text.includes('#minutes')
    && cleared.text.includes('no tags'), `${added.text} | ${removed.text} | ${cleared.text}`);
  await ai('pin_note', { note_id: minutesId });
  const pinnedByAi = (await eva('GET', `/api/notes/${minutesId}`)).data.pinned;
  await ai('pin_note', { note_id: minutesId, pinned: false });
  check('It pins and unpins', pinnedByAi === true && (await eva('GET', `/api/notes/${minutesId}`)).data.pinned === false);
  const trashedByAi = await ai('delete_note', { note_id: minutesId });
  const inTrash = await ai('list_notes', { trash: true });
  const restoredByAi = await ai('restore_note', { note_id: minutesId });
  check('It sends a note to the trash, finds it there and brings it back',
    !trashedByAi.isError && inTrash.text.includes('Minutes 5 Oct') && inTrash.text.includes('in the trash since')
    && !restoredByAi.isError && (await eva('GET', `/api/notes/${minutesId}`)).data.deleted_at === null, `${inTrash.text} | ${restoredByAi.text}`);
  const whoHas = await ai('share_notebook', { notebook: 'work' });
  check('The assistant says who has a notebook, by name', !whoHas.isError && /- Leo, can edit/.test(whoHas.text)
    && !whoHas.text.includes('leo@example.com') && /invited, not accepted yet/.test(whoHas.text), whoHas.text);
  const nobody = await ai('share_notebook', { notebook: 'work', email: 'nobody@example.com' });
  check('…answers an address with no account as any other, without saying whether it has one',
    !nobody.isError && /Offered "Work" to nobody@example\.com \(can edit\)\. They are told by email \(with a way to create an account, if that address has none yet\)/.test(nobody.text), nobody.text);
  const changedByAi = await ai('share_notebook', { notebook: 'work', email: 'admin@example.com', permission: 'view' });
  // Not accepted yet, it answers as an address with no account does (0.75.1): the same words, not "was offered".
  check('…changes what someone may do, in the words of any offer not accepted yet',
    /Offered "Work" to admin@example\.com \(read only\)\. They are told by email \(with a way to create an account, if that address has none yet\)/.test(changedByAi.text), changedByAi.text);
  const adminAi = assistant((await admin('POST', '/api/me/tokens', { name: 'Claude' })).data.token);
  const adminBooks = await adminAi('list_notebooks');
  check('…and another assistant hears of the notebook offered to its user',
    /Offered to the user, not accepted yet[\s\S]*- Work, from Eva, read only/.test(adminBooks.text), adminBooks.text);
  const takenByAi = await ai('share_notebook', { notebook: 'work', email: 'admin@example.com', remove: true });
  check('It takes a notebook back when asked', /no longer has "Work"/.test(takenByAi.text)
    && !(await admin('GET', '/api/notebooks')).data.invitations.length, takenByAi.text);
  check('Leo’s assistant can’t touch Eva’s notes', (await assistant((await leo('POST', '/api/me/tokens', { name: 'Claude' })).data.token)('delete_note', { note_id: minutesId })).isError);

  /* --- 10. Live notices --- */
  section('10. Live notices');
  {
    const controller = new AbortController();
    const stream = await fetch(`${BASE}/api/events`, { headers: { Cookie: leo.cookie }, signal: controller.signal });
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const until = (pattern) => Promise.race([(async () => {
      while (!pattern.test(text)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
      return pattern.test(text);
    })(), sleep(5000).then(() => false)]);
    await until(/event: hello/);
    await eva('PATCH', `/api/notes/${id}`, { body: '# Meeting with the supplier\n\nlive' });
    check('A change in a shared notebook reaches everyone in it, without its text',
      await until(new RegExp(`"notebook_id":${work.id},"note_id":${id}`)) && !text.includes('live\\n'), text.slice(-300));
    const savedNow = (await eva('GET', `/api/notes/${id}`)).data.version;
    check('…saying, when only its text changed, which version that made (the tab that saved it reloads nothing)',
      await until(new RegExp(`"note_id":${id},"version":${savedNow},"ts"`)), text.slice(-300));
    text = '';
    await eva('PATCH', `/api/notes/${id}`, { pinned: true });
    await eva('PATCH', `/api/notes/${id}`, { pinned: false });
    check('…and no version when something else changed, which every tab reads again',
      await until(new RegExp(`"note_id":${id},"ts"`)), text.slice(-300));
    const offeredLive = (await eva('POST', '/api/notebooks', { name: 'Live' })).data;
    await eva('POST', `/api/notebooks/${offeredLive.id}/shares`, { email: 'leo@example.com' });
    check('A notebook offered reaches whoever it is offered to at once, so their sidebar shows it', await until(/"invitations":true/), text.slice(-300));
    await eva('DELETE', `/api/notebooks/${offeredLive.id}`);
    await eva('DELETE', `/api/trash/notebooks/${offeredLive.id}`);
    controller.abort();
  }

  /* --- 11. Copies of the data --- */
  section('11. Copies of the data');
  {
    const out = await fetch(`${BASE}/api/me/export`, { headers: { Cookie: eva.cookie } });
    const zip = Buffer.from(await out.arrayBuffer());
    check('Each person downloads their data as a zip', out.status === 200 && zip.subarray(0, 2).toString() === 'PK');
    const fresh = client();
    await admin('POST', '/api/admin/users', { username: 'ana', display_name: 'Ana', password: 'ana-secret-1' });
    await fresh('POST', '/api/auth/login', { username: 'ana', password: 'ana-secret-1' });
    const up = await fetch(`${BASE}/api/me/import`, { method: 'POST', headers: { 'Content-Type': 'application/zip', Cookie: fresh.cookie, Origin: BASE }, body: zip });
    const plan = await up.json();
    check('Uploading it says what it would bring', up.status === 200 && plan.copy?.tables?.notes >= 4, JSON.stringify(plan).slice(0, 300));
    const applied = await fresh('POST', `/api/me/import/${plan.import_id}`, { replace: false });
    const anaFinds = (await fresh('GET', `/api/search?q=${encodeURIComponent('quote')}`)).data.notes || [];
    check('Imported notes are searchable at once', applied.status === 200 && anaFinds.length === 1, JSON.stringify(applied.data).slice(0, 200));
  }

  /* --- 12. Sweeps by plan --- */
  section('12. What a plan keeps for a while');
  {
    const d = database();
    const eveId = d.prepare("SELECT id FROM users WHERE username = 'eva'").get().id;
    const year = '2025-01-01T00:00:00.000Z';
    // Kept a year ago too: a plan's days count from when a version was kept (kept_at).
    d.prepare('UPDATE note_versions SET created_at = ?, kept_at = ?').run(year, year);
    const trashedNote = d.prepare('SELECT id FROM notes WHERE created_by = ? AND deleted_at IS NULL LIMIT 1').get(eveId).id;
    d.prepare('UPDATE notes SET deleted_at = ?, deleted_by = ? WHERE id = ?').run(year, eveId, trashedNote);
    const versionsBefore = d.prepare('SELECT COUNT(*) AS n FROM note_versions').get().n;
    d.close();
    const run = (plans) => spawnSync(process.execPath, ['--input-type=module', '-e',
      "const { sweep } = await import('./server/store.js'); console.log('RESULT' + JSON.stringify(sweep()));"],
    { cwd: ROOT, env: { ...process.env, DATA_DIR, PLANS: plans, DEFAULT_PLAN: plans ? 'free' : '', HOT_RELOAD: 'false' }, encoding: 'utf8' });
    const unlimited = JSON.parse(run('').stdout.split('RESULT')[1] || '{}');
    check('Without plans nothing is ever swept', unlimited.versions === 0 && unlimited.notes === 0, JSON.stringify(unlimited));
    const limited = run(JSON.stringify({ free: { name: 'Free', 'history.days': 30, 'retention.days': 30 }, pro: { name: 'Pro' } }));
    const swept = JSON.parse(limited.stdout.split('RESULT')[1] || '{}');
    check('A PLANS of one’s own sweeps versions and the trash by its days',
      swept.versions >= 1 && swept.notes >= 1 && versionsBefore >= 1, `${JSON.stringify(swept)} ${limited.stderr.slice(0, 300)}`);

    // The suite's catalog: 7 days of versions and 90 of trash on Free, counted from when Pro ended.
    const d2 = database();
    const recent = new Date(Date.now() - 10 * 86400000).toISOString();
    const keptNote = d2.prepare('SELECT id FROM notes WHERE created_by = ? AND deleted_at IS NULL LIMIT 1').get(eveId).id;
    d2.prepare('UPDATE notes SET deleted_at = ?, deleted_by = ? WHERE id = ?').run(recent, eveId, keptNote);
    const v = d2.prepare("INSERT INTO note_versions (note_id, version, body, created_at) SELECT id, 1, body, ? FROM notes WHERE id = ?").run(recent, keptNote);
    d2.prepare(`INSERT INTO entitlement_grants (subject_type, subject_id, plan, source, starts_at, ends_at, created_at)
      VALUES ('user', ?, 'pro', 'paddle', ?, ?, ?)`).run(eveId, year, new Date(Date.now() - 5 * 86400000).toISOString(), year);
    d2.close();
    const cw = (code) => spawnSync(process.execPath, ['--input-type=module', '-e', code],
      { cwd: ROOT, env: { ...process.env, DATA_DIR, PLANS: 'cronum-work', DEFAULT_PLAN: '', HOT_RELOAD: 'false' }, encoding: 'utf8' });
    const afterPro = JSON.parse(cw("const { sweep } = await import('./server/store.js'); console.log('RESULT' + JSON.stringify(sweep()));")
      .stdout.split('RESULT')[1] || '{}');
    check('Five days after Pro ended, nothing goes yet', afterPro.versions === 0 && afterPro.notes === 0, JSON.stringify(afterPro));
    const d3 = database();
    d3.prepare("UPDATE entitlement_grants SET ends_at = ? WHERE subject_id = ? AND source = 'paddle'").run(year, eveId);
    d3.close();
    const later = cw("const { sweep } = await import('./server/store.js'); console.log('RESULT' + JSON.stringify(sweep()));");
    const swept2 = JSON.parse(later.stdout.split('RESULT')[1] || '{}');
    const d4 = database();
    check('Long after: versions older than 7 days go, the trash keeps 90 days',
      swept2.versions >= 1 && Boolean(d4.prepare('SELECT 1 FROM notes WHERE id = ?').get(keptNote))
      && !d4.prepare('SELECT 1 FROM note_versions WHERE id = ?').get(Number(v.lastInsertRowid)), `${JSON.stringify(swept2)} ${later.stderr.slice(0, 300)}`);
    d4.prepare("DELETE FROM entitlement_grants WHERE subject_id = ? AND source = 'paddle'").run(eveId);
    d4.close();

    const capped = cw(`const { createNotebook, restoreNotebook, deleteNotebook, ownNotebooksOf } = await import('./server/store.js');
      const { get } = await import('./server/platform.js');
      const id = get("SELECT id FROM users WHERE username = 'eva'").id;
      const made = [];
      while (ownNotebooksOf(id) < 10) made.push(createNotebook(id, { name: 'Cap ' + made.length }).id);
      let refused = null;
      try { createNotebook(id, { name: 'One too many' }); } catch (e) { refused = { status: e.status, code: e.code, ...e.extra }; }
      deleteNotebook(id, made[0]);
      createNotebook(id, { name: 'In its place' });
      let restore = null;
      try { restoreNotebook(id, made[0]); } catch (e) { restore = e.code; }
      console.log('RESULT' + JSON.stringify({ refused, restore }));`);
    const cap = JSON.parse(capped.stdout.split('RESULT')[1] || '{}');
    check('Free: 10 notebooks of one’s own besides the Inbox; deleting one makes room, restoring needs it',
      cap.refused?.status === 402 && cap.refused.code === 'plan_limit' && cap.refused.limit === 10 && cap.restore === 'plan_limit',
      `${JSON.stringify(cap)} ${capped.stderr.slice(0, 400)}`);

    const templated = cw(`const { templatesAllowed, saveTemplate, dailyNote } = await import('./server/store.js');
      const { get } = await import('./server/platform.js');
      const id = get("SELECT id FROM users WHERE username = 'eva'").id;
      let refused = null;
      try { saveTemplate(id, { name: 'Weekly', body: '# Week' }); } catch (e) { refused = { status: e.status, code: e.code, ...e.extra }; }
      const daily = dailyNote(id, { day: '2031-02-03', title: 'Monday' });
      console.log('RESULT' + JSON.stringify({ allowed: templatesAllowed(id), refused, daily: daily.created }));`);
    const tp = JSON.parse(templated.stdout.split('RESULT')[1] || '{}');
    check('Free: no templates, as in Tasks (the suite’s templates key); the daily note is in every plan',
      tp.allowed === false && tp.refused?.status === 402 && tp.refused.code === 'plan_feature' && tp.refused.feature === 'templates'
      && tp.daily === true, `${JSON.stringify(tp)} ${templated.stderr.slice(0, 400)}`);

    // files.js says what Notes keeps (suite.countStorage), so suite.storage checks it here as on the server.
    const stored = cw(`const { saveFile } = await import('./server/files.js');
      const { suite, get, run } = await import('./server/platform.js');
      const { Readable } = await import('node:stream');
      const user = get("SELECT * FROM users WHERE username = 'eva'");
      const note = get('SELECT n.id FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE nb.owner_id = ? AND n.deleted_at IS NULL AND nb.deleted_at IS NULL LIMIT 1', user.id);
      run("INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at) VALUES (?, 'x/none.png', 'big.png', 'image/png', ?, ?, ?)",
        note.id, 50 * 1024 * 1024, user.id, new Date().toISOString());
      const storage = suite.storage.of(user);
      let refused = null;
      try { await saveFile(Readable.from([Buffer.from('x')]), { userId: user.id, noteId: note.id, name: 'one-more.png' }); }
      catch (e) { refused = { status: e.status, code: e.code, ...e.extra }; }
      run("DELETE FROM note_files WHERE path = 'x/none.png'");
      console.log('RESULT' + JSON.stringify({ storage, refused }));`);
    const st = JSON.parse(stored.stdout.split('RESULT')[1] || '{}');
    check('Free: 50 MB for pictures and PDFs; past it nothing more goes up, saying the plan and the limit',
      st.storage?.limit === 50 && st.refused?.status === 402 && st.refused.code === 'plan_limit' && st.refused.feature === 'storage.mb'
      && st.refused.limit === '50 MB', `${JSON.stringify(st)} ${stored.stderr.slice(0, 400)}`);

    const perNote = cw(`const { saveFile, storageOf } = await import('./server/files.js');
      const { get, run, all } = await import('./server/platform.js');
      const { Readable } = await import('node:stream');
      const eva = get("SELECT * FROM users WHERE username = 'eva'");
      const other = get("SELECT * FROM users WHERE id != ? AND role != 'admin' LIMIT 1", eva.id);
      const note = get('SELECT n.id FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE nb.owner_id = ? AND n.deleted_at IS NULL AND nb.deleted_at IS NULL LIMIT 1', eva.id);
      const before = { eva: storageOf(eva.id), other: storageOf(other.id) };
      const at = new Date().toISOString();
      for (let i = 0; i < 10; i++) run("INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at) VALUES (?, ?, 'p.png', 'image/png', 1000, ?, ?)", note.id, 'x/cap-' + i + '.png', other.id, at);
      const after = { eva: storageOf(eva.id), other: storageOf(other.id) };
      let refused = null;
      try { await saveFile(Readable.from([Buffer.from('x')]), { userId: eva.id, noteId: note.id, name: 'eleventh.png' }); }
      catch (e) { refused = { status: e.status, code: e.code, ...e.extra }; }
      run("DELETE FROM note_files WHERE path LIKE 'x/cap-%'");
      console.log('RESULT' + JSON.stringify({ before, after, refused }));`);
    const cp = JSON.parse(perNote.stdout.split('RESULT')[1] || '{}');
    check('Free: 10 files in a note, then no more', cp.refused?.status === 400 && cp.refused.code === 'too_many_files' && cp.refused.max === 10,
      `${JSON.stringify(cp)} ${perNote.stderr.slice(0, 400)}`);
    check('…and a file counts for the notebook’s owner, whoever sent it',
      cp.after?.eva - cp.before?.eva === 10000 && cp.after.other === cp.before.other, JSON.stringify(cp));

    // What Cronum Work's /admin shows of one account (suite-core host.js): the notebooks by the
    // barrier's own count, so its share of the cap is the one the person meets.
    const used = cw(`const { createModule } = await import('./server/module.js');
      const { createNotebook, createNote, deleteNote, deleteNotebook, ownNotebooksOf } = await import('./server/store.js');
      const { storageOf } = await import('./server/files.js');
      const { run } = await import('./server/platform.js');
      const { usage } = createModule();
      const id = Number(run("INSERT INTO users (username, display_name) VALUES ('uma', 'Uma')").lastInsertRowid);
      const empty = usage(id);
      const unknown = usage(987654);
      const since = new Date().toISOString();
      const work = createNotebook(id, { name: 'Work' });
      const home = createNotebook(id, { name: 'Home' });
      const old = createNotebook(id, { name: 'Old' });
      const one = createNote(id, { notebookId: work.id, body: '# One' });
      createNote(id, { notebookId: work.id, body: '# Two' });
      createNote(id, { notebookId: home.id, body: '# Three' });
      createNote(id, { body: '# In the Inbox' });
      const trashed = createNote(id, { notebookId: home.id, body: '# Trashed' });
      deleteNote(id, trashed.id);
      createNote(id, { notebookId: old.id, body: '# With its notebook' });
      deleteNotebook(id, old.id);
      for (const [note, i] of [[one.id, 1], [one.id, 2], [trashed.id, 3]]) {
        run("INSERT INTO note_files (note_id, path, name, mime, size, user_id, created_at) VALUES (?, ?, 'p.png', 'image/png', 100, ?, ?)",
          note, 'x/usage-' + i + '.png', id, new Date().toISOString());
      }
      const full = usage(id);
      const storage = storageOf(id);
      let refused = null;
      try { for (;;) createNotebook(id, { name: 'More' }); } catch (e) { refused = { code: e.code, ...e.extra }; }
      const atCap = usage(id);
      const own = ownNotebooksOf(id);
      run("DELETE FROM note_files WHERE path LIKE 'x/usage-%'");
      run('DELETE FROM users WHERE id = ?', id);
      console.log('RESULT' + JSON.stringify({ empty, unknown, since, full, storage, refused, atCap, own }));`);
    const us = JSON.parse(used.stdout.split('RESULT')[1] || '{}');
    const countsOf = (u) => Object.fromEntries((u?.counts || []).map((c) => [c.id, c.count]));
    const nothing = (u) => JSON.stringify(countsOf(u)) === '{"notebooks":0,"notes":0,"files":0}' && u.active_at === null;
    check('Usage: someone with nothing, or no one, has zeros and no last activity', nothing(us.empty) && nothing(us.unknown),
      `${JSON.stringify(us)} ${used.stderr.slice(0, 400)}`);
    const had = countsOf(us.full);
    check('Usage: their notebooks besides the Inbox, the notes in them out of the trash, and every file their storage weighs',
      had.notebooks === 2 && had.notes === 4 && had.files === 3 && us.storage === 300
      && us.full.counts.filter((c) => c.feature).map((c) => `${c.id}:${c.feature}`).join() === 'notebooks:notebooks.max',
      JSON.stringify(us.full));
    check('…its last activity is the last thing they did', typeof us.full?.active_at === 'string' && us.full.active_at >= us.since,
      JSON.stringify(us.full));
    check('…and at the cap, the notebooks it says are the ones the barrier counted',
      us.refused?.code === 'plan_limit' && countsOf(us.atCap).notebooks === us.refused.current && us.refused.current === us.own
      && us.own === us.refused.limit, JSON.stringify({ refused: us.refused, atCap: us.atCap }));
  }

  /* --- 13. The interface --- */
  section('13. The interface');
  const html = await (await fetch(`${BASE}/`)).text();
  check('The page is the kit’s, in Notes’ colour', /data-app="notes"/.test(html)
    && html.indexOf('"suite/tokens.css"') > 0 && html.indexOf('"suite/tokens.css"') < html.indexOf('"suite/kit.css"')
    && html.indexOf('"suite/kit.css"') < html.indexOf('"css/app.css"'));
  // Notes also runs as a module of a host, at /notes/: its pages name no path of the site as it is
  // (public/vendor, others' minified code, is left out).
  const workerCode = readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  const browserCode = [
    html,
    workerCode,
    ...readdirSync(path.join(ROOT, 'public', 'js'), { recursive: true }).filter((f) => f.endsWith('.js'))
      .map((f) => readFileSync(path.join(ROOT, 'public', 'js', f), 'utf8')),
    ...readdirSync(path.join(ROOT, 'public', 'css')).map((f) => readFileSync(path.join(ROOT, 'public', 'css', f), 'utf8')),
  ].join('\n');
  const absolute = [
    ...[...browserCode.matchAll(
      /(?:href|src)="\/[^"]*"|from '\/[^']*'|import\('\/[^']*'\)|fetch\('\/[^']*'|register\('\/[^']*'\)|importScripts\('\/[^']*'\)|url\(\s*['"]?\/[^)]*\)/g,
    )].map((m) => m[0]),
    // What the worker keeps is relative to it too: '/js/main.js' would be the root's in a host.
    ...[...workerCode.matchAll(/'(\/[^']*)'/g)].map((m) => `sw.js: ${m[1]}`),
  ];
  check('…with every path relative to its base, so it works at /notes/ in a host too', absolute.length === 0, absolute.join(', '));
  const kit = await fetch(`${BASE}/suite/markdown.js`);
  check('The kit is served at /suite/', kit.status === 200);
  check('The tab knows its version', /APP_VERSION|version/.test(await (await fetch(`${BASE}/js/app-version.js`)).text()));
  const manifest = await (await fetch(`${BASE}/manifest.webmanifest`)).json();
  check('The manifest wears the brand: violet theme, ink background', manifest.theme_color === '#7C3AED' && manifest.background_color === '#16130E');
  const missingIcons = [];
  for (const icon of manifest.icons) if ((await fetch(BASE + icon.src)).status !== 200) missingIcons.push(icon.src);
  check('Every icon declared is there', !missingIcons.length, missingIcons.join(', '));
  // Folders too (js/import/), with the worker's forward slashes.
  const jsFiles = readdirSync(path.join(ROOT, 'public', 'js'), { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => f.split(path.sep).join('/'));
  const unparsed = jsFiles.filter((f) => spawnSync(process.execPath, ['--check', path.join(ROOT, 'public', 'js', f)]).status !== 0);
  check('Every module of the interface parses', !unparsed.length, unparsed.join(', '));
  const sw = readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  const vendorFiles = readdirSync(path.join(ROOT, 'public', 'vendor')).filter((f) => f.endsWith('.js'));
  // Paths relative to the worker, which is at the app's base.
  // The public page's script is the one left out: that page is never kept (sw.js).
  const PUBLIC_PAGE = ['js/shared-page.js'];
  const notCached = [...jsFiles.map((f) => `js/${f}`), ...vendorFiles.map((f) => `vendor/${f}`)]
    .filter((f) => !PUBLIC_PAGE.includes(f) && !sw.includes(`'${f}'`));
  check('Every module is in the service worker’s shell, to open offline', !notCached.length, notCached.join(', '));
  check('…but the public page, which is never kept', ['shared.html', 'js/shared-page.js', 'css/shared.css'].every((f) => !sw.includes(`'${f}'`)));
  // The start drawn from the device's copy (device.js), only for the person it belongs to.
  {
    const device = memoryLocal();
    const ana = { id: 1, name: 'Ana', prefs: { lang: 'es' } };
    const bob = { id: 2, name: 'Bob', prefs: {} };
    const nothing = await keptCopy(device);
    await claimCopy(device, ana);
    await device.put('notes', 'notebooks', { notebooks: [{ id: 5, name: 'Ana’s' }] });
    await device.put('notes', listKey({ view: 'all', id: null }), { notes: [{ id: 9, title: 'Ana’s note' }] });
    await device.put('outbox', 'op-1', { method: 'PATCH', path: '/api/notes/9' });
    await device.put('meta', 'config', { app: { languages: ['en', 'es'] } });
    const anas = await keptCopy(device);
    check('The device keeps whose its copy is: the last person, with their language, once the server said who they are',
      nothing === null && anas?.user?.id === 1 && anas.user.prefs.lang === 'es' && anas.config?.app?.languages?.length === 2, JSON.stringify(anas));
    const again = await claimCopy(device, { ...ana, name: 'Ana B.' });
    check('…the same person again keeps it, the changes waiting too',
      again === null && Boolean(await device.get('notes', 'notebooks')) && Boolean(await device.get('outbox', 'op-1'))
      && (await keptCopy(device))?.user?.name === 'Ana B.');
    const other = await claimCopy(device, bob);
    check('…someone else signed in finds nothing of the last person: not the copy, not what they left to send',
      other === 'all' && !(await device.get('notes', 'notebooks')) && !(await device.get('notes', 'list:all:'))
      && !(await device.get('outbox', 'op-1')) && (await keptCopy(device))?.user?.id === 2);
    // A copy kept before 0.32.0 isn't tied to anyone: it isn't drawn, and goes once the server answers.
    const old = memoryLocal();
    await old.put('meta', 'user', ana);
    await old.put('notes', 'notebooks', { notebooks: [] });
    await old.put('outbox', 'op-2', { method: 'POST', path: '/api/notes' });
    const untied = await keptCopy(old);
    const tied = await claimCopy(old, ana);
    check('…a copy tied to no one is never drawn, and goes, keeping that person’s changes waiting',
      untied === null && tied === 'copy' && !(await old.get('notes', 'notebooks')) && Boolean(await old.get('outbox', 'op-2'))
      && (await keptCopy(old))?.user?.id === 1);
    await device.clearAll();
    check('…and signing out (the kit’s signOut clears every store) leaves nobody to draw for',
      (await keptCopy(device)) === null
      && /await signOut\(\{\s*local,/.test(readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8'))
      && /local\?\.clearAll/.test(readFileSync(path.join(ROOT, 'server', 'suite', 'web', 'signin.js'), 'utf8')));
    const mainJs = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
    const startJs = /async function start\(\) \{[\s\S]*?\n\}/.exec(mainJs)?.[0] || '';
    const drawAt = startJs.indexOf('drawFromDevice(kept)');
    check('On start the copy is drawn before any answer of the server is waited for, which then asks who is in',
      drawAt > 0 && drawAt < startJs.indexOf('await me') && startJs.indexOf('whoIsIn()') < drawAt
      // The install's settings aren't waited for at all: asked when needed (needConfig).
      && !startJs.includes("readStart('/api/auth/config'") && !startJs.includes('await config')
      && /undraw\(\)/.test(startJs) && /claimCopy\(local, user\)/.test(startJs));
  }
  check('…and the copy is the suite’s service worker, which brings the kit’s files itself',
    sw.includes("importScripts('suite/sw-core.js')") && /suiteWorker\(/.test(sw));
  // The list pages (state.js loadMore, views.js sentinel): the browser asks for the next page when the last row shows,
  // and what it keeps for offline is the first page (the copy `read` stores), not the pages after it.
  const stateJs = readFileSync(path.join(ROOT, 'public', 'js', 'state.js'), 'utf8');
  const viewsJs = readFileSync(path.join(ROOT, 'public', 'js', 'views.js'), 'utf8');
  check('The list asks for the next page with offset when its last row comes into view',
    stateJs.includes('export async function loadMore()') && stateJs.includes('offset=') && stateJs.includes('state.hasMore = Boolean(data.has_more)')
    && viewsJs.includes('new IntersectionObserver') && viewsJs.includes('app.loadMore()') && readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8').includes('loadMore: () => loadMore()'));
  check('…and the copy kept for offline is still the first page only',
    stateJs.includes('await read(listPath(route), listKey(route)') && !stateJs.includes('fetched(pagePath'));
  const vendor = await fetch(`${BASE}/vendor/tiptap.js`);
  check('The editor (public/vendor) is served as a script', vendor.status === 200 && /javascript/.test(vendor.headers.get('content-type') || ''));
  // The suite's checks of an app's texts, the same in every app: flat catalogs that agree, the keys in
  // use, nothing written in the code nor in another language on the server (public/vendor, others'
  // minified code, is left out).
  for (const { name, problems } of appChecks(ROOT)) check(name, !problems.length, problems.slice(0, 8).join(' · '));
  // Every error code the server can answer has its sentence in every language.
  const serverCode = readdirSync(path.join(ROOT, 'server')).filter((f) => f.endsWith('.js'))
    .map((f) => readFileSync(path.join(ROOT, 'server', f), 'utf8')).join('\n');
  const codes = [...new Set([...serverCode.matchAll(/(?:badRequest|forbidden|notFound|conflict)\('([a-z_]+)'/g)].map((m) => m[1]))];
  const unsaid = [];
  for (const lang of LANGUAGES) {
    const catalog = await (await fetch(`${BASE}/i18n/${lang}.json`)).json();
    for (const code of codes) if (!catalog[`errors.${code}`] && !catalog.errors?.[code]) unsaid.push(`${lang}:${code}`);
  }
  check('Every error code of Notes has its sentence in every language', !unsaid.length, unsaid.join(', '));

  /* --- 14. Templates and the daily note --- */
  section('14. Templates and the daily note');
  const templatesOffered = (await eva('GET', '/api/note-templates', undefined, { 'Accept-Language': 'es' })).data;
  const builtIn = templatesOffered.templates || [];
  check('Without plans every template is offered (PLANS empty: a self-hosted copy has every feature)', templatesOffered.allowed === true);
  check('Four templates come built in, in the person’s language, with {date} to fill', builtIn.length === 4 && builtIn.every((tpl) => tpl.builtin)
    && builtIn[0].name === 'Acta de reunión' && builtIn[0].body.includes('{date}'), JSON.stringify(builtIn.map((tpl) => tpl.name)));
  const kept = await eva('POST', '/api/note-templates', { name: 'Weekly', body: '# Weekly — {date}\n\n- [ ] ' });
  const keptAgain = await eva('POST', '/api/note-templates', { name: 'weekly', body: '# Weekly — {date}\n\n## Wins' });
  const ownKept = (await eva('GET', '/api/note-templates')).data.templates.filter((tpl) => !tpl.builtin);
  check('A text is kept as one’s own template; the same name again takes the new text, the first spelling stays', kept.status === 201
    && keptAgain.status === 200 && keptAgain.data.replaced && ownKept.length === 1 && ownKept[0].name === 'Weekly' && ownKept[0].body.endsWith('## Wins'),
  JSON.stringify(ownKept));
  check('Nobody sees or changes someone else’s templates', !(await leo('GET', '/api/note-templates')).data.templates.some((tpl) => !tpl.builtin)
    && (await leo('PATCH', `/api/note-templates/${ownKept[0].id}`, { name: 'Mine' })).status === 404
    && (await leo('DELETE', `/api/note-templates/${ownKept[0].id}`)).status === 404);
  const otherTemplate = (await eva('POST', '/api/note-templates', { name: 'Other', body: 'x' })).data;
  check('Renaming one to the name of another is refused',
    (await eva('PATCH', `/api/note-templates/${otherTemplate.id}`, { name: 'WEEKLY' })).data.error === 'template_exists');
  check('…and one is deleted', (await eva('DELETE', `/api/note-templates/${otherTemplate.id}`)).status === 200);
  const tables = database().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('templates', 'notes_templates')").all().map((r) => r.name);
  check('Own templates live in notes_templates: a module’s table carries its name in Cronum Work’s one database', tables.join() === 'notes_templates', tables.join());
  const daily = await eva('POST', '/api/notes/daily', { date: '2026-10-09' }, { 'Accept-Language': 'es' });
  const sameDaily = await eva('POST', '/api/notes/daily', { date: '2026-10-09' });
  check('The note of a day is made the first time, in the Inbox, titled with the day written out',
    daily.status === 201 && daily.data.title === 'viernes, 9 de octubre de 2026' && daily.data.daily_date === '2026-10-09'
    && daily.data.notebook?.is_inbox, JSON.stringify(daily.data).slice(0, 300));
  check('…and it is the same note after that', sameDaily.status === 200 && sameDaily.data.id === daily.data.id);
  check('A day the calendar doesn’t have is refused', (await eva('POST', '/api/notes/daily', { date: '2026-02-30' })).data.error === 'field_invalid');
  await eva('DELETE', `/api/notes/${daily.data.id}`);
  check('A daily note in the trash is that day’s no more: a new one is made',
    (await eva('POST', '/api/notes/daily', { date: '2026-10-09' })).data.id !== daily.data.id);
  check('The browser’s time zone is kept, and a made-up one refused',
    (await eva('PATCH', '/api/me', { prefs: { tz: 'Europe/Madrid' } })).data.user?.prefs.tz === 'Europe/Madrid'
    && (await eva('PATCH', '/api/me', { prefs: { tz: 'Mars/Olympus' } })).data.error === 'field_invalid');
  const listedByAi = await ai('list_templates');
  check('The assistant lists the templates, built in and own', /Meeting minutes \(built in\)/.test(listedByAi.text) && /^- Weekly$/m.test(listedByAi.text),
    listedByAi.text);
  const brief = await ai('create_from_template', { template: 'brief', text: '- Kick-off on Monday' });
  const briefNote = (await eva('GET', `/api/notes/${brief.text.match(/id (\d+)/)?.[1]}`)).data;
  check('…starts a note from one, with today’s date where it had {date} and its text at the end',
    !brief.isError && /- Start: [A-Z][a-z]+day, /.test(briefNote?.body || '') && briefNote.body.endsWith('- Kick-off on Monday')
    && briefNote.notebook?.is_inbox, `${brief.text} | ${briefNote?.body}`);
  const titled = await ai('create_from_template', { template: 'weekly', title: 'Week 41', notebook: 'work' });
  check('…with the title it is given, where it is told', /Created #\d+ Week 41 from "Weekly" in Work/.test(titled.text), titled.text);
  const vague = await ai('create_from_template', { template: 'zzz' });
  check('…and says which there are when none matches', vague.isError && /Project brief/.test(vague.text), vague.text);
  const addedToday = await ai('daily_note', { text: '- Called the supplier' });
  const readToday = await ai('daily_note');
  check('The note of today, where the person is, is the assistant’s too: added to, then read', !addedToday.isError
    && /Called the supplier/.test(readToday.text) && /^[A-Z][a-z]+day, /.test(readToday.text), `${addedToday.text} | ${readToday.text}`);
  const addedLater = await ai('daily_note', { date: '2030-01-07', text: '- Dentist' });
  check('…and another day’s, made the first time', /made now/.test(addedLater.text) && /Monday, January 7, 2030/.test(addedLater.text)
    && /Dentist/.test((await ai('daily_note', { date: '2030-01-07' })).text), addedLater.text);
  await ai('daily_note', { date: '2030-01-08', text: `${'- A long day\n'.repeat(2_000)}- The very end` });
  const longFirst = await ai('daily_note', { date: '2030-01-08' });
  const longLast = await ai('daily_note', { date: '2030-01-08', part: 2 });
  const longId = longFirst.text.match(/id (\d+)/)?.[1];
  check('A long day’s note says it comes in parts, and the rest is there by part, here and in get_note',
    /\[Part 1 of 2\. Ask for part 2, or read one section with get_note/.test(longFirst.text) && !/The very end/.test(longFirst.text)
    && /The very end\n+\[Part 2 of 2\. Ask for part 1/.test(longLast.text)
    && /The very end\n+\[Part 2 of 2\. Ask for part 1, or read one section\.\]$/.test((await ai('get_note', { note_id: Number(longId), part: 2 })).text),
  longFirst.text.slice(-200));

  /* --- 15. Pictures and PDFs --- */
  section('15. Pictures and PDFs in notes');
  {
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
    const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
    const send = (who, noteId, name, body, type = 'application/octet-stream') => fetch(`${BASE}/api/notes/${noteId}/files?name=${encodeURIComponent(name)}`, {
      method: 'POST', headers: { Origin: BASE, Cookie: who.cookie, 'Content-Type': type }, body,
    }).then(async (res) => ({ status: res.status, data: await res.json().catch(() => null) }));
    const own = (await eva('POST', '/api/notes', { body: '# Holiday photos' })).data;
    const picture = await send(eva, own.id, 'beach.png', PNG, 'image/png');
    check('A picture goes up as the raw body, with a path the note’s Markdown can name', picture.status === 201
      && picture.data.url === `api/note-files/${picture.data.id}` && picture.data.mime === 'image/png' && picture.data.size === PNG.length,
    JSON.stringify(picture.data));
    const pdf = await send(eva, own.id, 'ticket.pdf', PDF, 'application/pdf');
    check('…and a PDF', pdf.status === 201 && pdf.data.mime === 'application/pdf', JSON.stringify(pdf.data));
    check('…each saying how many files the note holds now, and can hold',
      picture.data.note_files?.count === 1 && pdf.data.note_files?.count === 2 && pdf.data.note_files.max === null, JSON.stringify(pdf.data.note_files));
    const fake = await send(eva, own.id, 'evil.png', Buffer.from('<svg onload="alert(1)"></svg>'), 'image/png');
    check('What its first bytes say is not a picture or a PDF is refused, whatever it claims', fake.status === 400 && fake.data?.error === 'file_type');
    const served = await fetch(`${BASE}/${picture.data.url}`, { headers: { Cookie: eva.cookie } });
    const bytes = Buffer.from(await served.arrayBuffer());
    check('It is served to whoever sees the note, as what it is', served.status === 200
      && served.headers.get('content-type') === 'image/png' && bytes.equals(PNG));
    check('Nobody else gets it, nor sends files to a note they can’t write in',
      (await fetch(`${BASE}/${picture.data.url}`, { headers: { Cookie: leo.cookie } })).status === 404
      && (await send(leo, own.id, 'x.png', PNG, 'image/png')).status === 404);
    const listed = (await eva('GET', `/api/notes/${own.id}/files`)).data;
    check('A note lists its files, with the storage its person uses', listed.files?.length === 2
      && listed.files[0].name === 'beach.png' && listed.storage.used >= PNG.length + PDF.length && listed.storage.limit === null,
    JSON.stringify(listed));
    const db = database();
    const onDisk = (id) => existsSync(path.join(DATA_DIR, 'uploads', db.prepare('SELECT path FROM note_files WHERE id = ?').get(id)?.path ?? 'none'));
    const pdfPath = path.join(DATA_DIR, 'uploads', db.prepare('SELECT path FROM note_files WHERE id = ?').get(pdf.data.id).path);
    check('…kept in the person’s folder of uploads', onDisk(picture.data.id) && existsSync(pdfPath));
    const deleted = await eva('DELETE', `/api/note-files/${pdf.data.id}`);
    check('A file deleted goes for good, from the disk too', deleted.status === 200 && !existsSync(pdfPath)
      && (await fetch(`${BASE}/${pdf.data.url}`, { headers: { Cookie: eva.cookie } })).status === 404);
    // A picture replaced or deleted from the bar (editor.js) asks main.js to delete its file, by
    // the route just tried: the same one the Files dialog uses, and none of its own.
    const sourceOf = (file) => readFileSync(path.join(ROOT, 'public', 'js', file), 'utf8');
    const editorJs = sourceOf('editor.js');
    // A box of a checklist ticked celebrates as a task done in the other modules (suite-core celebrate.js).
    check('A checklist box ticked in a note celebrates with the suite’s confetti and ding; unticked, nothing',
      /import \{ celebrate \} from '\.\.\/suite\/celebrate\.js';/.test(editorJs)
      && /box\.checked && box\.closest\('ul\[data-type="taskList"\] > li'\)\) \{\n\s*celebrate\(box, \{ root: place\.root \}\);/.test(editorJs)
      && existsSync(path.join(ROOT, 'server', 'suite', 'web', 'celebrate.js')));
    // (A drawing edited again passes `{ ask: false }`: its earlier copy goes unasked.)
    const dropFile = /async dropNoteFile\(note, url[^)]*\) \{[\s\S]*?\n {2}\},/.exec(sourceOf('main.js'))?.[0] || '';
    check('A picture replaced or deleted from the bar is changed in place, and its file goes by that same route',
      /updateAttributes\('image', \{ src: stored\.url, alt: stored\.name \}\)/.test(editorJs) && /deleteSelection\(\)/.test(editorJs)
      // A line with only a picture keeps it in its line: loose in the note, nothing could be deleted around it.
      && /tokens\[0\]\.type === 'image'\) return helpers\.createNode\('paragraph'/.test(editorJs)
      && /onFileGone: canEdit \? \(url, options\) => app\.dropNoteFile\(note, url, options\)/.test(sourceOf('views.js'))
      // Gone for good, so both ask first with the kit's question for that, the bar's in its own words.
      && /deleteDialog\(file\.name, \{\s*title: t\('files\.goneTitle'\)/.test(dropFile) && dropFile.includes('api.delete(`/api/note-files/${file.id}`)')
      && /deleteDialog\(file\.name, \{ detail: t\('files\.deleteConfirm'\) \}\)/.test(sourceOf('dialogs.js'))
      && sourceOf('dialogs.js').includes('api.delete(`/api/note-files/${file.id}`)'));
    const picturePath = path.join(DATA_DIR, 'uploads', db.prepare('SELECT path FROM note_files WHERE id = ?').get(picture.data.id).path);
    await eva('DELETE', `/api/notes/${own.id}`);
    check('A note in the trash keeps its files, to be read before deciding',
      (await fetch(`${BASE}/${picture.data.url}`, { headers: { Cookie: eva.cookie } })).status === 200 && existsSync(picturePath));
    await eva('DELETE', `/api/trash/notes/${own.id}`);
    check('…and a note gone for good takes them off the disk', !existsSync(picturePath)
      && !db.prepare('SELECT COUNT(*) AS n FROM note_files WHERE note_id = ?').get(own.id).n);

    // From an assistant (attach_to_note): an upload link, sent to with curl as Claude Code does, goes
    // the whole way here. A link the server downloads can't, as the test has no site outside the
    // network: what it shows is that one inside is never fetched.
    const attachTool = (await rpc(evaToken, 'tools/list')).result?.tools?.find((tool) => tool.name === 'attach_to_note');
    check('An assistant can attach a file, with the suite’s parameters for it', attachTool?.description.length < 2048
      && ['file_url', 'file_name', 'section', 'insert', 'note_id'].every((key) => attachTool.inputSchema.properties[key]));
    const linkOf = (answer) => answer.text.match(/"(\S+\/api\/mcp-uploads\/[^"?\s]+)\?name=/)?.[1] ?? null;
    const upload = (url, body, name = null) => fetch(`${url}${name ? `?name=${encodeURIComponent(name)}` : ''}`, { method: 'POST', body })
      .then(async (res) => ({ status: res.status, data: await res.json().catch(() => null) }));
    const album = (await eva('POST', '/api/notes', { body: '# Album\n\n## Photos\n\n## Tickets\n' })).data;
    const filesOfAlbum = () => db.prepare('SELECT * FROM note_files WHERE note_id = ?').all(album.id);
    const bodyOf = async (noteId) => (await eva('GET', `/api/notes/${noteId}`)).data;
    const offered = await ai('attach_to_note', { note_id: album.id, section: 'Photos', file_name: 'beach.png' });
    const link = linkOf(offered);
    check('Without a link to the file, the answer is a one-time upload link, saying which note it goes to',
      !offered.isError && link?.startsWith(`${BASE}/api/mcp-uploads/`) && /curl -X POST --data-binary/.test(offered.text)
      && /attached to #\d+ Album/.test(offered.text) && !filesOfAlbum().length, offered.text);
    const sent = await upload(link, PNG);
    const withPicture = await bodyOf(album.id);
    check('The file sent there is the note’s, shown under the heading, as a new version',
      sent.status === 201 && sent.data?.file?.name === 'beach.png' && sent.data.file.mime === 'image/png' && filesOfAlbum().length === 1
      && withPicture.body.includes(`## Photos\n\n![beach.png](api/note-files/${sent.data.file.id})\n\n## Tickets`)
      && withPicture.version === album.version + 1
      && /^Attached the picture "beach\.png" to #\d+ Album \(Inbox\), shown at the end of "Photos"\. The note holds 1 file\.$/.test(sent.data.message),
    `${JSON.stringify(sent.data)} | ${withPicture.body}`);
    check('…once', (await upload(link, PNG)).status === 404 && filesOfAlbum().length === 1);
    const pdfSent = await upload(linkOf(await ai('attach_to_note', { notebook: 'inbox', number: album.number })), PDF, 'ticket [1].pdf');
    const withPdf = await bodyOf(album.id);
    check('A PDF named by notebook and number goes at the end, as a link with its name',
      pdfSent.status === 201 && withPdf.body.endsWith(`\n\n[ticket \\[1\\].pdf](api/note-files/${pdfSent.data.file.id})\n`)
      && /PDF "ticket \[1\]\.pdf" .*linked at the end of its text\. The note holds 2 files\./.test(pdfSent.data.message),
    `${pdfSent.data?.message} | ${withPdf.body}`);
    const kept = await upload(linkOf(await ai('attach_to_note', { note_id: album.id, insert: false })), PNG, 'scan.png');
    check('…and with insert: false it stays in the Files, out of the text', kept.status === 201 && filesOfAlbum().length === 3
      && (await bodyOf(album.id)).body === withPdf.body && /kept in its Files, not in its text/.test(kept.data.message), kept.data?.message);
    const evil = await upload(linkOf(await ai('attach_to_note', { note_id: album.id })), Buffer.from('<svg onload="alert(1)"></svg>'), 'evil.png');
    check('What isn’t a picture or a PDF is refused there too, and the note stays as it was',
      evil.status === 400 && evil.data?.error === 'file_type' && filesOfAlbum().length === 3 && (await bodyOf(album.id)).body === withPdf.body);
    const noHeading = await ai('attach_to_note', { note_id: album.id, section: 'Nowhere' });
    check('A heading the note hasn’t is said before any link is offered', noHeading.isError && /no heading/.test(noHeading.text)
      && !/mcp-uploads/.test(noHeading.text), noHeading.text);
    const inside = await ai('attach_to_note', { note_id: album.id, file_url: `${BASE}/icons/favicon.svg` });
    const ftp = await ai('attach_to_note', { note_id: album.id, file_url: 'ftp://example.com/photo.png' });
    check('A link inside the network is never downloaded, nor one that isn’t http(s)', inside.isError && /private network/.test(inside.text)
      && ftp.isError && /http\(s\) link/.test(ftp.text) && filesOfAlbum().length === 3, `${inside.text} | ${ftp.text}`);
    // The suite's own errors read to the assistant as its catalog says them, not as a bare code.
    const told = spawnSync(process.execPath, ['--input-type=module', '-e', `
      const { describeToolError } = await import('./server/mcp-tools.js');
      const { HttpError } = await import('./server/suite/http.js');
      const { errorSentence } = await import('./server/i18n.js');
      const said = (code, extra = {}) => [describeToolError(new HttpError(400, code, extra)), errorSentence(code, extra, 'en')];
      console.log('RESULT' + JSON.stringify(['file_type', 'upload_cut', 'invalid_json'].map((code) => said(code))
        .concat([said('file_too_large', { max_mb: 15 }), said('file_url_status', { status: 404 }), said('no_such_code')])));`],
    { cwd: ROOT, env: { ...process.env, DATA_DIR, HOT_RELOAD: 'false' }, encoding: 'utf8' });
    const toldPairs = JSON.parse(told.stdout.split('RESULT')[1] || '[]');
    check('Errors of the suite read to the assistant as the suite’s catalog says them; an unknown code, as itself',
      toldPairs.length === 6 && toldPairs.slice(0, 5).every(([text, sentence]) => sentence && text === sentence)
      && /15 MB/.test(toldPairs[3][0]) && /404/.test(toldPairs[4][0]) && toldPairs[5][0] === 'no_such_code' && toldPairs[5][1] === null,
    `${JSON.stringify(toldPairs)} ${told.stderr.slice(0, 300)}`);
    const trip = (await eva('POST', '/api/notebooks', { name: 'Trip' })).data;
    const plan = (await eva('POST', '/api/notes', { notebook_id: trip.id, body: '# Plan' })).data;
    await eva('POST', `/api/notebooks/${trip.id}/shares`, { email: 'leo@example.com', permission: 'view' });
    await leo('POST', `/api/notebooks/${trip.id}/accept`);
    const leoAi = assistant((await leo('POST', '/api/me/tokens', { name: 'Claude' })).data.token);
    const readOnly = await leoAi('attach_to_note', { note_id: plan.id });
    check('Someone who can only read the note gets no link', readOnly.isError && /read only/.test(readOnly.text)
      && !/mcp-uploads/.test(readOnly.text), readOnly.text);
    await eva('PATCH', `/api/notebooks/${trip.id}/shares/${leoId}`, { permission: 'edit' });
    const leoLink = linkOf(await leoAi('attach_to_note', { note_id: plan.id }));
    await eva('PATCH', `/api/notebooks/${trip.id}/shares/${leoId}`, { permission: 'view' });
    const late = await upload(leoLink, PNG, 'late.png');
    check('…and a link is checked again when the file arrives: read only by then, nothing is kept',
      Boolean(leoLink) && late.status === 403 && late.data?.error === 'read_only'
      && !db.prepare('SELECT COUNT(*) AS n FROM note_files WHERE note_id = ?').get(plan.id).n && (await bodyOf(plan.id)).body === '# Plan',
    JSON.stringify(late));
    db.close();
  }

  /* --- 15b. A note taken away --- */
  section('15b. A note downloaded, with its files');
  {
    const head = frontMatter({ title: 'Trip "Lisbon"', notebook: 'Travel', tags: ['plans', 'é'], created: '2026-10-01T10:00:00.000Z', updated: '2026-10-02T11:00:00.000Z' });
    check('The download starts with a front matter Markdown tools read: title, notebook, tags and dates',
      head === '---\ntitle: "Trip \\"Lisbon\\""\nnotebook: "Travel"\ntags:\n  - "plans"\n  - "é"\ncreated: 2026-10-01T10:00:00.000Z\nupdated: 2026-10-02T11:00:00.000Z\n---\n\n', head);
    check('…without what is unknown', frontMatter({ title: 'Plain' }) === '---\ntitle: "Plain"\n---\n\n');
    check('A file name keeps nothing a system refuses', safeFileName('a/b:c*?"<>|d') === 'a b c d' && safeFileName('  ') === 'note'
      && safeFileName('...hidden') === 'hidden');
    const files = [
      { id: 12, name: 'beach photo.png', url: 'api/note-files/12', created_at: '2026-10-01T10:00:00.000Z' },
      { id: 13, name: 'beach photo.png', url: 'api/note-files/13', created_at: '2026-10-01T10:00:00.000Z' },
      { id: 14, name: 'ticket (1).pdf', url: 'api/note-files/14', created_at: '2026-10-01T10:00:00.000Z' },
    ];
    const { text, entries } = withFiles('![a](api/note-files/12) ![b](api/note-files/13)\n[t](api/note-files/14) [x](api/note-files/99) /api/note-files/123', files);
    check('Its files go to files/, each name once, and the text points at them there',
      entries.map((e) => e.path).join('|') === 'files/beach photo.png|files/beach photo (2).png|files/ticket (1).pdf'
      && text === '![a](files/beach%20photo.png) ![b](files/beach%20photo%20%282%29.png)\n[t](files/ticket%20%281%29.pdf) [x](api/note-files/99) /api/note-files/123', text);
    const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
    const bytes = zip([
      { name: 'Trip “Lisbon”.md', data: `${head}# Trip\n`, date: new Date('2026-10-02T11:00:00Z') },
      { name: 'files/beach photo.png', data: new Uint8Array(picture) },
    ]);
    const file = path.join(DATA_DIR, 'export-test.zip');
    writeFileSync(file, bytes);
    const opened = await openZip(file);
    const names = opened.entries.map((e) => e.name);
    const note = (await opened.read('Trip “Lisbon”.md')).toString('utf8');
    const image = await opened.read('files/beach photo.png');
    await opened.close();
    check('…in a ZIP any unzipper reads: names in UTF-8, every entry checked against its CRC',
      names.join('|') === 'Trip “Lisbon”.md|files/beach photo.png' && note === `${head}# Trip\n` && image.equals(picture), names.join('|'));
    const main = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
    check('The note’s menu downloads it and prints it, through those functions',
      /withFiles\(body, files\)/.test(main) && /window\.print\(\)/.test(main)
      && readFileSync(path.join(ROOT, 'public', 'js', 'views.js'), 'utf8').includes("app.print(note)"));
    // Printing asks for the dialog in the same tap (Safari ignores a print() after waiting), and the
    // kit's lazy pictures, in a hidden box, would never load: they load at once.
    const printing = main.slice(main.indexOf('  print(note) {'), main.indexOf('  async search(q) {'));
    check('…printing in the same tap, with the pictures made to load, and a cap on waiting for them',
      printing.startsWith('  print(note) {') && !/\bawait\b/.test(printing) && /img\.loading = 'eager'/.test(printing)
      && /if \(!loading\.length\) return go\(\)/.test(printing) && /PRINT_WAIT_MS/.test(printing), printing.slice(0, 80));
    // Offered only where the print dialog opens: not in a web app installed on an iPhone's home
    // screen, which ignores it, nor in the phone app until it says it prints (a `print` capability).
    const views = readFileSync(path.join(ROOT, 'public', 'js', 'views.js'), 'utf8');
    const printableStart = views.indexOf('export function printable(');
    const printableSource = views.slice(printableStart, views.indexOf('\n}\n', printableStart) + 2);
    const printableWith = (app) => new Function('inApp', 'can', `${printableSource.replace('export ', '')}; return printable;`)(
      () => Boolean(app), (capability) => Boolean(app?.includes(capability)));
    const page = (standalone, topStandalone = standalone) => {
      const win = { navigator: { standalone } };
      win.top = topStandalone === standalone ? win : { navigator: { standalone: topStandalone } };
      return win;
    };
    check('…printing offered in a browser, not in a web app installed on an iPhone (also framed), and in the phone app only once it prints',
      printableWith(null)(page(undefined)) && !printableWith(null)(page(true)) && !printableWith(null)(page(undefined, true))
      && !printableWith([])(page(undefined)) && printableWith(['print'])(page(undefined))
      && /printable\(\) \? \{ label: t\('notes\.print'\)/.test(views));
  }

  /* --- 16. Groups of notebooks --- */
  section('16. Groups of notebooks');
  {
    const db = database();
    const groupsOf = async (who) => (await who('GET', '/api/notebooks')).data;
    check('Nobody starts with groups', Array.isArray((await groupsOf(eva)).groups) && !(await groupsOf(eva)).groups.length);
    const clients = await eva('POST', '/api/notebook-groups', { name: 'Clients', color: '#2563EB' });
    check('A group is made with its name and colour', clients.status === 201 && clients.data.name === 'Clients'
      && clients.data.color === '#2563EB', JSON.stringify(clients.data));
    check('…with the rules of a notebook’s name and colour',
      (await eva('POST', '/api/notebook-groups', { name: ' ' })).data.error === 'field_required'
      && (await eva('POST', '/api/notebook-groups', { name: 'Odd', color: 'blue' })).data.error === 'field_invalid');
    const acme = await eva('POST', '/api/notebooks', { name: 'Acme', group_id: clients.data.id });
    check('A notebook can be made straight into a group', acme.status === 201 && acme.data.group_id === clients.data.id, JSON.stringify(acme.data));
    check('…only into one of one’s own groups', (await leo('POST', '/api/notebooks', { name: 'Sneaky', group_id: clients.data.id })).status === 404
      && !(await groupsOf(leo)).notebooks.some((nb) => nb.name === 'Sneaky'));
    const inboxNow = (await groupsOf(eva)).notebooks.find((nb) => nb.is_inbox);
    check('The Inbox stays above the groups', (await eva('PATCH', `/api/notebooks/${inboxNow.id}`, { group_id: clients.data.id })).data.error === 'inbox_not_grouped');
    const out = await eva('PATCH', `/api/notebooks/${acme.data.id}`, { group_id: null });
    const back = await eva('PATCH', `/api/notebooks/${acme.data.id}`, { group_id: clients.data.id, name: 'Acme Inc' });
    check('A notebook leaves its group and comes back, with a new name at the same time', out.data.group_id === null
      && back.data.group_id === clients.data.id && back.data.name === 'Acme Inc', `${JSON.stringify(out.data)} ${JSON.stringify(back.data)}`);

    // A group is personal: whoever a notebook is shared with keeps it in a group of their own.
    await eva('POST', `/api/notebooks/${acme.data.id}/shares`, { email: 'leo@example.com', permission: 'view' });
    const fromEva = (await leo('POST', '/api/notebook-groups', { name: 'From Eva' })).data;
    const taken = await leo('POST', `/api/notebooks/${acme.data.id}/accept`, { group_id: fromEva.id });
    check('A notebook offered can be accepted straight into a group of one’s own', taken.status === 200 && taken.data.group_id === fromEva.id, JSON.stringify(taken.data));
    check('…and each person sees only their own groups and places',
      (await groupsOf(leo)).groups.map((g) => g.name).join() === 'From Eva'
      && (await groupsOf(eva)).notebooks.find((nb) => nb.id === acme.data.id).group_id === clients.data.id);
    const leoOut = await leo('PATCH', `/api/notebooks/${acme.data.id}`, { group_id: null });
    check('Someone it is shared with to read may still move it among their groups, but not rename it', leoOut.status === 200
      && leoOut.data.group_id === null && (await leo('PATCH', `/api/notebooks/${acme.data.id}`, { name: 'Mine' })).data.error === 'owner_only'
      && (await groupsOf(eva)).notebooks.find((nb) => nb.id === acme.data.id).group_id === clients.data.id);
    await leo('PATCH', `/api/notebooks/${acme.data.id}`, { group_id: fromEva.id });

    // Search by group: the notebooks each person keeps in it.
    await eva('POST', '/api/notes', { notebook_id: acme.data.id, body: '# Invoice for Acme\n\nquarterly invoice' });
    const evaFinds = (await eva('GET', `/api/search?q=${encodeURIComponent('group:clie invoice')}`)).data.notes || [];
    const leoFinds = (await leo('GET', `/api/search?q=${encodeURIComponent('group:"From Eva" invoice')}`)).data.notes || [];
    check('group: finds in the notebooks of one of one’s groups, by its name or its start',
      evaFinds.length === 1 && evaFinds[0].title === 'Invoice for Acme' && leoFinds.length === 1
      && !((await eva('GET', `/api/search?q=${encodeURIComponent('group:"From Eva" invoice')}`)).data.notes || []).length,
    JSON.stringify(evaFinds.map((n) => n.title)));

    const home = (await eva('POST', '/api/notebook-groups', { name: 'Home' })).data;
    const order = await eva('POST', '/api/notebook-groups/reorder', { ids: [home.id, clients.data.id, fromEva.id] });
    check('The groups are put in order, and someone else’s ids are ignored',
      order.data.groups?.map((g) => g.name).join() === 'Home,Clients', JSON.stringify(order.data));
    // Dragged in the sidebar: one's own notebooks in order; the Inbox, others' and unknown ids are ignored.
    const evaOwn = (await groupsOf(eva)).notebooks.filter((nb) => !nb.owner);
    const trip = evaOwn.find((nb) => nb.name === 'Trip');
    const leoInbox = (await groupsOf(leo)).notebooks.find((nb) => nb.is_inbox && !nb.owner);
    const sorted = await eva('POST', '/api/notebooks/reorder', {
      // All of them, as the sidebar sends them: the order of what is left out is not said.
      ids: [trip.id, acme.data.id, ...evaOwn.filter((nb) => ![trip.id, acme.data.id].includes(nb.id)).map((nb) => nb.id), leoInbox.id, 999999],
    });
    const ownNow = sorted.data.notebooks?.filter((nb) => !nb.owner) || [];
    check('One’s own notebooks are put in order, the Inbox first and someone else’s ids ignored',
      sorted.status === 200 && ownNow[0]?.is_inbox && ownNow[1]?.id === trip.id && ownNow[2]?.id === acme.data.id
      && (await groupsOf(leo)).notebooks.find((nb) => nb.id === leoInbox.id).sort_order === leoInbox.sort_order,
    JSON.stringify(ownNow.map((nb) => nb.name)));
    check('…and the order needs a list of ids', (await eva('POST', '/api/notebooks/reorder', { ids: 'x' })).data.error === 'field_invalid');
    check('Someone else’s group can’t be seen, changed or deleted', (await leo('PATCH', `/api/notebook-groups/${clients.data.id}`, { name: 'Mine' })).status === 404
      && (await leo('DELETE', `/api/notebook-groups/${clients.data.id}`)).status === 404);

    // The assistant.
    const evaAi = assistant((await eva('POST', '/api/me/tokens', { name: 'Claude groups' })).data.token);
    const listed = await evaAi('list_notebooks');
    check('The assistant lists the notebooks under their groups', /Group "Clients":\n {2}- Acme Inc — 1 notes — shared/.test(listed.text)
      && /Group "Home":\n {2}\(no notebooks yet\)/.test(listed.text), listed.text);
    const madeIn = await evaAi('create_notebook', { name: 'Garden', group: 'home' });
    const garden = (await groupsOf(eva)).notebooks.find((nb) => nb.name === 'Garden');
    check('…makes a notebook in a group, by an approximate name', !madeIn.isError && garden?.group_id === home.id, madeIn.text);
    const newGroup = await evaAi('update_notebook', { notebook: 'garden', group: 'Hobbies' });
    const hobbies = (await groupsOf(eva)).groups.find((g) => g.name === 'Hobbies');
    check('…moves it to a group it makes when there is none of that name', !newGroup.isError && hobbies
      && (await groupsOf(eva)).notebooks.find((nb) => nb.id === garden.id).group_id === hobbies.id, newGroup.text);
    const noGroup = await evaAi('update_notebook', { notebook: 'garden', group: 'none' });
    check('…and takes it out of its group', /in no group/.test(noGroup.text)
      && (await groupsOf(eva)).notebooks.find((nb) => nb.id === garden.id).group_id === null, noGroup.text);
    const leoAi2 = assistant((await leo('POST', '/api/me/tokens', { name: 'Claude groups' })).data.token);
    const leoMoves = await leoAi2('update_notebook', { notebook: 'acme', group: 'none' });
    check('…also with a notebook shared with the user, only for them', !leoMoves.isError
      && (await groupsOf(leo)).notebooks.find((nb) => nb.id === acme.data.id).group_id === null
      && (await groupsOf(eva)).notebooks.find((nb) => nb.id === acme.data.id).group_id === clients.data.id, leoMoves.text);
    await leo('PATCH', `/api/notebooks/${acme.data.id}`, { group_id: fromEva.id });

    // Leaving a notebook takes where one kept it; deleting a group takes its notebooks to the trash.
    await leo('DELETE', `/api/notebooks/${acme.data.id}/shares/${leoId}`);
    check('Leaving a notebook forgets the group one kept it in',
      !db.prepare('SELECT 1 FROM notes_notebook_groups WHERE notebook_id = ? AND user_id = ?').get(acme.data.id, leoId));
    const gone = await eva('DELETE', `/api/notebook-groups/${clients.data.id}`);
    const after = await groupsOf(eva);
    check('A group deleted takes its own notebooks to the trash', gone.status === 200
      && !after.groups.some((g) => g.id === clients.data.id) && !after.notebooks.some((nb) => nb.id === acme.data.id)
      && after.deleted.some((nb) => nb.id === acme.data.id));
    check('The tables are Notes’ own in a shared database (CONVENTIONS §9)',
      ['notes_groups', 'notes_notebook_groups'].every((name) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)));
    db.close();
  }

  /* --- 17. Versions --- */
  section('17. Version');
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const health = await (await fetch(`${BASE}/health`)).json();
  check('package.json and server/version.js say the same', health.version.app === pkg.version, `${health.version.app} ${pkg.version}`);

  // 18. Notes as a module of a host, at /notes/: test/host.test.js, with a host of its own.

  /* --- 19. Groups and single notes shared --- */
  section('19. Groups and single notes shared');
  {
    // Three people of their own: Gus shares, Ivy and Joe are offered things, nobody else is in the way.
    const person = async (username, name) => {
      await admin('POST', '/api/admin/users', { username, display_name: name, password: `${username}-secret-1`, email: `${username}@example.com`, email_verified: true });
      const who = client();
      await who('POST', '/api/auth/login', { username, password: `${username}-secret-1` });
      return { who, id: (await who('GET', '/api/auth/me')).data.user.id };
    };
    const { who: gus, id: gusId } = await person('gus', 'Gus');
    const { who: ivy, id: ivyId } = await person('ivy', 'Ivy');
    const { who: joe, id: joeId } = await person('joe', 'Joe');
    const db = database();
    const mailsTo = (address) => server.log.split(`[mail] to ${address}`).length - 1;
    const books = async (who) => (await who('GET', '/api/notebooks')).data;
    const sees = async (who, noteId) => (await who('GET', `/api/notes/${noteId}`)).status;

    const clients = (await gus('POST', '/api/notebook-groups', { name: 'Clients', color: '#2563EB' })).data;
    const acme = (await gus('POST', '/api/notebooks', { name: 'Acme', group_id: clients.id })).data;
    const budget = (await gus('POST', '/api/notebooks', { name: 'Budget' })).data;
    const plan = (await gus('POST', '/api/notes', { notebook_id: acme.id, body: '# Acme plan\n\nquarterly kumquat review' })).data;
    const secret = (await gus('POST', '/api/notes', { notebook_id: budget.id, body: '# Budget secret\n\nthe tangerine figures' })).data;

    // A group offered waits like a notebook, and says so by email in its own words.
    const offerGroup = (who, groupId, body) => who('POST', `/api/notebook-groups/${groupId}/shares`, body);
    check('Only its owner offers a group; anyone else’s answers 404', (await offerGroup(ivy, clients.id, { email: 'joe@example.com' })).status === 404
      && (await offerGroup(gus, clients.id, { email: 'gus@example.com' })).data.error === 'share_with_self'
      && (await offerGroup(gus, clients.id, { email: 'nobody@example.com' })).data.invited === true);
    const groupOffered = await offerGroup(gus, clients.id, { email: 'ivy@example.com', permission: 'view' });
    await mailed('ivy@example.com');
    const ivyWaits = await books(ivy);
    check('A group is offered by email, to read, and waits among the invitations with its kind',
      groupOffered.status === 200 && groupOffered.data.invited && groupOffered.data.share?.permission === 'view'
      && ivyWaits.all_invitations?.length === 1 && ivyWaits.all_invitations[0].kind === 'group'
      && ivyWaits.all_invitations[0].group?.id === clients.id && ivyWaits.all_invitations[0].owner?.name === 'Gus',
    JSON.stringify([groupOffered.data, ivyWaits.all_invitations]));
    check('…while `invitations` keeps only notebooks, as a tab with the code of before reads them', ivyWaits.invitations?.length === 0);
    check('…told by email once, worded for a group', mailsTo('ivy@example.com') === 1
      && server.log.includes('Gus invited you to the group of notebooks “Clients”') && server.log.includes('group of Notes notebooks with you in Notes: every notebook in it'),
    server.log.slice(-500));
    check('…and nothing in it can be read before it is accepted', await sees(ivy, plan.id) === 404
      && !ivyWaits.notebooks.some((nb) => nb.id === acme.id) && (await ivy('GET', `/api/notebook-groups/${clients.id}/shares`)).status === 404);
    const groupTaken = await ivy('POST', `/api/notebook-groups/${clients.id}/accept`);
    const ivyNow = await books(ivy);
    const acmeForIvy = ivyNow.notebooks.find((nb) => nb.id === acme.id);
    const clientsForIvy = ivyNow.groups.find((g) => g.id === clients.id);
    check('Accepted, the group shows after one’s own, with its owner and role', groupTaken.status === 200 && groupTaken.data?.shared_with_me
      && clientsForIvy?.shared_with_me && clientsForIvy.owner?.name === 'Gus' && clientsForIvy.role === 'view'
      && (await ivy('POST', `/api/notebook-groups/${clients.id}/accept`)).data.error === 'no_pending_invitation', JSON.stringify(ivyNow.groups));
    check('…bringing the owner’s notebooks in it, inside the group and saying how they came', acmeForIvy?.role === 'view'
      && acmeForIvy.group_id === clients.id && acmeForIvy.via?.kind === 'group' && acmeForIvy.via.id === clients.id
      && !ivyNow.notebooks.some((nb) => nb.id === budget.id), JSON.stringify(acmeForIvy));
    const gusGroups = (await books(gus)).groups;
    check('Its owner sees their group as shared', gusGroups.find((g) => g.id === clients.id)?.shared === true
      && (await books(gus)).notebooks.find((nb) => nb.id === acme.id)?.shared === true);
    check('Read only: its notes are read, not written; to others they are not there', await sees(ivy, plan.id) === 200
      && (await ivy('PATCH', `/api/notes/${plan.id}`, { body: 'x' })).data.error === 'read_only'
      && (await ivy('POST', '/api/notes', { notebook_id: acme.id, body: 'x' })).data.error === 'read_only'
      && await sees(joe, plan.id) === 404);
    check('Someone a group is shared with can’t rename, delete or share it (403), a stranger can’t find it (404)',
      (await ivy('PATCH', `/api/notebook-groups/${clients.id}`, { name: 'Mine' })).data.error === 'owner_only'
      && (await ivy('DELETE', `/api/notebook-groups/${clients.id}`)).data.error === 'owner_only'
      && (await offerGroup(ivy, clients.id, { email: 'joe@example.com' })).data.error === 'owner_only'
      && (await joe('PATCH', `/api/notebook-groups/${clients.id}`, { name: 'Mine' })).status === 404);
    check('…nor put a notebook in it', (await ivy('POST', '/api/notebooks', { name: 'Sneaky', group_id: clients.id })).data.error === 'owner_only');
    const seenByIvy = (await ivy('GET', `/api/notebook-groups/${clients.id}/shares`)).data;
    const seenByGus = (await gus('GET', `/api/notebook-groups/${clients.id}/shares`)).data;
    check('Whoever has it sees who else does, by name; nobody sees emails, its owner neither', seenByIvy.owner?.name === 'Gus'
      && seenByIvy.shares?.[0]?.user.name === 'Ivy' && seenByIvy.shares[0].user.email === undefined
      && seenByGus.shares?.[0]?.user.name === 'Ivy' && !('email' in seenByGus.shares[0].user), JSON.stringify(seenByGus));

    // Live: what its owner puts in the group is shared, what they take out is not.
    await gus('PATCH', `/api/notebooks/${budget.id}`, { group_id: clients.id });
    check('A notebook its owner puts in a shared group is shared at once', await sees(ivy, secret.id) === 200
      && (await books(ivy)).notebooks.some((nb) => nb.id === budget.id));
    await gus('PATCH', `/api/notebooks/${budget.id}`, { group_id: null });
    check('…and taken out, it isn’t any more', await sees(ivy, secret.id) === 404 && !(await books(ivy)).notebooks.some((nb) => nb.id === budget.id));
    const joeBook = (await joe('POST', '/api/notebooks', { name: 'Joe’s' })).data;
    const joeNote = (await joe('POST', '/api/notes', { notebook_id: joeBook.id, body: '# Joe only' })).data;
    await joe('POST', `/api/notebooks/${joeBook.id}/shares`, { email: 'gus@example.com' });
    await gus('POST', `/api/notebooks/${joeBook.id}/accept`, { group_id: clients.id });
    check('A notebook shared with the owner, kept in their shared group, is not passed on',
      (await books(gus)).notebooks.find((nb) => nb.id === joeBook.id)?.group_id === clients.id && await sees(ivy, joeNote.id) === 404);

    // The highest permission wins, whichever way it comes.
    await gus('POST', `/api/notebooks/${acme.id}/shares`, { email: 'ivy@example.com', permission: 'edit' });
    await ivy('POST', `/api/notebooks/${acme.id}/accept`);
    const bothWays = (await books(ivy)).notebooks.find((nb) => nb.id === acme.id);
    const ivyWrites = await ivy('PATCH', `/api/notes/${plan.id}`, { body: '# Acme plan\n\nquarterly kumquat review, by Ivy' });
    check('A notebook shared to edit and its group to read: edit wins, and it says it is shared directly',
      bothWays?.role === 'edit' && bothWays.via === null && ivyWrites.status === 200, JSON.stringify(bothWays));
    await gus('PATCH', `/api/notebooks/${acme.id}/shares/${ivyId}`, { permission: 'view' });
    await gus('PATCH', `/api/notebook-groups/${clients.id}/shares/${ivyId}`, { permission: 'edit' });
    check('…and the other way round too', (await books(ivy)).notebooks.find((nb) => nb.id === acme.id)?.role === 'edit');
    await ivy('DELETE', `/api/notebooks/${acme.id}/shares/${ivyId}`);
    check('Leaving the notebook, the group still brings it', await sees(ivy, plan.id) === 200
      && (await books(ivy)).notebooks.find((nb) => nb.id === acme.id)?.via?.kind === 'group');
    await gus('PATCH', `/api/notebook-groups/${clients.id}/shares/${ivyId}`, { permission: 'view' });

    // Where the person keeps it: their own group wins; out of theirs, it goes back to the shared one.
    const ivyOwn = (await ivy('POST', '/api/notebook-groups', { name: 'From Gus' })).data;
    const placed = await ivy('PATCH', `/api/notebooks/${acme.id}`, { group_id: ivyOwn.id });
    const unplaced = await ivy('PATCH', `/api/notebooks/${acme.id}`, { group_id: null });
    check('Someone may keep it in a group of their own, and out of it it sits in the shared group again',
      placed.data.group_id === ivyOwn.id && unplaced.data.group_id === clients.id
      && (await books(gus)).notebooks.find((nb) => nb.id === acme.id)?.group_id === clients.id, JSON.stringify([placed.data, unplaced.data]));

    // Search reaches exactly what one may see.
    const finds = async (who, q) => ((await who('GET', `/api/search?q=${encodeURIComponent(q)}`)).data.notes || []).map((n) => n.id);
    check('Search finds the notes of a shared group, by words and by group:, and only for whoever has it',
      (await finds(ivy, 'kumquat')).includes(plan.id) && (await finds(ivy, 'group:clients kumquat')).includes(plan.id)
      && !(await finds(joe, 'kumquat')).length && !(await finds(ivy, 'tangerine')).length);

    // A single note.
    const offerNote = (who, noteId, body) => who('POST', `/api/notes/${noteId}/shares`, body);
    check('Only its notebook’s owner offers a note: 403 to whoever reads it, 404 to anyone else',
      (await offerNote(ivy, plan.id, { email: 'joe@example.com' })).data.error === 'owner_only'
      && (await offerNote(joe, secret.id, { email: 'ivy@example.com' })).status === 404);
    const noteOffered = await offerNote(gus, secret.id, { email: 'joe@example.com', permission: 'view' });
    await mailed('joe@example.com');
    const joeWaits = await books(joe);
    check('A note is offered by email, to read, and waits with its kind', noteOffered.status === 200 && noteOffered.data.invited
      && joeWaits.all_invitations.some((i) => i.kind === 'note' && i.note.id === secret.id && i.note.title === 'Budget secret')
      && await sees(joe, secret.id) === 404, JSON.stringify(joeWaits.all_invitations));
    check('…told by email, worded for a note', server.log.includes('Gus invited you to the note “Budget secret”')
      && server.log.includes('this Notes note with you in Notes, so you can read it.'));
    const noteTaken = await joe('POST', `/api/notes/${secret.id}/accept`);
    const joeShelf = await books(joe);
    const sharedList = (await joe('GET', '/api/notes?shared=1')).data.notes || [];
    check('Accepted, it is in Shared with me, with whose it is and the permission',
      noteTaken.status === 200 && noteTaken.data.role === 'view' && noteTaken.data.owner?.name === 'Gus'
      && joeShelf.shared_notes === 1 && !joeShelf.notebooks.some((nb) => nb.id === budget.id)
      && sharedList.length === 1 && sharedList[0].id === secret.id && sharedList[0].owner?.name === 'Gus' && sharedList[0].role === 'view'
      && sharedList[0].notebook?.name === 'Budget', JSON.stringify([noteTaken.data, sharedList]));
    check('…and only it: the rest of its notebook stays out', (await joe('GET', `/api/notes?notebook=${budget.id}`)).status === 404
      && (await joe('GET', `/api/notebooks/${budget.id}/shares`)).status === 404);
    check('Its children follow it: versions and files are read, the note is not written',
      (await joe('GET', `/api/notes/${secret.id}/versions`)).status === 200 && (await joe('GET', `/api/notes/${secret.id}/files`)).status === 200
      && (await joe('PATCH', `/api/notes/${secret.id}`, { body: 'x' })).data.error === 'read_only');
    const joeTags = await joe('PUT', `/api/notes/${secret.id}/tags`, { tags: ['money'] });
    const joeTag = ((await joe('GET', '/api/tags')).data.tags || []).find((tag) => tag.name === 'money');
    check('…tags are one’s own on it too, and its tag lists it', joeTags.status === 200 && joeTag?.count === 1
      && ((await joe('GET', `/api/notes?tag=${joeTag.id}`)).data.notes || []).some((n) => n.id === secret.id)
      && !(await gus('GET', `/api/notes/${secret.id}`)).data.tags.some((tag) => tag.name === 'money'));
    check('Search finds it for whoever it is shared with, not for others', (await finds(joe, 'tangerine')).includes(secret.id)
      && !(await finds(ivy, 'tangerine')).length);
    await gus('PATCH', `/api/notes/${secret.id}/shares/${joeId}`, { permission: 'edit' });
    const joeEdits = await joe('PATCH', `/api/notes/${secret.id}`, { body: '# Budget secret\n\nthe tangerine figures, checked' });
    const inbox = (await books(joe)).notebooks.find((nb) => nb.is_inbox);
    check('With edit it is written, but it stays in its owner’s notebook', joeEdits.status === 200 && joeEdits.data.role === 'edit'
      && (await joe('PATCH', `/api/notes/${secret.id}`, { notebook_id: inbox.id })).data.error === 'shared_note_stays');
    check('A note in a shared notebook can be shared on top: the highest wins', (await offerNote(gus, plan.id, { email: 'ivy@example.com' })).status === 200
      && (await ivy('POST', `/api/notes/${plan.id}/accept`)).data.role === 'edit'
      && ((await ivy('GET', '/api/notes?shared=1')).data.notes || []).length === 0);
    await gus('DELETE', `/api/notes/${plan.id}/shares/${ivyId}`);

    // Everything at a glance (Settings › Sharing), with a notebook offered and not answered yet.
    await gus('POST', `/api/notebooks/${acme.id}/shares`, { email: 'ivy@example.com', permission: 'view' });
    const overview = (await gus('GET', '/api/sharing')).data;
    const kinds = overview.mine?.map((item) => `${item.kind}:${item.name}`).join(',');
    const noteItem = overview.mine?.find((item) => item.kind === 'note');
    check('Settings › Sharing lists what one shares, by kind and name, with who has it',
      kinds === 'group:Clients,notebook:Acme,note:Budget secret' && overview.mine[0].people?.[0]?.user.name === 'Ivy'
      && !('email' in overview.mine[0].people[0].user)
      && overview.mine[0].people[0].accepted === true && overview.mine[0].people[0].permission === 'view'
      && noteItem.notebook_id === budget.id && noteItem.path === 'Budget' && noteItem.people[0].user.name === 'Joe', JSON.stringify(overview));
    const joeSharing = (await joe('GET', '/api/sharing')).data;
    check('…and what is shared with one, answered or not, with whose it is', joeSharing.with_me?.some((item) => item.kind === 'note'
      && item.id === secret.id && item.owner?.name === 'Gus' && item.permission === 'edit' && item.accepted)
      && joeSharing.mine?.some((item) => item.kind === 'notebook' && item.id === joeBook.id), JSON.stringify(joeSharing));
    const ivySharing = (await ivy('GET', '/api/sharing')).data;
    check('…a pending one too', ivySharing.with_me?.some((item) => item.kind === 'group' && item.id === clients.id && item.accepted)
      && ivySharing.with_me.some((item) => item.kind === 'notebook' && item.id === acme.id && !item.accepted), JSON.stringify(ivySharing.with_me));
    await gus('DELETE', `/api/notebooks/${acme.id}/shares/${ivyId}`);

    // Live notices reach whoever a group or a note brings them to.
    const sibling = (await gus('POST', '/api/notes', { notebook_id: budget.id, body: '# Budget draft' })).data;
    await offerNote(gus, secret.id, { email: 'ivy@example.com', permission: 'view' });
    await ivy('POST', `/api/notes/${secret.id}/accept`);
    {
      const controller = new AbortController();
      const stream = await fetch(`${BASE}/api/events`, { headers: { Cookie: ivy.cookie }, signal: controller.signal });
      const reader = stream.body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const until = (pattern) => Promise.race([(async () => {
        while (!pattern.test(text)) {
          const { value, done } = await reader.read();
          if (done) break;
          text += decoder.decode(value);
        }
        return pattern.test(text);
      })(), sleep(5000).then(() => false)]);
      await until(/event: hello/);
      await gus('PATCH', `/api/notes/${plan.id}`, { body: '# Acme plan\n\nlive from the group' });
      check('A change in a notebook of a shared group reaches whoever has the group', await until(new RegExp(`"notebook_id":${acme.id},"note_id":${plan.id}`)),
        text.slice(-300));
      await gus('POST', '/api/notebooks', { name: 'Later', group_id: clients.id });
      check('…and so does a notebook new in it', await until(/"notebook_id":\d+,"note_id":null/), text.slice(-300));
      // Whoever has one note of a notebook on its own hears of that note, never of the others in it.
      await gus('PATCH', `/api/notes/${sibling.id}`, { body: '# Budget draft\n\nchanged, unseen' });
      await gus('PATCH', `/api/notes/${secret.id}`, { body: '# Budget secret\n\nthe tangerine figures, live' });
      check('A note shared on its own: its changes reach whoever has it, those of the other notes of its notebook don’t',
        await until(new RegExp(`"notebook_id":${budget.id},"note_id":${secret.id}`))
        && !text.includes(`"note_id":${sibling.id}`), text.slice(-400));
      controller.abort();
    }
    await gus('DELETE', `/api/notes/${secret.id}/shares/${ivyId}`);
    // In Cronum Work a note's link notices go the same way (cards.js runs in a host: its rule is read here).
    const cardsCode = readFileSync(path.join(ROOT, 'server', 'cards.js'), 'utf8');
    check('…and so do its link notices in Cronum Work: its notebook’s people and that note’s, no other note’s',
      /audienceOf\(row\.notebook_id, \{ noteId: Number\(id\) \}\)/.test(cardsCode) && /audience: \(id\) => audienceOf\(Number\(id\)\)/.test(cardsCode));

    // One's own notebook put in a group shared with one to edit becomes the group's owner's, as a note
    // moved into a notebook shared with one becomes that notebook's owner's.
    const ivyBook = (await ivy('POST', '/api/notebooks', { name: 'Ivy’s ideas' })).data;
    const ivyIdea = (await ivy('POST', '/api/notes', { notebook_id: ivyBook.id, body: '# Ivy idea\n\npersimmon plan' })).data;
    await ivy('POST', `/api/notebooks/${ivyBook.id}/shares`, { email: 'joe@example.com', permission: 'view' });
    await joe('POST', `/api/notebooks/${ivyBook.id}/accept`);
    const ideaShared = await offerNote(ivy, ivyIdea.id, { email: 'gus@example.com', permission: 'view' });
    check('Its owner is told some of its notes are shared on their own (they go too if it is given away)',
      ideaShared.status < 300 && (await books(ivy)).notebooks.find((nb) => nb.id === ivyBook.id).notes_shared === true,
      JSON.stringify(ideaShared.data));
    check('Into a group shared to read, one’s own notebook doesn’t go',
      (await ivy('PATCH', `/api/notebooks/${ivyBook.id}`, { group_id: clients.id })).data.error === 'read_only'
      && !(await books(ivy)).notebooks.find((nb) => nb.id === ivyBook.id).owner);
    await gus('PATCH', `/api/notebook-groups/${clients.id}/shares/${ivyId}`, { permission: 'edit' });
    check('…nor, shared to edit, someone else’s notebook', (await ivy('PATCH', `/api/notebooks/${acme.id}`, { group_id: clients.id })).data.error === 'owner_only');
    const given = await ivy('PATCH', `/api/notebooks/${ivyBook.id}`, { group_id: clients.id });
    const gusGets = (await books(gus)).notebooks.find((nb) => nb.id === ivyBook.id);
    check('Shared to edit, one’s own notebook put in it becomes the group’s owner’s, in that group',
      given.status === 200 && given.data.owner?.name === 'Gus' && given.data.role === 'edit' && given.data.group_id === clients.id
      && given.data.via?.kind === 'group' && gusGets && !gusGets.owner && gusGets.group_id === clients.id && gusGets.shared === true,
    JSON.stringify([given.data, gusGets]));
    check('…with its notes, which whoever gave it still writes, no longer its owner',
      await sees(gus, ivyIdea.id) === 200
      && (await ivy('PATCH', `/api/notes/${ivyIdea.id}`, { body: '# Ivy idea\n\npersimmon plan, v2' })).status === 200
      && (await ivy('PATCH', `/api/notebooks/${ivyBook.id}`, { name: 'Mine again' })).data.error === 'owner_only'
      && (await gus('PATCH', `/api/notebooks/${ivyBook.id}`, { name: 'Ivy’s ideas, at Gus’s' })).status === 200);
    check('…and its shares go, as a note’s moved into someone else’s notebook: they were the giver’s to give',
      await sees(joe, ivyIdea.id) === 404 && !(await books(joe)).notebooks.some((nb) => nb.id === ivyBook.id)
      && !db.prepare('SELECT 1 FROM notebook_shares WHERE notebook_id = ?').get(ivyBook.id)
      && !db.prepare('SELECT 1 FROM notes_note_shares WHERE note_id = ?').get(ivyIdea.id)
      && gusGets.notes_shared === false && given.data.notes_shared === false);
    await gus('PATCH', `/api/notebook-groups/${clients.id}/shares/${ivyId}`, { permission: 'view' });

    // Declining, leaving, taking back.
    await offerGroup(gus, clients.id, { email: 'joe@example.com' });
    check('A group offered can be declined', (await joe('DELETE', `/api/notebook-groups/${clients.id}/shares/${joeId}`)).status === 200
      && !(await books(joe)).all_invitations.some((i) => i.kind === 'group'));
    check('Nobody but its owner takes it from someone else', (await joe('DELETE', `/api/notebook-groups/${clients.id}/shares/${ivyId}`)).status === 404);
    await ivy('PATCH', `/api/notebooks/${acme.id}`, { group_id: ivyOwn.id });
    const takenBack = await gus('DELETE', `/api/notebook-groups/${clients.id}/shares/${ivyId}`);
    check('Its owner takes a group back: its notebooks go, and where one kept them is forgotten', takenBack.status === 200
      && await sees(ivy, plan.id) === 404 && await sees(ivy, ivyIdea.id) === 404 && !(await books(ivy)).groups.some((g) => g.id === clients.id)
      && !db.prepare('SELECT 1 FROM notes_notebook_groups WHERE user_id = ? AND notebook_id = ?').get(ivyId, acme.id));
    await offerGroup(gus, clients.id, { email: 'ivy@example.com' });
    await ivy('POST', `/api/notebook-groups/${clients.id}/accept`);
    check('…and someone leaves a group they had accepted', (await ivy('DELETE', `/api/notebook-groups/${clients.id}/shares/${ivyId}`)).status === 200
      && await sees(ivy, plan.id) === 404);
    await offerGroup(gus, clients.id, { email: 'ivy@example.com' });
    await ivy('POST', `/api/notebook-groups/${clients.id}/accept`);
    await gus('DELETE', `/api/notebook-groups/${clients.id}`);
    check('A group deleted takes its shares, and its owner’s notebooks to the trash, out of everyone’s reach',
      await sees(ivy, plan.id) === 404 && await sees(gus, plan.id) === 404
      && (await books(gus)).deleted.some((nb) => nb.id === acme.id)
      && !db.prepare('SELECT 1 FROM notes_group_shares WHERE group_id = ?').get(clients.id));
    check('…from where its owner brings each back, in no group', (await gus('POST', `/api/notebooks/${acme.id}/restore`)).status === 200
      && await sees(gus, plan.id) === 200 && await sees(ivy, plan.id) === 404
      && (await books(gus)).notebooks.find((nb) => nb.id === acme.id)?.group_id === null);
    check('A note shared can be left', (await joe('DELETE', `/api/notes/${secret.id}/shares/${joeId}`)).status === 200
      && await sees(joe, secret.id) === 404 && (await books(joe)).shared_notes === 0);
    await offerNote(gus, secret.id, { email: 'joe@example.com' });
    await joe('POST', `/api/notes/${secret.id}/accept`);
    check('…or taken back by its owner', (await gus('DELETE', `/api/notes/${secret.id}/shares/${joeId}`)).status === 200
      && await sees(joe, secret.id) === 404);

    // A note moved into someone else's notebook leaves its shares behind: they were its owner's to give.
    const travel = (await gus('POST', '/api/notes', { notebook_id: budget.id, body: '# Travel plan' })).data;
    await offerNote(gus, travel.id, { email: 'ivy@example.com' });
    await ivy('POST', `/api/notes/${travel.id}/accept`);
    const movedAway = await gus('PATCH', `/api/notes/${travel.id}`, { notebook_id: joeBook.id });
    const joeSeesShares = (await joe('GET', `/api/notes/${travel.id}/shares`)).data;
    check('A note moved to a notebook of someone else’s goes without its shares: nobody it was shared with keeps it',
      movedAway.status === 200 && movedAway.data.notebook_id === joeBook.id && joeSeesShares.role === 'owner'
      && !joeSeesShares.shares.length && await sees(ivy, travel.id) === 404, JSON.stringify(joeSeesShares));
    const homeMove = (await gus('POST', '/api/notes', { notebook_id: budget.id, body: '# Stays shared' })).data;
    await offerNote(gus, homeMove.id, { email: 'ivy@example.com' });
    await ivy('POST', `/api/notes/${homeMove.id}/accept`);
    await gus('PATCH', `/api/notes/${homeMove.id}`, { notebook_id: acme.id });
    check('…while one moved among its owner’s notebooks keeps them', await sees(ivy, homeMove.id) === 200);

    // A note shared from a notebook in the trash can still be taken back, from Settings too.
    const attic = (await gus('POST', '/api/notebooks', { name: 'Attic' })).data;
    const old = (await gus('POST', '/api/notes', { notebook_id: attic.id, body: '# Old letters' })).data;
    await offerNote(gus, old.id, { email: 'joe@example.com' });
    await joe('POST', `/api/notes/${old.id}/accept`);
    await gus('DELETE', `/api/notebooks/${attic.id}`);
    const listedInTrash = (await gus('GET', '/api/sharing')).data.mine?.some((item) => item.kind === 'note' && item.id === old.id);
    const strangerTakes = await ivy('DELETE', `/api/notes/${old.id}/shares/${joeId}`);
    const revoked = await gus('DELETE', `/api/notes/${old.id}/shares/${joeId}`);
    await gus('POST', `/api/notebooks/${attic.id}/restore`);
    check('A note shared from a notebook in the trash is listed and taken back by its owner (not by anyone else); restored, it isn’t shared',
      listedInTrash && strangerTakes.status === 404 && revoked.status === 200 && await sees(joe, old.id) === 404
      && !db.prepare('SELECT 1 FROM notes_note_shares WHERE note_id = ?').get(old.id), `${listedInTrash} ${strangerTakes.status} ${revoked.status}`);
    check('Forgetting places looks notebooks up one by one, without reading them all',
      !/NOT IN \(SELECT nb\.id FROM notebooks/.test(readFileSync(path.join(ROOT, 'server', 'store.js'), 'utf8'))
      && /NOT EXISTS \(\s*SELECT 1 FROM notebooks nb WHERE nb\.id = notes_notebook_groups\.notebook_id/.test(readFileSync(path.join(ROOT, 'server', 'store.js'), 'utf8')));

    // The assistant.
    const gusAi = assistant((await gus('POST', '/api/me/tokens', { name: 'Claude' })).data.token);
    const joeAi = assistant((await joe('POST', '/api/me/tokens', { name: 'Claude' })).data.token);
    const toolNames = ((await rpc((await gus('POST', '/api/me/tokens', { name: 'Claude list' })).data.token, 'tools/list')).result?.tools || []);
    check('The assistant has share_group and share_note, beside share_notebook, each described in under 2048 characters',
      ['share_notebook', 'share_group', 'share_note'].every((name) => toolNames.some((tool) => tool.name === name && tool.description.length < 2048)),
      toolNames.map((tool) => tool.name).join(','));
    const family = (await gus('POST', '/api/notebook-groups', { name: 'Family' })).data;
    await gus('POST', '/api/notebooks', { name: 'Holidays', group_id: family.id });
    const aiGroup = await gusAi('share_group', { group: 'fam', email: 'joe@example.com', permission: 'view' });
    check('…offers a group by an approximate name', !aiGroup.isError && /Offered the group "Family" to joe@example\.com \(read only\)/.test(aiGroup.text), aiGroup.text);
    const aiNote = await gusAi('share_note', { note_id: secret.id, email: 'joe@example.com' });
    check('…and a note', !aiNote.isError && /Offered the note "Budget secret" to joe@example\.com \(can edit\)/.test(aiNote.text), aiNote.text);
    const joeList = await joeAi('list_notebooks');
    check('…whose user hears of both, waiting', /the group "Family", from Gus, read only/.test(joeList.text)
      && /the note "Budget secret", from Gus, can edit/.test(joeList.text), joeList.text);
    await joe('POST', `/api/notebook-groups/${family.id}/accept`);
    await joe('POST', `/api/notes/${secret.id}/accept`);
    const joeAfter = await joeAi('list_notebooks');
    const joeShared = await joeAi('list_notes', { shared: true });
    check('…and once accepted, lists the shared group with its notebooks and the notes shared one by one',
      /Group "Family" \(shared by Gus, read only\):\n {2}- Holidays/.test(joeAfter.text) && /Notes shared with the user one by one: 1/.test(joeAfter.text)
      && /Budget secret — shared by Gus, can edit/.test(joeShared.text), `${joeAfter.text}\n${joeShared.text}`);
    const whoHasNote = await gusAi('share_note', { note_id: secret.id });
    const byEmail = await gusAi('share_note', { note_id: secret.id, email: 'joe@example.com', remove: true });
    const takeNote = await gusAi('share_note', { note_id: secret.id, email: 'Joe', remove: true });
    // By name only, and taken back by that name: by the email Joe has, it answers as for an address
    // nobody has it under, or it told Gus whose that address is (store.js shareByEmail).
    check('…says who has a note and takes it back', /- Joe, can edit/.test(whoHasNote.text) && !whoHasNote.text.includes('joe@example.com')
      && /is not shared with joe@example\.com/.test(byEmail.text)
      && /Joe no longer has the note "Budget secret"/.test(takeNote.text) && await sees(joe, secret.id) === 404, `${whoHasNote.text}\n${byEmail.text}\n${takeNote.text}`);
    const notMine = await joeAi('share_group', { group: 'family', email: 'ivy@example.com' });
    check('…and a group shared with the user is not theirs to share', notMine.isError, notMine.text);

    // Copies: the new tables are Notes' own and travel with the rest.
    const portableCode = readFileSync(path.join(ROOT, 'server', 'portable.js'), 'utf8');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'notes_%' OR name LIKE 'note_%' OR name IN ('notes', 'notebooks', 'notebook_shares', 'tags'))")
      .all().map((t) => t.name).filter((name) => !name.startsWith('notes_fts'));
    const undeclared = tables.filter((name) => !new RegExp(`\\b${name}: \\{`).test(portableCode));
    check('Every table of Notes is in its copies (portable.js), the shares of groups and notes too',
      tables.includes('notes_group_shares') && tables.includes('notes_note_shares') && !undeclared.length, undeclared.join(', '));
    await offerNote(gus, secret.id, { email: 'ivy@example.com' });
    const whole = await fetch(`${BASE}/api/admin/export`, { headers: { Cookie: admin.cookie } });
    const wholeZip = Buffer.from(await whole.arrayBuffer()).toString('latin1');
    check('…and the whole install’s copy carries them', whole.status === 200
      && wholeZip.includes('data/notes_group_shares.json') && wholeZip.includes('data/notes_note_shares.json'),
    `${whole.status} ${[...new Set(wholeZip.match(/data\/[a-z_]+\.json/g) || [])].join(', ')}`);

    // Someone who goes: what they shared by group or note goes with them, and nothing breaks.
    const gusShelf = db.prepare('SELECT COUNT(*) AS n FROM notes_group_shares WHERE invited_by = ?').get(gusId).n;
    await admin('DELETE', `/api/admin/users/${gusId}`);
    check('An account deleted takes its groups’ and notes’ shares; whoever had them carries on',
      gusShelf > 0 && !db.prepare('SELECT 1 FROM notes_group_shares WHERE group_id = ?').get(family.id)
      && (await joe('GET', '/api/notebooks')).status === 200 && (await joe('GET', '/api/sharing')).status === 200
      && (await joe('GET', '/api/notes?shared=1')).status === 200);

    // A notebook handed over to its heir arrives in none of their groups: where they kept it as
    // someone else's must not become its owner's place, which a group they share would pass on.
    const { who: oli, id: oliId } = await person('oli', 'Oli');
    const { who: hal, id: halId } = await person('hal', 'Hal');
    const { who: dan } = await person('dan', 'Dan');
    const inherited = (await oli('POST', '/api/notebooks', { name: 'Inherited' })).data;
    const heirloom = (await oli('POST', '/api/notes', { notebook_id: inherited.id, body: '# Heirloom' })).data;
    await oli('POST', `/api/notebooks/${inherited.id}/shares`, { email: 'hal@example.com' });
    const halGroup = (await hal('POST', '/api/notebook-groups', { name: 'Hal’s' })).data;
    await hal('POST', `/api/notebooks/${inherited.id}/accept`, { group_id: halGroup.id });
    await hal('POST', `/api/notebook-groups/${halGroup.id}/shares`, { email: 'dan@example.com', permission: 'edit' });
    await dan('POST', `/api/notebook-groups/${halGroup.id}/accept`);
    const before = await sees(dan, heirloom.id);
    await admin('DELETE', `/api/admin/users/${oliId}`);
    const halHas = (await books(hal)).notebooks.find((nb) => nb.id === inherited.id);
    check('A notebook handed over comes to its heir out of their groups, and their shared groups don’t pass it on',
      before === 404 && halHas?.role === 'owner' && halHas.group_id === null && await sees(dan, heirloom.id) === 404
      && (await dan('PATCH', `/api/notes/${heirloom.id}`, { body: 'x' })).status === 404
      && !db.prepare('SELECT 1 FROM notes_notebook_groups WHERE notebook_id = ? AND user_id = ?').get(inherited.id, halId),
    JSON.stringify(halHas));
    db.close();
  }

  /* --- 20. One's people: offered again by name --- */
  section('20. The people one shares with');
  {
    const person = async (username, name) => {
      await admin('POST', '/api/admin/users', { username, display_name: name, password: `${username}-secret-1`, email: `${username}@example.com`, email_verified: true });
      const who = client();
      await who('POST', '/api/auth/login', { username, password: `${username}-secret-1` });
      return { who, id: (await who('GET', '/api/auth/me')).data.user.id };
    };
    const { who: kim, id: kimId } = await person('kim', 'Kim');
    const { who: lee, id: leeId } = await person('lee', 'Lee');
    const { who: max, id: maxId } = await person('max', 'Max');
    const { who: ned, id: nedId } = await person('ned', 'Ned');
    const { who: ozz, id: ozzId } = await person('ozz', 'Ozz');
    const { id: patId } = await person('pat', 'Pat');
    const { id: quinId } = await person('quin', 'Quin');
    const peopleOf = async (who) => (await who('GET', '/api/sharing/people')).data.people;
    const ids = (people) => people.map((p) => p.id).join();

    check('Nobody shared with yet: nobody', (await peopleOf(kim)).length === 0 && (await client()('GET', '/api/sharing/people')).status === 401);
    // Kim offers a notebook to Lee (not answered) and a note to Max (accepted); Ned offers Kim a group
    // that Ozz has accepted too and Quin hasn't answered.
    const kimBook = (await kim('POST', '/api/notebooks', { name: 'Kim’s book' })).data;
    const kimNote = (await kim('POST', '/api/notes', { notebook_id: kimBook.id, body: '# Kim’s note' })).data;
    await kim('POST', `/api/notebooks/${kimBook.id}/shares`, { email: 'lee@example.com' });
    await kim('POST', `/api/notes/${kimNote.id}/shares`, { email: 'max@example.com', permission: 'view' });
    await max('POST', `/api/notes/${kimNote.id}/accept`);
    const nedGroup = (await ned('POST', '/api/notebook-groups', { name: 'Ned’s' })).data;
    for (const address of ['kim', 'ozz', 'quin']) await ned('POST', `/api/notebook-groups/${nedGroup.id}/shares`, { email: `${address}@example.com` });
    await kim('POST', `/api/notebook-groups/${nedGroup.id}/accept`);
    await ozz('POST', `/api/notebook-groups/${nedGroup.id}/accept`);

    const kimPeople = await peopleOf(kim);
    const byId = Object.fromEntries(kimPeople.map((p) => [p.id, p]));
    // Lee hasn't accepted the notebook: an offer not accepted makes nobody known (0.75.1), else a chip
    // would show up for an address with an account and not for one without.
    check('One’s people: whoever accepted a notebook or a note one offered, whoever offered one a group, and who else has it',
      ids(kimPeople) === [maxId, nedId, ozzId].join() && kimPeople.map((p) => p.name).join() === 'Max,Ned,Ozz',
    JSON.stringify(kimPeople));
    check('…never oneself, a stranger, or someone who hasn’t accepted what one has', !byId[kimId] && !byId[patId] && !byId[quinId]);
    // suite-core 0.260.0: by name only, even of whoever one offered something to by email.
    check('…by name, and nobody’s email', !byId[leeId] && byId[maxId]?.name === 'Max'
      && kimPeople.every((p) => Object.keys(p).join() === 'id,name'), JSON.stringify(kimPeople));
    const [leePeople, maxPeople, ozzPeople, nedPeople] = [await peopleOf(lee), await peopleOf(max), await peopleOf(ozz), await peopleOf(ned)];
    // Lee hasn't answered Kim's notebook: Kim isn't one of Lee's people yet, the same in every module.
    check('…both ways: whoever offered one something, once one accepted it, without their email (nobody before answering)',
      ids(leePeople) === '' && ids(maxPeople) === String(kimId) && !('email' in maxPeople[0])
      && ids(ozzPeople) === [kimId, nedId].join() && ids(nedPeople) === [kimId, ozzId].join(),
    JSON.stringify([leePeople, maxPeople, ozzPeople, nedPeople]));

    // By id, the three kinds: one's people only; anyone else is as an email nobody has.
    const byUser = (path, userId, permission) => kim('POST', path, { user_id: userId, ...(permission ? { permission } : {}) });
    const toOzz = await byUser(`/api/notebooks/${kimBook.id}/shares`, ozzId, 'view');
    const toNed = await byUser(`/api/notes/${kimNote.id}/shares`, nedId);
    const kimGroup = (await kim('POST', '/api/notebook-groups', { name: 'Kim’s group' })).data;
    const toMax = await byUser(`/api/notebook-groups/${kimGroup.id}/shares`, maxId);
    check('A notebook, a note or a group is offered by id to one of one’s people',
      toOzz.status === 200 && toOzz.data.invited && toOzz.data.share?.user.id === ozzId && toOzz.data.share.permission === 'view'
      && toNed.status === 200 && toNed.data.share?.user.id === nedId && toMax.status === 200 && toMax.data.share?.user.id === maxId,
    JSON.stringify([toOzz.data, toNed.data, toMax.data]));
    // Picked by a chip, by the name the chip showed, never the email, in the answer and in who has it.
    const ozzRow = (await kim('GET', `/api/notebooks/${kimBook.id}/shares`)).data.shares.find((s) => s.user.id === ozzId);
    check('…by the name the chip showed, waiting or not, and never the email, in the answer and in who has it',
      JSON.stringify(toOzz.data.share.user) === JSON.stringify({ id: ozzId, name: 'Ozz' })
      && JSON.stringify(ozzRow?.user) === JSON.stringify({ id: ozzId, name: 'Ozz' }) && ozzRow.accepted === false,
    JSON.stringify([toOzz.data, ozzRow]));
    // Lee was only offered a notebook by email, not answered: no one Kim may name by id.
    const toLee = await byUser(`/api/notebook-groups/${kimGroup.id}/shares`, leeId);
    await mailed('ozz@example.com');
    check('…which is an invitation like any other, told by email', (await ned('GET', '/api/notebooks')).data.all_invitations
      .some((i) => i.kind === 'note' && i.note?.id === kimNote.id) && server.log.includes('[mail] to ozz@example.com'));
    const refused = [
      toLee,
      await byUser(`/api/notebooks/${kimBook.id}/shares`, patId),
      await byUser(`/api/notebooks/${kimBook.id}/shares`, quinId),
      await byUser(`/api/notes/${kimNote.id}/shares`, kimId),
      await byUser(`/api/notebook-groups/${kimGroup.id}/shares`, 999999),
      await byUser(`/api/notebook-groups/${kimGroup.id}/shares`, 'abc'),
    ];
    check('…and anyone else’s id answers 404 email_not_found, whoever it is, so ids can’t be probed',
      refused.every((r) => r.status === 404 && r.data.error === 'email_not_found'), JSON.stringify(refused.map((r) => [r.status, r.data])));
    check('…while by email it is as it was, and an unknown address is answered as a known one', (await kim('POST', `/api/notebooks/${kimBook.id}/shares`, { email: 'pat@example.com' })).status === 200
      && (await kim('POST', `/api/notebooks/${kimBook.id}/shares`, { email: 'nobody@example.com' })).status === 200);
    const notTheirs = await ozz('POST', `/api/notebook-groups/${nedGroup.id}/shares`, { user_id: kimId });
    check('Only its owner offers by id too: 404 to whoever can’t see it, 403 to whoever has it',
      (await lee('POST', `/api/notebooks/${kimBook.id}/shares`, { user_id: maxId })).status === 404
      && notTheirs.status === 403 && notTheirs.data.error === 'owner_only', JSON.stringify(notTheirs));

    const dialogCode = readFileSync(path.join(ROOT, 'public', 'js', 'dialogs.js'), 'utf8');
    // The dialog is the kit's (suite/share.js, 0.63.0): it asks for one's people and offers them by id, several at once.
    const kitShare = readFileSync(path.join(ROOT, 'server', 'suite', 'web', 'share.js'), 'utf8');
    // Its code comes when it first opens: imported then, never with the start.
    check('The share dialog offers one’s people as the kit’s chips, several at once',
      dialogCode.includes("await import('../suite/share.js')") && !/^import [^;]*'\.\.\/suite\/(share|people)\.js'/m.test(dialogCode)
      && dialogCode.includes("people: '/api/sharing/people'")
      && kitShare.includes("from './people.js'") && kitShare.includes('peopleChips(') && kitShare.includes('shareWithEach(')
      && kitShare.includes('user_id: target.id'));
    // Every word the kit's dialog asks for (its w('…')) has a text in Notes' words, for each kind:
    // one missing shows its key, as «share.removeAsk» did when the kit began asking (0.246.0).
    const wordsSource = dialogCode.slice(dialogCode.indexOf('const OWN_WORDS'), dialogCode.indexOf('\n}\n', dialogCode.indexOf('export function shareWord(')) + 2);
    const shareWord = new Function(`${wordsSource.replace('export ', '')}; return shareWord;`)();
    const catalog = { ...JSON.parse(readFileSync(path.join(ROOT, 'server', 'suite', 'i18n', 'en.json'), 'utf8')),
      ...JSON.parse(readFileSync(path.join(ROOT, 'public', 'i18n', 'en.json'), 'utf8')) };
    const kitKeys = [...new Set([...kitShare.matchAll(/\bw\('(\w+)'/g)].map((m) => m[1]))];
    const wordless = ['notebook', 'group', 'note'].flatMap((kind) => kitKeys.map((key) => shareWord(kind, key)).filter((key) => !(key in catalog)));
    check('…and every word it says has a text in Notes, for a notebook, a group and a note (its question before taking one back too)',
      kitKeys.includes('removeAsk') && kitKeys.includes('takeBack') && !wordless.length, wordless.join(', '));
  }

  /* --- 21. Invitations --- */
  section('21. Invitations: a brake on offers and on emails');
  {
    const person = async (username, name) => {
      await admin('POST', '/api/admin/users', { username, display_name: name, password: `${username}-secret-1`, email: `${username}@example.com`, email_verified: true });
      const who = client();
      await who('POST', '/api/auth/login', { username, password: `${username}-secret-1` });
      return { who, id: (await who('GET', '/api/auth/me')).data.user.id };
    };
    const { who: rex } = await person('rex', 'Rex');
    const { who: sue, id: sueId } = await person('sue', 'Sue');
    const mailsToSue = () => server.log.split('[mail] to sue@example.com').length - 1;
    const shelf = (await rex('POST', '/api/notebooks', { name: 'Shelf' })).data;
    let allNew = true;
    for (let i = 0; i < 5; i++) {
      const sent = await rex('POST', `/api/notebooks/${shelf.id}/shares`, { email: 'sue@example.com' });
      allNew = allNew && sent.data.invited === true;
      await rex('DELETE', `/api/notebooks/${shelf.id}/shares/${sueId}`);
    }
    await sleep(300);
    check('Offering and taking back five times to the same person sends one email, not five', allNew && mailsToSue() === 1, String(mailsToSue()));
    const other = (await rex('POST', '/api/notebooks', { name: 'Another' })).data;
    await rex('POST', `/api/notebooks/${other.id}/shares`, { email: 'sue@example.com' });
    await sleep(200);
    check('…also for another notebook (the pair counts, not the notebook), though the offer is made and shows for her',
      mailsToSue() === 1 && (await sue('GET', '/api/notebooks')).data.invitations.some((i) => i.notebook.id === other.id));

    // The limit per hour: each email tried counts, known or not.
    let allowed = 0;
    let refusal = null;
    for (let i = 0; i < OFFERS_PER_HOUR + 5 && !refusal; i++) {
      const tried = await rex('POST', `/api/notebooks/${shelf.id}/shares`, { email: `bulk${i}@example.com` });
      if (tried.status === 429) refusal = tried;
      else allowed++;
    }
    // Six offers were made before this loop (five cycles and the other notebook).
    check('Offers by email have a limit per hour, then 429 share_limit', refusal?.data.error === 'share_limit' && refusal.data.retry_after > 0
      && allowed + 6 === OFFERS_PER_HOUR, `${allowed} ${JSON.stringify(refusal?.data)}`);
    const rexAi = assistant((await rex('POST', '/api/me/tokens', { name: 'Claude' })).data.token);
    check('…which also holds for the assistant', (await rexAi('share_notebook', { notebook: 'shelf', email: 'more@example.com' })).isError);

    // The brake itself, with a clock.
    let now = 0;
    const brake = createShareBrake({ clock: () => now, offersPerHour: 3 });
    const three = [brake.offer(1).allowed, brake.offer(1).allowed, brake.offer(1).allowed];
    const fourth = brake.offer(1);
    const other1 = brake.offer(2).allowed;
    now += 61 * 60 * 1000;
    check('The brake: three offers an hour, then none until the first has aged an hour; others are not held back',
      three.every(Boolean) && !fourth.allowed && fourth.retryAfter > 0 && other1 && brake.offer(1).allowed);
    now = 0;
    const firstMail = brake.notice(1, 2);
    now += 23 * 60 * 60 * 1000;
    const secondMail = brake.notice(1, 2);
    now += 2 * 60 * 60 * 1000;
    check('…and one notice per pair a day, either way round and for anyone else',
      firstMail && !secondMail && brake.notice(1, 2) && brake.notice(2, 1) && brake.notice(1, 3));
  }
} catch (err) {
  fail(err);
} finally {
  // The report in one go: the end of the server's log if anything failed, the failures again, and
  // a warning when server/suite is not the commit this one records (CI tests that one).
  await finish({
    log: server.log.slice(-4000),
    root: ROOT,
    cleanup: async () => { await server.stop(); rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5 }); },
  });
}
