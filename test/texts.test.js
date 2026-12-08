/**
 * Notes' texts are written as every module of Cronum Work writes them (suite-core docs/web-kit.md
 * rule 25): the language's own quotes, ’ and ›, and no key
 * that copies what the kit already says, or says one of the kit's words otherwise. A key that only
 * looks like the kit's is listed here with why.
 *
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { appChecks } from '../server/suite/tools/i18n.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Keys that say what a word of the kit says, kept on purpose. */
const KIT_ALLOW = [
  // The editor under the offline banner, which already says it is offline (0.76.1).
  { key: 'kit.saveState.offline', why: 'the banner above says the first half' },
  // A link's text in the editor: the same word as a template's field, another thing.
  { key: 'editor.linkText', why: 'same word, another thing' },
];

/** Texts that must read word for word as the server gives them to an assistant (its MCP instructions). */
const TYPOGRAPHY_ALLOW = [{ key: 'settings.mcp.standingText', why: 'what the MCP server says, word for word' }];

test('the catalogs use the kit\'s words and its typography', () => {
  const checks = appChecks(ROOT, { kitWords: true, kitOverrides: true, kitAllow: KIT_ALLOW, typography: { allow: TYPOGRAPHY_ALLOW } });
  for (const { name, problems } of checks.slice(-2)) assert.deepEqual(problems, [], name);
});
