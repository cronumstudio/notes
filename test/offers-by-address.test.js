/**
 * A notebook, a group or a note offered by email, step by step, as the share dialog and the
 * assistant get it: what each route answers, what waits under the address and for whom, who is
 * told (the email, the push, the live channel) and what /admin › Activity notes. With an account
 * behind the address and without, changed and taken back by the offer's row, claimed by whoever
 * signs up with the address, accepted, declined, and past the brake. In this process, on a
 * database of its own.
 *
 *   npm test (node --test test/offers-by-address.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-offers-'));
Object.assign(process.env, { DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: '' });

const { suite, accounts, get, all, run } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { api } = await import('../server/api.js');
const { TOOLS } = await import('../server/mcp-tools.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

/* ------------------------------ who is told ------------------------------ */

/** Every notice, in the order it went: emails, pushes, the live channel and the activity log. */
let told = [];
const devices = new Set();
suite.shareMail = Object.assign((n) => {
  told.push(['email', n.to.id, n.kind, n.name, n.icon, n.permission]);
  return Promise.resolve(true);
}, {
  stranger: (n) => {
    told.push(['stranger', n.email, n.inviter.id, n.kind, n.name, n.icon ?? null, n.permission]);
    return Promise.resolve(true);
  },
});
suite.push = {
  ...suite.push,
  subscriptionsOf: (ids) => ids.filter((id) => devices.has(id)).map((id) => ({ id, user_id: id, lang: 'es', endpoint: `device-${id}` })),
  deliver: async (subscriptions, payload) => { told.push(['push', subscriptions.map((s) => s.user_id), payload.tag]); },
};
suite.live.publish = ({ audience, data }) => {
  const { ts: _ts, ...what } = data;
  told.push(['live', audience, what]);
};
suite.audit.record = ({ action, actor, targetType, targetId, meta }) => told.push(['audit', action, actor, targetType, targetId, meta]);
/** What was told while `fn` ran. */
async function telling(fn) {
  told = [];
  const value = await fn();
  return { value, told };
}

/* -------------------------------- requests -------------------------------- */

/** A request through Notes' routes as the server makes it. → { status, body } or { status, error, extra }. */
async function call(user, method, url, body) {
  const found = api.match(method, url);
  assert.ok(found?.handler, `${method} ${url} is a route`);
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = Readable.from(raw ? [Buffer.from(raw)] : []);
  req.headers = { 'content-type': 'application/json', 'accept-language': 'es' };
  let status = 0;
  let text = '';
  const res = { setHeader() {}, writeHead: (s) => { status = s; }, end: (b) => { text = b ?? ''; } };
  try {
    await found.handler({ req, res, params: found.params, user, url: new URL(url, 'http://127.0.0.1') });
  } catch (err) {
    if (!err?.status) throw err;
    return { status: err.status, error: err.code, ...(Object.keys(err.extra ?? {}).length ? { extra: err.extra } : {}) };
  }
  return { status, body: text ? JSON.parse(text) : null };
}

let people = 0;
const person = (name, { verified = true } = {}) => {
  people += 1;
  const { id } = accounts.create({ username: `${name.toLowerCase()}${people}`, email: `${name.toLowerCase()}${people}@ejemplo.com`, displayName: name, emailVerified: verified });
  return get('SELECT * FROM users WHERE id = ?', id);
};
const notebookOf = (user, name, icon = '📒') => store.createNotebook(user.id, { name, icon });
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
/** An answer with its dates as `<when>`, once each was checked to be one. */
const dated = (value) => JSON.parse(JSON.stringify(value), (key, v) => {
  if (key !== 'created_at') return v;
  assert.match(String(v), ISO, 'a date');
  return '<when>';
});
const offersOf = (column, id) => all(`SELECT email, permission, owner_id, invited_by FROM notes_address_offers WHERE ${column} = ? ORDER BY id`, id).map((o) => ({ ...o }));
const offerId = (column, id, email) => get(`SELECT id FROM notes_address_offers WHERE ${column} = ? AND email = ?`, id, email)?.id;
const sharesOf = (table, column, id) => all(`SELECT user_id, permission, accepted, by_id FROM ${table} WHERE ${column} = ? ORDER BY user_id`, id).map((s) => ({ ...s }));
const invitationsOf = async (user) => (await call(user, 'GET', '/api/notebooks')).body.all_invitations.map((i) => [i.kind, (i.notebook ?? i.group ?? i.note).id, i.permission]);

