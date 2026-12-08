/**
 * Notes' migrations over a database that already has data, as production's will: the real
 * MIGRATIONS (server/migrations.js), up to one version, then the rest. In memory, with the
 * suite's own `users` as it is by then.
 *
 *   npm test (node --test test/migrations.test.js for this alone)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { wrapDatabase } from '../server/suite/db.js';
import { migrate } from '../server/suite/migrate.js';
import { MIGRATIONS } from '../server/migrations.js';

const quiet = () => {};

test('migration 5 brings the invitations by email still waiting under their address, and leaves accepted shares alone', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const database = wrapDatabase(db);
  // The suite's accounts exist on any database that has shares (its schema runs after Notes').
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, email TEXT)');
  migrate(database, MIGRATIONS.slice(0, 4), { scope: 'notes', log: quiet });

  const at = '2026-10-01T10:00:00.000Z';
  db.exec(`
    INSERT INTO users (id, username, email) VALUES (1, 'eva', 'eva@example.com'), (2, 'leo', 'Leo@Example.com'),
      (3, 'max', 'max@example.com'), (4, 'sin', NULL);
    INSERT INTO notebooks (id, owner_id, name, created_at, updated_at) VALUES (10, 1, 'Trip', '${at}', '${at}');
    INSERT INTO notes_groups (id, user_id, name, created_at) VALUES (20, 1, 'Home', '${at}');
    INSERT INTO notes (id, notebook_id, number, title, body, created_at, updated_at) VALUES (30, 10, 1, 'Plan', '# Plan', '${at}', '${at}');
    -- Waiting, to an account with an email: one of each kind.
    INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, invited_by, created_at) VALUES (10, 2, 'view', 0, 1, '${at}');
    INSERT INTO notes_group_shares (group_id, user_id, permission, accepted, invited_by, created_at) VALUES (20, 2, 'edit', 0, NULL, '${at}');
    INSERT INTO notes_note_shares (note_id, user_id, permission, accepted, invited_by, created_at) VALUES (30, 2, 'edit', 0, 1, '${at}');
    -- Accepted: they stay shares, and nothing waits for them.
    INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, invited_by, created_at) VALUES (10, 3, 'edit', 1, 1, '${at}');
    INSERT INTO notes_group_shares (group_id, user_id, permission, accepted, invited_by, created_at) VALUES (20, 3, 'view', 1, 1, '${at}');
    -- Waiting, to an account with no email: no address to wait under.
    INSERT INTO notes_note_shares (note_id, user_id, permission, accepted, invited_by, created_at) VALUES (30, 4, 'view', 0, 1, '${at}');
  `);
  const shares = () => ['notebook_shares', 'notes_group_shares', 'notes_note_shares']
    .map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY user_id`).all());
  const before = JSON.stringify(shares());

  assert.deepEqual(migrate(database, MIGRATIONS.slice(0, 5), { scope: 'notes', log: quiet }), [5]);
  const waiting = db.prepare(`SELECT notebook_id, group_id, note_id, email, permission, invited_by, created_at
    FROM notes_address_offers ORDER BY id`).all().map((row) => ({ ...row }));
  assert.deepEqual(waiting, [
    { notebook_id: 10, group_id: null, note_id: null, email: 'leo@example.com', permission: 'view', invited_by: 1, created_at: at },
    { notebook_id: null, group_id: 20, note_id: null, email: 'leo@example.com', permission: 'edit', invited_by: 1, created_at: at },
    { notebook_id: null, group_id: null, note_id: 30, email: 'leo@example.com', permission: 'edit', invited_by: 1, created_at: at },
  ], 'one row per offer still waiting, under the lower-cased address, made by the thing’s owner');
  assert.equal(JSON.stringify(shares()), before, 'the shares themselves, accepted or not, are as they were');
  assert.deepEqual(migrate(database, MIGRATIONS.slice(0, 5), { scope: 'notes', log: quiet }), [], 'and it runs once');
  db.close();
});

test('migration 5 on a new database, before the suite has its users: the table, and nothing to bring', () => {
  const db = new DatabaseSync(':memory:');
  const database = wrapDatabase(db);
  assert.deepEqual(migrate(database, MIGRATIONS, { scope: 'notes', log: quiet }), MIGRATIONS.map((m) => m.version));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes_address_offers').get().n, 0);
  db.close();
});

test('migration 7 adds who gave a notebook away and since when it is its owner’s, empty on the notebooks there were', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const database = wrapDatabase(db);
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, email TEXT)');
  migrate(database, MIGRATIONS.slice(0, 6), { scope: 'notes', log: quiet });
  const at = '2026-10-01T10:00:00.000Z';
  db.exec(`INSERT INTO users (id, username) VALUES (1, 'eva'), (2, 'leo');
    INSERT INTO notebooks (id, owner_id, name, created_at, updated_at) VALUES (10, 1, 'Trip', '${at}', '${at}');`);
  assert.deepEqual(migrate(database, MIGRATIONS.slice(0, 7), { scope: 'notes', log: quiet }), [7]);
  assert.deepEqual({ ...db.prepare('SELECT given_by, owner_since FROM notebooks WHERE id = 10').get() }, { given_by: null, owner_since: null },
    'nobody gave it, and it has always been its owner’s');
  db.exec('UPDATE notebooks SET given_by = 2 WHERE id = 10; DELETE FROM users WHERE id = 2;');
  assert.equal(db.prepare('SELECT given_by FROM notebooks WHERE id = 10').get().given_by, null, 'the giver gone, it empties');
  db.close();
});

test('migration 8 marks no file as replaced', () => {
  const db = new DatabaseSync(':memory:');
  const database = wrapDatabase(db);
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, email TEXT)');
  migrate(database, MIGRATIONS.slice(0, 7), { scope: 'notes', log: quiet });
  assert.deepEqual(migrate(database, MIGRATIONS.slice(0, 8), { scope: 'notes', log: quiet }), [8]);
  assert.ok(db.prepare('PRAGMA table_info(note_files)').all().some((c) => c.name === 'replaced_at'));
  db.close();
});

test('migrations 10 to 13 over a database with data: when a version was kept, an index, offers that outlive their maker, shares picked by id', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const database = wrapDatabase(db);
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, email TEXT)');
  migrate(database, MIGRATIONS.slice(0, 9), { scope: 'notes', log: quiet });
  const at = '2026-10-01T10:00:00.000Z';
  db.exec(`
    INSERT INTO users (id, username, email) VALUES (1, 'eva', 'eva@example.com'), (2, 'leo', 'leo@example.com'), (3, 'max', 'max@example.com');
    INSERT INTO notebooks (id, owner_id, name, created_at, updated_at) VALUES (10, 1, 'Trip', '${at}', '${at}'), (11, 2, 'Leo''s', '${at}', '${at}');
    INSERT INTO notes_groups (id, user_id, name, created_at) VALUES (20, 1, 'Home', '${at}');
    INSERT INTO notes (id, notebook_id, number, title, body, created_at, updated_at) VALUES (30, 10, 1, 'Plan', '# Plan', '${at}', '${at}');
    INSERT INTO note_versions (id, note_id, version, body, created_at) VALUES (40, 30, 1, '# Old', '2026-09-01T10:00:00.000Z');
    -- Offers by address: one per kind, made by their owner; one whose maker isn't its owner any more.
    INSERT INTO notes_address_offers (id, notebook_id, email, permission, invited_by, created_at) VALUES (50, 10, 'nobody@example.com', 'view', 1, '${at}');
    INSERT INTO notes_address_offers (id, group_id, email, permission, invited_by, created_at) VALUES (51, 20, 'nobody@example.com', 'edit', 1, '${at}');
    INSERT INTO notes_address_offers (id, note_id, email, permission, invited_by, created_at) VALUES (52, 30, 'max@example.com', 'edit', 1, '${at}');
    INSERT INTO notes_address_offers (id, notebook_id, email, permission, invited_by, created_at) VALUES (53, 11, 'nobody@example.com', 'view', 1, '${at}');
    -- Waiting: Leo picked (no offer by address for him), Max behind the note's offer by address; Leo accepted the group.
    INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, invited_by, created_at) VALUES (10, 2, 'edit', 0, 1, '${at}');
    INSERT INTO notes_note_shares (note_id, user_id, permission, accepted, invited_by, created_at) VALUES (30, 3, 'edit', 0, 1, '${at}');
    INSERT INTO notes_group_shares (group_id, user_id, permission, accepted, invited_by, created_at) VALUES (20, 2, 'view', 1, 1, '${at}');
  `);
  assert.deepEqual(migrate(database, MIGRATIONS.slice(0, 13), { scope: 'notes', log: quiet }), [10, 11, 12, 13]);
  assert.equal(db.prepare('SELECT kept_at FROM note_versions WHERE id = 40').get().kept_at, '2026-09-01T10:00:00.000Z', 'kept when its text was');
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_notes_notebook_groups_notebook'").get());
  const offers = () => db.prepare('SELECT id, notebook_id, group_id, note_id, email, permission, owner_id, invited_by, created_at FROM notes_address_offers ORDER BY id')
    .all().map((row) => ({ ...row }));
  assert.deepEqual(offers().map((o) => [o.id, o.owner_id, o.invited_by]), [[50, 1, 1], [51, 1, 1], [52, 1, 1], [53, 2, 1]],
    'each kept with its id, whose it is from its thing, who typed it as it was');
  assert.deepEqual(offers()[0], { id: 50, notebook_id: 10, group_id: null, note_id: null, email: 'nobody@example.com', permission: 'view', owner_id: 1, invited_by: 1, created_at: at });
  for (const name of ['notebook', 'group', 'note', 'email', 'owner', 'invited_by']) {
    assert.ok(db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(`idx_notes_address_offers_${name}`), name);
  }
  assert.throws(() => db.exec(`INSERT INTO notes_address_offers (notebook_id, email, permission, owner_id, created_at) VALUES (10, 'NOBODY@example.com', 'edit', 1, '${at}')`),
    /UNIQUE/, 'one offer per thing and address, any case');
  // Their maker's account gone: the offer stays, nobody's typing; with its owner's, it goes.
  db.exec('UPDATE notebooks SET owner_id = 2 WHERE id = 10; UPDATE notes_address_offers SET owner_id = 2 WHERE id = 50;');
  db.exec('DELETE FROM notes_group_shares; DELETE FROM notes_groups; DELETE FROM notes_note_shares; DELETE FROM notes; DELETE FROM users WHERE id = 1');
  assert.deepEqual(offers().map((o) => [o.id, o.owner_id, o.invited_by]), [[50, 2, null], [53, 2, null]]);
  assert.deepEqual(db.prepare('SELECT notebook_id, user_id, by_id FROM notebook_shares').all().map((r) => [r.notebook_id, r.user_id, r.by_id]), [[10, 2, 1]],
    'Leo, waiting with no offer to his address, was picked');
  db.close();
});

test('migration 13’s backfill: behind an offer by address it is 0, and accepted rows are 0', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const database = wrapDatabase(db);
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, email TEXT)');
  migrate(database, MIGRATIONS.slice(0, 12), { scope: 'notes', log: quiet });
  const at = '2026-10-01T10:00:00.000Z';
  db.exec(`
    INSERT INTO users (id, username, email) VALUES (1, 'eva', 'eva@example.com'), (2, 'leo', 'Leo@Example.com'), (3, 'max', 'max@example.com');
    INSERT INTO notebooks (id, owner_id, name, created_at, updated_at) VALUES (10, 1, 'Trip', '${at}', '${at}');
    INSERT INTO notes_address_offers (notebook_id, email, permission, owner_id, invited_by, created_at) VALUES (10, 'leo@example.com', 'view', 1, 1, '${at}');
    INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, invited_by, created_at) VALUES (10, 2, 'view', 0, 1, '${at}'), (10, 3, 'edit', 1, 1, '${at}');
  `);
  assert.deepEqual(migrate(database, MIGRATIONS.slice(0, 13), { scope: 'notes', log: quiet }), [13]);
  assert.deepEqual(db.prepare('SELECT user_id, by_id FROM notebook_shares ORDER BY user_id').all().map((r) => [r.user_id, r.by_id]), [[2, 0], [3, 0]]);
  db.close();
});

test('migration 14 drops notebooks.settings over a database with data: every row, and every row that points at one, as it was', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const database = wrapDatabase(db);
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, email TEXT)');
  migrate(database, MIGRATIONS.slice(0, 13), { scope: 'notes', log: quiet });
  const at = '2026-10-01T10:00:00.000Z';
  db.exec(`
    INSERT INTO users (id, username, email) VALUES (1, 'eva', 'eva@example.com'), (2, 'leo', 'leo@example.com');
    INSERT INTO notebooks (id, owner_id, name, color, icon, is_inbox, sort_order, next_note_number, settings, created_at, updated_at, deleted_at, given_by, owner_since)
      VALUES (10, 1, '', NULL, NULL, 1, -1, 2, '{}', '${at}', '${at}', NULL, NULL, NULL),
        (11, 1, 'Trip', '#2563EB', 'T', 0, 1, 3, '{"kept":1}', '${at}', '${at}', NULL, 2, '${at}'),
        (12, 2, 'Old', NULL, NULL, 0, 2, 2, '{}', '${at}', '${at}', '${at}', NULL, NULL);
    INSERT INTO notes (id, notebook_id, number, title, body, created_by, created_at, updated_at, deleted_at) VALUES
      (30, 10, 1, 'Inbox note', '# Inbox note', 1, '${at}', '${at}', NULL),
      (31, 11, 1, 'Flights', '# Flights', 1, '${at}', '${at}', NULL),
      (32, 11, 2, 'Hotel', '# Hotel\n\nA kayak by the lake', 2, '${at}', '${at}', NULL),
      (33, 12, 1, 'Gone', '# Gone', 2, '${at}', '${at}', '${at}');
    INSERT INTO notebook_shares (notebook_id, user_id, permission, accepted, invited_by, created_at) VALUES (11, 2, 'edit', 1, 1, '${at}');
    INSERT INTO notes_groups (id, user_id, name, created_at) VALUES (20, 1, 'Home', '${at}');
    INSERT INTO notes_notebook_groups (user_id, notebook_id, group_id) VALUES (1, 11, 20), (2, 11, 20);
    INSERT INTO tags (id, user_id, name) VALUES (40, 1, 'travel');
    INSERT INTO note_tags (note_id, tag_id) VALUES (31, 40), (32, 40);
    INSERT INTO note_versions (id, note_id, version, body, created_at, kept_at) VALUES (50, 31, 1, '# Flight', '${at}', '${at}');
    INSERT INTO note_files (id, note_id, path, name, mime, size, user_id, created_at) VALUES (60, 32, '1/lake.jpg', 'lake.jpg', 'image/jpeg', 10, 2, '${at}');
    INSERT INTO notes_note_shares (note_id, user_id, permission, accepted, invited_by, created_at) VALUES (30, 2, 'view', 0, 1, '${at}');
    INSERT INTO notes_address_offers (id, notebook_id, email, permission, owner_id, invited_by, created_at) VALUES (70, 11, 'ana@example.com', 'view', 1, 1, '${at}');
  `);
  const rows = (table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => ({ ...row }));
  const pointing = ['notes', 'notebook_shares', 'notes_notebook_groups', 'note_tags', 'note_versions', 'note_files',
    'notes_note_shares', 'notes_address_offers'];
  const before = Object.fromEntries(['notebooks', ...pointing].map((table) => [table, rows(table)]));

  // 14 and whatever came after it.
  assert.deepEqual(migrate(database, MIGRATIONS, { scope: 'notes', log: quiet }), MIGRATIONS.map((m) => m.version).filter((v) => v >= 14));
  assert.ok(!database.columnsOf('notebooks').includes('settings'));
  assert.deepEqual(rows('notebooks'), before.notebooks.map(({ settings, ...row }) => row), 'each notebook, every other column as it was');
  for (const table of pointing) assert.deepEqual(rows(table), before[table], table);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(db.prepare("SELECT rowid FROM notes_fts WHERE notes_fts MATCH 'kayak'").get()?.rowid, 32, 'the search index as it was');
  // A notebook is made without it, and one deleted for good still takes what is its with it.
  db.exec(`INSERT INTO notebooks (owner_id, name, created_at, updated_at) VALUES (1, 'New', '${at}', '${at}')`);
  db.exec('DELETE FROM notebooks WHERE id = 11');
  for (const table of ['notes', 'notebook_shares', 'notes_notebook_groups', 'notes_address_offers']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE notebook_id = 11`).get().n, 0, table);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM note_tags').get().n, 0, 'nor the tags of its notes');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 2, 'the other notebooks’ notes stay');
  assert.deepEqual(migrate(database, MIGRATIONS, { scope: 'notes', log: quiet }), [], 'and it runs once');
  db.close();
});
