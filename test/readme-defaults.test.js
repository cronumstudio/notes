/**
 * The defaults the README's settings table gives are the ones the server takes. Read off the
 * file, as the smoke test reads paths, and checked against the code that picks them.
 *
 *   npm test (node --test test/readme-defaults.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serverTimeZone } from '../server/suite/time.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');

/** The default cell of a setting's row in the README's table. */
const defaultOf = (name) => {
  const row = readme.split(/\r?\n/).find((line) => line.startsWith(`| \`${name}\` |`));
  assert.ok(row, `a row for ${name}`);
  return row.split('|')[2].trim();
};

test('without TZ the README gives the zone the server takes: UTC, never the machine\'s own', () => {
  assert.equal(serverTimeZone({}), 'UTC');
  assert.equal(defaultOf('TZ'), `\`${serverTimeZone({})}\``);
});