/* --------------------------------- steps --------------------------------- */

test('a notebook by email: the same answer and the same notices with an account behind the address and without', async () => {
  const ana = person('Ana');
  const bob = person('Bob');
  devices.add(bob.id);
  const book = notebookOf(ana, 'Recetas');

  const toBob = await telling(() => call(ana, 'POST', `/api/notebooks/${book.id}/shares`, { email: bob.email.toUpperCase(), permission: 'view' }));
  assert.deepEqual(dated(toBob.value), {
    status: 200, body: { share: { user: { id: null, name: bob.email, email: bob.email }, permission: 'view', accepted: false, created_at: '<when>' }, invited: true },
  });
  assert.deepEqual(toBob.told, [
    ['audit', 'share.offer', ana.id, 'notebook', book.id, { module: 'notes', user: bob.id, permission: 'view' }],
    ['live', [ana.id], { notebook_id: book.id, note_id: null }],
    ['live', [bob.id], { invitations: true }],
    ['email', bob.id, 'notebook', 'Recetas', '📒', 'view'],
    ['push', [bob.id], `share-notes-${book.id}`],
  ]);
  const toNobody = await telling(() => call(ana, 'POST', `/api/notebooks/${book.id}/shares`, { email: 'nadie@ejemplo.com' }));
  assert.deepEqual(dated(toNobody.value), {
    status: 200, body: { share: { user: { id: null, name: 'nadie@ejemplo.com', email: 'nadie@ejemplo.com' }, permission: 'edit', accepted: false, created_at: '<when>' }, invited: true },
  });
  assert.deepEqual(toNobody.told, [
    ['live', [ana.id], { notebook_id: book.id, note_id: null }],
    ['live', [], { invitations: true }],
    ['stranger', 'nadie@ejemplo.com', ana.id, 'notebook', 'Recetas', null, 'edit'],
    ['audit', 'share.offer', ana.id, 'notebook', book.id, { module: 'notes', stranger: true, permission: 'edit' }],
  ]);

  assert.deepEqual(offersOf('notebook_id', book.id), [
    { email: bob.email, permission: 'view', owner_id: ana.id, invited_by: ana.id },
    { email: 'nadie@ejemplo.com', permission: 'edit', owner_id: ana.id, invited_by: ana.id },
  ]);
  assert.deepEqual(sharesOf('notebook_shares', 'notebook_id', book.id), [{ user_id: bob.id, permission: 'view', accepted: 0, by_id: 0 }]);
  assert.deepEqual(await invitationsOf(bob), [['notebook', book.id, 'view']]);
  // Its owner sees two rows by their address, Bob's account in neither; whoever else, nothing of it.
  const rows = [
    { user: { id: -offerId('notebook_id', book.id, bob.email), name: bob.email, email: bob.email }, permission: 'view', accepted: false, created_at: '<when>' },
    { user: { id: -offerId('notebook_id', book.id, 'nadie@ejemplo.com'), name: 'nadie@ejemplo.com', email: 'nadie@ejemplo.com' }, permission: 'edit', accepted: false, created_at: '<when>' },
  ];
  assert.deepEqual(dated(await call(ana, 'GET', `/api/notebooks/${book.id}/shares`)), {
    status: 200, body: { role: 'owner', owner: { id: ana.id, name: 'Ana' }, shares: rows },
  });
  const settings = (await call(ana, 'GET', '/api/sharing')).body.mine.find((m) => m.kind === 'notebook' && m.id === book.id);
  assert.deepEqual(settings.people, rows.map(({ created_at: _c, ...r }) => r));

  // Typed again with another permission: the same answer, nobody told twice, both rows follow.
  const again = await telling(() => call(ana, 'POST', `/api/notebooks/${book.id}/shares`, { email: bob.email, permission: 'edit' }));
  assert.deepEqual(dated(again.value), {
    status: 200, body: { share: { user: { id: null, name: bob.email, email: bob.email }, permission: 'edit', accepted: false, created_at: '<when>' }, invited: true },
  });
  assert.deepEqual(again.told, [
    ['audit', 'share.offer', ana.id, 'notebook', book.id, { module: 'notes', user: bob.id, permission: 'edit' }],
    ['live', [ana.id], { notebook_id: book.id, note_id: null }],
    ['live', [bob.id], { invitations: true }],
  ]);
  assert.deepEqual(offersOf('notebook_id', book.id)[0].permission, 'edit');
  assert.deepEqual(sharesOf('notebook_shares', 'notebook_id', book.id), [{ user_id: bob.id, permission: 'edit', accepted: 0, by_id: 0 }]);
});

