/**
 * The push that tells someone a notebook, a group or a note was offered to them (server
 * invitations.js), worded as every module of Cronum Work words it — «Shared with you», who shared
 * what, and that it waits for an answer — and tagged by the thing, so a second invitation doesn't
 * replace the first on the device.
 *
 *   npm test (node --test test/share-notice.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-share-notice-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { suite, accounts, run, db } = await import('../server/platform.js');
const { pushInvitation } = await import('../server/invitations.js');

const eva = accounts.create({ username: 'eva', password: 'eva-secret-1', email: 'eva@example.com' });
const leo = accounts.create({ username: 'leo', password: 'leo-secret-1', email: 'leo@example.com' });
run('UPDATE users SET display_name = ? WHERE id = ?', 'Eva', eva.id);

const sent = [];
const push = { subscriptionsOf: (ids) => ids, deliver: async (subs, payload) => { sent.push(payload); } };
const real = Object.getOwnPropertyDescriptor(suite, 'push');
Object.defineProperty(suite, 'push', { value: push, configurable: true, writable: true });

const lang = (code) => run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ lang: code }), leo.id);

test('A notebook offered: «Shared with you», who shared which notebook, and to open it to answer', async () => {
  lang('en');
  await pushInvitation({ kind: 'notebook', thing: { id: 7 }, name: 'Clients', actorId: eva.id, targetId: leo.id });
  assert.deepEqual({ title: sent.at(-1).title, body: sent.at(-1).body, tag: sent.at(-1).tag }, {
    title: 'Shared with you',
    body: 'Eva shared the notebook “Clients” with you. Open it to accept or decline.',
    tag: 'share-notes-7',
  });
  lang('es');
  await pushInvitation({ kind: 'notebook', thing: { id: 7 }, name: 'Clientes', actorId: eva.id, targetId: leo.id });
  assert.equal(sent.at(-1).title, 'Compartido contigo');
  assert.equal(sent.at(-1).body, 'Eva te ha compartido la libreta «Clientes». Ábrela para aceptarla o rechazarla.');
});

test('Each thing has its own tag: a second invitation doesn’t replace the first on the device', async () => {
  lang('en');
  await pushInvitation({ kind: 'notebook', thing: { id: 8 }, name: 'Other', actorId: eva.id, targetId: leo.id });
  await pushInvitation({ kind: 'group', thing: { id: 8 }, name: 'Team', actorId: eva.id, targetId: leo.id });
  await pushInvitation({ kind: 'note', thing: { id: 8 }, name: 'Plan', actorId: eva.id, targetId: leo.id });
  assert.deepEqual(sent.slice(-3).map((p) => p.tag), ['share-notes-8', 'share-notes-group-8', 'share-notes-note-8']);
  assert.equal(new Set(sent.map((p) => p.tag)).size, 4);
});

test('The five languages say it', async () => {
  const titles = {};
  for (const code of ['en', 'es', 'fr', 'de', 'it']) {
    lang(code);
    await pushInvitation({ kind: 'note', thing: { id: 9 }, name: 'X', actorId: eva.id, targetId: leo.id });
    titles[code] = sent.at(-1).title;
    assert.match(sent.at(-1).body, /^Eva .*X/);
  }
  assert.deepEqual(titles, { en: 'Shared with you', es: 'Compartido contigo', fr: 'Partagé avec vous', de: 'Mit dir geteilt', it: 'Condiviso con te' });
});

test.after(() => {
  if (real) Object.defineProperty(suite, 'push', real);
  try { db.close(); } catch { /* already */ }
  rmSync(DATA_DIR, { recursive: true, force: true });
});
