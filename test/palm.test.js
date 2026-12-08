/**
 * The hand on the glass and the pencil (ink.js): on every new sheet
 * the hand came down first and ate the pencil's first stroke, a hand that brushed the glass left a
 * line, and zoomed in, a hand moving pulled the page under a line being drawn. Here createInk on a
 * fake DOM, with the events an iPad sends; an iPad itself is still the test that counts.
 *
 *   npm test (node --test test/palm.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';

/* A box of 400 × 300 at the page's corner; canvases that draw nothing. */
const BOX = { left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300 };
const noop = () => {};
const quiet = () => new Proxy({}, { get: (target, key) => (key in target ? target[key] : noop), set: (target, key, value) => { target[key] = value; return true; } });
class FakeCanvas {
  constructor() {
    this.style = {};
    this.listeners = new Map();
    this.width = 0;
    this.height = 0;
  }
  getContext() { return (this.ctx ??= quiet()); }
  addEventListener(name, fn) { this.listeners.set(name, [...(this.listeners.get(name) || []), fn]); }
  getBoundingClientRect() { return BOX; }
  setPointerCapture() {}
  remove() {}
}
globalThis.document = { createElement: () => new FakeCanvas() };
globalThis.window = { devicePixelRatio: 1 };
globalThis.getComputedStyle = () => ({ position: 'relative' });
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.Path2D = class { constructor() { return quiet(); } };
globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };
globalThis.cancelAnimationFrame = noop;

const { createInk } = await import('../public/js/ink.js');

/** A sheet, and the events it is sent on its top canvas (the one that listens). */
function sheet(options = {}) {
  const canvases = [];
  const host = {
    style: {},
    append: (canvas) => canvases.push(canvas),
    getBoundingClientRect: () => BOX,
  };
  const ink = createInk(host, { width: 400, height: 300, margin: 0, ...options });
  const live = canvases[1];
  let time = 0;
  const send = (name, ev) => {
    for (const fn of live.listeners.get(name) || []) fn({ preventDefault: noop, button: 0, timeStamp: time, ...ev });
  };
  const pointer = (name, pointerType, x, y) => send(name, { pointerType, pointerId: pointerType === 'pen' ? 2 : 1, clientX: x, clientY: y, pressure: 0.5 });
  const hand = (name, x, y) => send(name, { touches: name === 'touchend' ? [] : [{ clientX: x, clientY: y, touchType: 'direct' }] });
  return {
    ink,
    later: (ms) => { time += ms; },
    /** A line from (x, y) to the right, `steps` moves of 5. */
    line(pointerType, x, y, steps = 40, between = null) {
      pointer('pointerdown', pointerType, x, y);
      for (let i = 1; i <= steps; i++) {
        time += 8;
        between?.(i);
        pointer('pointermove', pointerType, x + i * 5, y);
      }
      pointer('pointerup', pointerType, x + steps * 5, y);
    },
    pointer,
    hand,
    send,
  };
}
const strokes = (ink) => ink.toJSON().strokes.length;

test('the hand down before the pencil gives way: the pencil draws its first stroke, the hand none', () => {
  const s = sheet();
  // The palm first: on a sheet where no pen was seen yet, a finger draws.
  s.hand('touchstart', 50, 250);
  s.pointer('pointerdown', 'touch', 50, 250);
  s.pointer('pointermove', 'touch', 55, 252);
  s.later(30);
  s.line('pen', 20, 100);
  s.hand('touchend');
  s.pointer('pointerup', 'touch', 56, 252);
  assert.equal(strokes(s.ink), 1, 'the pencil’s line, and nothing of the hand');
  assert.ok(s.ink.toJSON().strokes[0].points.length > 10);
});

test('a hand that brushed the glass just before the pencil’s first touch leaves no line, nor an undo for it', () => {
  const s = sheet();
  s.line('touch', 50, 250, 6);
  assert.equal(strokes(s.ink), 1);
  s.later(200);
  s.line('pen', 20, 100);
  assert.equal(strokes(s.ink), 1, 'only the pencil’s');
  s.ink.undo();
  assert.equal(strokes(s.ink), 0, 'one undo takes the pencil’s, and the hand’s isn’t there to come back');
});

test('a finger’s drawing well before the pencil stays', () => {
  const s = sheet();
  s.line('touch', 50, 250, 6);
  s.later(5000);
  s.line('pen', 20, 100);
  assert.equal(strokes(s.ink), 2);
});

test('a pen seen on this device before: on a new sheet fingers don’t draw, and it is told when first seen', () => {
  let told = 0;
  const fresh = sheet({ onPen: () => { told += 1; } });
  fresh.line('pen', 20, 100);
  fresh.line('pen', 20, 150);
  assert.equal(told, 1, 'once');
  const next = sheet({ penSeen: true });
  next.line('touch', 50, 250, 6);
  assert.equal(strokes(next.ink), 0, 'the hand on a new sheet draws nothing');
  next.line('pen', 20, 100);
  assert.equal(strokes(next.ink), 1);
});

test('zoomed in, the hand moving while the pencil writes doesn’t pull the page: the line stays straight', () => {
  const s = sheet();
  // The pencil has drawn on this sheet: a finger moves the page now.
  s.line('pen', 20, 20, 4);
  // Zoomed in with Ctrl and the wheel, as a trackpad's pinch: the page is larger than the box, and can move.
  for (let i = 0; i < 4; i++) s.send('wheel', { ctrlKey: true, deltaY: -50, clientX: 200, clientY: 150 });
  // The hand first, then the pencil, the hand sliding as it writes.
  s.hand('touchstart', 300, 280);
  s.later(500);
  s.line('pen', 100, 100, 30, (i) => s.hand('touchmove', 300 - i * 3, 280 - i * 2));
  s.hand('touchend');
  const ys = s.ink.toJSON().strokes[1].points.filter((_, i) => i % 3 === 1);
  assert.ok(Math.max(...ys) - Math.min(...ys) < 0.5, `y went from ${Math.min(...ys)} to ${Math.max(...ys)}`);
});

test('a drawing that says a page of a billion units, or a stroke as wide, is read within its caps', () => {
  const s = sheet({
    data: { v: 1, width: 1e12, height: -5, strokes: [{ tool: 'pen', color: `#000${'x'.repeat(5000)}`, size: 1e9, points: [1, 2, 0.5] }] },
  });
  const kept = s.ink.toJSON();
  assert.equal(kept.width, 20000);
  assert.equal(kept.height, 300, 'not a side: the box’s');
  assert.equal(kept.strokes[0].size, 200);
  assert.ok(kept.strokes[0].color.length <= 32);
});
