/**
 * A notebook given to a group someone else shares with one (giveNotebookToGroup) is that group's
 * owner's from then on, and reaches the giver only through the group. When the group's owner goes
 * (their account deleted, or their Notes data erased), the notebook must pass on, with its notes,
 * versions and files, to whoever gave it, and the rest of the group keeps it as they had it.
 *Giving it, or moving a note to someone else's notebook, takes
 * the offers by email still waiting with it: they were the giver's to make.
 *
 *   npm test (node --test test/give-notebook.test.js for this alone)
 */
import { after, test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { client as kitClient, createHarness, startApp } from '../server/suite/tools/test-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
  prefix: 'notes-give-',
  env: { PLANS: '', ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' },
});
after(() => app.stop());
const BASE = app.base;
const client = () => kitClient(BASE, { cookieName: 'notes_sid', headers: { Origin: BASE } });
const skip = app.down ? `the server did not start: ${app.down}` : false;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

const admin = client();
const db = () => new DatabaseSync(path.join(app.dataDir, 'notes.db'));

/** An account, signed in, its email confirmed (as WorkOS's are). */
async function person(username, name) {
  if (!admin.cookie) await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  const made = await admin('POST', '/api/admin/users', { username, display_name: name, password: `${username}-secret-1`, email: `${username}@example.com` });
  const d = db();
  d.prepare("UPDATE users SET email_verified_at = '2026-10-29T12:00:00.000Z' WHERE id = ?").run(made.data.id);
  d.close();
  const who = client();
  await who('POST', '/api/auth/login', { username, password: `${username}-secret-1` });
  who.id = made.data.id;
  who.username = username;
  who.password = `${username}-secret-1`;
  return who;
}

const upload = (who, noteId) => fetch(`${BASE}/api/notes/${noteId}/files?name=sketch.png`, {
  method: 'POST', headers: { Origin: BASE, Cookie: who.cookie, 'Content-Type': 'image/png' }, body: PNG,
}).then(async (res) => ({ status: res.status, data: await res.json().catch(() => null) }));

/** A group of `owner`'s, accepted by each of `people` with their permission. */
async function groupOf(owner, name, people) {
  const group = (await owner('POST', '/api/notebook-groups', { name })).data;
  for (const [who, permission] of people) {
    await owner('POST', `/api/notebook-groups/${group.id}/shares`, { email: `${who.username}@example.com`, permission });
    await who('POST', `/api/notebook-groups/${group.id}/accept`);
  }
  return group;
}

/**
 * The giver's notebook, with a note that has a version (the group's owner wrote over the giver's
 * text) and a picture, given to the group. → { notebook, note, file }
 */
async function givenNotebook(giver, owner, group) {
  const notebook = (await giver('POST', '/api/notebooks', { name: `${giver.username}’s ideas` })).data;
  const note = (await giver('POST', '/api/notes', { notebook_id: notebook.id, body: '# Idea\n\nthe giver’s first text' })).data;
  const file = (await upload(giver, note.id)).data;
  const given = await giver('PATCH', `/api/notebooks/${notebook.id}`, { group_id: group.id });
  if (given.status !== 200) throw new Error(`giving failed: ${JSON.stringify(given.data)}`);
  const written = await owner('PATCH', `/api/notes/${note.id}`, { body: `# Idea\n\nthe giver’s first text\n\n![sketch](api/note-files/${file.id})`, version: note.version });
  if (written.status !== 200) throw new Error(`writing failed: ${JSON.stringify(written.data)}`);
  return { notebook, note, file };
}

/** What `who` keeps of a given notebook once its owner went. */
async function kept(who, { notebook, note, file }) {
  const d = db();
  const row = d.prepare('SELECT owner_id FROM notebooks WHERE id = ?').get(notebook.id);
  d.close();
  const read = await who('GET', `/api/notes/${note.id}`);
  const versions = await who('GET', `/api/notes/${note.id}/versions`);
  const picture = await fetch(`${BASE}/api/note-files/${file.id}`, { headers: { Cookie: who.cookie } });
  return {
    owner: row?.owner_id ?? null,
    note: read.status,
    body: read.data?.body ?? null,
    versions: versions.data?.versions?.length ?? 0,
    picture: picture.status,
  };
}

test('A notebook given to a group stays with whoever gave it when the group’s owner deletes their account', { skip }, async () => {
  const { check, assertPassed } = createHarness();
  const ivy = await person('ivy', 'Ivy');
  const gus = await person('gus', 'Gus');
  const kim = await person('kim', 'Kim');
  const clients = await groupOf(gus, 'Clients', [[ivy, 'edit'], [kim, 'view']]);
  const given = await givenNotebook(ivy, gus, clients);
  const removed = await admin('DELETE', `/api/admin/users/${gus.id}`);
  const ivyKeeps = await kept(ivy, given);
  check('The group’s owner’s account is deleted', removed.status === 200, JSON.stringify(removed.data));
  check('…and the notebook given to their group is the giver’s again, with its note, its version and its picture',
    ivyKeeps.owner === ivy.id && ivyKeeps.note === 200 && /the giver’s first text/.test(ivyKeeps.body ?? '')
    && ivyKeeps.versions >= 1 && ivyKeeps.picture === 200, JSON.stringify(ivyKeeps));
  const kimKeeps = await kept(kim, given);
  check('…and whoever else had it through the group keeps it, with the permission the group gave them',
    kimKeeps.note === 200 && kimKeeps.picture === 200
    && (await kim('PATCH', `/api/notes/${given.note.id}`, { body: '# Idea\n\nKim was here' })).status === 403, JSON.stringify(kimKeeps));
  assertPassed();
});

