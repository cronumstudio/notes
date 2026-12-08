/**
 * Ink: strokes drawn with a finger, a mouse or a pen, as on paper. It knows
 * nothing of notes: it takes a box to draw in and gives back the strokes, so
 * the drawing sheet (drawing.js) uses it today, and marks over a note's text
 * may tomorrow.
 *
 * A stroke is kept as its points (x, y and the pressure, in the drawing's own
 * units, not the screen's), so it is drawn again sharp at any size, erased
 * (where the eraser passes, which cuts it into pieces, or whole), undone, and
 * stored to be edited later. What it looks like is worked
 * out when it is drawn: a pen gets thinner when pressed lightly or moved fast
 * (a mouse and a finger have no pressure: their speed stands for it), a
 * highlighter is wide, flat and see-through, and colours on top of each other.
 *
 * The page sits in the box at a zoom, moved about: two fingers pinch and move
 * it, a trackpad's pinch or Ctrl and the wheel zoom where the pointer is, the
 * wheel moves it once zoomed. The canvases are the box's size whatever the
 * zoom, so a stroke is as sharp at six times as at one.
 *
 * Fingers and pens: on an iPad the hand rests on the glass while the pencil
 * writes. Once a pen has touched the box (`fingers: 'auto'`), fingers no longer
 * draw: one finger moves the page, two zoom it. Before that one finger draws,
 * and a second one turns its stroke into a pinch (two fingers are a gesture,
 * not a line). Whether the device has a pen is kept across boxes (`penSeen`,
 * `onPen`): the hand comes down before the pencil on every new sheet. And the
 * pencil always wins over the hand: a stroke the hand had under way when it
 * comes down is dropped, one the hand had just made when the pencil is first
 * seen is taken back (PALM_MS), and the hand moves no page while it writes.
 */

/**
 * The tools: their three sizes (in the drawing's units), how much pressure
 * thins them (`thinning`), how see-through they are, and whether they erase.
 */
export const TOOLS = Object.freeze({
  pen: { sizes: [2.5, 4, 7], thinning: 0.65, opacity: 1 },
  marker: { sizes: [7, 11, 18], thinning: 0.2, opacity: 1 },
  highlighter: { sizes: [16, 24, 34], thinning: 0, opacity: 0.38, multiply: true },
  eraser: { sizes: [10, 20, 40], erases: true },
});

/** The format of what `toJSON()` gives: a drawing kept with another number is not read. */
const FORMAT = 1;

/** Points closer than this (in screen pixels) to the last one add nothing but weight. */
const MIN_STEP = 0.75;

/**
 * A pencil lifted for an instant and put down again where it was (slowing at
 * a corner, pressing lightly) goes on with the same stroke, if it is back
 * within this many milliseconds. As two strokes, their round ends lay one over
 * the other, and a see-through one showed a darker dot there.
 */
const RESUME_MS = 150;

/**
 * A stroke a finger made this shortly before a pen is first seen in the box was the hand resting
 * on the glass as the pencil came: it is taken back.
 */
const PALM_MS = 1000;

/**
 * How much each new point is pulled towards the last one: the hand's tremor
 * smoothed away. Less for a pen, which is precise and sends many points: more
 * would round off the loops of handwriting.
 */
const STREAMLINE = { pen: 0.2, other: 0.35 };

const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

/**
 * What a drawing kept before may say, at most: its page's sides (in its units, a screen's CSS
 * pixels: a page several screens tall is far inside) and a stroke's width (the widest tool's is
 * 40). A drawing is a PNG anyone in a shared note may have made: without caps, one saying a page of
 * a billion units or a stroke as wide made a canvas no device could hold.
 */
export const SIDE_MAX = 20_000;
const STROKE_SIZE_MAX = 200;
/** A side or a width read from a drawing: a number within its caps, else `fallback`. */
const capped = (value, fallback, max) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : fallback;
};
const round = (n) => Math.round(n * 10) / 10;
/** Pressure in hundredths: in tenths a pen's width would change in steps. */
const roundPressure = (n) => Math.round(n * 100) / 100;

/** How wide a stroke is at a point of that pressure: half its size at a normal press. */
function radiusAt(stroke, pressure) {
  const tool = TOOLS[stroke.tool] || TOOLS.pen;
  return (stroke.size / 2) * clamp(1 + tool.thinning * (pressure - 0.5) * 2, 0.2, 1.7);
}

/**
 * Draws one stroke on a 2D context already scaled to the drawing's units, as
 * one shape. The shape is kept with the stroke (`path`) until it gets a point
 * more: zooming draws every stroke again, many times a second.
 *
 * A stroke as wide all along (the highlighter) is its line, drawn that wide
 * with round ends and joins. One whose width follows the pressure (the pen,
 * the marker) is everything within its width of its line (strokeShape). Both
 * used to be an outline, the points pushed out to each side by the width:
 * where the line turned tighter than the stroke was wide, or a pencil's many
 * close points turned that side back on itself, the outline crossed itself and
 * those bits were left out, white cuts across the stroke.
 *
 * A see-through stroke is painted solid on a layer of its own, and the layer
 * laid on the page see-through, once: so it never darkens where it covers
 * itself, however the browser paints it. The iPad paints a long line in
 * pieces, each with its round ends, and a highlighter showed a darker dot
 * every so often along it, where two pieces met.
 */
function drawStroke(ctx, stroke) {
  const tool = TOOLS[stroke.tool] || TOOLS.pen;
  if (!stroke.points.length || tool.erases) return;
  if (!stroke.path) {
    // A point more (the stroke under way): its shape and its box are made again.
    stroke.path = strokePath(stroke);
    stroke.box = null;
  }
  const { path } = stroke;
  if (tool.opacity < 1) {
    seeThrough(ctx, stroke, path, tool);
    return;
  }
  ctx.save();
  paintShape(ctx, stroke, path);
  ctx.restore();
}

