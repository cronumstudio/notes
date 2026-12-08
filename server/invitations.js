/**
 * What tells someone a notebook, a group or a note was offered to them: once,
 * when it is offered, in their language, with where to answer. It says nothing
 * of what is in it beyond its name: that is for whoever accepts it.
 *
 * The suite's sharing.js sends it (store.js `sharing`): the email always, and
 * a push too to whoever has a device that takes it (in Cronum Work, the phone's
 * app or a browser they turned notices on in); and only once a day for each pair of
 * people, however often it is taken back and offered again (its brake).
 *
 * The notices are the suite's, the same for every module (suite/share-mail.js
 * shareNotices): the email in Cronum Work's clothes, with a button to answer it,
 * and the push in the kit's words. With SMTP the email is sent, and without a
 * mail server it shows up in the log. A message that can't go out is logged and
 * nothing else happens: the invitation is in the app all the same.
 */
import { suite, get } from './platform.js';
import { translator, userLanguage } from './i18n.js';
import { shareNotices } from './suite/share-mail.js';

/**
 * The address of Notes for a link in an email: its install's, which as a module
 * of a host is already the module's (suite-core host.js gives it the base URL
 * with its mount, …/notes).
 */
export const appUrl = () => `${suite.config.install.baseUrl}/`;

const KINDS = ['notebook', 'group', 'note'];

/** One notice per thing offered: a notebook's `share-notes-<id>`, a group's `share-notes-group-<id>`, a note's `share-notes-note-<id>`. */
export const shareTag = (kind, id) => `share-notes-${kind === 'notebook' || !KINDS.includes(kind) ? '' : `${kind}-`}${id ?? 0}`;

/**
 * The email to an account, the same email to an address nobody has an account with (in the
 * language of whoever offered it, saying to make an account with that address, where the offer
 * waits; the suite decides whether it may go: once per address and person, within the day's limits,
 * never to an address that blocked them) and the push, tagged by the thing so a second invitation
 * doesn't replace the first on the device. The card of an email to an address without an account
 * carries no emoji.
 */
export const NOTICES = shareNotices({
  suite, get, texts: (user) => translator(userLanguage(user)), url: appUrl,
  kinds: Object.fromEntries(KINDS.map((kind) => [kind, { tag: (thing) => shareTag(kind, thing?.id), strangerIcon: false }])),
});

/** The push alone, for whoever asks with a kind (a notebook's when none is said). */
export const pushInvitation = ({ kind = 'notebook', ...notice }) => NOTICES.push({ ...notice, kind: KINDS.includes(kind) ? kind : 'notebook' });
