/**
 * What Settings say of Notes from keys of its catalog, which the kit draws: the instruction people
 * paste into an assistant and what to say to it under it (public/js/standing.js), which the host
 * also lists for every module (server/module.js) and Cronum Work's prompt reads, and what Notes is,
 * under About (public/js/settings.js ABOUT). The keys as they have always been, and the
 * instruction's words in every language byte for byte: a change of these texts on purpose changes
 * the fingerprints here.
 *
 *   node --test test/standing-texts.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';
import { STANDING, STANDING_MORE, SITE } from '../public/js/standing.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
const EXAMPLES = ['meeting', 'idea', 'search', 'journal', 'template', 'agent'];

/** A text's length and its FNV-1a hash (32 bits): any byte changed changes it. */
function fingerprint(text) {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${text.length}:${hash}`;
}

/** Per language: the instruction, then what goes under it, each line after the other. */
const PRINTS = {
  en: ['356:3385985529', '517:933499158'],
  es: ['368:320603669', '528:2176802206'],
  fr: ['421:243644729', '583:2042596852'],
  de: ['415:2379632774', '578:2616826424'],
  it: ['378:1550924815', '564:2038885983'],
};

test('the instruction, what goes under it and the website are the ones Notes has always declared', () => {
  assert.equal(STANDING, 'settings.mcp.standingText');
  assert.deepEqual(STANDING_MORE, [
    'settings.mcp.examplesTitle',
    ...EXAMPLES.map((k) => [`settings.mcp.examples.${k}`, `settings.mcp.examples.${k}Ask`]),
  ]);
  assert.equal(SITE, 'https://cronumstudio.com/work/notes/');
});

test('their words in every language are what people have always copied, byte for byte', () => {
  for (const [lang, [instruction, more]] of Object.entries(PRINTS)) {
    const words = catalogs[lang];
    assert.equal(fingerprint(words[STANDING]), instruction, `${lang}: the instruction`);
    assert.equal(fingerprint(STANDING_MORE.flat().map((key) => words[key]).join('\n')), more, `${lang}: what goes under it`);
  }
});

test('what Notes is, under About: the paragraph and the tips it always had, with their words in every language', async () => {
  installFakeDom();
  globalThis.window = globalThis;
  const { ABOUT } = await import('../public/js/settings.js');
  assert.deepEqual(ABOUT, {
    text: 'settings.about.what',
    tips: ['settings.about.tips.markdown', 'settings.about.tips.offline', 'settings.about.tips.ai', 'settings.about.tips.export'],
  });
  for (const [lang, words] of Object.entries(catalogs)) {
    for (const key of [ABOUT.text, ...ABOUT.tips]) assert.ok(words[key], `${lang}: ${key}`);
  }
});