test('by the offer’s row: PATCH and DELETE …/shares/-<id>, the same with an account behind it and without', async () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const book = notebookOf(ana, 'Casa');
  await call(ana, 'POST', `/api/notebooks/${book.id}/shares`, { email: bob.email });
  await call(ana, 'POST', `/api/notebooks/${book.id}/shares`, { email: 'nadie@ejemplo.com' });
  const bobs = offerId('notebook_id', book.id, bob.email);
  const nobodys = offerId('notebook_id', book.id, 'nadie@ejemplo.com');

  const changed = await telling(() => call(ana, 'PATCH', `/api/notebooks/${book.id}/shares/-${bobs}`, { permission: 'view' }));
  assert.deepEqual(dated(changed.value), { status: 200, body: { user: { id: -bobs, name: bob.email, email: bob.email }, permission: 'view', accepted: false, created_at: '<when>' } });
  assert.deepEqual(changed.told, [
    ['audit', 'share.permission', ana.id, 'notebook', book.id, { module: 'notes', user: bob.id, permission: 'view' }],
    ['live', [ana.id], { notebook_id: book.id, note_id: null }],
    ['live', [bob.id], { invitations: true }],
  ]);
  assert.deepEqual(sharesOf('notebook_shares', 'notebook_id', book.id), [{ user_id: bob.id, permission: 'view', accepted: 0, by_id: 0 }], 'the account behind it follows');
  const changedNobody = await telling(() => call(ana, 'PATCH', `/api/notebooks/${book.id}/shares/-${nobodys}`, { permission: 'view' }));
  assert.deepEqual(dated(changedNobody.value), { status: 200, body: { user: { id: -nobodys, name: 'nadie@ejemplo.com', email: 'nadie@ejemplo.com' }, permission: 'view', accepted: false, created_at: '<when>' } });
  assert.deepEqual(changedNobody.told, [
    ['live', [ana.id], { notebook_id: book.id, note_id: null }],
    ['live', [], { invitations: true }],
  ]);
  // Without a permission, edit; one that isn't, refused before anything; an offer that isn't there, 404.
  assert.equal(dated(await call(ana, 'PATCH', `/api/notebooks/${book.id}/shares/-${nobodys}`, {})).body.permission, 'edit');
  assert.deepEqual(await call(ana, 'PATCH', `/api/notebooks/${book.id}/shares/-${nobodys}`, { permission: 'admin' }),
    { status: 400, error: 'field_invalid', extra: { field: 'permission', options: ['view', 'edit'] } });
  assert.deepEqual(await call(ana, 'PATCH', `/api/notebooks/${book.id}/shares/-999999`, { permission: 'view' }), { status: 404, error: 'not_found' });
  assert.deepEqual(await call(bob, 'PATCH', `/api/notebooks/${book.id}/shares/-${bobs}`, { permission: 'edit' }), { status: 404, error: 'not_found' }, 'only its owner');
  // By the account's own id, it is a share that isn't there: the owner never typed that id.
  assert.deepEqual(await call(ana, 'PATCH', `/api/notebooks/${book.id}/shares/${bob.id}`, { permission: 'edit' }), { status: 404, error: 'not_found' });
  assert.deepEqual(await call(ana, 'DELETE', `/api/notebooks/${book.id}/shares/${bob.id}`), { status: 404, error: 'not_found' });

  assert.deepEqual(await call(bob, 'DELETE', `/api/notebooks/${book.id}/shares/-${bobs}`), { status: 404, error: 'not_found' }, 'only its owner');
  const back = await telling(() => call(ana, 'DELETE', `/api/notebooks/${book.id}/shares/-${bobs}`));
  assert.deepEqual(back.value, { status: 200, body: { ok: true } });
  assert.deepEqual(back.told, [
    ['live', [ana.id], { notebook_id: book.id, note_id: null }],
    ['audit', 'share.withdraw', ana.id, 'notebook', book.id, { module: 'notes', user: bob.id }],
    ['live', [bob.id], { invitations: true }],
    ['live', [ana.id], { invitations: true }],
  ]);
  const backNobody = await telling(() => call(ana, 'DELETE', `/api/notebooks/${book.id}/shares/-${nobodys}`));
  assert.deepEqual(backNobody.value, back.value);
  assert.deepEqual(backNobody.told, [
    ['live', [ana.id], { notebook_id: book.id, note_id: null }],
    ['live', [], { invitations: true }],
    ['live', [ana.id], { invitations: true }],
  ]);
  assert.deepEqual([offersOf('notebook_id', book.id), sharesOf('notebook_shares', 'notebook_id', book.id), await invitationsOf(bob)], [[], [], []]);
  assert.deepEqual(await call(ana, 'DELETE', `/api/notebooks/${book.id}/shares/-${bobs}`), { status: 404, error: 'not_found' }, 'one taken back already');
});

