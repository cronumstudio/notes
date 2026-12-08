/**
 * Notes as a product: what it is, the same for every install. Where and how a
 * copy runs —its address, secrets, WorkOS, plans for a hosted service— comes
 * from the environment instead (.env.example). Checked on start: a mistake
 * here stops the server, saying what is wrong. See the suite's
 * docs/architecture.md, section 5.
 *
 * It lives in server/ because that is the folder installs mount live.
 */
import { COMMON_FEATURES, pick } from './suite/plans.js';

export default {
  app: {
    id: 'notes',                       // also the cookie (notes_sid) and the database (notes.db)
    name: 'Notes',
    color: '#7C3AED',                  // violet: the accent of the OAuth consent screen
    icon: '/icons/favicon.svg?v=1',    // with the version the icons carry
    port: 3462,
    languages: ['en', 'es', 'fr', 'de', 'it'],
  },

  // Notebooks, groups and notes are shared person to person: no organizations. No billing yet.
  // live: the suite serves the notice channel at /api/events (events.js publishes).
  // uploads: pictures and PDFs in notes are stored, served and swept by the suite (files.js).
  // push: notices on the person's devices (/api/push/*, the suite's), in Cronum Work the host's one:
  // an invitation is told by email and by push (invitations.js), and so is something its owner
  // deleted (ownership.js tellGone). Without it, in Work, both went by email only.
  modules: { organizations: false, billing: false, live: true, push: true, uploads: true },

  // Behind a reverse proxy in every install (a hosting platform's router, a home server): one
  // proxy is trusted unless TRUST_PROXY says otherwise.
  trustProxy: true,

  // What a plan may switch off or cap. Without
  // PLANS there is one plan with every default: nothing is ever swept and
  // nothing is capped, which is what a self-hosted copy wants. The hosted
  // suite names its catalog (PLANS=cronum-work, suite/plans.js).
  features: {
    'history.days': { type: 'limit', default: null, label: 'days earlier versions are kept' },
    // The trash: the suite's common key.
    'retention.days': { ...COMMON_FEATURES['retention.days'], label: 'days deleted notes stay in the trash' },
    // One's own notebooks out of the trash, the Inbox aside: it is not one people make.
    'notebooks.max': { type: 'limit', default: null, label: 'more notebooks' },
    // Offering a notebook to other people: the suite's catalog names it for every app.
    sharing: { type: 'flag', default: true, label: 'sharing notebooks with other people' },
    // Pictures and PDFs in notes, and how much they may take: the storage is one per person for
    // every app of the suite (files.js; in Cronum Work, the host adds the modules up).
    attachments: { type: 'flag', default: true, label: 'pictures and PDFs in notes' },
    'storage.mb': COMMON_FEATURES['storage.mb'],
    // How many files one note holds, counted for its notebook's owner (files.js).
    'files.per_note': { type: 'limit', default: null, label: 'files in one note' },
    // Templates to start a note from, built in and one's own: Pro in the suite's catalog, as in Tasks.
    templates: { ...COMMON_FEATURES.templates, label: 'templates for notes' },
    // A note's public page, a link anyone opens read only, and embedding it in another website
    // (public-page.js): the first is Free's too, embedding Pro's.
    ...pick(COMMON_FEATURES, ['publish', 'embed']),
    mcp: { type: 'flag', default: true, label: 'using Notes from an assistant' },
    'mcp.calls_per_day': COMMON_FEATURES['mcp.calls_per_day'],
  },
};
