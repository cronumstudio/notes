/**
 * The development compose runs Notes on its own, with nothing in front of it: it listens only on
 * the machine it runs on, and it believes no X-Forwarded-For, so a client can't choose the address
 * the sign-in brake and the rate limits count. Read off the files, as the smoke test reads paths.
 *
 *   npm test (node --test "test/*.test.js" for these alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => readFileSync(path.join(ROOT, name), 'utf8');
/** The lines that aren't comments. */
const settings = (text) => text.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('#'));

test('the development compose publishes its port on 127.0.0.1 only', () => {
  const compose = settings(read('docker-compose.dev.yml'));
  const ports = compose.filter((line) => /^\s*-\s*"[^"]*:3462"\s*$/.test(line));
  assert.ok(ports.length > 0, 'a published port');
  for (const line of ports) assert.match(line, /"127\.0\.0\.1:/, line.trim());
});

test('the development compose trusts no proxy by default', () => {
  const trust = settings(read('docker-compose.dev.yml')).find((line) => /^\s*TRUST_PROXY:/.test(line));
  assert.ok(trust, 'TRUST_PROXY is set');
  assert.match(trust, /\$\{TRUST_PROXY:-false\}/);
});

test('the example settings for that compose trust no proxy either', () => {
  const trust = settings(read('.env.example')).find((line) => line.startsWith('TRUST_PROXY='));
  assert.equal(trust, 'TRUST_PROXY=false');
});
