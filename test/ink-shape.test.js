/**
 * A stroke's shape (ink.js strokeShape): everything within its width of its
 * line, as discs, bands and joins filled together. Drawn before as an outline
 * pushed out to each side, a curve tighter than the stroke was wide, or a
 * pencil's many close points, left white cuts across it (seen on an iPad). Here a pencil's stroke as the iPad sends it: 240 points a second, in
 * whole pixels, in loops tighter than the marker is wide.
 *
 *   npm test (node --test "test/*.test.js" for these alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { strokeShape, area, TOOLS } from '../public/js/ink.js';

/** Loops of radius 6 along a line, as a pencil draws them at 129 %, through ink.js's smoothing (addPoint). */
function pencilLoops() {
  const scale = 1.3;
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const points = [];
  let last = null;
  const steps = 240 * 6;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = t * 4 * 2 * Math.PI;
    // Whole screen pixels, as the screen reports them, back in the drawing's units.
    const x = Math.round((40 + t * 200 + 6 * Math.cos(a + Math.PI)) * scale) / scale;
    const y = Math.round((60 + 6 * Math.sin(a)) * scale) / scale;
    const pressure = 0.5 + 0.15 * Math.sin(i / 40) + (rand() - 0.5) * 0.04;
    if (!last) {
      last = [x, y];
      points.push([x, y, pressure]);
      continue;
    }
    const sx = last[0] + (x - last[0]) * 0.8;
    const sy = last[1] + (y - last[1]) * 0.8;
    if (Math.hypot(sx - last[0], sy - last[1]) * scale < 0.75) continue;
    last = [sx, sy];
    points.push([Math.round(sx * 10) / 10, Math.round(sy * 10) / 10, Math.round(pressure * 100) / 100]);
  }
  return points;
}

const marker = () => ({ tool: 'marker', color: '#000', size: 18, points: pencilLoops() });

/** Whether (x, y) is inside a convex polygon that turns as arc() does (positive area): never a flat one. */
function insidePolygon(corners, x, y) {
  if (area(corners) <= 1e-9) return false;
  for (let i = 0; i < corners.length; i++) {
    const [ax, ay] = corners[i];
    const [bx, by] = corners[(i + 1) % corners.length];
    if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) < -1e-9) return false;
  }
  return true;
}

const covers = ({ discs, bands, joins }, x, y) => discs.some(([cx, cy, r]) => Math.hypot(x - cx, y - cy) <= r)
  || [...bands, ...joins].some((corners) => insidePolygon(corners, x, y));

/** How far (x, y) is from the line through the stroke's points. */
function distanceToLine(points, x, y) {
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(ax + dx * t - x, ay + dy * t - y));
  }
  return best;
}

test('every piece of a stroke turns the same way, so filled together they are their union', () => {
  const shape = strokeShape(marker());
  assert.ok(shape.bands.length > 10 && shape.joins.length > 10 && shape.discs.length >= 2);
  for (const corners of [...shape.bands, ...shape.joins]) assert.ok(area(corners) > 0, JSON.stringify(corners));
});

test('a loop tighter than the marker is wide leaves no gap in it', () => {
  const stroke = marker();
  const shape = strokeShape(stroke);
  // The narrowest the marker gets here, less what the smoothing may move the line by.
  const inner = (stroke.size / 2) * (1 - TOOLS.marker.thinning * 0.4) - 0.8;
  let checked = 0;
  for (let x = 20; x <= 260; x += 0.5) {
    for (let y = 40; y <= 80; y += 0.5) {
      if (distanceToLine(stroke.points, x, y) > inner) continue;
      checked++;
      assert.ok(covers(shape, x, y), `a gap at (${x}, ${y})`);
    }
  }
  assert.ok(checked > 5000, `${checked} points checked`);
});

test('nothing sticks out of the stroke\'s width', () => {
  const stroke = marker();
  const { bands, joins } = strokeShape(stroke);
  const widest = (stroke.size / 2) * (1 + TOOLS.marker.thinning * 0.4) + 0.8;
  for (const corners of [...bands, ...joins]) {
    for (const [x, y] of corners) assert.ok(distanceToLine(stroke.points, x, y) <= widest, `(${x}, ${y}) sticks out`);
  }
});

test('a straight stroke is a few pieces, not one per point', () => {
  const points = Array.from({ length: 400 }, (_, i) => [10 + i * 0.6, 50, 0.5]);
  const { bands, joins } = strokeShape({ tool: 'pen', color: '#000', size: 4, points });
  assert.ok(bands.length <= 20, `${bands.length} bands`);
  assert.ok(joins.length <= 20, `${joins.length} joins`);
});