test('a group and a note wait under the address the same way', async () => {
  const ana = person('Ana');
  const group = store.createGroup(ana.id, { name: 'Trabajo', icon: '💼' });
  const book = notebookOf(ana, 'Ideas');
  const note = store.createNote(ana.id, { notebookId: book.id, body: '# Receta de pan\n\nHarina.' });

  const groupOffer = await telling(() => call(ana, 'POST', `/api/notebook-groups/${group.id}/shares`, { email: 'nadie@ejemplo.com', permission: 'view' }));
  assert.deepEqual(dated(groupOffer.value).body.share.user, { id: null, name: 'nadie@ejemplo.com', email: 'nadie@ejemplo.com' });
  assert.deepEqual(groupOffer.told, [
    ['live', [ana.id], { groups: true }],
    ['live', [], { invitations: true }],
    ['live', [], { groups: true }],
    ['stranger', 'nadie@ejemplo.com', ana.id, 'group', 'Trabajo', null, 'view'],
    ['audit', 'share.offer', ana.id, 'group', group.id, { module: 'notes', stranger: true, permission: 'view' }],
  ]);
  const noteOffer = await telling(() => call(ana, 'POST', `/api/notes/${note.id}/shares`, { email: 'nadie@ejemplo.com' }));
  assert.equal(noteOffer.value.body.invited, true);
  assert.deepEqual(noteOffer.told, [
    ['live', [ana.id], { notebook_id: book.id, note_id: note.id }],
    ['live', [], { invitations: true }],
    ['stranger', 'nadie@ejemplo.com', ana.id, 'note', 'Receta de pan', null, 'edit'],
    ['audit', 'share.offer', ana.id, 'note', note.id, { module: 'notes', stranger: true, permission: 'edit' }],
  ]);
  const groupRow = offerId('group_id', group.id, 'nadie@ejemplo.com');
  const noteRow = offerId('note_id', note.id, 'nadie@ejemplo.com');
  assert.deepEqual((await call(ana, 'GET', `/api/notebook-groups/${group.id}/shares`)).body.shares.map((s) => [s.user.id, s.permission]), [[-groupRow, 'view']]);
  assert.deepEqual((await call(ana, 'GET', `/api/notes/${note.id}/shares`)).body.shares.map((s) => [s.user.id, s.permission]), [[-noteRow, 'edit']]);
  assert.equal(dated(await call(ana, 'PATCH', `/api/notes/${note.id}/shares/-${noteRow}`, { permission: 'view' })).body.permission, 'view');
  assert.deepEqual(await call(ana, 'DELETE', `/api/notebook-groups/${group.id}/shares/-${groupRow}`), { status: 200, body: { ok: true } });
  assert.deepEqual(await call(ana, 'DELETE', `/api/notes/${note.id}/shares/-${noteRow}`), { status: 200, body: { ok: true } });
  assert.deepEqual([offersOf('group_id', group.id), offersOf('note_id', note.id)], [[], []]);
});