/** The stroke's shape painted solid in its colour, on a context as it is. */
function paintShape(ctx, stroke, path) {
  if (lined(stroke)) {
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = radiusAt(stroke, 0.5) * 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke(path);
  } else {
    ctx.fillStyle = stroke.color;
    ctx.fill(path);
  }
}

/** The layer see-through strokes are painted on first: one for every drawing, as large as the largest stroke asked. */
let layer = null;

/**
 * A see-through stroke: solid on the layer, in the part of the canvas its box
 * takes, then that part laid on the canvas at the tool's opacity (and multiply,
 * for the highlighter). The canvas's clip (the page) holds for it too.
 */
function seeThrough(ctx, stroke, path, tool) {
  const m = ctx.getTransform();
  const box = stroke.box || (stroke.box = strokeBounds(stroke));
  // The box, a unit wider all round (the line is smoothed off its points), in the canvas's pixels.
  const corners = [[box.left - 1, box.top - 1], [box.right + 1, box.top - 1], [box.left - 1, box.bottom + 1], [box.right + 1, box.bottom + 1]]
    .map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
  const left = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0]))));
  const top = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1]))));
  const right = Math.min(ctx.canvas.width, Math.ceil(Math.max(...corners.map((c) => c[0]))));
  const bottom = Math.min(ctx.canvas.height, Math.ceil(Math.max(...corners.map((c) => c[1]))));
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return;
  layer ||= document.createElement('canvas');
  if (layer.width < width || layer.height < height) {
    layer.width = Math.max(layer.width, width);
    layer.height = Math.max(layer.height, height);
  }
  const solid = layer.getContext('2d');
  solid.setTransform(1, 0, 0, 1, 0, 0);
  solid.clearRect(0, 0, width, height);
  solid.setTransform(m.a, m.b, m.c, m.d, m.e - left, m.f - top);
  paintShape(solid, stroke, path);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = tool.opacity;
  if (tool.multiply) ctx.globalCompositeOperation = 'multiply';
  ctx.drawImage(layer, 0, 0, width, height, left, top, width, height);
  ctx.restore();
}

/** Whether a stroke is drawn as its line: as wide all along (no thinning), and more than a dot. */
const lined = (stroke) => (TOOLS[stroke.tool] || TOOLS.pen).thinning === 0 && stroke.points.length > 1;

/** A stroke's shape as a path: a dot for a single point, its line, or its discs, bands and joins. */
function strokePath(stroke) {
  const path = new Path2D();
  const points = stroke.points;
  if (points.length === 1) {
    const [x, y, p] = points[0];
    path.arc(x, y, radiusAt(stroke, p), 0, Math.PI * 2);
    return path;
  }
  if (lined(stroke)) {
    const line = simplify(centreLine(stroke));
    path.moveTo(line[0][0], line[0][1]);
    for (let i = 1; i < line.length; i++) path.lineTo(line[i][0], line[i][1]);
    return path;
  }
  const { discs, bands, joins } = strokeShape(stroke);
  for (const [x, y, r] of discs) {
    path.moveTo(x + r, y);
    path.arc(x, y, r, 0, Math.PI * 2);
    path.closePath();
  }
  for (const corners of [...bands, ...joins]) {
    path.moveTo(corners[0][0], corners[0][1]);
    for (let i = 1; i < corners.length; i++) path.lineTo(corners[i][0], corners[i][1]);
    path.closePath();
  }
  return path;
}

/** The most a stroke's line turns between two of its pieces, in a curve: it stays round. */
const TURN_STEP = Math.PI / 16;
/** How far (in the drawing's units, its width included) the line kept may stray from the one drawn. */
const TOLERANCE = 0.2;
/** How far a join may fall short of the disc's round, in the drawing's units: none to see. */
const NOTCH = 0.02;
/** The most the bands' ends may turn on a side at a join: more, and the disc is drawn there. */
const JOIN_TURN = Math.PI / 3;
/** The most points of the line one straight piece of it may stand for. */
const RUN = 32;

/**
 * The shape of a stroke whose width follows the pressure, as plain numbers,
 * along its line (smoothed as it is drawn): `bands` (four corners each)
 * joining each two points of the line along the outer tangents of their
 * discs, `joins` filling what two bands leave out of the disc where they meet
 * (the polygon of their corners on it, rounded along it where they part), and
 * whole `discs` ([x, y, r]) at the ends and where the line turns sharply.
 * Every one turns the same way round, so filled together (nonzero) they are
 * their union: nothing within the width is left out, however tight the line
 * turns, and nothing is counted twice. The points of the line that a straight
 * piece stands for are left out.
 */
export function strokeShape(stroke) {
  const line = simplify(centreLine(stroke));
  const bands = line.slice(1).map((to, i) => bandBetween(line[i], to));
  const discs = [];
  const joins = [];
  line.forEach((point, i) => {
    const join = bands[i - 1] && bands[i] ? joinAt(point, bands[i - 1], bands[i]) : null;
    if (join) joins.push(join);
    else discs.push(point);
  });
  return { discs, bands: bands.filter(Boolean).map((band) => band.corners), joins };
}

/**
 * What a disc of the line adds to the two bands that meet at it. Each band
 * stops at the chord between its corners on the disc, and what is between the
 * two chords is the polygon of those four corners, with the disc's round
 * between the two corners of a side where they part. Its corners in the order
 * of their angle round the disc: it turns as arc() does. Null when a side's
 * corners part too far (a sharp turn, or the width changing fast): the whole
 * disc then.
 */
