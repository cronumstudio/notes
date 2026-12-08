/**
 * Who the sharing screens and the assistant show, as decided for every module: whoever accepted a
 * notebook, a group or a note shows by their name, never by their email; and with WorkOS nobody's
 * username is shown to anyone else, in no answer, list or tool's text. In this process, with WorkOS
 * (the kit's fake), on a database of its own.
 *
 *   npm test (node --test test/who-is-shown.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeWorkos } from '../server/suite/tools/test-kit.mjs';
import { resolveErrorText } from '../server/suite/resolve.js';

const workos = await fakeWorkos({});
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-who-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: '',
  AUTH_PROVIDER: 'workos', WORKOS_API_URL: workos.url, WORKOS_AUTHKIT_DOMAIN: workos.url,
  WORKOS_CLIENT_ID: workos.clientId, WORKOS_API_KEY: workos.apiKey,
});

const { suite, accounts, get } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { api } = await import('../server/api.js');
const { TOOLS } = await import('../server/mcp-tools.js');

after(() => {
  suite.database.close();
  workos.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

suite.shareMail = Object.assign(() => Promise.resolve(true), { stranger: () => Promise.resolve(true) });

async function call(user, method, url, body) {
  const address = new URL(url, 'http://127.0.0.1');
  const found = api.match(method, address.pathname);
  assert.ok(found?.handler, `${method} ${url} is a route`);
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = Readable.from(raw ? [Buffer.from(raw)] : []);
  req.headers = { 'content-type': 'application/json', 'accept-language': 'es' };
  let status = 0;
  let text = '';
  const res = { setHeader() {}, writeHead: (s) => { status = s; }, end: (b) => { text = b ?? ''; } };
  await found.handler({ req, res, params: found.params, user, url: address, query: address.searchParams });
  return { status, body: text ? JSON.parse(text) : null };
}

/** An account as WorkOS makes one: a name, a confirmed email, and a username nobody else should see. */
const person = (name, handle) => {
  const { id } = accounts.create({ username: handle, displayName: name, email: `${handle.slice(2)}@ejemplo.com`, emailVerified: true });
  return get('SELECT * FROM users WHERE id = ?', id);
};
/** A tool's text as the assistant reads it, a name that resolves to nothing too (with its options). */
const said = async (user, name, args) => {
  try {
    return (await TOOLS.find((t) => t.name === name).handler(user, args)).content.map((c) => c.text).join('\n');
  } catch (err) {
    return err?.name === 'ResolveError' ? resolveErrorText(err) : err.message;
  }
};

test('with WorkOS, nobody’s username in anyone else’s answers, lists or the assistant’s texts; whoever accepted, by name only', async () => {
  const ana = person('Ana García', 'u-ana-garcia');
  const bob = person('Bob López', 'u-bob-lopez');
  const carla = person('Carla Ruiz', 'u-carla-ruiz');
  const dani = person('Dani Sanz', 'u-dani-sanz');
  const handles = [ana, bob, carla, dani].map((u) => u.username);

  // Bob shares a notebook with Ana, who accepts; Ana shares hers, a group and a note with Bob, who
  // accepts them, and her notebook with Carla's address; Dani offers Ana a notebook she hasn't answered.
  const bobs = store.createNotebook(bob.id, { name: 'De Bob' });
  await call(bob, 'POST', `/api/notebooks/${bobs.id}/shares`, { email: ana.email });
  await call(ana, 'POST', `/api/notebooks/${bobs.id}/accept`, {});
  const book = store.createNotebook(ana.id, { name: 'Viaje' });
  const group = store.createGroup(ana.id, { name: 'Casa' });
  const note = store.createNote(ana.id, { notebookId: book.id, body: '# Lista\n\nPan.' });
  for (const [path, id] of [['notebooks', book.id], ['notebook-groups', group.id], ['notes', note.id]]) {
    await call(ana, 'POST', `/api/${path}/${id}/shares`, { email: bob.email });
    await call(bob, 'POST', `/api/${path}/${id}/accept`, {});
  }
  await call(ana, 'POST', `/api/notebooks/${book.id}/shares`, { email: carla.email, permission: 'view' });
  const danis = store.createNotebook(dani.id, { name: 'De Dani' });
  await call(dani, 'POST', `/api/notebooks/${danis.id}/shares`, { email: ana.email });

  const shown = (value, self) => {
    const text = JSON.stringify(value);
    return handles.filter((h) => h !== self?.username && text.includes(h));
  };
  for (const who of [ana, bob, carla, dani]) {
    for (const url of ['/api/notebooks', '/api/sharing', '/api/sharing/people', `/api/notebooks/${book.id}/shares`, `/api/notes/${note.id}/shares`,
      `/api/notebook-groups/${group.id}/shares`, '/api/notes?shared=1']) {
      const answer = await call(who, 'GET', url).catch((err) => {
        if (!err?.status) throw err;
        return { status: err.status, error: err.code };
      });
      assert.deepEqual(shown(answer, who), [], `${url} for ${who.display_name}`);
    }
  }
  // Whoever accepted shows by their name: no email, no username.
  const shares = (await call(ana, 'GET', `/api/notebooks/${book.id}/shares`)).body.shares;
  assert.deepEqual(shares.find((s) => s.accepted).user, { id: bob.id, name: 'Bob López' });
  assert.equal(shares.find((s) => !s.accepted).user.email, carla.email, 'the address Ana typed, to her');
  const mine = (await call(ana, 'GET', '/api/sharing')).body.mine;
  assert.ok(mine.every((m) => m.people.every((p) => !p.accepted || (p.user.name === 'Bob López' && !('email' in p.user)))), JSON.stringify(mine));

  // The assistant: who has each thing, and every list it tells.
  assert.equal(await said(ana, 'share_notebook', { notebook: 'Viaje' }), [
    '"Viaje" belongs to Ana García. Also:', '- Bob López, can edit',
    `- ${carla.email} <${carla.email}>, read only, invited, not accepted yet`,
  ].join('\n'));
  for (const [tool, args] of [['list_notebooks', {}], ['list_notes', { shared: true }], ['share_group', { group: 'Casa' }],
    ['share_note', { note_id: note.id }], ['get_note', { note_id: note.id }], ['share_notebook', { notebook: 'Ninguno' }], ['share_group', { group: 'Ninguno' }]]) {
    for (const who of [ana, bob]) {
      assert.deepEqual(shown(await said(who, tool, args), who), [], `${tool} for ${who.display_name}`);
    }
  }
});
