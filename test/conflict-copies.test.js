/**
 * A conflict copy belongs to one chain of saves. Two conflicts on the same note, however close,
 * are two things written: two copies and two notices. Keyed by the note for as long as Notes stayed
 * on the page, the second overwrote the first copy and said nothing.
 *
 *   npm test (node --test test/conflict-copies.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConflictCopies } from '../public/js/conflict-copies.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The copies made, the texts queued for them and the notices given, with a clock in the test's hands. */
function fakes() {
  const log = { made: [], updates: [], told: [], clock: 1000 };
  let next = 1;
  const copies = createConflictCopies({
    make: async (notebookId, text) => {
      const copy = { id: `copy-${next++}`, version: 1 };
      log.made.push({ ...copy, notebookId, text });
      return copy;
    },
    update: async (id, text, version) => { log.updates.push({ id, text, version }); },
    told: (copy) => log.told.push(copy),
    now: () => log.clock,
  });
  return { copies, log };
}

const save = (version, text, queuedAt) => ({ noteId: 12, notebookId: 3, version, queuedAt, text: () => text });

test('two separate conflicts on a note give two copies and two notices, and the first copy is left as it was', async () => {
  const { copies, log } = fakes();
  await copies.keep(save(5, 'T1', 900));
  log.clock = 5000;
  // Written later on the other person's text (version 20 now), and it loses too.
  await copies.keep(save(20, 'T2', 4900));
  assert.deepEqual(log.made.map((c) => c.text), ['T1', 'T2']);
  assert.equal(log.told.length, 2, 'each says so');
  assert.equal(log.updates.length, 0, 'nothing written over the first copy');
});

test('a chain of saves queued without a signal goes to one copy, with one notice, each version after the last', async () => {
  const { copies, log } = fakes();
  await copies.keep(save(5, 'a', 100));
  await copies.keep(save(6, 'ab', 200));
  await copies.keep(save(7, 'abc', 300));
  assert.equal(log.made.length, 1);
  assert.equal(log.told.length, 1);
  assert.deepEqual(log.updates, [
    { id: 'copy-1', text: 'ab', version: 1 },
    { id: 'copy-1', text: 'abc', version: 2 },
  ], 'the copy is written with its version: someone who changed it meanwhile doesn’t lose that');
});

test('the save right after the version of the first is another conflict when it was written after that one was settled', async () => {
  // The first lost against version 6: the editor went to 6, and the next save starts from there.
  const { copies, log } = fakes();
  await copies.keep(save(5, 'T1', 900));
  log.clock = 2000;
  await copies.keep(save(6, 'T2', 1500));
  assert.equal(log.made.length, 2, 'queued after the first was settled: not its chain');
  assert.equal(log.told.length, 2);
});

test('a save that says nothing of its version is never taken for the chain', async () => {
  const { copies, log } = fakes();
  await copies.keep(save(undefined, 'T1', 900));
  await copies.keep(save(undefined, 'T2', 900));
  assert.equal(log.made.length, 2);
});

test('a copy made offline follows its real id: the notice opens it, and later saves go there', async () => {
  const { copies, log } = fakes();
  const copy = await copies.keep(save(5, 'a', 100));
  copies.created('copy-1', 77);
  assert.equal(log.told[0].id, 77, 'what the notice opens');
  await copies.keep(save(6, 'ab', 200));
  assert.equal(log.updates[0].id, 77);
  assert.equal(copy.id, 77);
});

test('another note’s conflict has nothing to do with this one', async () => {
  const { copies, log } = fakes();
  await copies.keep(save(5, 'a', 100));
  await copies.keep({ ...save(6, 'b', 200), noteId: 13 });
  assert.equal(log.made.length, 2);
});

test('forgotten when Notes goes, as before', async () => {
  const { copies, log } = fakes();
  await copies.keep(save(5, 'a', 100));
  copies.clear();
  await copies.keep(save(6, 'ab', 200));
  assert.equal(log.made.length, 2);
});

test('main.js gives the conflict the save’s own version and the time it was queued', () => {
  const main = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  assert.match(main, /conflictCopies\.keep\(\{[\s\S]{0,120}version: op\.body\.version, queuedAt: op\.ts/);
  assert.match(main, /body: \{ body, version \}/, 'the copy written with its version');
  assert.match(main, /conflictCopies\.created\(tempId, id\)/);
  assert.doesNotMatch(main, /new Map\(\);\s*\n\s*\/\*\* What the outbox says/, 'no map by note left');
});