function joinAt([x, y, r], before, after) {
  for (let side = 0; side < 2; side++) {
    const [ax, ay] = before.normals[side];
    const [bx, by] = after.normals[side];
    if (Math.acos(clamp(ax * bx + ay * by, -1, 1)) > JOIN_TURN) return null;
  }
  const angles = [before.sides[0][1], before.sides[1][1], after.sides[0][0], after.sides[1][0]]
    .map(([cx, cy]) => Math.atan2(cy - y, cx - x))
    .sort((a, b) => a - b);
  // The widest step round the disc whose chord stays within NOTCH of it.
  const step = 2 * Math.acos(clamp(1 - NOTCH / r, -1, 1));
  const polygon = [];
  angles.forEach((from, k) => {
    const to = k < 3 ? angles[k + 1] : angles[0] + 2 * Math.PI;
    const pieces = to - from < Math.PI / 2 ? Math.ceil((to - from) / step) : 1;
    for (let j = 0; j < pieces; j++) {
      const angle = from + ((to - from) * j) / pieces;
      polygon.push([x + r * Math.cos(angle), y + r * Math.sin(angle)]);
    }
  });
  return polygon;
}

/**
 * The line a stroke's points make, as drawn (through their midpoints, rounded),
 * with its width: [x, y, r]. Then eased a little (each point a quarter towards
 * each neighbour, twice): what a screen reports in whole pixels, and the hand's
 * tremor, made the line zigzag by a fraction of a unit, which no one sees but
 * which kept every point of it.
 */
function centreLine(stroke) {
  const points = stroke.points;
  const n = points.length;
  let line = [[points[0][0], points[0][1], radiusAt(stroke, points[0][2])]];
  let [fx, fy, fr] = line[0];
  for (let i = 1; i < n - 1; i++) {
    const [cx, cy] = points[i];
    const cr = radiusAt(stroke, points[i][2]);
    const tx = (cx + points[i + 1][0]) / 2;
    const ty = (cy + points[i + 1][1]) / 2;
    const tr = (cr + radiusAt(stroke, points[i + 1][2])) / 2;
    const pieces = clamp(Math.ceil(turnOf([fx, fy], [cx, cy], [tx, ty]) / TURN_STEP), 1, 8);
    for (let k = 1; k <= pieces; k++) {
      const t = k / pieces;
      const s = 1 - t;
      const a = s * s;
      const b = 2 * s * t;
      const c = t * t;
      line.push([a * fx + b * cx + c * tx, a * fy + b * cy + c * ty, a * fr + b * cr + c * tr]);
    }
    [fx, fy, fr] = [tx, ty, tr];
  }
  line.push([points[n - 1][0], points[n - 1][1], radiusAt(stroke, points[n - 1][2])]);
  for (let pass = 0; pass < 2; pass++) line = ease(line);
  return line;
}

/** Each point of a line a quarter of the way towards each neighbour; the ends stay. */
function ease(line) {
  const out = [line[0]];
  for (let i = 1; i < line.length - 1; i++) {
    const [ax, ay, ar] = line[i - 1];
    const [x, y, r] = line[i];
    const [bx, by, br] = line[i + 1];
    out.push([(ax + 2 * x + bx) / 4, (ay + 2 * y + by) / 4, (ar + 2 * r + br) / 4]);
  }
  if (line.length > 1) out.push(line[line.length - 1]);
  return out;
}

/** How much the way from a to c turns to go on to b, in radians. */
function turnOf(a, c, b) {
  const ux = c[0] - a[0];
  const uy = c[1] - a[1];
  const vx = b[0] - c[0];
  const vy = b[1] - c[1];
  if ((!ux && !uy) || (!vx && !vy)) return 0;
  return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
}

/** The line without the points a straight piece stands for (within TOLERANCE, its width included). */
function simplify(line) {
  if (line.length < 3) return line;
  const kept = [line[0]];
  let from = 0;
  for (let i = 2; i < line.length; i++) {
    if (i - from > RUN || !straight(line, from, i)) {
      from = i - 1;
      kept.push(line[from]);
    }
  }
  kept.push(line[line.length - 1]);
  return kept;
}

/** Whether the straight piece from `from` to `to` passes by every point between, as wide as each. */
function straight(line, from, to) {
  const [ax, ay, ar] = line[from];
  const [bx, by, br] = line[to];
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  for (let j = from + 1; j < to; j++) {
    const [x, y, r] = line[j];
    const t = len2 ? clamp(((x - ax) * dx + (y - ay) * dy) / len2, 0, 1) : 0;
    if (Math.hypot(ax + dx * t - x, ay + dy * t - y) + Math.abs(ar + (br - ar) * t - r) > TOLERANCE) return false;
  }
  return true;
}

/**
 * The band between two discs of the line: its four corners where their outer
 * tangents touch them, turning as a disc drawn by arc() does; each side's two
 * corners, from the first disc to the second; and the tangents' normals, out
 * from each side. None when one disc holds the other.
 */
function bandBetween([x1, y1, r1], [x2, y2, r2]) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const d = Math.hypot(dx, dy);
  if (d <= Math.abs(r1 - r2) + 1e-6) return null;
  const ux = dx / d;
  const uy = dy / d;
  // The normals lean towards the narrower end, as much as the width changes along the band.
  const a = (r1 - r2) / d;
  const b = Math.sqrt(1 - a * a);
  const left = [a * ux - b * uy, a * uy + b * ux];
  const right = [a * ux + b * uy, a * uy - b * ux];
  const sides = [left, right].map(([nx, ny]) => [[x1 + r1 * nx, y1 + r1 * ny], [x2 + r2 * nx, y2 + r2 * ny]]);
  const corners = [sides[0][0], sides[0][1], sides[1][1], sides[1][0]];
  return { corners: area(corners) < 0 ? corners.reverse() : corners, sides, normals: [left, right] };
}

