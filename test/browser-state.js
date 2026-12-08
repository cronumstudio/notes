/**
 * Notes' page state (public/js/state.js) in Node, as the browser has it: its `../suite/` is the
 * kit's web folder (server/suite/web, which the server serves there), the device's store is the
 * kit's memoryLocal() (shared by every copy of state.js imported here, so a second copy is the app
 * started again on the same device), and the network is a fake `fetch` the test answers.
 *
 *   const { state, page } = await freshState();     // a new start of the app, same device
 *   page.serve('PATCH /api/notes/12', () => ({ ok: true }));
 *
 * Not a test file itself: the tests that need it import it.
 */
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_SUITE = pathToFileURL(path.join(ROOT, 'public', 'suite') + path.sep).href;
const KIT = pathToFileURL(path.join(ROOT, 'server', 'suite', 'web') + path.sep).href;
const DEVICE = 'notes-test:local';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === DEVICE) return { url: DEVICE, shortCircuit: true };
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const url = new URL(specifier, context.parentURL).href;
      if (url === `${PAGE_SUITE}local.js`) return { url: DEVICE, shortCircuit: true };
      if (url.startsWith(PAGE_SUITE)) return next(KIT + url.slice(PAGE_SUITE.length), context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url !== DEVICE) return next(url, context);
    return {
      format: 'module',
      shortCircuit: true,
      source: `import { memoryLocal } from '${KIT}local.js';
export * from '${KIT}local.js';
export const openLocal = () => (globalThis.notesTestDevice ??= memoryLocal());`,
    };
  },
});

/** The page's world: the signal, and what the server answers to each `METHOD /path` (its query left out). */
export const page = {
  online: true,
  routes: new Map(),
  sent: [],
  serve(route, answer) { this.routes.set(route, answer); },
  reset() {
    this.online = true;
    this.routes.clear();
    this.sent = [];
  },
};

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  writable: true,
  // No Web Locks: one tab, sending alone.
  value: { get onLine() { return page.online; } },
});

globalThis.fetch = async (url, init = {}) => {
  if (!page.online) throw new TypeError('Failed to fetch');
  const route = `${init.method || 'GET'} ${String(url).split('?')[0]}`;
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body ?? null;
  page.sent.push({ route, url: String(url), body, key: init.headers?.['Idempotency-Key'] ?? null });
  const answer = page.routes.get(route);
  if (!answer) return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  const out = await answer({ url: String(url), body });
  const status = out?.status ?? 200;
  return new Response(JSON.stringify(out?.data ?? out ?? {}), { status, headers: { 'Content-Type': 'application/json' } });
};

let starts = 0;
/** state.js as a new start of the app: its memory empty, the device's store as it was. */
export async function freshState() {
  starts += 1;
  return import(`../public/js/state.js?start=${starts}`);
}

/** A new device: nothing kept. */
export async function newDevice() {
  const { memoryLocal } = await import(`${KIT}local.js`);
  globalThis.notesTestDevice = memoryLocal();
  return globalThis.notesTestDevice;
}
