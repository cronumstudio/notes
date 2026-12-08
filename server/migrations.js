/**
 * Notes' schema as numbered migrations (suite/migrate.js): each one runs once,
 * in order, in its own transaction, and is recorded in schema_migrations. The
 * suite's own tables (users, sessions, tokens, OAuth…) come after them
 * (suite/schema.js, run by platform.js), so the references to users(id) below
 * point at a table created a moment later: SQLite checks them on writing.
 *
 * A migration that has been applied is never edited: every change is a new
 * number.
 *
 * Dates are ISO 8601 with a zone (…Z): JavaScript reads them in the browser and
 * in the MCP without guessing which timezone they were written in.
 */
import { ensureColumn } from './suite/migrate.js';

export const MIGRATIONS = [
  {
    version: 1,
    name: 'baseline',
    up(d) {
      d.exec(`
-- A named group of notes, and what is shared. Each person has one Inbox
-- (is_inbox, no name: each language gives it one), made on first use.
CREATE TABLE notebooks (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name             TEXT NOT NULL DEFAULT '',
  color            TEXT,
  icon             TEXT,
  is_inbox         INTEGER NOT NULL DEFAULT 0,
  sort_order       INTEGER NOT NULL DEFAULT 0,
  next_note_number INTEGER NOT NULL DEFAULT 1,
  settings         TEXT NOT NULL DEFAULT '{}',
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  -- A deleted notebook takes its notes to the trash with the same date, so
  -- restoring it brings back exactly those.
  deleted_at       TEXT
);
CREATE INDEX idx_notebooks_owner ON notebooks(owner_id, deleted_at);

-- Someone else's access to a notebook: an invitation until accepted.
CREATE TABLE notebook_shares (
  notebook_id INTEGER NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission  TEXT NOT NULL CHECK (permission IN ('view', 'edit')),
  accepted    INTEGER NOT NULL DEFAULT 0,
  invited_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (notebook_id, user_id)
);
CREATE INDEX idx_notebook_shares_user ON notebook_shares(user_id);

-- A note is Markdown. Its title is its first line, worked out on every save
-- and kept here for lists and search; "number" is its #n in the notebook.
-- "version" grows with every save: a save that started from an older one is
-- a conflict, never a silent overwrite.
CREATE TABLE notes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  notebook_id INTEGER NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  number      INTEGER NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  body        TEXT NOT NULL DEFAULT '',
  version     INTEGER NOT NULL DEFAULT 1,
  pinned      INTEGER NOT NULL DEFAULT 0,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  daily_date  TEXT,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  client_ref  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT,
  deleted_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (notebook_id, number),
  UNIQUE (created_by, client_ref)
);
CREATE INDEX idx_notes_notebook ON notes(notebook_id, deleted_at, updated_at);

-- Tags are personal: each person tags notes for themselves, also in
-- notebooks shared with them, and nobody else sees those tags.
CREATE TABLE tags (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name    TEXT NOT NULL COLLATE NOCASE,
  color   TEXT,
  UNIQUE (user_id, name)
);

CREATE TABLE note_tags (
  note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (note_id, tag_id)
);
CREATE INDEX idx_note_tags_tag ON note_tags(tag_id);

-- Earlier states of a note: the text as it was when an editing session
-- ended. The current text is never here.
CREATE TABLE note_versions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id    INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  version    INTEGER NOT NULL,
  body       TEXT NOT NULL,
  edited_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_note_versions_note ON note_versions(note_id, created_at);

-- Attachments (images and PDF), stored by the suite's uploads.
CREATE TABLE note_files (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id    INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  path       TEXT NOT NULL,
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX idx_note_files_note ON note_files(note_id);

-- A person's own templates; the built-in ones live in the catalogs.
CREATE TABLE templates (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Full-text search over titles and bodies, accents ignored, kept in step with
-- notes by the triggers below (the usual external-content pattern). A copy
-- imported into notes is indexed by the same triggers.
CREATE VIRTUAL TABLE notes_fts USING fts5(
  title, body, content = 'notes', content_rowid = 'id', tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER notes_fts_insert AFTER INSERT ON notes BEGIN
  INSERT INTO notes_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;
CREATE TRIGGER notes_fts_delete AFTER DELETE ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
END;
CREATE TRIGGER notes_fts_update AFTER UPDATE OF title, body ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
  INSERT INTO notes_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;
`);
    },
  },
  {
    version: 2,
    name: 'notes_templates',
    // In Cronum Work every module's tables live in one database: a table a module
    // creates carries its name (suite-core CONVENTIONS.md §9.1). The baseline's
    // `templates` was still empty when templates came (0.20.0).
    up(d) {
      d.exec('ALTER TABLE templates RENAME TO notes_templates');
    },
  },
  {
    version: 3,
    name: 'notes_groups',
    // Groups of notebooks, one level, as Tasks' groups of lists (0.26.0).
    up(d) {
      d.exec(`
-- A person's own group of notebooks (Work, Home…): nobody else sees it.
CREATE TABLE notes_groups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  color      TEXT,
  icon       TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_notes_groups_user ON notes_groups(user_id, sort_order);

-- Where a person keeps a notebook, theirs or one shared with them. Without a
-- row it is in no group; a group deleted takes its rows, never its notebooks.
CREATE TABLE notes_notebook_groups (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notebook_id INTEGER NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  group_id    INTEGER NOT NULL REFERENCES notes_groups(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, notebook_id)
);
CREATE INDEX idx_notes_notebook_groups_group ON notes_notebook_groups(group_id);
`);
    },
  },
  {
    version: 4,
    name: 'notes_group_and_note_shares',
    // A group and a single note are shared too, as a notebook is (0.28.0).
    up(d) {
      d.exec(`
-- Someone else's access to a group: every notebook its owner keeps in it, now
-- and later. An invitation until accepted.
CREATE TABLE notes_group_shares (
  group_id    INTEGER NOT NULL REFERENCES notes_groups(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission  TEXT NOT NULL CHECK (permission IN ('view', 'edit')),
  accepted    INTEGER NOT NULL DEFAULT 0,
  invited_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX idx_notes_group_shares_user ON notes_group_shares(user_id);

-- Someone else's access to one note (with its files and versions), wherever
-- it moves. An invitation until accepted.
CREATE TABLE notes_note_shares (
  note_id     INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission  TEXT NOT NULL CHECK (permission IN ('view', 'edit')),
  accepted    INTEGER NOT NULL DEFAULT 0,
  invited_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (note_id, user_id)
);
CREATE INDEX idx_notes_note_shares_user ON notes_note_shares(user_id);
`);
    },
  },
  {
    version: 5,
    name: 'notes_address_offers',
    // A notebook, a group or a note offered by email waits under the address it went to
    // (store.js, offers by address), whether an account has it or not: its owner sees the same
    // pending row either way, and whoever signs up with that address later finds the
    // invitation. Until then an offer to an address nobody had left nothing behind, so the
    // owner's list told which addresses have an account (0.75.1).
    up(d) {
      d.exec(`
-- One row per offer still waiting: exactly one of the three things, the address, and its
-- owner, who made it.
CREATE TABLE notes_address_offers (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  notebook_id INTEGER REFERENCES notebooks(id) ON DELETE CASCADE,
  group_id    INTEGER REFERENCES notes_groups(id) ON DELETE CASCADE,
  note_id     INTEGER REFERENCES notes(id) ON DELETE CASCADE,
  email       TEXT NOT NULL COLLATE NOCASE,
  permission  TEXT NOT NULL CHECK (permission IN ('view', 'edit')),
  invited_by  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL,
  CHECK ((notebook_id IS NOT NULL) + (group_id IS NOT NULL) + (note_id IS NOT NULL) = 1)
);
CREATE UNIQUE INDEX idx_notes_address_offers_notebook ON notes_address_offers(notebook_id, email) WHERE notebook_id IS NOT NULL;
CREATE UNIQUE INDEX idx_notes_address_offers_group ON notes_address_offers(group_id, email) WHERE group_id IS NOT NULL;
CREATE UNIQUE INDEX idx_notes_address_offers_note ON notes_address_offers(note_id, email) WHERE note_id IS NOT NULL;
CREATE INDEX idx_notes_address_offers_email ON notes_address_offers(email);
`);
      // The offers to accounts still waiting go there too, so they all look alike. On a new
      // database the suite's users come after these migrations, and there is nothing to bring.
      if (!d.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'")) return;
      const kinds = [
        ['notebook_shares', 'notebook_id', 'JOIN notebooks t ON t.id = s.notebook_id', 't.owner_id'],
        ['notes_group_shares', 'group_id', 'JOIN notes_groups t ON t.id = s.group_id', 't.user_id'],
        ['notes_note_shares', 'note_id', 'JOIN notes n ON n.id = s.note_id JOIN notebooks t ON t.id = n.notebook_id', 't.owner_id'],
      ];
      for (const [table, column, join, owner] of kinds) {
        d.exec(`INSERT OR IGNORE INTO notes_address_offers (${column}, email, permission, invited_by, created_at)
          SELECT s.${column}, lower(u.email), s.permission, ${owner}, s.created_at FROM ${table} s ${join}
          JOIN users u ON u.id = s.user_id
          WHERE s.accepted = 0 AND u.email IS NOT NULL AND u.email <> ''`);
      }
    },
  },
  {
    version: 6,
    name: 'public-link',
    up(d) {
      // A note's public page (public-page.js): whoever has the link reads it, without an account.
      // The token is the link; NULL is no page. Turned off and on again, it is a new one.
      ensureColumn(d, 'notes', 'public_token', 'public_token TEXT');
      ensureColumn(d, 'notes', 'public_since', 'public_since TEXT');
      d.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_public ON notes(public_token) WHERE public_token IS NOT NULL');
    },
  },
  {
    version: 7,
    name: 'notebook-given-by',
    up(d) {
      // Who gave a notebook to a group someone else owns (store.js giveNotebookToGroup): its first
      // heir when that owner goes (handOverSharedNotebooks). NULL for every other notebook.
      ensureColumn(d, 'notebooks', 'given_by', 'given_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
      // Since when it is its owner's, when it passed to them from someone else (given, or handed
      // over): their plan's days of history and trash count from then (store.js sweep). NULL for
      // a notebook its owner made.
      ensureColumn(d, 'notebooks', 'owner_since', 'owner_since TEXT');
    },
  },
  {
    version: 8,
    name: 'note-file-replaced',
    up(d) {
      // A drawing's earlier copy, given up when it was drawn again (files.js replacedFile): out
      // of the note's Files, and gone in a sweep once neither its text nor a version names it.
      ensureColumn(d, 'note_files', 'replaced_at', 'replaced_at TEXT');
    },
  },
  {
    version: 9,
    name: 'person-indexes',
    // Indexes only (0.102.0). Names carry the module's
    // prefix: in Cronum Work an index name is one for the whole database.
    up(d) {
      d.exec(`
-- A list of notes (store.js listNotes), from the notebooks the person sees: their notes out of
-- the trash, pinned first, by the last save or the creation, read from the index alone.
CREATE INDEX IF NOT EXISTS idx_notes_list ON notes(notebook_id, deleted_at, pinned, updated_at, created_at);
-- A person's own templates, which every start of Notes asks for.
CREATE INDEX IF NOT EXISTS idx_notes_templates_user ON notes_templates(user_id);
-- The columns that name an account without being the way to it: an account deleted looks for
-- its rows in each (ON DELETE SET NULL or CASCADE), which without an index reads the whole table.
-- Only the rows that name someone are in them.
CREATE INDEX IF NOT EXISTS idx_notes_updated_by ON notes(updated_by) WHERE updated_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notes_deleted_by ON notes(deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_note_versions_edited_by ON note_versions(edited_by) WHERE edited_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_note_files_user ON note_files(user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notebooks_given_by ON notebooks(given_by) WHERE given_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notebook_shares_invited_by ON notebook_shares(invited_by) WHERE invited_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notes_group_shares_invited_by ON notes_group_shares(invited_by) WHERE invited_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notes_note_shares_invited_by ON notes_note_shares(invited_by) WHERE invited_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notes_address_offers_invited_by ON notes_address_offers(invited_by);
`);
    },
  },
  {
    version: 10,
    name: 'note-version-kept-at',
    up(d) {
      // When a version was kept, which its plan's days count from (store.js sweep): created_at is the
      // date of the text it keeps, and a note untouched for a month rewritten today lost the text it
      // had at the next sweep, on a plan that keeps 7 days. The versions
      // kept before count from their text's date, as they did.
      ensureColumn(d, 'note_versions', 'kept_at', 'kept_at TEXT');
      d.exec('UPDATE note_versions SET kept_at = created_at WHERE kept_at IS NULL');
    },
  },
  {
    version: 11,
    name: 'notebook-groups-notebook-index',
    up(d) {
      // Where each person keeps a notebook, by the notebook: a notebook deleted, handed over or given
      // looks for its rows here, which without it read the whole table.
      d.exec('CREATE INDEX IF NOT EXISTS idx_notes_notebook_groups_notebook ON notes_notebook_groups(notebook_id)');
    },
  },
  {
    version: 12,
    name: 'address-offers-outlive-their-maker',
    // An offer by email waits for whoever has the thing, also once it passed to an heir: `invited_by` went with its maker's account (ON DELETE
    // CASCADE), and the offers of a notebook handed over with them. Now `owner_id` is whose offer
    // it is —the thing's owner, which follows a hand-over— and `invited_by` who typed the address,
    // NULL once their account is gone: to anyone else it shows masked (sharing.js addressFor).
    // SQLite changes a column's constraint only by building the table again; nothing points at it.
    up(d) {
      d.exec(`
CREATE TABLE notes_address_offers_next (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  notebook_id INTEGER REFERENCES notebooks(id) ON DELETE CASCADE,
  group_id    INTEGER REFERENCES notes_groups(id) ON DELETE CASCADE,
  note_id     INTEGER REFERENCES notes(id) ON DELETE CASCADE,
  email       TEXT NOT NULL COLLATE NOCASE,
  permission  TEXT NOT NULL CHECK (permission IN ('view', 'edit')),
  owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,
  CHECK ((notebook_id IS NOT NULL) + (group_id IS NOT NULL) + (note_id IS NOT NULL) = 1)
);
`);
      // On a new database the suite's users come after these migrations: there is nothing to bring, and
      // SQLite can't write rows that point at a table not there yet.
      if (d.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'")) {
        d.exec(`
INSERT INTO notes_address_offers_next (id, notebook_id, group_id, note_id, email, permission, owner_id, invited_by, created_at)
  SELECT o.id, o.notebook_id, o.group_id, o.note_id, o.email, o.permission,
    COALESCE((SELECT nb.owner_id FROM notebooks nb WHERE nb.id = o.notebook_id),
      (SELECT g.user_id FROM notes_groups g WHERE g.id = o.group_id),
      (SELECT nb.owner_id FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE n.id = o.note_id),
      o.invited_by),
    o.invited_by, o.created_at
  FROM notes_address_offers o;
`);
      }
      d.exec(`
DROP TABLE notes_address_offers;
ALTER TABLE notes_address_offers_next RENAME TO notes_address_offers;
CREATE UNIQUE INDEX idx_notes_address_offers_notebook ON notes_address_offers(notebook_id, email) WHERE notebook_id IS NOT NULL;
CREATE UNIQUE INDEX idx_notes_address_offers_group ON notes_address_offers(group_id, email) WHERE group_id IS NOT NULL;
CREATE UNIQUE INDEX idx_notes_address_offers_note ON notes_address_offers(note_id, email) WHERE note_id IS NOT NULL;
CREATE INDEX idx_notes_address_offers_email ON notes_address_offers(email);
CREATE INDEX idx_notes_address_offers_owner ON notes_address_offers(owner_id);
CREATE INDEX idx_notes_address_offers_invited_by ON notes_address_offers(invited_by) WHERE invited_by IS NOT NULL;
`);
    },
  },
  {
    version: 13,
    name: 'shares-picked-by-id',
    // Whether an offer to an account was made by picking the person (1) or by typing an address
    // (0), for the engine's `byId` (suite-core sharing.js): picked, it shows by
    // name even with an offer by address to the same person waiting, and an offer by email to
    // someone who has it already waits under its address. Neither tells whose an address is.
    up(d) {
      for (const table of ['notebook_shares', 'notes_group_shares', 'notes_note_shares']) {
        ensureColumn(d, table, 'by_id', 'by_id INTEGER NOT NULL DEFAULT 0');
      }
      // The offers waiting with no offer by address to that account's email on that thing were made
      // by picking: an offer by email leaves one. Everything else, accepted or by address, is 0.
      if (!d.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'")) return;
      for (const [table, key] of [['notebook_shares', 'notebook_id'], ['notes_group_shares', 'group_id'], ['notes_note_shares', 'note_id']]) {
        d.exec(`UPDATE ${table} SET by_id = 1 WHERE accepted = 0 AND NOT EXISTS (
          SELECT 1 FROM notes_address_offers o JOIN users u ON u.id = ${table}.user_id
          WHERE o.${key} = ${table}.${key} AND o.email = u.email COLLATE NOCASE)`);
      }
    },
  },
  {
    version: 14,
    name: 'notebook-settings-dropped',
    // The baseline's `notebooks.settings` ('{}', for options a notebook never got): nothing ever
    // read or wrote it. No key, index, check or trigger names it, so SQLite drops it in place,
    // without building the table again: every row, and every row that points at one, stays as it
    // was. Copies made before still carry it (portable.js, `dropped`).
    up(d) {
      if (d.columnsOf('notebooks').includes('settings')) d.exec('ALTER TABLE notebooks DROP COLUMN settings');
    },
  },
  {
    version: 15,
    name: 'notes-import-refs',
    up(d) {
      // What an import from another app brought in (import.js), by its id there (`ref`): a notebook
      // seen again takes the new notes into the one it made, and a note seen again is not made
      // twice, even from the trash. One row per thing brought in: its note, its notebook, or, under
      // a ref starting with ":", the group a source's notebooks go in (":group") or one named after
      // an Evernote stack (":stack:<name>"). Each goes with what it points at, so a note purged
      // from the trash comes in again with the next import. The references are indexed for those
      // deletions, which look the rows up by them.
      d.exec(`
CREATE TABLE IF NOT EXISTS notes_import_refs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source      TEXT NOT NULL,
  ref         TEXT NOT NULL,
  group_id    INTEGER REFERENCES notes_groups(id) ON DELETE CASCADE,
  notebook_id INTEGER REFERENCES notebooks(id) ON DELETE CASCADE,
  note_id     INTEGER REFERENCES notes(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (user_id, source, ref)
);
CREATE INDEX IF NOT EXISTS idx_notes_import_refs_group ON notes_import_refs(group_id) WHERE group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notes_import_refs_notebook ON notes_import_refs(notebook_id) WHERE notebook_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notes_import_refs_note ON notes_import_refs(note_id) WHERE note_id IS NOT NULL;
`);
    },
  },
];
