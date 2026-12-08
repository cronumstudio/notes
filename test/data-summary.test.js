/**
 * Settings › Notes › Your data: what a copy holds, or what an account has, said before anything
 * changes (public/js/settings.js dataSummary), its parts joined as in every module (the kit's
 * summaryOf): as the language joins quantities, so in Spanish two of them take a «y». The browser's
 * code run in Node over the kit's fake DOM, with the catalogs the server hands out.
 *
 *   node --test test/data-summary.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
installFakeDom();
globalThis.window = globalThis;
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
globalThis.fetch = async (url) => {
  const lang = /\/i18n\/(\w+)\.json/.exec(String(url))?.[1];
  return catalogs[lang]
    ? new Response(JSON.stringify(catalogs[lang]), { headers: { 'content-type': 'application/json' } })
    : new Response('{}', { status: 404 });
};

const { dataSummary } = await import('../public/js/settings.js');
const { loadLanguage } = await import('../server/suite/web/i18n.js');

test('a copy says its notebooks and its notes, as the language joins them', async () => {
  await loadLanguage('es', { remember: false });
  assert.equal(dataSummary({ notebooks: 3, notes: 10 }), '3 libretas y 10 notas');
  assert.equal(dataSummary({ notebooks: 1, notes: 1 }), 'una libreta y una nota');
  assert.equal(dataSummary({}), '0 libretas y 0 notas');
  await loadLanguage('en', { remember: false });
  assert.match(dataSummary({ notebooks: 3, notes: 10 }), /^3 notebooks, 10 notes$/);
});
