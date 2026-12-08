/**
 * Where Notes is: the page's own address on its own (boot.js), or its window's in Cronum Work's
 * one-document shell, which mounts it with a `ctx` (main.js mount). Every route read and every
 * move goes through here (the kit's createPlace) instead of `location` and `history`, so two
 * modules in one document don't fight over the one hash, and what Notes hangs outside its frame
 * goes where it is drawn.
 *
 * The route is the hash on its own (`#/notebook/3/n/55`). In a window it is what the shell keeps
 * for it, the part after Notes' base: `#/notebook/3/n/55` too, or `?settings=templates#/all` when
 * a link to Notes' page asked for a section of its Settings.
 */
import { createPlace } from '../suite/mount.js';

/** The window's ctx, for what only it does (open another module's page); null on its own. */
let shell = null;

/** Who wants to know of a move: the shell only says when it moved the window itself (Back, open). */
const watchers = new Set();

const hashOf = (route) => {
  const at = String(route || '').indexOf('#');
  return at < 0 ? '' : route.slice(at);
};
const queryOf = (route) => {
  const text = String(route || '');
  const at = text.indexOf('#');
  const head = at < 0 ? text : text.slice(0, at);
  return head.startsWith('?') ? head : '';
};

const here = createPlace({
  hash: true,
  own: {
    /** The route, as the hash it is on its own: `#/notebook/3/n/55`; '' at the start. */
    get hash() { return hashOf(here.route()); },
    /**
     * Goes to another route, as setting the hash did: one more step back in the history, and
     * whoever watches is told. In a window the shell isn't told of its own moves, so they are
     * told here, after the code that moved goes on, as a `hashchange` comes.
     */
    set hash(hash) {
      if (!here.place.embedded) {
        here.navigate(hash);
        return;
      }
      if (hashOf(here.route()) === hash) return;
      here.navigate(hash);
      queueMicrotask(() => { for (const fn of [...watchers]) fn(hash); });
    },
    /** The route changed without a new step in the history, and nobody told (as replaceState). */
    replace(hash) { here.navigate(hash, { replace: true }); },
    /** `fn()` whenever the route changes, until `signal` is aborted. */
    watch(fn, { signal } = {}) {
      if (signal?.aborted) return;
      if (here.place.embedded) {
        watchers.add(fn);
        signal?.addEventListener('abort', () => watchers.delete(fn), { once: true });
      }
      here.onRoute(fn, { signal });
    },
    /** A value of the address's query (`?settings=templates`), or null. */
    asked(name) {
      return new URLSearchParams(here.place.embedded ? queryOf(here.route()) : window.location.search).get(name);
    },
    /** Another module's page (a link's address): in Cronum Work in its window, on its own by going there. */
    open(url) {
      if (shell?.open) return shell.open(url);
      window.location.href = url;
      return Promise.resolve(true);
    },
  },
});

export const { place } = here;

/** Set by mount(): from now on the routes are the window's (`context`), or the page's (null). */
export function placeIn(context, root = null, signal = null) {
  shell = context || null;
  here.placeIn(root, context, { signal });
  watchers.clear();
}

/**
 * Notes taken off the page (main.js unmount): what still runs of it (a save answered late, a
 * toast's Undo) reads no route and moves nothing, neither the window's nor the page's address,
 * which in Cronum Work is the shell's. Its signal stays, aborted: nothing listens with it.
 */
const GONE = Object.freeze({
  route: () => '',
  navigate() {},
  onRoute() {},
  active: () => false,
  open: () => Promise.resolve(false),
  services: null,
});
export function placeGone() {
  shell = GONE;
  here.placeIn(null, GONE, { signal: place.signal });
  watchers.clear();
}