test('whoever signs up with the address later finds the invitations, once it is confirmed', async () => {
  const ana = person('Ana');
  const book = notebookOf(ana, 'Viajes');
  const group = store.createGroup(ana.id, { name: 'Familia' });
  await call(ana, 'POST', `/api/notebooks/${book.id}/shares`, { email: `carla${people + 1}@ejemplo.com`, permission: 'view' });
  await call(ana, 'POST', `/api/notebook-groups/${group.id}/shares`, { email: `carla${people + 1}@ejemplo.com` });
  const carla = person('Carla');
  await call(ana, 'POST', `/api/notebooks/${book.id}/shares`, { email: `eva${people + 1}@ejemplo.com` });
  const eva = person('Eva', { verified: false });

  assert.deepEqual(await invitationsOf(eva), [], 'not confirmed: nothing');
  assert.deepEqual(await call(eva, 'POST', `/api/notebooks/${book.id}/accept`, {}), { status: 404, error: 'no_pending_invitation' });
  assert.deepEqual((await invitationsOf(carla)).sort(), [['group', group.id, 'edit'], ['notebook', book.id, 'view']]);
  assert.equal((await call(ana, 'GET', `/api/notebooks/${book.id}/shares`)).body.shares.length, 2, 'its owner still sees both addresses');

  const accepted = await telling(() => call(carla, 'POST', `/api/notebooks/${book.id}/accept`, {}));
  assert.equal(accepted.value.status, 200);
  assert.equal(accepted.value.body.id, book.id);
  assert.deepEqual(accepted.told, [['live', [ana.id, carla.id], { notebook_id: book.id, note_id: null }]]);
  assert.deepEqual(offersOf('notebook_id', book.id).map((o) => o.email), [eva.email], 'hers waits no more');
  assert.deepEqual((await call(ana, 'GET', `/api/notebooks/${book.id}/shares`)).body.shares.map((s) => [s.user.name, s.accepted]), [['Carla', true], [eva.email, false]]);

  // Accepting claims too, without having looked first.
  const late = notebookOf(ana, 'Tarde');
  await call(ana, 'POST', `/api/notebooks/${late.id}/shares`, { email: `dora${people + 1}@ejemplo.com` });
  const dora = person('Dora');
  assert.equal((await call(dora, 'POST', `/api/notebooks/${late.id}/accept`, {})).status, 200);
  assert.deepEqual(sharesOf('notebook_shares', 'notebook_id', late.id), [{ user_id: dora.id, permission: 'edit', accepted: 1, by_id: 0 }]);
});

