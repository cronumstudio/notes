/**
 * Whose copy this device keeps (since 0.32.0). The app starts drawn from it —
 * frame, notebooks, list and the open note— before the server answers, then
 * asks the server and draws its answer over it in place: going to Notes from
 * another module of Cronum Work, the first picture is the whole page.
 *
 * Only for the person the copy belongs to. `meta.user` is who started the app
 * last on this device (name, preferences, language); `meta.owner`, whose the
 * copy of notes and notebooks is; `meta.outbox-owner`, whose the changes waiting
 * to be sent are. They are written once the server said who is signed in, never
 * from the copy itself; signing out clears them with the rest (the kit's
 * `signOut({ local })`). Someone else signed in (in another module of the host,
 * which has its own copy) finds the copy gone, the outbox too: what the last
 * person wrote and didn't send is theirs, not to be sent as anyone else, and
 * nothing waiting goes before that is settled (state.js adoptQueue).
 * Those rules are the kit's, the same in every module that draws from its copy
 * (local.js createDeviceCopy, reached through the store: `deviceCopy`), here on
 * Notes' records; so is the patience with an IndexedDB that doesn't answer.
 *
 * Nothing here touches the page or the network: the smoke test runs it on the
 * kit's memoryLocal().
 */
import { drawableFor, sameAccount } from '../suite/local.js';

/** The stores with the copy of what was shown (state.js `openLocal('notes', …)`). */
const COPY_STORES = ['notes', 'notebooks'];

/**
 * Whose the changes waiting are. A queue kept before it was written is the person's who used the
 * device last (`meta.user`), as it was taken before.
 */
const OUTBOX_OWNER = 'outbox-owner';

/**
 * The kit's rules of whose the copy is, on Notes' records: the account in `meta.user`, its tie in
 * `meta.owner`, whose the queue is in `meta.outbox-owner`.
 */
const whose = (local) => local.deviceCopy({ stores: COPY_STORES, owner: 'owner', outbox: OUTBOX_OWNER });

/**
 * The person who used this device last, the install's settings, and whether
 * the copy is theirs: → { user, config } to draw from, or null (nobody, a copy
 * not tied to anyone yet —kept by a version before 0.32.0—, someone else's, or
 * a device that doesn't answer in time: the start goes on without it).
 */
export async function keptCopy(local) {
  const copy = whose(local);
  const [user, config] = await Promise.all([copy.kept(), copy.read('config')]);
  return user ? { user, config: config || null } : null;
}

/**
 * The copy to draw from before the server answers, given who Cronum Work's shell says is signed in
 * (`services.user`, place.js; null on Notes' own page, or before the shell knows): none when that is
 * someone else. The session of whoever was here last can end without signing out (it expires, «sign
 * out everywhere», an admin), and the next person signing in on the same browser saw that person's
 * notebooks, list and open note until Notes' own question came back, up to 8 s with a weak signal.
 *The copy isn't touched here: the server's answer settles it (claimCopy).
 */
export const drawable = (kept, host) => (kept && !drawableFor(kept.user?.id, host?.id) ? null : kept);

/**
 * Who is signed in without a signal: whoever used this device last (`meta.user`), unless the shell
 * knows someone else (`host`), who it is then; also when Notes was never opened here. → { user, kept }:
 * `kept`, the copy is that same person's and stays as it is; else it is claimed as when the server
 * says so (claimCopy), and another person's goes, its queue too. Without the shell, as before.
 */
export async function whoOffline(local, host = null) {
  const last = await whose(local).account();
  if (host?.id == null || sameAccount(host.id, last?.id)) return { user: last ?? null, kept: true };
  return { user: host, kept: false };
}

/**
 * The server said who is signed in: the copy is theirs from now on, and so is
 * the queue. Someone else's goes whole (outbox included); one not tied to anyone
 * yet loses what was shown, keeping the outbox (changes this same person may
 * have left waiting). → 'all', 'copy' or null: what was cleared. A device that
 * doesn't answer in time isn't waited for (null): it is settled once it opens,
 * before anything else reads it, the outbox's next send too.
 */
export async function claimCopy(local, user) {
  const cleared = await whose(local).claim(user).catch(() => null);
  await local.put('meta', 'user', user).catch(() => {});
  return cleared;
}

/** Where the copy of a list is kept (state.js loadList): one per view, whatever its order. */
export const listKey = ({ view, id }) => `list:${view}:${id ?? ''}`;