test('…and when the group’s owner erases their Notes data; their own notebook shared only through a group goes to its editor', { skip }, async () => {
  const { check, assertPassed } = createHarness();
  const ana = await person('ana', 'Ana');
  const luis = await person('luis', 'Luis');
  const max = await person('max', 'Max');
  const noa = await person('noa', 'Noa');
  // Max is in the group before Ana, to read: the giver comes first all the same.
  const team = await groupOf(luis, 'Team', [[max, 'view'], [ana, 'edit'], [noa, 'edit']]);
  const given = await givenNotebook(ana, luis, team);
  // Luis's own notebook, shared with nobody but through the group.
  const own = (await luis('POST', '/api/notebooks', { name: 'Luis’s plan', group_id: team.id })).data;
  const ownNote = (await luis('POST', '/api/notes', { notebook_id: own.id, body: '# Plan\n\nthe group’s plan' })).data;
  const erased = await luis('POST', '/api/me/erase', { confirm: true, password: luis.password });
  check('The group’s owner erases their data', erased.status === 200, JSON.stringify(erased.data));
  const anaKeeps = await kept(ana, given);
  check('…and the notebook given to their group is the giver’s again, with its note, its version and its picture',
    anaKeeps.owner === ana.id && anaKeeps.note === 200 && anaKeeps.versions >= 1 && anaKeeps.picture === 200, JSON.stringify(anaKeeps));
  const d = db();
  const ownOwner = d.prepare('SELECT owner_id FROM notebooks WHERE id = ?').get(own.id)?.owner_id ?? null;
  d.close();
  check('…and their own notebook that only the group reached goes to the editor who has been in it longest, not to a reader',
    ownOwner === ana.id && (await ana('GET', `/api/notes/${ownNote.id}`)).status === 200, `owner ${ownOwner}`);
  check('…while the rest of the group keep both, as they had them',
    (await max('GET', `/api/notes/${ownNote.id}`)).status === 200 && (await noa('GET', `/api/notes/${given.note.id}`)).status === 200
    && (await noa('PATCH', `/api/notes/${ownNote.id}`, { body: '# Plan\n\nNoa edits' })).status === 200
    && (await max('PATCH', `/api/notes/${ownNote.id}`, { body: '# Plan\n\nMax edits' })).status === 403);
  assertPassed();
});

test('Giving a notebook, or moving a note to someone else’s, takes the offers by email still waiting with it', { skip }, async () => {
  const { check, assertPassed } = createHarness();
  const eli = await person('eli', 'Eli');
  const tom = await person('tom', 'Tom');
  const zoe = await person('zoe', 'Zoe');
  const studio = await groupOf(tom, 'Studio', [[eli, 'edit']]);
  const tomBook = (await tom('POST', '/api/notebooks', { name: 'Tom’s', group_id: studio.id })).data;

  const notebook = (await eli('POST', '/api/notebooks', { name: 'Eli’s drafts' })).data;
  const note = (await eli('POST', '/api/notes', { notebook_id: notebook.id, body: '# Draft' })).data;
  await eli('POST', `/api/notebooks/${notebook.id}/shares`, { email: 'zoe@example.com', permission: 'edit' });
  await eli('POST', `/api/notebooks/${notebook.id}/shares`, { email: 'nobody@example.com', permission: 'edit' });
  await eli('POST', `/api/notes/${note.id}/shares`, { email: 'zoe@example.com', permission: 'view' });
  await eli('POST', `/api/notes/${note.id}/shares`, { email: 'tom@example.com', permission: 'view' });
  const given = await eli('PATCH', `/api/notebooks/${notebook.id}`, { group_id: studio.id });
  const zoeSees = (await zoe('GET', '/api/notebooks')).data.all_invitations;
  const tomSees = (await tom('GET', '/api/notebooks')).data.all_invitations;
  const d = db();
  const left = d.prepare('SELECT COUNT(*) AS n FROM notes_address_offers WHERE notebook_id = ? OR note_id = ?').get(notebook.id, note.id).n;
  d.close();
  check('Given to the group, the notebook is its owner’s', given.status === 200 && given.data.owner?.name === 'Tom', JSON.stringify(given.data));
  check('…and nobody it was offered to by email finds an invitation to it, or to its note, any more',
    !zoeSees.some((i) => i.notebook?.id === notebook.id || i.note?.id === note.id)
    && !tomSees.some((i) => i.notebook?.id === notebook.id || i.note?.id === note.id) && left === 0,
  JSON.stringify({ zoeSees, tomSees, left }));
  check('…nor takes it up', (await zoe('POST', `/api/notebooks/${notebook.id}/accept`)).status === 404
    && (await zoe('GET', `/api/notes/${note.id}`)).status === 404);

  const own = (await eli('POST', '/api/notebooks', { name: 'Eli’s own' })).data;
  const moving = (await eli('POST', '/api/notes', { notebook_id: own.id, body: '# Moving' })).data;
  await eli('POST', `/api/notes/${moving.id}/shares`, { email: 'zoe@example.com', permission: 'edit' });
  await eli('POST', `/api/notes/${moving.id}/shares`, { email: 'nobody@example.com', permission: 'edit' });
  const moved = await eli('PATCH', `/api/notes/${moving.id}`, { notebook_id: tomBook.id });
  const zoeNow = (await zoe('GET', '/api/notebooks')).data.all_invitations;
  const d2 = db();
  const leftNote = d2.prepare('SELECT COUNT(*) AS n FROM notes_address_offers WHERE note_id = ?').get(moving.id).n;
  d2.close();
  check('A note moved to someone else’s notebook leaves its offers by email behind',
    moved.status === 200 && !zoeNow.some((i) => i.note?.id === moving.id) && leftNote === 0
    && (await zoe('POST', `/api/notes/${moving.id}/accept`)).status === 404, JSON.stringify({ moved: moved.status, zoeNow, leftNote }));
  assertPassed();
});