test('typed and picked by id are two offers: answering one leaves the other, and a member’s new permission leaves the address’s', async () => {
  const ana = person('Ana');
  const cid = person('Cid');
  const known = notebookOf(ana, 'Conocidos');
  await call(ana, 'POST', `/api/notebooks/${known.id}/shares`, { email: cid.email });
  await call(cid, 'POST', `/api/notebooks/${known.id}/accept`, {});

  // Typed and picked: Cid by name, the address by its row; accepting the one picked keeps the address's.
  const both = notebookOf(ana, 'Las dos');
  await call(ana, 'POST', `/api/notebooks/${both.id}/shares`, { email: cid.email, permission: 'edit' });
  const picked = await telling(() => call(ana, 'POST', `/api/notebooks/${both.id}/shares`, { user_id: cid.id, permission: 'view' }));
  assert.deepEqual(dated(picked.value), { status: 200, body: { share: { user: { id: cid.id, name: 'Cid' }, permission: 'view', accepted: false, created_at: '<when>' }, invited: true } });
  assert.deepEqual(picked.told, [
    ['audit', 'share.offer', ana.id, 'notebook', both.id, { module: 'notes', user: cid.id, permission: 'view' }],
    ['live', [ana.id], { notebook_id: both.id, note_id: null }],
    ['live', [cid.id], { invitations: true }],
  ]);
  // (In the order they were made, which here is the same millisecond.)
  assert.deepEqual((await call(ana, 'GET', `/api/notebooks/${both.id}/shares`)).body.shares.map((s) => [s.user.name, s.permission, s.accepted]).sort(),
    [['Cid', 'view', false], [cid.email, 'edit', false]].sort());
  await call(cid, 'POST', `/api/notebooks/${both.id}/accept`, {});
  assert.deepEqual(offersOf('notebook_id', both.id).map((o) => o.email), [cid.email], 'the address typed still waits');

  // Picked and declined: the address typed stays too.
  const declined = notebookOf(ana, 'Rechazada');
  await call(ana, 'POST', `/api/notebooks/${declined.id}/shares`, { email: cid.email });
  await call(ana, 'POST', `/api/notebooks/${declined.id}/shares`, { user_id: cid.id });
  assert.deepEqual(await call(cid, 'DELETE', `/api/notebooks/${declined.id}/shares/${cid.id}`), { status: 200, body: { ok: true } });
  assert.deepEqual([offersOf('notebook_id', declined.id).map((o) => o.email), sharesOf('notebook_shares', 'notebook_id', declined.id)], [[cid.email], []]);
  // Typed only and declined: it goes.
  const typed = notebookOf(ana, 'Solo escrita');
  await call(ana, 'POST', `/api/notebooks/${typed.id}/shares`, { email: cid.email });
  await call(cid, 'DELETE', `/api/notebooks/${typed.id}/shares/${cid.id}`);
  assert.deepEqual(offersOf('notebook_id', typed.id), []);

  // An address typed for a member waits as one to a new address; their new permission, given by
  // name, leaves it as it was, and so does leaving.
  const shadow = await telling(() => call(ana, 'POST', `/api/notebooks/${known.id}/shares`, { email: cid.email, permission: 'view' }));
  assert.deepEqual(dated(shadow.value), {
    status: 200, body: { share: { user: { id: null, name: cid.email, email: cid.email }, permission: 'view', accepted: false, created_at: '<when>' }, invited: true },
  });
  assert.deepEqual(shadow.told, [
    ['live', [ana.id, cid.id], { notebook_id: known.id, note_id: null }],
    ['live', [], { invitations: true }],
    ['audit', 'share.offer', ana.id, 'notebook', known.id, { module: 'notes', stranger: true, permission: 'view' }],
  ]);
  assert.deepEqual(sharesOf('notebook_shares', 'notebook_id', known.id), [{ user_id: cid.id, permission: 'edit', accepted: 1, by_id: 0 }]);
  assert.equal(dated(await call(ana, 'PATCH', `/api/notebooks/${known.id}/shares/${cid.id}`, { permission: 'view' })).body.permission, 'view');
  assert.equal(dated(await call(ana, 'PATCH', `/api/notebooks/${known.id}/shares/${cid.id}`, { permission: 'edit' })).body.permission, 'edit');
  assert.deepEqual(offersOf('notebook_id', known.id).map((o) => [o.email, o.permission]), [[cid.email, 'view']], 'its own permission');
  await call(cid, 'DELETE', `/api/notebooks/${known.id}/shares/${cid.id}`);
  assert.deepEqual(offersOf('notebook_id', known.id).map((o) => o.email), [cid.email]);
});

