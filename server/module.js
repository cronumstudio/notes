/**
 * Notes as a module: what its server hands createApp(), for index.js to start
 * Notes on its own and for a host (suite-core host.js) to mount it at its own
 * path, beside other apps of the suite. Importing it creates Notes' services
 * (platform.js): on its own, its database; inside a host that is loading it,
 * the host's, with Notes' tables in it.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { api, NOTES_PREFS } from './api.js';
import { mcp } from './mcp.js';
import { sweep, handOverSharedNotebooks, removeFilesOfLeaving, invitedByOwner, tellInvited, ownNotebooksOfMany, ownNotesOfMany, activeAtOfMany } from './store.js';
import { suite } from './platform.js';
import { APP_VERSION } from './version.js';
import { NOTES_DATA } from './portable.js';
import { cards } from './cards.js';
import { calendar } from './calendar.js';
import { day } from './day.js';
import { metrics } from './metrics.js';
import { sampleData } from './sample-data.js';
import { storageOf, storageOfMany, filesCountOfMany, sweepFiles } from './files.js';
import { STANDING, STANDING_MORE, SITE } from '../public/js/standing.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// An account that goes (deleted in the suite's /admin panel, or at its owner's request
// once its days are over) first hands its shared notebooks to the people using them
// (store.js), then takes the files of the notes left with it off the disk.
// Whoever was only invited to something of theirs hears it live (`invitations`), so the card leaves
// without a reload (as Projects, 0.125.0): gathered first, as the hand-over changes whose notebooks
// they are; told last, inside the removal's one transaction, so their tabs ask once the rows are gone.
// Once, on importing this file: on its own and in a host alike.
suite.accounts.whenRemoved((userId) => {
  const invited = invitedByOwner(userId);
  handOverSharedNotebooks(userId);
  // Then the files of the notes left with it, from the disk: the rows go by cascade.
  removeFilesOfLeaving(userId);
  tellInvited(invited);
});

/** Module-relative GET paths, exactly as the browser asks them (the host puts them under /notes/). */
export const PRELOAD = ['/api/auth/me', '/api/notebooks', '/api/tags', '/api/note-templates', '/api/notes?sort=updated'];

/**
 * What many people have here, for Cronum Work's /admin (suite-core usage.js): a Map of every id
 * asked for, exactly as asked, to what `usage(id)` answers, in four queries for up to 500 of them
 * (store.js perPerson). `usage(id)` is this for one id, so the list of every account and one
 * account's dialog read the same. The notebooks are what notebooks.max counts, by the same
 * function, so the admin's share of the cap is the barrier's; the files are those the storage weighs.
 * With `{ activity: false }` (suite-core 0.275.0: Settings › Plan and the admin's list, which show no
 * dates) `active_at` is null and its query, MAX over whole tables, is not run.
 */
export function usageAll(userIds, options) {
  const notebooks = ownNotebooksOfMany(userIds);
  const notes = ownNotesOfMany(userIds);
  const files = filesCountOfMany(userIds);
  const active = options?.activity === false ? new Map() : activeAtOfMany(userIds);
  return new Map(Array.from(userIds, (id) => [id, {
    counts: [
      { id: 'notebooks', count: notebooks.get(id), feature: 'notebooks.max' },
      { id: 'notes', count: notes.get(id) },
      { id: 'files', count: files.get(id) },
    ],
    active_at: active.get(id) ?? null,
  }]));
}

export function createModule() {
  return {
    publicDir: path.resolve(HERE, '..', 'public'),
    // A note's public page, which any site may put in an iframe (public-page.js): it only shows.
    embeds: ['/shared.html'],
    routes: api,
    // A host serves one MCP for all its modules: it takes this from here when it does.
    mcp,
    // Its preferences (api.js): the suite serves GET and PATCH /api/me with them and shows the
    // account as its own (publicUser, auth_provider, prefs), keeping the other modules' keys.
    prefs: NOTES_PREFS,
    version: APP_VERSION,
    // Copies of someone's data and of the whole install (Settings, /admin, scripts/data.js).
    portable: NOTES_DATA,
    // What a plan keeps for a while only —earlier versions, the trash— goes with this
    // (store.js), on the suite's timers: createApp's on its own, the host's in Cronum Work;
    // and then the files on disk no note has any more (files.js).
    sweep: (...args) => {
      const removed = sweep(...args);
      sweepFiles();
      return removed;
    },
    // The bytes of the files someone uploaded: in Cronum Work, the host adds up every module's
    // against the storage a plan allows (suite-core host.js); for the admin's list of every
    // account, all at once (storageAll, one query for up to 500 people).
    storage: storageOf,
    storageAll: storageOfMany,
    // What someone has here, for the Usage of one account in Cronum Work's /admin (suite-core
    // usage.js), and for many at once in its list of every account (usageAll above).
    usage: (userId, options) => usageAll([userId], options).get(userId),
    usageAll,
    // What people made here by day and a few figures of the module, for the Usage tab of Cronum Work's
    // /admin (metrics.js): counts only, in a fixed number of queries, test accounts left out.
    metrics,
    // What its notes and notebooks look like to the other modules of Cronum Work (suite-core links.js).
    cards,
    // Its daily notes, each on its day, on Cronum Work's calendar (suite-core calendar.js).
    calendar,
    // The notes someone wrote on a day, for Cronum Work's daily summary (day.js); nothing for its morning list.
    day,
    // Its part of Cronum Work's sample data (suite-core sample-data.js): a notebook of the example's
    // with four notes and their tags, made and taken away again (sample-data.js). A host older than
    // that doesn't ask for it.
    sampleData,
    // Its sections of Settings, for the other modules' Settings in a host to name (public/js/settings.js).
    settings: {
      sections: [
        { id: 'templates', icon: 'copy', label: 'templates.title', hint: 'templates.settingsHint' },
        { id: 'shared', icon: 'users', label: 'kit.shared.title', hint: 'kit.shared.hint' },
      ],
      about: true,
      // Its instruction for an assistant and what goes under it, shown in Your AI in every module,
      // and its website, linked from its card in About (public/js/standing.js).
      standing: STANDING,
      standingMore: STANDING_MORE,
      site: SITE,
    },
    // What the page asks first on a normal start (public/js/main.js, state.js), as it asks it: in
    // Cronum Work the host names these with the page (suite-core page-hints.js), so the browser
    // has them on the way with the code. The list is that of all notes, in the default order.
    preload: PRELOAD,
  };
}