// With the hosted catalog (PLANS=cronum-work): the new owner's plan must have room for what the
// notebook brings, as it pays for it from then on.
test('With plans, a notebook whose files don’t fit in the new owner’s plan isn’t given; the giver keeps it', async (t) => {
  const { check, assertPassed } = createHarness();
  const plans = await startApp(path.join(ROOT, 'server', 'index.js'), {
    prefix: 'notes-give-plans-',
    env: { PLANS: 'cronum-work', ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' },
  });
  t.after(() => plans.stop());
  check('Starts with PLANS=cronum-work', !plans.down, `${plans.down}\n${plans.log.slice(-2000)}`);
  assertPassed('The server did not start');
  const at = (who) => kitClient(plans.base, { cookieName: 'notes_sid', headers: { Origin: plans.base }, cookie: who?.cookie });
  const boss = at();
  await boss('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  const signUp = async (username) => {
    const made = await boss('POST', '/api/admin/users', { username, display_name: username, password: `${username}-secret-1`, email: `${username}@example.com`, email_verified: true });
    const who = at();
    await who('POST', '/api/auth/login', { username, password: `${username}-secret-1` });
    who.id = made.data.id;
    return who;
  };
  const pia = await signUp('pia');
  const fay = await signUp('fay');
  await boss('POST', '/api/admin/grants', { subject_id: pia.id, plan: 'pro' });
  const team = (await fay('POST', '/api/notebook-groups', { name: 'Team' })).data;
  await fay('POST', `/api/notebook-groups/${team.id}/shares`, { email: 'pia@example.com', permission: 'edit' });
  await pia('POST', `/api/notebook-groups/${team.id}/accept`);

  const heavy = (await pia('POST', '/api/notebooks', { name: 'Photos' })).data;
  const note = (await pia('POST', '/api/notes', { notebook_id: heavy.id, body: '# Photos' })).data;
  const sent = await fetch(`${plans.base}/api/notes/${note.id}/files?name=dot.png`, {
    method: 'POST', headers: { Origin: plans.base, Cookie: pia.cookie, 'Content-Type': 'image/png' }, body: PNG,
  }).then((res) => res.json());
  // As if it weighed 60 MB: more than Free's 50.
  const d = new DatabaseSync(path.join(plans.dataDir, 'notes.db'));
  d.prepare('UPDATE note_files SET size = ? WHERE id = ?').run(60 * 1024 * 1024, sent.id);
  const refused = await pia('PATCH', `/api/notebooks/${heavy.id}`, { group_id: team.id });
  const owner = d.prepare('SELECT owner_id FROM notebooks WHERE id = ?').get(heavy.id).owner_id;
  check('Its files don’t fit in the new owner’s storage: 409 owner_no_storage, and it stays the giver’s',
    refused.status === 409 && refused.data.error === 'owner_no_storage' && refused.data.name === 'fay' && owner === pia.id,
    JSON.stringify([refused.status, refused.data, owner]));
  d.prepare('UPDATE note_files SET size = ? WHERE id = ?').run(PNG.length, sent.id);
  d.close();
  const given = await pia('PATCH', `/api/notebooks/${heavy.id}`, { group_id: team.id });
  check('…and once they fit, it goes', given.status === 200 && given.data.owner?.name === 'fay', JSON.stringify(given.data));
  assertPassed();
});