test('the brake: past its offers an hour, 429 share_limit, by any address and by the offer’s row', async () => {
  const dan = person('Dan');
  const book = notebookOf(dan, 'Muchas');
  let offered = 0;
  for (;;) {
    const answer = await call(dan, 'POST', `/api/notebooks/${book.id}/shares`, { email: `x${offered}@ejemplo.com` });
    if (answer.status !== 200) break;
    offered += 1;
  }
  assert.equal(offered, 40, 'Notes’ forty an hour');
  const refused = await telling(() => call(dan, 'POST', `/api/notebooks/${book.id}/shares`, { email: 'una-mas@ejemplo.com' }));
  assert.equal(refused.value.status, 429);
  assert.equal(refused.value.error, 'share_limit');
  assert.ok(Number.isInteger(refused.value.extra.retry_after) && refused.value.extra.retry_after > 0 && refused.value.extra.retry_after <= 3600);
  assert.deepEqual(refused.told, []);
  const byRow = await call(dan, 'PATCH', `/api/notebooks/${book.id}/shares/-${offerId('notebook_id', book.id, 'x0@ejemplo.com')}`, { permission: 'view' });
  assert.deepEqual([byRow.status, byRow.error], [429, 'share_limit']);
  assert.equal(offersOf('notebook_id', book.id)[0].permission, 'edit', 'and nothing changed');
});

test('the assistant’s share tools list, offer and take back by the address an offer waits under', async () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const book = notebookOf(ana, 'Compras');
  const group = store.createGroup(ana.id, { name: 'Hogar' });
  const note = store.createNote(ana.id, { notebookId: book.id, body: '# Lista\n\nPan.' });
  const tool = (name) => TOOLS.find((t) => t.name === name);
  const said = (name, args) => tool(name).handler(ana, args).content.map((c) => c.text).join('\n');

  assert.equal(said('share_notebook', { notebook: 'Compras' }), '"Compras" is not shared: only Ana has it.');
  assert.equal(said('share_notebook', { notebook: 'Compras', email: 'Nadie@Ejemplo.com', permission: 'view' }),
    'Offered "Compras" to nadie@ejemplo.com (read only). They are told by email (with a way to create an account, if that address has none yet) and see it once they accept.');
  assert.equal(said('share_notebook', { notebook: 'Compras', email: bob.email }),
    `Offered "Compras" to ${bob.email} (can edit). They are told by email (with a way to create an account, if that address has none yet) and see it once they accept.`);
  assert.equal(said('share_notebook', { notebook: 'Compras' }), [
    '"Compras" belongs to Ana. Also:',
    '- nadie@ejemplo.com <nadie@ejemplo.com>, read only, invited, not accepted yet',
    `- ${bob.email} <${bob.email}>, can edit, invited, not accepted yet`,
  ].join('\n'));
  assert.equal(said('share_notebook', { notebook: 'Compras', email: bob.email, remove: true }), `${bob.email} no longer has "Compras".`);
  assert.deepEqual(sharesOf('notebook_shares', 'notebook_id', book.id), [], 'the account behind it with it');
  assert.equal(said('share_notebook', { notebook: 'Compras', email: 'otra@ejemplo.com', remove: true }),
    '"Compras" is not shared with otra@ejemplo.com. Someone who has it is named as the list of who has it shows them (by name, or the address an offer waits under): pass that as email to take it back.');

  assert.equal(said('share_group', { group: 'Hogar', email: 'nadie@ejemplo.com' }),
    'Offered the group "Hogar" to nadie@ejemplo.com (can edit). They are told by email (with a way to create an account, if that address has none yet) and see it once they accept.');
  assert.equal(said('share_group', { group: 'Hogar' }), 'The group "Hogar" belongs to Ana. Also:\n- nadie@ejemplo.com <nadie@ejemplo.com>, can edit, invited, not accepted yet');
  assert.equal(said('share_group', { group: 'Hogar', email: 'nadie@ejemplo.com', remove: true }), 'nadie@ejemplo.com no longer has the group "Hogar".');
  assert.equal(said('share_note', { note_id: note.id, email: 'nadie@ejemplo.com', permission: 'view' }),
    'Offered the note "Lista" to nadie@ejemplo.com (read only). They are told by email (with a way to create an account, if that address has none yet) and see it once they accept.');
  assert.equal(said('share_note', { note_id: note.id, email: 'nadie@ejemplo.com', remove: true }), 'nadie@ejemplo.com no longer has the note "Lista".');
  assert.deepEqual([offersOf('group_id', group.id), offersOf('note_id', note.id)], [[], []]);
});
