/**
 * What a person deletes from the web goes in the audit log, as what an assistant
 * does goes there as mcp.tool: who, which notebook or group and from where, never its name.
 *
 *   npm test (node --test test/audit-trail.test.js for this alone)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { client as kitClient, startApp } from '../server/suite/tools/test-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('deleting a notebook or a group from the web, and purging, leave an audit entry', async (t) => {
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
    prefix: 'notes-audit-trail-', env: { PLANS: '', ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' },
  });
  t.after(() => app.stop());
  assert.equal(app.down, '', app.log);
  const client = () => kitClient(app.base, { cookieName: 'notes_sid', headers: { Origin: app.base } });
  const admin = client();
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  const made = await admin('POST', '/api/admin/users', { username: 'ana', display_name: 'Ana', password: 'ana-secret-1' });
  const ana = client();
  await ana('POST', '/api/auth/login', { username: 'ana', password: 'ana-secret-1' });

  const notebook = (await ana('POST', '/api/notebooks', { name: 'Diario secreto' })).data;
  const group = (await ana('POST', '/api/notebook-groups', { name: 'Grupo secreto' })).data;
  assert.equal((await ana('DELETE', `/api/notebooks/${notebook.id}`)).status, 200);
  assert.equal((await ana('DELETE', `/api/trash/notebooks/${notebook.id}`)).status, 200);
  assert.equal((await ana('DELETE', `/api/notebook-groups/${group.id}`)).status, 200);
  assert.equal((await ana('DELETE', '/api/trash')).status, 200);

  const log = (await admin('GET', `/api/admin/audit?actor=${made.data.id}`)).data.entries
    .filter((e) => /^(notebook|group|trash)\./.test(e.action));
  assert.deepEqual(log.map((e) => [e.action, e.target_type, e.target_id == null ? null : Number(e.target_id)]).reverse(), [
    ['notebook.delete', 'notebook', notebook.id],
    ['notebook.purge', 'notebook', notebook.id],
    ['group.delete', 'group', group.id],
    ['trash.empty', null, null],
  ]);
  for (const entry of log) {
    assert.equal(entry.meta.module, 'notes', entry.action);
    assert.doesNotMatch(JSON.stringify(entry), /secret/i, 'no name of what was deleted');
  }
});
