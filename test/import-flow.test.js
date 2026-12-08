/**
 * An import from end to end, against a real Notes over HTTP: the fixtures read as the page reads
 * them (public/js/import/), the dry run, the notes sent in pieces, their pictures and PDFs uploaded
 * through the note's own route and named in its text, and the same import again bringing nothing
 * twice. As the page does it (page.js), with fetch for the kit's api.
 *
 *   npm test (node --test test/import-flow.test.js for this alone)
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { client as kitClient, startApp } from '../server/suite/tools/test-kit.mjs';
import { readZip } from '../public/js/import/zip.js';
import { readKeep } from '../public/js/import/keep.js';
import { readEnex } from '../public/js/import/enex.js';
import { readNotion } from '../public/js/import/notion.js';
import { readMarkdownFolder } from '../public/js/import/markdown-folder.js';
import { dryRun, runImport, runId, expandFiles } from '../public/js/import/bundle.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'import');
const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
  prefix: 'notes-import-flow-',
  env: { PLANS: '', ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' },
});
after(() => app.stop());
const BASE = app.base;
const skip = app.down ? `the server did not start: ${app.down}` : false;
const db = () => new DatabaseSync(path.join(app.dataDir, 'notes.db'));

/** The kit's api, as page.js uses it: post and upload, an error with the server's code. */
function apiFor(who) {
  const answer = async (res) => {
    const data = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(data?.error || String(res.status)), { code: data?.error, status: res.status });
    return data;
  };
  return {
    post: (url, body) => fetch(`${BASE}${url}`, {
      method: 'POST', headers: { Origin: BASE, Cookie: who.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(answer),
    upload: (url, blob, { type }) => fetch(`${BASE}${url}`, {
      method: 'POST', headers: { Origin: BASE, Cookie: who.cookie, 'Content-Type': type }, body: blob,
    }).then(answer),
  };
}

async function person(username) {
  const admin = kitClient(BASE, { cookieName: 'notes_sid', headers: { Origin: BASE } });
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  const made = await admin('POST', '/api/admin/users', { username, password: `${username}-secret-1`, email: `${username}@example.com` });
  const d = db();
  d.prepare("UPDATE users SET email_verified_at = '2026-11-27T12:00:00.000Z' WHERE id = ?").run(made.data.id);
  d.close();
  const who = kitClient(BASE, { cookieName: 'notes_sid', headers: { Origin: BASE } });
  await who('POST', '/api/auth/login', { username, password: `${username}-secret-1` });
  who.id = made.data.id;
  return who;
}

const zip = (name) => readZip(new Blob([fs.readFileSync(path.join(FIXTURES, name))]));

test('Google Keep’s Takeout comes into a real Notes: notes, tags, pinned, the picture in its note, and only once', { skip }, async () => {
  const ana = await person('keepana');
  const api = apiFor(ana);
  const { notebook, uploads, report } = await readKeep(await zip('takeout-keep.zip'), { labels: { notebook: 'Google Keep', archived: 'Archived' } });
  const base = { source: 'google-keep', import_id: runId() };

  const dry = await dryRun(api, base, [notebook]);
  assert.equal(dry.notes, 3);
  assert.equal(dry.coming.size, 3, 'the dry run says which notes would come');
  assert.equal(dry.notebooks, 1);
  assert.equal(dry.room.attachments, true);
  assert.equal((await ana('GET', '/api/notebooks')).data.notebooks.filter((nb) => !nb.is_inbox).length, 0, 'a dry run makes nothing');

  const done = await runImport(api, base, [notebook], uploads, { room: dry.room });
  assert.deepEqual(done, { notebooks: 1, notes: 3, skipped: 0, files: 1, pictures: 1, pdfs: 0, filesFailed: 0, filesOver: 0 });
  assert.equal(report.notes, 3);

  const notebooks = (await ana('GET', '/api/notebooks')).data.notebooks;
  const keep = notebooks.find((nb) => nb.name === 'Google Keep');
  assert.ok(keep);
  const notes = (await ana('GET', `/api/notes?notebook_id=${keep.id}`)).data.notes;
  assert.deepEqual(notes.map((note) => note.title).sort(), ['**Blog post:** compare *three* apps', 'Receipt', 'Shopping']);
  const receipt = (await ana('GET', `/api/notes/${notes.find((note) => note.title === 'Receipt').id}`)).data;
  assert.match(receipt.body, /^# Receipt\n\nOld receipt\n\n!\[1ab2c3d4e5f6\.jpeg\]\(api\/note-files\/\d+\)$/);
  assert.deepEqual(receipt.tags.map((tag) => tag.name ?? tag), ['Archived']);
  const files = (await ana('GET', `/api/notes/${receipt.id}/files`)).data;
  assert.equal((files.files ?? files).length, 1);
  const shopping = (await ana('GET', `/api/notes/${notes.find((note) => note.title === 'Shopping').id}`)).data;
  assert.equal(shopping.pinned, true);
  assert.equal(shopping.body, '# Shopping\n\n- [x] Milk\n- [ ] Bread');
  assert.equal(shopping.created_at, '2023-11-14T22:13:20.000Z');

  // Again: nothing new, and so none of its files to send.
  const second = await dryRun(api, { ...base, import_id: runId() }, [notebook]);
  assert.equal(second.skipped, 3);
  assert.equal(uploads.filter((file) => second.coming.has(file.note)).length, 0);
  const again = await runImport(api, { ...base, import_id: runId() }, [notebook], uploads, { room: dry.room });
  assert.deepEqual(again, { notebooks: 0, notes: 0, skipped: 3, files: 0, pictures: 0, pdfs: 0, filesFailed: 0, filesOver: 0 });
});

test('Evernote’s stacks come as groups, each .enex a notebook, its PDF and picture in their notes', { skip }, async () => {
  const ben = await person('enben');
  const api = apiFor(ben);
  const { notebooks, uploads } = await readEnex(await zip('evernote-stacks.zip'), { labels: { encrypted: 'Encrypted', source: 'Source' } });
  const base = { source: 'evernote', import_id: runId(), group: { name: 'Evernote' } };
  const dry = await dryRun(api, base, notebooks);
  assert.equal(dry.notebooks, 2);
  assert.equal(dry.notes, 4);
  const done = await runImport(api, base, notebooks, uploads, { room: dry.room });
  assert.equal(done.notes, 4);
  assert.equal(done.files, 4);
  assert.deepEqual([done.pictures, done.pdfs], [2, 2], 'counted apart by their type');
  const { groups, notebooks: made } = (await ben('GET', '/api/notebooks')).data;
  assert.deepEqual(groups.map((group) => group.name).sort(), ['Holidays', 'Work']);
  assert.deepEqual(made.filter((nb) => !nb.is_inbox).map((nb) => nb.name).sort(), ['Meetings', 'Travel']);
  const all = (await ben('GET', '/api/notes?sort=title')).data.notes;
  const meeting = all.find((note) => note.title === 'Team meeting');
  const full = (await ben('GET', `/api/notes/${meeting.id}`)).data;
  assert.match(full.body, /\[agenda\.pdf\]\(api\/note-files\/\d+\)/);
  assert.doesNotMatch(full.body, /import-file:/);
  assert.equal(full.created_at, '2024-01-10T09:30:00.000Z');
});

const LABELS = { property: 'Property', value: 'Value', archived: 'Archived' };
const chosen = (name) => new File([fs.readFileSync(path.join(FIXTURES, name))], name);
const groupsAndBooks = async (who) => {
  const { groups, notebooks } = (await who('GET', '/api/notebooks')).data;
  return { groups: groups.map((group) => group.name).sort(), notebooks: notebooks.filter((nb) => !nb.is_inbox) };
};

test('An Obsidian vault comes in: its folders as groups and notebooks, properties, tags, dates and files', { skip }, async () => {
  const cleo = await person('obscleo');
  const api = apiFor(cleo);
  const found = await readMarkdownFolder(await expandFiles([chosen('obsidian-vault.zip')]), { app: 'obsidian', labels: { ...LABELS, notebook: 'Obsidian' } });
  const base = { source: 'obsidian', import_id: runId() };
  const dry = await dryRun(api, base, found.notebooks);
  assert.deepEqual([dry.notebooks, dry.notes, dry.limits], [4, 6, null]);
  const done = await runImport(api, base, found.notebooks, found.uploads, { room: dry.room });
  assert.deepEqual(done, { notebooks: 4, notes: 6, skipped: 0, files: 3, pictures: 2, pdfs: 1, filesFailed: 0, filesOver: 0 });

  const { groups, notebooks } = await groupsAndBooks(cleo);
  assert.deepEqual(groups, ['Garden Vault', 'Projects']);
  assert.deepEqual(notebooks.map((nb) => nb.name).sort(), ['Clients', 'Daily', 'Garden Vault', 'Projects']);
  const all = (await cleo('GET', '/api/notes?sort=title')).data.notes;
  const welcome = (await cleo('GET', `/api/notes/${all.find((note) => note.title === 'Welcome to the garden').id}`)).data;
  assert.match(welcome.body, /^# Welcome to the garden\n\n\| Property \| Value \|\n\| --- \| --- \|\n\| status \| growing \|\n\nThis vault/);
  assert.match(welcome.body, /!\[map\.png\]\(api\/note-files\/\d+\)/);
  assert.doesNotMatch(welcome.body, /import-file:/);
  assert.equal(welcome.created_at, '2025-03-01T09:30:00.000Z');
  assert.deepEqual(welcome.tags.map((tag) => tag.name ?? tag).sort(), ['garden', 'garden/plan', 'idea', 'start']);
  const website = (await cleo('GET', `/api/notes/${all.find((note) => note.title === 'Website').id}`)).data;
  assert.match(website.body, /\[brief\.pdf\]\(api\/note-files\/\d+\)/);
  assert.match(website.body, /!\[sketch\]\(api\/note-files\/\d+\)/);

  const again = await runImport(api, { ...base, import_id: runId() }, found.notebooks, found.uploads, { room: dry.room });
  assert.deepEqual(again, { notebooks: 0, notes: 0, skipped: 6, files: 0, pictures: 0, pdfs: 0, filesFailed: 0, filesOver: 0 });
});

test('A Notion export in parts comes in: pages, databases as notebooks with their rows’ properties, files', { skip }, async () => {
  const dana = await person('notiondana');
  const api = apiFor(dana);
  const found = await readNotion(await expandFiles([chosen('notion-export.zip')], { nested: true }), { labels: { ...LABELS, notebook: 'Notion' } });
  const base = { source: 'notion', import_id: runId() };
  const dry = await dryRun(api, base, found.notebooks);
  assert.deepEqual([dry.notebooks, dry.notes], [5, 8]);
  const done = await runImport(api, base, found.notebooks, found.uploads, { room: dry.room });
  assert.deepEqual(done, { notebooks: 5, notes: 8, skipped: 0, files: 2, pictures: 1, pdfs: 1, filesFailed: 0, filesOver: 0 });

  const { groups, notebooks } = await groupsAndBooks(dana);
  assert.deepEqual(groups, ['Home', 'Notion']);
  assert.deepEqual(notebooks.map((nb) => nb.name).sort(), ['Home', 'Notion', 'Reading list', 'Tasks', 'Trip plan']);
  const all = (await dana('GET', '/api/notes?sort=title')).data.notes;
  const orbit = (await dana('GET', `/api/notes/${all.find((note) => note.title === 'The Long Orbit').id}`)).data;
  assert.match(orbit.body, /^# The Long Orbit\n\n\| Property \| Value \|\n\| --- \| --- \|\n\| Author \| R\. Vale \|/);
  assert.deepEqual(orbit.tags.map((tag) => tag.name ?? tag).sort(), ['sci-fi', 'space']);
  const trip = (await dana('GET', `/api/notes/${all.find((note) => note.title === 'Trip plan').id}`)).data;
  assert.match(trip.body, /!\[Untitled\]\(api\/note-files\/\d+\)\n\n\[tickets\.pdf\]\(api\/note-files\/\d+\)/);
  assert.match(trip.body, /^# Trip plan\n\n> \*\*Before leaving\*\*/);
  const files = (await dana('GET', `/api/notes/${trip.id}/files`)).data;
  assert.equal((files.files ?? files).length, 2);
});
