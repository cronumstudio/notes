/**
 * The eraser keeps drawings as strokes: where it passes it cuts a stroke into
 * pieces that end at its edge, and a stroke it doesn't reach stays the same
 * object (its outline kept, nothing to save again).
 *
 *   npm test (node --test "test/*.test.js" for these alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cut, touches } from '../public/js/ink.js';

/** A straight pen stroke from (0, 50) to (200, 50), with only its two ends as points. */
const line = () => ({ tool: 'pen', color: '#000', size: 4, points: [[0, 50, 0.5], [200, 50, 0.5]] });

test('the eraser in the middle of a long segment cuts it in two, though no point was under it', () => {
  const pieces = cut(line(), 100, 50, 10);
  assert.equal(pieces.length, 2);
  const [left, right] = pieces;
  const leftEnd = left.points.at(-1)[0];
  const rightStart = right.points[0][0];
  // Each piece's round end (radius 2) stops at the eraser's edge (100 ± 10), within a step.
  assert.ok(leftEnd + 2 <= 90 && leftEnd + 2 > 90 - 4, `left ends at ${leftEnd}`);
  assert.ok(rightStart - 2 >= 110 && rightStart - 2 < 110 + 4, `right starts at ${rightStart}`);
  for (const piece of pieces) assert.deepEqual([piece.tool, piece.color, piece.size], ['pen', '#000', 4]);
});

test('an eraser that doesn\'t reach the stroke leaves it as it is', () => {
  assert.equal(cut(line(), 100, 80, 10), null);
  assert.equal(touches(line(), 100, 80, 10), false);
});

test('an eraser over the whole stroke takes it all, and leaves no dots behind', () => {
  const dot = { tool: 'marker', color: '#000', size: 10, points: [[20, 20, 0.5]] };
  assert.deepEqual(cut(dot, 22, 20, 8), []);
  const short = { tool: 'pen', color: '#000', size: 4, points: [[0, 0, 0.5], [3, 0, 0.5]] };
  assert.deepEqual(cut(short, 1.5, 0, 6), []);
});

test('at a stroke\'s end, the eraser shortens it and leaves one piece', () => {
  const pieces = cut(line(), 0, 50, 10);
  assert.equal(pieces.length, 1);
  assert.ok(pieces[0].points[0][0] >= 10, `starts at ${pieces[0].points[0][0]}`);
  assert.equal(pieces[0].points.at(-1)[0], 200);
});
