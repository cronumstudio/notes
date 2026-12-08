/**
 * Whose a note, a file and a notebook are, over REST (suite-core ownership.js): whoever edits
 * someone else's notebook doesn't delete what isn't theirs (a note,
 * a file) and takes a note out of the owner's notebooks only as a copy, the original keeping its
 * shares and its public page; when the owner deletes what they shared (a notebook, a group, a
 * note on its own), whoever had it is told. ownership.test.js: the store and the MCP.
 *
 *   npm test (node --test test/ownership-rest.test.js for this alone)
 */
import { after, test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { client as kitClient, createHarness, sleep, startApp } from '../server/suite/tools/test-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
  prefix: 'notes-ownership-',
  env: { PLANS: '', ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' },
});
after(() => app.stop());
const BASE = app.base;
const client = () => kitClient(BASE, { cookieName: 'notes_sid', headers: { Origin: BASE } });
const skip = app.down ? `the server did not start: ${app.down}` : false;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

const admin = client();
const db = () => new DatabaseSync(path.join(app.dataDir, 'notes.db'));

/** An account, signed in, its email confirmed. */
async function person(username, name) {
  if (!admin.cookie) await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  const made = await admin('POST', '/api/admin/users', { username, display_name: name, password: `${username}-secret-1`, email: `${username}@example.com` });
  const d = db();
  d.prepare("UPDATE users SET email_verified_at = '2026-11-03T12:00:00.000Z' WHERE id = ?").run(made.data.id);
  d.close();
  const who = client();
  await who('POST', '/api/auth/login', { username, password: `${username}-secret-1` });
  who.id = made.data.id;
  who.username = username;
  return who;
}

const upload = (who, noteId) => fetch(`${BASE}/api/notes/${noteId}/files?name=dot.png`, {
  method: 'POST', headers: { Origin: BASE, Cookie: who.cookie, 'Content-Type': 'image/png' }, body: PNG,
}).then(async (res) => ({ status: res.status, data: await res.json().catch(() => null) }));

/** `thing` shared by `owner` with each of `people`, accepted. */
async function shared(owner, kind, id, people) {
  for (const [who, permission] of people) {
    await owner('POST', `/api/${kind}/${id}/shares`, { email: `${who.username}@example.com`, permission });
    await who('POST', `/api/${kind}/${id}/accept`);
  }
}

/** Whether the server's log came to say this (the mail without SMTP is written there), waiting a little. */
async function logged(text) {
  for (const until = Date.now() + 3000; !app.log.includes(text) && Date.now() < until;) await sleep(25);
  return app.log.includes(text);
}

const notYours = (answer, owner, { copy = false } = {}) => answer.status === 403 && answer.data?.error === 'not_yours'
  && answer.data.owner === owner && Boolean(answer.data.copy) === copy;

test('An editor can’t delete the owner’s note or file, only what they wrote or sent; nor take the note away but as a copy', { skip }, async () => {
  const { check, assertPassed } = createHarness();
  const ana = await person('ana', 'Ana');
  const ben = await person('ben', 'Ben');
  const cal = await person('cal', 'Cal');
  const plans = (await ana('POST', '/api/notebooks', { name: 'Plans' })).data;
  const bens = (await ben('POST', '/api/notebooks', { name: 'Ben’s' })).data;
  await shared(ana, 'notebooks', plans.id, [[ben, 'edit']]);
  const note = (await ana('POST', '/api/notes', { notebook_id: plans.id, body: '# Launch\n\nAna’s plan' })).data;
  await shared(ana, 'notes', note.id, [[cal, 'view']]);
  const page = await ana('POST', `/api/notes/${note.id}/public`);
  const anaFile = (await upload(ana, note.id)).data;
  const benFile = (await upload(ben, note.id)).data;

  const trashed = await ben('DELETE', `/api/notes/${note.id}`);
  check('Ben can’t send Ana’s note to the trash: 403 not_yours, with her name', notYours(trashed, 'Ana'), JSON.stringify(trashed));
  const fileGone = await ben('DELETE', `/api/note-files/${anaFile.id}`);
  check('…nor delete the file Ana sent', notYours(fileGone, 'Ana'), JSON.stringify(fileGone));
  check('…but he deletes the one he sent', (await ben('DELETE', `/api/note-files/${benFile.id}`)).status === 200);
  const bensNote = (await ben('POST', '/api/notes', { notebook_id: plans.id, body: '# Ben’s' })).data;
  check('…and sends a note he wrote there to the trash', (await ben('DELETE', `/api/notes/${bensNote.id}`)).status === 200);

  const taken = await ben('PATCH', `/api/notes/${note.id}`, { notebook_id: bens.id });
  check('Moving Ana’s note into his own notebook is refused, with a copy offered', notYours(taken, 'Ana', { copy: true })
    && taken.data.hint === 'copy', JSON.stringify(taken));
  const copy = await ben('PATCH', `/api/notes/${note.id}`, { notebook_id: bens.id, copy: true });
  check('…and asked again with copy: true, the copy is made there, his', copy.status === 200 && copy.data.copied_from === note.id
    && copy.data.id !== note.id && copy.data.notebook_id === bens.id && copy.data.role === 'owner'
    && copy.data.body === '# Launch\n\nAna’s plan', JSON.stringify(copy));
  const original = await ana('GET', `/api/notes/${note.id}`);
  const calSees = await cal('GET', `/api/notes/${note.id}`);
  const publicPage = await fetch(page.data.url.replace(/^https?:\/\/[^/]+/, BASE).replace('/shared.html?p=', '/api/public/'));
  check('…while Ana’s note stays in her notebook, deleted by nobody, with its share and its public page',
    original.status === 200 && original.data.notebook_id === plans.id && !original.data.deleted_at
    && Boolean(original.data.public_url) && calSees.status === 200 && publicPage.status === 200,
  JSON.stringify({ original: original.data?.notebook_id, cal: calSees.status, page: publicPage.status }));
  assertPassed();
});

