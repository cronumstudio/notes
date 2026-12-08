/**
 * What changed between two versions of a note, without a library: Myers'
 * shortest edit script over any two sequences, and the blocks of two notes
 * (paragraphs, headings, list items, tables…) paired up, so a block that was
 * edited, not added or taken out, can have its words compared.
 *
 * Pure: no DOM and no imports, so the smoke test runs it in Node. The history
 * dialog (dialogs.js) draws what it finds.
 */

/** Beyond this many differences two sequences are taken as all new: the work grows with their square. */
const MAX_EDITS = 2000;

/**
 * The shortest way from `a` to `b`, one step per element:
 * `{ op: 'same', a, b }`, `{ op: 'del', a }` or `{ op: 'ins', b }`, with the
 * elements' indexes, in order.
 */
export function diff(a, b, equal = Object.is) {
  let start = 0;
  while (start < a.length && start < b.length && equal(a[start], b[start])) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && equal(a[endA - 1], b[endB - 1])) { endA--; endB--; }
  const steps = [];
  for (let i = 0; i < start; i++) steps.push({ op: 'same', a: i, b: i });
  for (const step of middle(a.slice(start, endA), b.slice(start, endB), equal)) {
    steps.push({ op: step.op, a: step.a == null ? undefined : step.a + start, b: step.b == null ? undefined : step.b + start });
  }
  for (let i = 0; i < a.length - endA; i++) steps.push({ op: 'same', a: endA + i, b: endB + i });
  return steps;
}

/** Myers' algorithm, with the furthest point of each diagonal kept per round to walk back. */
function middle(a, b, equal) {
  const n = a.length;
  const m = b.length;
  const everything = () => [...a.map((_, i) => ({ op: 'del', a: i })), ...b.map((_, j) => ({ op: 'ins', b: j }))];
  if (!n || !m) return everything();
  const max = Math.min(n + m, MAX_EDITS);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && equal(a[x], b[y])) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) return walkBack(trace, n, m, off);
    }
  }
  return everything();
}

function walkBack(trace, n, m, off) {
  const steps = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? k + 1 : k - 1;
    const prevX = v[off + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) steps.push({ op: 'same', a: --x, b: --y });
    if (d > 0) steps.push(x === prevX ? { op: 'ins', b: --y } : { op: 'del', a: --x });
  }
  return steps.reverse();
}

/** The words of a text and each mark of punctuation, with where they are: `{ text, start, end }`. */
export function words(text) {
  return [...String(text).matchAll(/[\p{L}\p{N}\p{M}_'’]+|[^\s\p{L}\p{N}\p{M}_'’]/gu)]
    .map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));
}

/** How alike two texts are by their words, from 0 (nothing shared) to 1 (the same words). */
function likeness(a, b) {
  const x = words(a).map((w) => w.text);
  const y = words(b).map((w) => w.text);
  if (!x.length && !y.length) return 1;
  const same = diff(x, y).filter((step) => step.op === 'same').length;
  return (2 * same) / (x.length + y.length);
}

/* --------------------------------- blocks --------------------------------- */

/** The words of a block of the kit's Markdown tree (markdown.js parseMarkdown). */
function textOf(node) {
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n.type === 'text' || n.type === 'code') out.push(n.text);
    if (n.type === 'image') out.push(n.alt);
    walk(n.children);
    walk(n.items);
    walk(n.head);
    walk(n.rows);
  };
  walk(node);
  return out.join(' ');
}

/**
 * A note's tree as the pieces compared: each block, with a list taken item by
 * item (a list where one item changed is still the same list). `key` is what
 * the piece is, its line numbers aside, so moving it down the note changes
 * nothing.
 */
export function blocksOf(tree) {
  const out = [];
  for (const node of tree.children) {
    if (node.type !== 'list') {
      out.push({ kind: node.type, node, key: keyOf(node) });
      continue;
    }
    node.items.forEach((item, i) => out.push({
      kind: 'item', node: item, ordered: node.ordered, number: node.ordered ? (node.start ?? 1) + i : null,
      key: `${node.ordered ? 'ol' : 'ul'}:${keyOf(item)}`,
    }));
  }
  return out;
}

const keyOf = (node) => JSON.stringify(node, (key, value) => (key === 'line' || key === 'n' ? undefined : value));

/** Kinds whose words are compared one by one; the rest (a table, code, a rule) are shown before and after. */
export const WORDED = new Set(['paragraph', 'heading', 'item', 'quote']);

/** Two pieces that are one edited, rather than one taken out and another written: same kind, half their words alike. */
function alike(before, after) {
  return before.kind === after.kind && likeness(textOf(before.node), textOf(after.node)) >= 0.5;
}

/**
 * The blocks of `after` against those of `before`, in the order they are read:
 * `{ status: 'same' | 'ins' | 'del', block }`, or `{ status: 'changed',
 * block, before }` for one that was edited. What was taken out comes where it was.
 * An edited table or piece of code is `changed` too, though only WORDED kinds
 * have their words compared.
 */
export function compareBlocks(before, after) {
  const out = [];
  let dels = [];
  let inss = [];
  const flush = () => {
    let j = 0;
    for (const old of dels) {
      let match = -1;
      for (let t = j; t < inss.length; t++) if (alike(old, inss[t])) { match = t; break; }
      if (match < 0) { out.push({ status: 'del', block: old }); continue; }
      for (; j < match; j++) out.push({ status: 'ins', block: inss[j] });
      out.push({ status: 'changed', block: inss[match], before: old });
      j = match + 1;
    }
    for (; j < inss.length; j++) out.push({ status: 'ins', block: inss[j] });
    dels = [];
    inss = [];
  };
  for (const step of diff(before.map((b) => b.key), after.map((b) => b.key))) {
    if (step.op === 'same') {
      flush();
      out.push({ status: 'same', block: after[step.b] });
    } else if (step.op === 'del') {
      dels.push(before[step.a]);
    } else {
      inss.push(after[step.b]);
    }
  }
  flush();
  return out;
}