/** Twice the signed area of a polygon: positive when it turns as arc() draws a disc on a canvas. */
export function area(corners) {
  let sum = 0;
  corners.forEach(([x, y], i) => {
    const [nx, ny] = corners[(i + 1) % corners.length];
    sum += x * ny - nx * y;
  });
  return sum;
}

/** The box a stroke takes, its width included: { left, top, right, bottom }. */
function strokeBounds(stroke) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const [x, y, p] of stroke.points) {
    const r = radiusAt(stroke, p);
    left = Math.min(left, x - r);
    top = Math.min(top, y - r);
    right = Math.max(right, x + r);
    bottom = Math.max(bottom, y + r);
  }
  return { left, top, right, bottom };
}

/** Whether a circle at (x, y) of radius r touches a stroke: what the eraser asks. */
export function touches(stroke, x, y, r) {
  const box = stroke.box || (stroke.box = strokeBounds(stroke));
  if (x + r < box.left || x - r > box.right || y + r < box.top || y - r > box.bottom) return false;
  const points = stroke.points;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay, ap] = points[i];
    const [bx, by] = points[Math.min(points.length - 1, i + 1)];
    const reach = r + radiusAt(stroke, ap);
    // The nearest point of the segment a → b to (x, y).
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? clamp(((x - ax) * dx + (y - ay) * dy) / len2, 0, 1) : 0;
    if (Math.hypot(ax + dx * t - x, ay + dy * t - y) <= reach) return true;
  }
  return false;
}

/**
 * A stroke with what a round eraser at (x, y) of radius r covers taken out:
 * the pieces left, as strokes of their own (none when it took it all), or null
 * when it touches nothing. Drawings stay strokes, so they stay sharp and
 * editable: the stroke's points under the eraser go, its long segments first
 * cut into points close enough for the gap to follow the eraser. A point goes
 * when the stroke's round end there would still reach into the eraser, so a
 * piece ends just at the eraser's edge, whatever the stroke's width.
 */
export function cut(stroke, x, y, r) {
  if (!touches(stroke, x, y, r)) return null;
  const step = Math.max(0.5, r / 3);
  const points = [];
  stroke.points.forEach((point, i) => {
    const next = stroke.points[i + 1];
    points.push(point);
    if (!next) return;
    // Only where the eraser comes near is a segment cut into close points: the rest of the stroke
    // keeps its own (a straight run between them draws the same), or every pass of the eraser made
    // the whole stroke heavier.
    const dx = next[0] - point[0];
    const dy = next[1] - point[1];
    const len2 = dx * dx + dy * dy;
    const t0 = len2 ? clamp(((x - point[0]) * dx + (y - point[1]) * dy) / len2, 0, 1) : 0;
    const reach = r + Math.max(radiusAt(stroke, point[2]), radiusAt(stroke, next[2])) + step;
    if (Math.hypot(point[0] + dx * t0 - x, point[1] + dy * t0 - y) > reach) return;
    const parts = Math.floor(Math.hypot(dx, dy) / step);
    for (let k = 1; k < parts; k++) {
      const t = k / parts;
      const at = [point[0] + dx * t, point[1] + dy * t];
      if (Math.hypot(at[0] - x, at[1] - y) > reach) continue;
      points.push([round(at[0]), round(at[1]), roundPressure(point[2] + (next[2] - point[2]) * t)]);
    }
  });
  const pieces = [];
  let run = [];
  let removed = false;
  for (const point of points) {
    if (Math.hypot(point[0] - x, point[1] - y) < r + radiusAt(stroke, point[2])) {
      removed = true;
      if (run.length) pieces.push(run);
      run = [];
    } else {
      run.push(point);
    }
  }
  if (!removed) return null;
  if (run.length) pieces.push(run);
  // A piece of a single point would be a dot the eraser left behind.
  return pieces.filter((piece) => piece.length > 1)
    .map((piece) => ({ tool: stroke.tool, color: stroke.color, size: stroke.size, points: piece }));
}

/**
 * Ink in a box: two canvases laid over it (the page with what is drawn, and
 * the stroke being drawn on top), sized to the box and to the screen's pixels.
 * The page is drawn in them, as large as the box allows within `margin`, then
 * zoomed and moved.
 *
 * @param {HTMLElement} host   the box; it is given `position: relative` if it has none
 * @param {object} options
 * @param {number} options.width   the drawing's width in its own units
 * @param {number} options.height  and its height
 * @param {object} [options.data]  a drawing kept before (`toJSON()`), to go on with
 * @param {'auto'|'draw'|'never'} [options.fingers]  whether a finger draws: 'auto', until a pen is seen
 * @param {boolean} [options.penSeen]  a pen was seen on this device before (another box): fingers start out not drawing
 * @param {Function} [options.onPen]   () → the first time a pen touches this box, to remember for the next
 * @param {number} [options.margin]   room around the whole page, in CSS pixels
 * @param {number} [options.maxZoom]  how far in the page may be zoomed
 * @param {string} [options.paper]    the page's colour
 * @param {Function} [options.onChange]  () → after every stroke, erasing, undo or redo
 * @param {Function} [options.onView]    (zoom) → after the page was zoomed or moved
 * @param {Function} [options.blankPage] (box) → { width, height }: the page a new drawing has
 *   while nothing is on it yet, for the box's size (CSS pixels) as it is laid out again
 */