test('When the owner deletes a note shared on its own, a notebook or a group they shared, whoever had it is told', { skip }, async () => {
  const { check, assertPassed } = createHarness();
  const eli = await person('eli', 'Eli');
  const fin = await person('fin', 'Fin');
  const gil = await person('gil', 'Gil');
  const hal = await person('hal', 'Hal');
  const jon = await person('jon', 'Jon');
  const kai = await person('kai', 'Kai');
  const inbox = (await eli('GET', '/api/notebooks')).data.notebooks.find((nb) => nb.is_inbox);
  const memo = (await eli('POST', '/api/notes', { notebook_id: inbox.id, body: '# Memo for Fin' })).data;
  await shared(eli, 'notes', memo.id, [[fin, 'edit']]);
  check('Eli trashes a note shared on its own', (await eli('DELETE', `/api/notes/${memo.id}`)).status === 200);
  check('…and Fin hears it', await logged('[mail] to fin@example.com: Eli deleted the note “Memo for Fin”'));

  const trip = (await eli('POST', '/api/notebooks', { name: 'Trip', icon: '🧳' })).data;
  const team = (await eli('POST', '/api/notebook-groups', { name: 'Crew' })).data;
  await eli('PATCH', `/api/notebooks/${trip.id}`, { group_id: team.id });
  await shared(eli, 'notebooks', trip.id, [[jon, 'view']]);
  await shared(eli, 'notebook-groups', team.id, [[gil, 'edit']]);
  // Offered to Hal, never accepted: he had nothing.
  await eli('POST', `/api/notebooks/${trip.id}/shares`, { email: 'hal@example.com', permission: 'edit' });
  check('Eli deletes the notebook', (await eli('DELETE', `/api/notebooks/${trip.id}`)).status === 200);
  check('…and whoever had it, on its own and through the group, hears it',
    await logged('[mail] to jon@example.com: Eli deleted the notebook “Trip”')
    && await logged('[mail] to gil@example.com: Eli deleted the notebook “Trip”'));

  const log = (await eli('POST', '/api/notebooks', { name: 'Logbook' })).data;
  await eli('PATCH', `/api/notebooks/${log.id}`, { group_id: team.id });
  const entry = (await eli('POST', '/api/notes', { notebook_id: log.id, body: '# First day' })).data;
  const hers = (await fin('POST', '/api/notebooks', { name: 'Fin’s' })).data;
  await shared(fin, 'notebooks', hers.id, [[eli, 'edit']]);
  await eli('PATCH', `/api/notebooks/${hers.id}`, { group_id: team.id });
  await shared(eli, 'notebook-groups', team.id, [[kai, 'view']]);
  check('Eli deletes the group', (await eli('DELETE', `/api/notebook-groups/${team.id}`)).status === 200);
  check('…and whoever had it hears it', await logged('[mail] to kai@example.com: Eli deleted the group of notebooks “Crew”'));
  // Once a day from the same owner, whatever they delete (suite-core ownership.js):
  // Gil heard of Trip today.
  await sleep(300);
  check('…but whoever heard from Eli today already, not again', !app.log.includes('[mail] to gil@example.com: Eli deleted the group of notebooks “Crew”'));
  const after = (await eli('GET', '/api/notebooks')).data;
  check('…its own notebooks go to the trash with their notes, and can come back',
    !after.notebooks.some((nb) => nb.id === log.id) && after.deleted.some((nb) => nb.id === log.id)
    && (await eli('POST', `/api/notebooks/${log.id}/restore`)).status === 200
    && !(await eli('GET', `/api/notes/${entry.id}`)).data.deleted_at);
  check('…a notebook of someone else’s kept there stays, in no group',
    after.notebooks.find((nb) => nb.id === hers.id)?.group_id === null);
  check('…and who had the group hears of it once, not of each notebook', !app.log.includes('[mail] to gil@example.com: Eli deleted the notebook “Logbook”'));
  check('…but never Eli, nor whoever didn’t accept', !app.log.includes('[mail] to eli@example.com: Eli deleted')
    && !app.log.includes('[mail] to hal@example.com: Eli deleted'));
  assertPassed();
});
