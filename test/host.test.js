/**
 * Notes as a module of a host (suite-core host.js, architecture §21), the way Cronum Work runs it:
 * scripts/as-module.js, a bare host with Notes alone at /notes/, the host's database, sign-in and
 * /admin at the root. Its own server and data, so it runs apart from the smoke test.
 *
 *   npm test (node --test test/host.test.js for this alone)
 */
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { client, createHarness, sleep, startApp } from '../server/suite/tools/test-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** What Notes asks first on a normal start, as server/module.js's createModule() says it (preload). */
const PRELOAD = ['/api/auth/me', '/api/notebooks', '/api/tags', '/api/note-templates', '/api/notes?sort=updated'];
const sw = readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');

const app = await startApp(path.join(ROOT, 'scripts', 'as-module.js'), {
  prefix: 'notes-host-',
  env: { PLANS: '', ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' },
});
after(() => app.stop());
const HO = app.base;
/** The administrator's browser, then; the host's session cookie is host_sid. */
const ho = client(HO, { cookieName: 'host_sid', headers: { Origin: HO } });
const skip = app.down ? 'the host did not start' : false;

// What Notes asks first comes named with the page (createModule().preload, suite-core page-hints.js),
// but only to someone signed in (suite-core 0.101.0): signed out they would be 401s.
const hinted = (headers) => PRELOAD.filter((p) => (headers.get('link') || '').includes(`</notes${p}>; rel=preload; as=fetch; crossorigin`));

test('Notes starts inside a host', () => {
  const { check, assertPassed } = createHarness();
  check('Starts inside a host', !app.down, `${app.down}\n${app.log.slice(-2000)}`);
  assertPassed();
});

test('Signed out: its page, everything it loads, its manifest and its worker, under /notes/', { skip }, async () => {
  const { check, assertPassed } = createHarness();
  const home = await ho('GET', '/');
  check('The host opens on Notes', home.status === 302 && home.headers.get('location') === '/notes/', home.headers.get('location'));
  const page = await ho('GET', '/notes/');
  check('…its page, at /notes/', page.status === 200 && /data-app="notes"/.test(page.data));
  check('…and signed out, its Link header names none of the person’s answers', !hinted(page.headers).length, hinted(page.headers).join(', '));
  // What a browser would load from that page: what it links, and every module those scripts
  // import, the kit's included, followed from file to file (Tiptap is one bundled file).
  const toLoad = [...String(page.data).matchAll(/(?:href|src)="([^"]+)"/g)].map(([, ref]) => new URL(ref, `${HO}/notes/`));
  const seen = new Set();
  const unloaded = [];
  while (toLoad.length) {
    const url = toLoad.shift();
    if (url.origin !== HO || seen.has(url.pathname)) continue;
    seen.add(url.pathname);
    const res = await fetch(url);
    const body = await res.text();
    if (res.status !== 200 || !url.pathname.startsWith('/notes/')) unloaded.push(`${url.pathname} (${res.status})`);
    if (/\.js$/.test(url.pathname) && !url.pathname.startsWith('/notes/vendor/')) {
      for (const [, , spec] of body.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)(['"])(\.{1,2}\/[^'"]+)\1/g)) toLoad.push(new URL(spec, url));
    }
  }
  check('…and everything it loads, module by module, from under /notes/',
    seen.has('/notes/js/main.js') && seen.has('/notes/suite/base.js') && seen.has('/notes/vendor/tiptap.js') && !unloaded.length,
    unloaded.join(', ') || [...seen].join(', '));
  const hoManifest = (await ho('GET', '/notes/manifest.webmanifest')).data;
  check('…its manifest, at its place (start, scope, icons and the shortcut under /notes/)',
    hoManifest.start_url === '/notes/?app' && hoManifest.scope === '/notes/'
    && hoManifest.icons.every((i) => i.src.startsWith('/notes/icons/'))
    && hoManifest.shortcuts.every((s) => s.url === '/notes/?app#/new' && s.icons.every((i) => i.src.startsWith('/notes/icons/'))),
    JSON.stringify(hoManifest));
  const ownManifest = JSON.parse(readFileSync(path.join(ROOT, 'public', 'manifest.webmanifest'), 'utf8'));
  check('…while the file stays as phones installed it, at /', ownManifest.start_url === '/?app' && ownManifest.scope === '/');
  const kept = [...sw.matchAll(/^\s+'([^']+)',$/gm), ...sw.matchAll(/'(i18n\/[a-z]{2}\.json)'/g)].map(([, file]) => file);
  const missing = [];
  for (const file of new Set(['sw.js', 'suite/sw-core.js', 'suite/base.js', 'suite/theme.js', ...kept])) {
    if ((await ho('GET', `/notes/${file.replace(/^\.\//, '')}`)).status !== 200) missing.push(file);
  }
  check('…and everything its service worker keeps, the kit and every language included',
    kept.length > 15 && missing.length === 0, missing.join(', ') || String(kept.length));
  // A note's public page, which any site may frame (module.js embeds), and only it.
  const embeddable = await ho('GET', '/notes/shared.html');
  check('Its public page may be framed by any site, and nothing else of it',
    embeddable.status === 200 && /frame-ancestors */.test(embeddable.headers.get('content-security-policy'))
    && embeddable.headers.get('x-frame-options') === null
    && /frame-ancestors 'none'/.test(page.headers.get('content-security-policy')), embeddable.headers.get('content-security-policy'));
  assertPassed();
});

test('Signed in: its API, search and links under /notes/, its tables in the host’s database', { skip }, async () => {
  const { check, assertPassed } = createHarness();
  const hoLogin = await ho('POST', '/notes/api/auth/login', { username: 'admin', password: 'admin12345' });
  check('Signing in from Notes signs in to the host', hoLogin.status === 200 && Boolean(ho.cookie), JSON.stringify(hoLogin.data).slice(0, 200));
  const signedPage = await ho('GET', '/notes/');
  const unhinted = PRELOAD.filter((p) => !hinted(signedPage.headers).includes(p));
  check('…and signed in, its page names what it asks first in its Link header, under /notes/', !unhinted.length,
    unhinted.join(', ') || (signedPage.headers.get('link') || '').slice(0, 300));
  const unanswered = [];
  for (const p of PRELOAD) if ((await ho('GET', `/notes${p}`)).status !== 200) unanswered.push(p);
  check('…and every path it names first is one Notes answers', !unanswered.length, unanswered.join(', '));
  const hoBooks = await ho('GET', '/notes/api/notebooks');
  const hoMade = await ho('POST', '/notes/api/notes', { body: '# In the host\n\nMounted at its own path' });
  const hoList = await ho('GET', '/notes/api/notes');
  check('Its API answers under /notes/: the Inbox, a new note and the list',
    hoBooks.data.notebooks?.[0]?.is_inbox && hoMade.status === 201 && hoMade.data.notebook_id === hoBooks.data.notebooks[0].id
    && hoList.data.notes?.some((n) => n.title === 'In the host'), JSON.stringify(hoList.data).slice(0, 300));
  // An invitation's email names Notes where it is: under /notes/, once (the module's base URL has it).
  await ho('POST', '/api/admin/users', { username: 'ina', display_name: 'Ina', password: 'ina-secret-1', email: 'ina@example.com', email_verified: true });
  const hoShared = (await ho('POST', '/notes/api/notebooks', { name: 'Shared in the host' })).data;
  const hoOffer = await ho('POST', `/notes/api/notebooks/${hoShared?.id}/shares`, { email: 'ina@example.com' });
  for (const until = Date.now() + 3000; !app.log.includes('[mail] to ina@example.com') && Date.now() < until;) await sleep(25);
  check('An invitation’s email links to Notes at its place in the host, /notes/',
    hoOffer.status === 200 && app.log.includes('[mail] to ina@example.com') && app.log.includes(`${HO}/notes/\n`) && !app.log.includes('/notes/notes/'),
    `${JSON.stringify(hoOffer.data).slice(0, 200)} ${app.log.slice(-600)}`);
  const hoFound = await ho('GET', `/notes/api/search?q=${encodeURIComponent('mounted')}`);
  check('…its search too, with the index in the host’s database', hoFound.data.notes?.length === 1, JSON.stringify(hoFound.data).slice(0, 300));
  check('…and the root’s API doesn’t have its routes', (await ho('GET', '/api/notes')).status === 404);
  // A note's public page, its link under /notes/, opened by anyone without the host's session.
  const hoPublic = await ho('POST', `/notes/api/notes/${hoMade.data?.id}/public`, {});
  const publicLink = new URL(hoPublic.data?.url || 'http://x/');
  const shown = await fetch(`${HO}/notes/api/public/${publicLink.searchParams.get('p')}`).then((res) => res.json()).catch(() => null);
  check('Its public page’s link is at its place in the host, and opens for anyone',
    hoPublic.status === 200 && publicLink.origin === HO && publicLink.pathname === '/notes/shared.html'
    && shown?.note?.title === 'In the host', JSON.stringify([hoPublic.data, shown]));

  // Links (suite-core links.js, Cronum Work): what a note and a notebook look like to the other
  // modules, made by Notes' own rules. A bare host with Notes alone links Notes' things with
  // each other, which is enough to try each card.
  const kinds = (await ho('GET', '/api/modules')).data?.modules?.[0]?.links;
  check('Links: the host knows a note can be linked and created, a notebook linked',
    kinds?.note?.creates === true && kinds?.notebook?.creates === false, JSON.stringify(kinds));
  const noteRef = `notes:note:${hoMade.data?.id}`;
  const hoBook = (await ho('POST', '/notes/api/notebooks', { name: 'Linked work' })).data;
  const bookRef = `notes:notebook:${hoBook?.id}`;
  const toBook = await ho('POST', '/api/links', { from: noteRef, to: bookRef });
  check('…a note linked with a notebook shows the notebook’s card, opening at the notebook',
    toBook.status === 201 && toBook.data.link.item.title === 'Linked work' && toBook.data.link.item.url === `/notes/#/notebook/${hoBook?.id}`,
    JSON.stringify(toBook.data));
  const fromBook = (await ho('GET', `/api/links?ref=${bookRef}`)).data?.links?.[0]?.item;
  check('…and the notebook the note’s: its title, open, in its notebook with its number, opening at the note',
    fromBook?.title === 'In the host' && fromBook.state === 'open' && fromBook.where === `Inbox · #${hoMade.data?.number}`
    && fromBook.url === `/notes/#/all/n/${hoMade.data?.id}`, JSON.stringify(fromBook));
  const searched = await ho('GET', '/api/links/search?module=notes&type=note&q=mount');
  const latest = await ho('GET', '/api/links/search?module=notes&type=note&q=');
  check('…its search finds notes by their words (the latest edited before anything is typed), and offers the notebooks one can write in, the Inbox first',
    searched.data?.items?.length === 1 && searched.data.items[0].title === 'In the host' && searched.data.creates === true
    && latest.data?.items?.[0]?.title === 'In the host'
    && searched.data.places?.[0]?.name === 'Inbox' && searched.data.places.some((p) => p.name === 'Linked work'),
    JSON.stringify(searched.data).slice(0, 300));
  const books = await ho('GET', '/api/links/search?module=notes&type=notebook&q=linked');
  check('…and notebooks by their name, which are linked, not made',
    books.data?.items?.length === 1 && books.data.items[0].title === 'Linked work' && books.data.creates === false,
    JSON.stringify(books.data).slice(0, 300));
  const added = await ho('POST', '/api/links/new', {
    from: noteRef, module: 'notes', type: 'note', data: { title: 'Minutes: *Monday* #3', place: String(hoBook?.id) },
  });
  const addedId = Number(added.data?.link?.item?.ref?.split(':')[2]);
  const addedNote = (await ho('GET', `/notes/api/notes/${addedId}`)).data;
  check('…"Add to Notes" writes the note in the notebook chosen, the title its first line, as written',
    added.status === 201 && added.data.link.item.title === 'Minutes: *Monday* #3' && addedNote?.notebook_id === hoBook?.id
    && addedNote.title === 'Minutes: *Monday* #3' && /^# /.test(addedNote.body), JSON.stringify([added.data, addedNote?.body]));
  const brief = await ho('POST', '/api/links/new', { from: bookRef, module: 'notes', type: 'note', data: { title: 'The brief' } });
  const briefNote = (await ho('GET', `/notes/api/notes/${brief.data?.link?.item?.ref?.split(':')[2]}`)).data;
  check('…and in the Inbox when no notebook is chosen, as the MCP does',
    brief.status === 201 && briefNote?.notebook_id === hoBooks.data.notebooks?.[0]?.id && briefNote.title === 'The brief',
    JSON.stringify(brief.data));
  await ho('PATCH', `/notes/api/notes/${addedId}`, { body: '# Monday minutes\n\nWho came' });
  await ho('DELETE', `/notes/api/notes/${addedId}`);
  const trashed = (await ho('GET', `/api/links?ref=${noteRef}`)).data?.links?.find((l) => l.item.ref === `notes:note:${addedId}`);
  await ho('POST', `/notes/api/notes/${addedId}/restore`);
  const restored = (await ho('GET', `/api/links?ref=${noteRef}`)).data?.links?.find((l) => l.item.ref === `notes:note:${addedId}`);
  check('…in the trash it shows as gone, with the last title it had for whoever linked it; restored, it is back',
    trashed?.item.state === 'gone' && trashed.item.title === 'Monday minutes' && restored?.item.state === 'open'
    && restored.item.title === 'Monday minutes', JSON.stringify([trashed, restored]));
  await ho('DELETE', `/notes/api/notebooks/${hoBook?.id}`);
  const withBook = (await ho('GET', `/api/links?ref=${noteRef}`)).data?.links || [];
  await ho('POST', `/notes/api/notebooks/${hoBook?.id}/restore`);
  check('…a notebook in the trash takes its notes with it, for the links too',
    withBook.length === 2 && withBook.every((l) => l.item.state === 'gone')
    && (await ho('GET', `/api/links?ref=${noteRef}`)).data?.links?.every((l) => l.item.state === 'open'), JSON.stringify(withBook));
  await ho('POST', '/api/links', { from: `notes:note:${addedId}`, to: bookRef });
  await ho('POST', '/api/admin/users', { username: 'eva', display_name: 'Eva', password: 'eva-secret-1' });
  const asEva = client(HO, { cookieName: 'host_sid', headers: { Origin: HO } });
  await asEva('POST', '/notes/api/auth/login', { username: 'eva', password: 'eva-secret-1' });
  const evaId = (await asEva('GET', '/notes/api/auth/me')).data?.user?.id;
  const notYet = await asEva('GET', `/api/links?ref=${bookRef}`);
  const shareDb = new DatabaseSync(path.join(app.dataDir, 'host.db'));
  shareDb.prepare("INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'view', 1, ?)")
    .run(hoBook?.id, evaId, new Date().toISOString());
  shareDb.close();
  const evaSees = (await asEva('GET', `/api/links?ref=${bookRef}`)).data?.links || [];
  const evaPlaces = (await asEva('GET', '/api/links/search?module=notes&type=note&q=')).data?.places || [];
  check('…someone the notebook is shared with sees its links, but not a note in another’s Inbox; before, not even that it is there',
    notYet.status === 404 && evaSees.length === 3 && evaSees.some((l) => l.item.state === 'hidden' && !l.item.title)
    && evaSees.some((l) => l.item.title === 'Monday minutes'), JSON.stringify([notYet.status, evaSees]));
  check('…and a notebook shared to read is no place to write a note in', evaPlaces.length === 1 && evaPlaces[0].name === 'Inbox',
    JSON.stringify(evaPlaces));

  // The host's accounts are every module's, so one users.prefs per person, where Tasks,
  // Projects and Next keep theirs too. This bare host has Notes alone: the other modules'
  // keys are put in the row as they would leave them, and a preference saved from Notes keeps them.
  const hoPrefs = (prefs) => {
    const db = new DatabaseSync(path.join(app.dataDir, 'host.db'));
    try {
      if (prefs !== undefined) db.prepare("UPDATE users SET prefs = ? WHERE username = 'admin'").run(JSON.stringify(prefs));
      return JSON.parse(db.prepare("SELECT prefs FROM users WHERE username = 'admin'").get().prefs || '{}');
    } finally {
      db.close();
    }
  };
  hoPrefs({ ...hoPrefs(), default_list_id: 3, default_view: 'gantt', stepAges: true });
  const hoSaved = await ho('PATCH', '/notes/api/me', { prefs: { sort: 'title' } });
  const hoRow = hoPrefs();
  check('A preference saved from Notes keeps the other modules’ in the person’s row of the host',
    hoSaved.status === 200 && hoSaved.data.user?.prefs?.sort === 'title' && hoRow.sort === 'title'
    && hoRow.default_list_id === 3 && hoRow.default_view === 'gantt' && hoRow.stepAges === true, JSON.stringify(hoRow));
  const hoDb = new DatabaseSync(path.join(app.dataDir, 'host.db'));
  const scopes = hoDb.prepare('SELECT DISTINCT scope FROM schema_migrations').all().map((r) => r.scope).sort();
  const hoRows = hoDb.prepare("SELECT COUNT(*) AS n FROM notes WHERE title = 'In the host'").get().n;
  hoDb.close();
  check('Its tables and migrations live in the host’s database, under its own scope',
    scopes.join() === 'host,notes,suite' && hoRows === 1, scopes.join());
  assertPassed();
});