export function createInk(host, {
  width, height, data = null, fingers = 'auto', penSeen: seenBefore = false, margin = 12, maxZoom = 6, paper: paperColor = '#ffffff',
  onChange = () => {}, onPen = () => {}, onView = () => {}, blankPage = null,
}) {
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  const layer = () => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none;';
    host.append(canvas);
    return canvas;
  };
  const paper = layer();
  const live = layer();
  const paperCtx = paper.getContext('2d');
  const liveCtx = live.getContext('2d');

  let size = { width: capped(width, 1, SIDE_MAX), height: capped(height, 1, SIDE_MAX) };
  let strokes = [];
  if (data?.v === FORMAT && Array.isArray(data.strokes)) {
    size = { width: capped(data.width, width, SIDE_MAX), height: capped(data.height, height, SIDE_MAX) };
    strokes = data.strokes.filter((s) => TOOLS[s.tool] && Array.isArray(s.points)).map((s) => ({
      tool: s.tool, color: String(s.color).slice(0, 32), size: capped(s.size, 4, STROKE_SIZE_MAX),
      points: chunk(s.points),
    }));
  }
  /** Every state the drawing has been in, for undo and redo: strokes are never changed, only replaced. */
  const history = [strokes];
  let at = 0;

  /** `whole`: the eraser takes whole strokes, not only what it covers. */
  let pen = { tool: 'pen', color: '#1c1c1e', size: 1, whole: false };
  /** The box's size, pixels per unit at zoom 1 (the whole page in view), and the screen's pixels per CSS pixel. */
  let box = { width: 0, height: 0 };
  let base = 1;
  let ratio = 1;
  /** The zoom, and where the page's corner is in the box (CSS pixels). */
  const view = { zoom: 1, x: 0, y: 0 };
  let penSeen = fingers === 'never' || Boolean(seenBefore);
  /** The last stroke a finger finished, and when: the hand's, if a pen comes right after (PALM_MS). */
  let lastTouch = null;
  let current = null;
  /** The strokes as the eraser under way is leaving them, shown in place of the drawing's until it lifts. */
  let draft = null;
  let frame = 0;
  /** The pinch or move the fingers on the glass are making, if any. */
  let gesture = null;
  /** Where a mouse or a pen over the glass is (drawing's units): the eraser is drawn there, as large as it erases. */
  let hover = null;
  /** The stroke a pencil just lifted from, when, and the drawing's state it made: what it may go on with. */
  let lifted = null;

  /** Pixels per unit now. */
  const scale = () => base * view.zoom;

  /** The page kept in sight: centred while it fits, never moved off further than it needs. */
  function keepInView() {
    const k = scale();
    const place = (offset, page, room) => (page <= room - 2 * margin
      ? (room - page) / 2
      : clamp(offset, room - margin - page, margin));
    view.x = place(view.x, size.width * k, box.width);
    view.y = place(view.y, size.height * k, box.height);
  }

  /** The canvases matched to the box's size and the screen's pixels; everything drawn again. */
  function fit() {
    const rect = host.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    box = { width: rect.width, height: rect.height };
    // Nothing on a new page yet: it takes the box as it settles. In the phone app the keyboard
    // that was up for the note made the box short as the sheet opened, and the page stayed so.
    if (blankPage && !current && !strokes.length && history.length === 1) size = blankPage(box);
    base = Math.min((box.width - 2 * margin) / size.width, (box.height - 2 * margin) / size.height);
    ratio = Math.min(window.devicePixelRatio || 1, 3);
    for (const canvas of [paper, live]) {
      canvas.width = Math.round(box.width * ratio);
      canvas.height = Math.round(box.height * ratio);
    }
    keepInView();
    paint();
    paintLive();
  }

  /** A context drawn in the drawing's units, cut to the page. */
  function onPage(ctx) {
    const k = scale();
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.beginPath();
    ctx.rect(view.x, view.y, size.width * k, size.height * k);
    ctx.clip();
    ctx.setTransform(ratio * k, 0, 0, ratio * k, ratio * view.x, ratio * view.y);
  }

  function paint() {
    const k = scale();
    paperCtx.save();
    paperCtx.setTransform(1, 0, 0, 1, 0, 0);
    paperCtx.clearRect(0, 0, paper.width, paper.height);
    // The page, lifted a little off what is around it.
    paperCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
    paperCtx.shadowColor = 'rgba(0, 0, 0, 0.14)';
    paperCtx.shadowBlur = 14 * ratio;
    paperCtx.shadowOffsetY = 2 * ratio;
    paperCtx.fillStyle = paperColor;
    paperCtx.fillRect(view.x, view.y, size.width * k, size.height * k);
    paperCtx.shadowColor = 'transparent';
    onPage(paperCtx);
    // Only the strokes in sight: zoomed in, most of a drawing isn't, and each is drawn again on every frame.
    const left = -view.x / k;
    const top = -view.y / k;
    const right = (box.width - view.x) / k;
    const bottom = (box.height - view.y) / k;
    for (const stroke of draft || strokes) {
      const bounds = stroke.box || (stroke.box = strokeBounds(stroke));
      if (bounds.right >= left && bounds.left <= right && bounds.bottom >= top && bounds.top <= bottom) drawStroke(paperCtx, stroke);
    }
    paperCtx.restore();
  }

  function paintLive() {
    liveCtx.save();
    liveCtx.setTransform(1, 0, 0, 1, 0, 0);
    liveCtx.clearRect(0, 0, live.width, live.height);
    if (current && !TOOLS[current.stroke.tool].erases) {
      onPage(liveCtx);
      drawStroke(liveCtx, current.stroke);
    }
    liveCtx.restore();
    const tool = TOOLS[pen.tool];
    if (hover && tool.erases) {
      // A ring, dark with a light edge: seen over the page, a stroke of any colour or the space around.
      const k = scale();
      const r = (tool.sizes[pen.size] / 2) * k;
      const x = view.x + hover[0] * k;
      const y = view.y + hover[1] * k;
      liveCtx.save();
      liveCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
      liveCtx.beginPath();
      liveCtx.arc(x, y, Math.max(r, 2), 0, Math.PI * 2);
      liveCtx.lineWidth = 3;
      liveCtx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      liveCtx.stroke();
      liveCtx.lineWidth = 1.25;
      liveCtx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
      liveCtx.stroke();
      liveCtx.restore();
    }
  }

  /** On the next frame: the stroke under way only, or the page too (zoomed or moved). */
  let wholePage = false;
  const paintSoon = (whole = false) => {
    wholePage ||= whole;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (wholePage) paint();
      wholePage = false;
      paintLive();
    });
  };

  /** A state the drawing is now in: what came after the one undone is dropped. */
  function commit(next) {
    history.length = at + 1;
    history.push(next);
    at = history.length - 1;
    strokes = next;
    onChange();
  }

  /** Where a point of the screen is, in the drawing's units. */
  const toDrawing = (clientX, clientY) => {
    const rect = live.getBoundingClientRect();
    return [(clientX - rect.left - view.x) / scale(), (clientY - rect.top - view.y) / scale()];
  };

  /* --------------------------------- zoom --------------------------------- */

  /** The zoom changed to `zoom`, the drawing's point `anchor` put at (clientX, clientY). */
  function zoomTo(zoom, anchor, clientX, clientY) {
    const rect = live.getBoundingClientRect();
    const before = view.zoom;
    view.zoom = clamp(zoom, 1, maxZoom);
    view.x = clientX - rect.left - anchor[0] * scale();
    view.y = clientY - rect.top - anchor[1] * scale();
    keepInView();
    paintSoon(true);
    if (view.zoom !== before) onView(view.zoom);
  }

  /**
   * The fingers on the glass, from a touch event: Safari tells of every finger
   * there in each one, which its pointer events don't always do for two at
   * once. An Apple Pencil comes as a touch too (`stylus`): it is not a finger.
   */
  const fingersOf = (ev) => [...ev.touches].filter((touch) => touch.touchType !== 'stylus');

  /** Where the fingers are together: their middle, and how far apart (0 for one). */
  function spread(touches) {
    const x = touches.reduce((sum, touch) => sum + touch.clientX, 0) / touches.length;
    const y = touches.reduce((sum, touch) => sum + touch.clientY, 0) / touches.length;
    const apart = touches.length > 1 ? Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY) : 0;
    return { x, y, apart };
  }

  /** A pinch or a move starts (or starts again with the fingers now down) from how the page is now. */
  function startGesture(touches) {
    const { x, y, apart } = spread(touches);
    gesture = { apart, zoom: view.zoom, anchor: toDrawing(x, y) };
  }

  function moveGesture(touches) {
    const { x, y, apart } = spread(touches);
    const zoom = gesture.apart && apart ? gesture.zoom * (apart / gesture.apart) : view.zoom;
    zoomTo(zoom, gesture.anchor, x, y);
  }

  const fingerDraws = () => fingers === 'draw' || (fingers === 'auto' && !penSeen);

  /**
   * Fingers come down: two or more pinch (a stroke a first one started is
   * dropped: it was the start of the gesture); one moves the page when fingers
   * don't draw. Nothing while the pencil is drawing: that is the hand on the glass.
   */
  function onTouchStart(ev) {
    ev.preventDefault();
    const touches = fingersOf(ev);
    if (!touches.length || current?.pointerType === 'pen' || current?.pointerType === 'mouse') return;
    if (touches.length > 1 || gesture || !fingerDraws()) {
      if (current) cancel();
      startGesture(touches);
    }
  }

  function onTouchMove(ev) {
    ev.preventDefault();
    // The hand on the glass while the pencil writes moves nothing: the line would go off its way.
    if (current?.pointerType === 'pen') return;
    if (gesture) moveGesture(fingersOf(ev));
  }

  /** The fingers left go on moving the page; the last one lifted ends the gesture. */
  function onTouchEnd(ev) {
    if (!gesture) return;
    const touches = fingersOf(ev);
    if (touches.length) startGesture(touches);
    else gesture = null;
  }

  /** A trackpad's pinch (the browser sends it as Ctrl and the wheel), Ctrl and the wheel: zoom; the wheel: move. */
  function onWheel(ev) {
    if (ev.ctrlKey || ev.metaKey) {
      ev.preventDefault();
      // A trackpad sends many small steps, a mouse's wheel a few large ones: no more than ×1.65 a step.
      zoomTo(view.zoom * Math.exp(-clamp(ev.deltaY, -50, 50) * 0.01), toDrawing(ev.clientX, ev.clientY), ev.clientX, ev.clientY);
    } else if (view.zoom > 1) {
      ev.preventDefault();
      view.x -= ev.deltaX;
      view.y -= ev.deltaY;
      keepInView();
      paintSoon(true);
    }
  }

  /* -------------------------------- strokes ------------------------------- */

  /** A point of the stroke being drawn: smoothed, with its pressure (or its speed standing for it). */
  function addPoint(ev) {
    const [rawX, rawY] = toDrawing(ev.clientX, ev.clientY);
    const { stroke, last } = current;
    stroke.path = null;
    stroke.box = null;
    if (!last) {
      const pressure = ev.pointerType === 'pen' && ev.pressure > 0 ? ev.pressure : 0.5;
      stroke.points.push([round(rawX), round(rawY), roundPressure(pressure)]);
      current.last = [rawX, rawY, pressure];
      return;
    }
    const pull = ev.pointerType === 'pen' ? STREAMLINE.pen : STREAMLINE.other;
    const x = last[0] + (rawX - last[0]) * (1 - pull);
    const y = last[1] + (rawY - last[1]) * (1 - pull);
    const step = Math.hypot(x - last[0], y - last[1]);
    if (step * scale() < MIN_STEP) return;
    let pressure;
    if (ev.pointerType === 'pen' && ev.pressure > 0) {
      pressure = ev.pressure;
    } else {
      // Fast is thin, slow is full, eased so the width doesn't jump.
      const target = clamp(0.8 - step / (stroke.size * 5), 0.25, 0.8);
      pressure = last[2] + (target - last[2]) * 0.3;
    }
    stroke.points.push([round(x), round(y), roundPressure(pressure)]);
    current.last = [x, y, pressure];
  }

  /**
   * The eraser where an event puts it, and on the way there from where it was
   * (in steps of half its radius: moved fast, it still leaves nothing between):
   * what it covers taken out of the strokes, or the strokes it touches whole.
   */
  function erase(ev) {
    const [x, y] = toDrawing(ev.clientX, ev.clientY);
    const r = current.stroke.size / 2;
    const [fromX, fromY] = current.last || [x, y];
    const steps = Math.max(1, Math.ceil(Math.hypot(x - fromX, y - fromY) / (r / 2)));
    let changed = false;
    for (let s = 1; s <= steps; s++) {
      const atX = fromX + ((x - fromX) * s) / steps;
      const atY = fromY + ((y - fromY) * s) / steps;
      const next = [];
      let here = false;
      for (const stroke of draft) {
        const pieces = current.whole ? (touches(stroke, atX, atY, r) ? [] : null) : cut(stroke, atX, atY, r);
        if (pieces) {
          here = true;
          next.push(...pieces);
        } else {
          next.push(stroke);
        }
      }
      if (here) {
        draft = next;
        changed = true;
      }
    }
    current.last = [x, y];
    if (changed) {
      current.changed = true;
      paintSoon(true);
    }
  }

  const capture = (ev) => {
    try {
      live.setPointerCapture(ev.pointerId);
    } catch { /* a pointer already gone: it still goes on while it is over the box */ }
  };

  /**
   * The stroke a pencil put down again goes on with (RESUME_MS): the last one
   * drawn, as it was left (nothing undone or drawn since), with the same pen,
   * and its end within its width of where the pencil is. Null for any other.
   */
  function resumable(ev) {
    const was = lifted;
    lifted = null;
    if (!was || ev.pointerType !== 'pen' || ev.timeStamp - was.time > RESUME_MS) return null;
    const { stroke } = was;
    if (at !== was.at || strokes[strokes.length - 1] !== stroke) return null;
    if (stroke.tool !== pen.tool || stroke.color !== pen.color || stroke.size !== TOOLS[pen.tool].sizes[pen.size]) return null;
    const [x, y] = toDrawing(ev.clientX, ev.clientY);
    const end = stroke.points[stroke.points.length - 1];
    return Math.hypot(x - end[0], y - end[1]) <= stroke.size / 2 ? stroke : null;
  }

  /**
   * A pen comes down: from now on fingers don't draw, here and (`onPen`) in the boxes after. What
   * the hand is doing gives way: its stroke under way is dropped, the page it was moving stops,
   * and the stroke it made just before, if the pen is new here, is taken back (PALM_MS).
   */
  function penDown(ev) {
    if (current?.pointerType === 'touch') cancel();
    gesture = null;
    if (penSeen) return;
    penSeen = true;
    onPen();
    const palm = lastTouch;
    lastTouch = null;
    if (palm && ev.timeStamp - palm.time <= PALM_MS && at > 0 && at === palm.at && strokes[strokes.length - 1] === palm.stroke) {
      // As if it had never been drawn: no step left for undo to bring it back.
      history.length = at;
      at -= 1;
      strokes = history[at];
      onChange();
      paint();
    }
  }

  function onDown(ev) {
    if (ev.pointerType === 'pen') penDown(ev);
    // A finger draws alone, and only when fingers draw; together they are the touch events' (above).
    if (ev.pointerType === 'touch' && (gesture || !fingerDraws())) return;
    if (current || ev.button > 0) return;
    ev.preventDefault();
    capture(ev);
    const tool = TOOLS[pen.tool];
    const resumed = tool.erases ? null : resumable(ev);
    current = {
      id: ev.pointerId,
      pointerType: ev.pointerType,
      stroke: { tool: pen.tool, color: pen.color, size: tool.sizes[pen.size], points: [] },
      last: null,
      whole: Boolean(pen.whole),
      resumed: Boolean(resumed),
    };
    if (resumed) {
      // Drawn from here on as the stroke under way, and taken off the page until it is lifted.
      current.stroke.points = resumed.points.slice();
      current.last = resumed.points[resumed.points.length - 1].slice();
      strokes = strokes.slice(0, -1);
      paint();
    }
    if (tool.erases) {
      draft = strokes;
      erase(ev);
    } else {
      addPoint(ev);
      paintSoon();
    }
  }

  function onMove(ev) {
    if (ev.pointerType !== 'touch') {
      hover = toDrawing(ev.clientX, ev.clientY);
      if (TOOLS[pen.tool].erases && !current) paintSoon();
    }
    if (!current || ev.pointerId !== current.id) return;
    ev.preventDefault();
    // Every point the screen saw since the last frame, not just the last: curves stay round.
    const events = ev.getCoalescedEvents?.() || [];
    for (const one of events.length ? events : [ev]) {
      if (draft) erase(one);
      else addPoint(one);
    }
    // The stroke under way, or the eraser's ring following it.
    paintSoon();
  }

  function onUp(ev) {
    if (!current || ev.pointerId !== current.id) return;
    if (draft) {
      // The whole pass of the eraser is one step to undo.
      const next = draft;
      const { changed } = current;
      draft = null;
      current = null;
      if (changed) commit(next);
      paint();
      return;
    }
    const { stroke, last } = current;
    // The stroke ends where the pointer was lifted, not a little behind it (the smoothing lags).
    const [x, y] = toDrawing(ev.clientX, ev.clientY);
    if (last && Math.hypot(x - last[0], y - last[1]) * scale() >= MIN_STEP) {
      stroke.points.push([round(x), round(y), roundPressure(last[2])]);
      stroke.path = null;
      stroke.box = null;
    }
    const { resumed } = current;
    current = null;
    paintLive();
    if (resumed) {
      // The same step as the stroke it went on with: one undo takes it all.
      history[at] = [...strokes, stroke];
      strokes = history[at];
      onChange();
      paint();
    } else if (stroke.points.length) {
      commit([...strokes, stroke]);
      paint();
    }
    lifted = ev.pointerType === 'pen' && stroke.points.length ? { stroke, time: ev.timeStamp, at } : null;
    lastTouch = ev.pointerType === 'touch' && !resumed && stroke.points.length ? { stroke, time: ev.timeStamp, at } : null;
  }

  /** The stroke under way, dropped (a gesture, the pointer taken away by the system). */
  function cancel() {
    // A stroke it was going on with is back on the page as it was.
    if (current?.resumed) {
      strokes = history[at];
      paint();
    }
    current = null;
    if (draft) {
      draft = null;
      paint();
    }
    paintLive();
  }

  function onCancel(ev) {
    if (current?.id === ev.pointerId) cancel();
  }

  live.addEventListener('pointerdown', onDown);
  live.addEventListener('pointermove', onMove);
  live.addEventListener('pointerup', onUp);
  live.addEventListener('pointercancel', onCancel);
  live.addEventListener('pointerleave', () => {
    hover = null;
    paintSoon();
  });
  live.addEventListener('wheel', onWheel, { passive: false });
  // The fingers' gestures; stopping their default also keeps Safari from scrolling, zooming or
  // selecting on a touch.
  live.addEventListener('touchstart', onTouchStart, { passive: false });
  live.addEventListener('touchmove', onTouchMove, { passive: false });
  live.addEventListener('touchend', onTouchEnd);
  live.addEventListener('touchcancel', onTouchEnd);
  // Safari's own pinch, which would zoom the whole page instead.
  const stop = (ev) => ev.preventDefault();
  for (const name of ['gesturestart', 'gesturechange', 'gestureend']) live.addEventListener(name, stop);
  const observer = new ResizeObserver(() => fit());
  observer.observe(host);
  fit();

  return {
    /** The tool, colour and size (0, 1 or 2) the next stroke uses; any of them. */
    use(next) {
      pen = { ...pen, ...next };
      // The eraser's ring shows, goes or changes size where the pointer is.
      paintSoon();
    },
    get pen() { return { ...pen }; },
    /** The drawing's size in its own units. */
    get size() { return { ...size }; },
    /** How far in the page is zoomed: 1 is all of it in view. */
    get zoom() { return view.zoom; },
    /** The whole page in view again. */
    resetView() {
      const before = view.zoom;
      view.zoom = 1;
      keepInView();
      paintSoon(true);
      if (before !== 1) onView(1);
    },
    get isEmpty() { return !strokes.length; },
    get canUndo() { return at > 0; },
    get canRedo() { return at < history.length - 1; },
    undo() {
      if (at === 0) return;
      strokes = history[--at];
      paint();
      onChange();
    },
    redo() {
      if (at >= history.length - 1) return;
      strokes = history[++at];
      paint();
      onChange();
    },
    /** Everything off the page, as a step that can be undone. */
    clear() {
      if (strokes.length) {
        commit([]);
        paint();
      }
    },
    fit,
    /** The box that holds every stroke, in the drawing's units; null when there are none. */
    bounds() {
      if (!strokes.length) return null;
      const boxes = strokes.map((stroke) => stroke.box || (stroke.box = strokeBounds(stroke)));
      return {
        left: Math.min(...boxes.map((b) => b.left)),
        top: Math.min(...boxes.map((b) => b.top)),
        right: Math.max(...boxes.map((b) => b.right)),
        bottom: Math.max(...boxes.map((b) => b.bottom)),
      };
    },
    /**
     * The drawing on a new canvas: `area` the part of it (in its units, all of it
     * by default), `scale` pixels per unit, `background` a colour under it or none.
     */
    render({ area = { left: 0, top: 0, right: size.width, bottom: size.height }, scale: k = 2, background = null } = {}) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round((area.right - area.left) * k));
      canvas.height = Math.max(1, Math.round((area.bottom - area.top) * k));
      const ctx = canvas.getContext('2d');
      if (background) {
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.setTransform(k, 0, 0, k, -area.left * k, -area.top * k);
      for (const stroke of strokes) drawStroke(ctx, stroke);
      return canvas;
    },
    /** The drawing as data to keep: its size and its strokes, every point three numbers in a row. */
    toJSON() {
      return {
        v: FORMAT,
        width: round(size.width),
        height: round(size.height),
        strokes: strokes.map((s) => ({ tool: s.tool, color: s.color, size: s.size, points: s.points.flat() })),
      };
    },
    /**
     * Put away (its window hidden in Cronum Work, main.js pause): the stroke under way dropped,
     * no frame waiting, the box's size not followed. resume() fits it again and draws it whole.
     */
    pause() {
      if (current) cancel();
      gesture = null;
      cancelAnimationFrame(frame);
      frame = 0;
      observer.disconnect();
    },
    resume() {
      observer.observe(host);
      fit();
    },
    destroy() {
      observer.disconnect();
      cancelAnimationFrame(frame);
      paper.remove();
      live.remove();
    },
  };
}

/** [x, y, p, x, y, p…] → [[x, y, p], …], skipping anything that isn't a number. */
function chunk(flat) {
  const points = [];
  for (let i = 0; i + 2 < flat.length; i += 3) {
    const point = [Number(flat[i]), Number(flat[i + 1]), Number(flat[i + 2])];
    if (point.every(Number.isFinite)) points.push(point);
  }
  return points;
}
