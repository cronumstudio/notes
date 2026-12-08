/**
 * place.js, where Notes is: the page's address on its own page, its window's route in Cronum
 * Work's one-document shell. A page and a shell made of plain objects, no browser.
 *
 *   npm test (node --test "test/*.test.js" for these alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
// place.js is the kit's createPlace, which it imports from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';

const { place, placeIn, placeGone } = await import('../public/js/place.js');

/** A page: its address, its history and its listeners, as place.js reaches them. */
function fakePage({ hash = '', search = '' } = {}) {
  const listeners = [];
  const page = {
    location: { hash, search, href: 'https://notes.example/' },
    history: { replaced: [], replaceState(_state, _title, url) { this.replaced.push(url); page.location.hash = url; } },
    listeners,
    addEventListener(type, fn, options = {}) {
      listeners.push({ type, fn });
      options.signal?.addEventListener('abort', () => listeners.splice(listeners.findIndex((l) => l.fn === fn), 1), { once: true });
    },
  };
  globalThis.window = page;
  globalThis.document = { body: { name: 'body' } };
  return page;
}

/** A window of the shell: its route, its moves, whom it tells, and whether it has the focus. */
function fakeCtx(route = '#/all') {
  const ctx = {
    now: route,
    moves: [],
    told: [],
    focused: true,
    opened: [],
    root: { name: 'window' },
    services: { theme: { current: () => 'dark', set() {} } },
    route: () => ctx.now,
    navigate(next, { replace = false } = {}) {
      ctx.now = next;
      ctx.moves.push({ next, replace });
    },
    onRoute(fn, { signal } = {}) {
      ctx.told.push(fn);
      signal?.addEventListener('abort', () => ctx.told.splice(ctx.told.indexOf(fn), 1), { once: true });
    },
    active: () => ctx.focused,
    open: async (url) => {
      ctx.opened.push(url);
      return true;
    },
  };
  return ctx;
}

const tick = () => new Promise((resolve) => { setTimeout(resolve, 0); });

test('on its own page the route is the page’s hash, and moves are the page’s', async () => {
  const page = fakePage({ hash: '#/notebook/3', search: '?settings=templates' });
  const listening = new AbortController();
  placeIn(null, null, listening.signal);
  assert.equal(place.embedded, false);
  assert.equal(place.hash, '#/notebook/3');
  place.hash = '#/notebook/3/n/55';
  assert.equal(page.location.hash, '#/notebook/3/n/55');
  place.replace('#/all');
  assert.deepEqual(page.history.replaced, ['#/all']);
  assert.equal(place.asked('settings'), 'templates');
  assert.equal(place.asked('nothing'), null);
  assert.equal(place.active, true, 'the keyboard is always Notes’ on its own page');
  assert.equal(place.root, document.body);
  assert.equal(place.services, null);
  assert.equal(place.signal, listening.signal);

  const routing = new AbortController();
  place.watch(() => {}, { signal: routing.signal });
  assert.deepEqual(page.listeners.map((l) => l.type), ['hashchange']);
  routing.abort();
  assert.equal(page.listeners.length, 0, 'the hashchange listener goes with its signal');

  await place.open('/tasks/list/12');
  assert.equal(page.location.href, '/tasks/list/12');
});

test('in a window of Cronum Work the route is the window’s, and the page’s address is never touched', async () => {
  const page = fakePage({ hash: '#/somebody-else' });
  const ctx = fakeCtx('?settings=templates#/notebook/3');
  const root = { name: 'window body' };
  placeIn(ctx, root, new AbortController().signal);
  assert.equal(place.embedded, true);
  assert.equal(place.hash, '#/notebook/3', 'a query before the hash is not part of it');
  assert.equal(place.asked('settings'), 'templates');
  assert.equal(place.root, root);
  assert.equal(place.services, ctx.services);

  const heard = [];
  const routing = new AbortController();
  place.watch((route) => heard.push(route), { signal: routing.signal });
  assert.equal(ctx.told.length, 1, 'the shell tells of its own moves (Back, open)');

  place.hash = '#/notebook/3/n/55';
  assert.deepEqual(ctx.moves, [{ next: '#/notebook/3/n/55', replace: false }]);
  assert.deepEqual(heard, [], 'told after the code that moved goes on, as a hashchange comes');
  await tick();
  assert.deepEqual(heard, ['#/notebook/3/n/55'], 'Notes’ own moves are told by place.js, once');

  place.hash = '#/notebook/3/n/55';
  await tick();
  assert.equal(ctx.moves.length, 1, 'the same route is no move');
  assert.equal(heard.length, 1);

  place.replace('#/notebook/3/n/56');
  await tick();
  assert.deepEqual(ctx.moves.at(-1), { next: '#/notebook/3/n/56', replace: true });
  assert.equal(heard.length, 1, 'a replaced route tells nobody, as replaceState');

  routing.abort();
  place.hash = '#/all';
  await tick();
  assert.equal(heard.length, 1, 'nobody is told once the signal is aborted');
  assert.equal(ctx.told.length, 0);

  ctx.focused = false;
  assert.equal(place.active, false, 'the keyboard is Notes’ only while its window has the focus');
  ctx.focused = true;
  assert.equal(place.active, true);

  assert.equal(await place.open('/tasks/list/12'), true);
  assert.deepEqual(ctx.opened, ['/tasks/list/12']);
  assert.equal(page.location.hash, '#/somebody-else', 'the page’s own hash is left alone');
  assert.equal(page.listeners.length, 0, 'and nothing listens on the page’s window');
});

test('a route without a hash is the start, and a watcher on an aborted signal is never added', () => {
  fakePage();
  const ctx = fakeCtx('');
  placeIn(ctx, {}, null);
  assert.equal(place.hash, '');
  const gone = new AbortController();
  gone.abort();
  place.watch(() => {}, { signal: gone.signal });
  assert.equal(ctx.told.length, 0);
  placeIn(null);
  assert.equal(place.embedded, false);
});

test('taken off the page, what still runs of Notes moves neither the window nor the page', async () => {
  const page = fakePage({ hash: '#/work' });
  const ctx = fakeCtx('#/notebook/3');
  const listening = new AbortController();
  placeIn(ctx, { name: 'window body' }, listening.signal);
  const heard = [];
  place.watch((route) => heard.push(route), { signal: listening.signal });
  listening.abort();
  placeGone();
  assert.equal(place.embedded, true, 'not the page’s own Notes, whose address it would move');
  assert.equal(place.hash, '');
  place.hash = '#/all';
  place.replace('#/trash');
  await tick();
  assert.deepEqual(ctx.moves, [], 'the window is not moved');
  assert.deepEqual(heard, []);
  assert.equal(page.location.hash, '#/work', 'nor the page');
  assert.deepEqual(page.history.replaced, []);
  assert.equal(place.active, false);
  assert.equal(place.services, null);
  assert.equal(await place.open('/tasks/list/12'), false);
  assert.deepEqual(ctx.opened, []);
  assert.equal(place.signal.aborted, true, 'nothing listens with its signal');
  // Mounted again, it is where it is drawn again.
  placeIn(null, null, new AbortController().signal);
  assert.equal(place.embedded, false);
  assert.equal(place.hash, '#/work');
});
