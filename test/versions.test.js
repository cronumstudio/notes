/**
 * A note's earlier versions (store.js keepVersion, listVersions) and what an assistant's rewrite
 * leaves of them (mcp-tools.js update_note).
 *
 *   npm test (node --test test/versions.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A database of its own, made when the server's modules are imported.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-versions-'));
Object.assign(process.env, { DATA_DIR, PLANS: '', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const platform = await import('../server/platform.js');
const { accounts } = platform;
const store = await import('../server/store.js');
const { TOOLS } = await import('../server/mcp-tools.js');

const tool = (name) => TOOLS.find((t) => t.name === name);
const marta = accounts.create({ username: 'marta', password: 'marta-secret-1', email: 'marta@example.com' });

test('An assistant rewriting a note right after its person wrote in it keeps what was there as a version', () => {
  const note = store.createNote(marta.id, { body: '# Plan\n\nbefore ten' });
  // Marta writes, and a minute later asks the assistant to reorder it: the same editing session.
  const written = store.updateNote(marta.id, note.id, { body: '# Plan\n\nbefore ten\n\nwhat Marta wrote at 10:05', baseVersion: note.version });
  const before = store.listVersions(marta.id, note.id).length;
  tool('update_note').handler(marta, { note_id: note.id, text: '# Plan\n\nreordered by the assistant', version: written.version });
  const versions = store.listVersions(marta.id, note.id);
  assert.equal(versions.length, before + 1, 'one version more');
  assert.equal(store.getVersion(marta.id, versions[0].id).body, '# Plan\n\nbefore ten\n\nwhat Marta wrote at 10:05',
    'the newest version is the text the rewrite replaced');

  // A section rewritten, the same.
  tool('update_note').handler(marta, { note_id: note.id, section: 'Plan', text: 'the assistant again' });
  assert.equal(store.listVersions(marta.id, note.id).length, before + 2);
});

test('A note’s versions come a page at a time, newest first, and saying whether there are more', () => {
  const { db } = platform;
  const note = store.createNote(marta.id, { body: '# Diary\n\nday 0' });
  // 150 sessions, one a minute, today: as many as a long day of saves by turns would leave.
  const start = Date.now() - 150 * 60_000;
  const insert = db.prepare('INSERT INTO note_versions (note_id, version, body, edited_by, created_at) VALUES (?, ?, ?, ?, ?)');
  for (let i = 0; i < 150; i++) insert.run(note.id, i + 1, `# Diary\n\nday ${i}`, marta.id, new Date(start + i * 60_000).toISOString());
  const first = store.listVersions(marta.id, note.id, { page: true });
  assert.equal(first.versions.length, store.VERSIONS_PAGE);
  assert.equal(first.has_more, true);
  assert.ok(first.versions[0].created_at > first.versions.at(-1).created_at, 'newest first');
  const second = store.listVersions(marta.id, note.id, { page: true, before: first.versions.at(-1).id });
  assert.equal(second.versions.length, 150 - store.VERSIONS_PAGE);
  assert.equal(second.has_more, false);
  assert.ok(second.versions.every((v) => !first.versions.some((f) => f.id === v.id)), 'the next page, none repeated');
});

test('Past the newest ones, a note keeps one version a day: versions don’t grow without end', () => {
  const { db } = platform;
  const note = store.createNote(marta.id, { body: '# Log\n\nstart' });
  const insert = db.prepare('INSERT INTO note_versions (note_id, version, body, edited_by, created_at) VALUES (?, ?, ?, ?, ?)');
  // A year ago, ten sessions a day for 30 days; then today's.
  const yearAgo = Date.parse('2025-11-01T08:00:00.000Z');
  let v = 0;
  for (let day = 0; day < 30; day++) {
    for (let s = 0; s < 10; s++) insert.run(note.id, ++v, `# Log\n\n${day}.${s}`, marta.id, new Date(yearAgo + day * 86_400_000 + s * 3_600_000).toISOString());
  }
  // A new session by someone else keeps a version, and with it the thinning runs.
  const leo = accounts.create({ username: 'leo', password: 'leo-secret-1', email: 'leo@example.com' });
  const book = store.createNotebook(marta.id, { name: 'Shared log' });
  db.prepare('UPDATE notes SET notebook_id = ? WHERE id = ?').run(book.id, note.id);
  db.prepare("INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'edit', 1, ?)")
    .run(book.id, leo.id, new Date().toISOString());
  const current = store.getNote(leo.id, note.id);
  store.updateNote(leo.id, note.id, { body: '# Log\n\nLeo’s turn', baseVersion: current.version });
  const kept = db.prepare('SELECT created_at, body FROM note_versions WHERE note_id = ? ORDER BY created_at').all(note.id);
  assert.ok(kept.length <= store.VERSIONS_KEPT + 30, `${kept.length} versions kept`);
  const days = new Set(kept.map((k) => k.created_at.slice(0, 10)));
  assert.equal(days.size, 31, 'every day it was written still has a version');
  // Of each day past the newest ones, the last of that day is the one kept.
  const firstDay = kept.filter((k) => k.created_at.startsWith('2025-11-01'));
  assert.equal(firstDay.at(-1).body, '# Log\n\n0.9');
});

test('A word of one letter is a word, not the start of every word with it', () => {
  store.createNote(marta.id, { body: '# Plan B\n\nplanning with a p in it' });
  const one = store.searchNotes(marta.id, 'p');
  assert.ok(one.length >= 1 && one.every((n) => /\bp\b/i.test(n.snippet.replace(/[\u0002\u0003]/g, ''))), JSON.stringify(one.map((n) => n.snippet)));
  assert.ok(store.searchNotes(marta.id, 'pl').some((n) => n.title === 'Plan B'), 'two letters are a start');
});
