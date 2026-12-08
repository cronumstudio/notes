/**
 * The kit's rules for a style sheet, on Notes's own (suite-core docs/web-kit.md, «Same in every
 * module», rule 24; suite tools/css-rules.mjs): the look's sizes by name, never with a number
 * beside them (that fails); sides said logically, and layouts that change at the brand's widths,
 * 640 and 960 px (those warn, with where).
 *
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookFallbacks, physicalSides, layoutWidths } from '../server/suite/tools/css-rules.mjs';

const CSS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'css');
const SHEETS = readdirSync(CSS).filter((f) => f.endsWith('.css'));
const read = (file) => readFileSync(path.join(CSS, file), 'utf8');
/** Where a side is physical on purpose: nowhere in this module. */
const PHYSICAL = null;
/** The containers that are the frame, whose widths are the screen's. */
const FRAME = ['kit-app'];

test('the look\'s sizes are said by name, never with a number beside them', () => {
  assert.ok(SHEETS.length >= 1);
  for (const file of SHEETS) {
    assert.deepEqual(lookFallbacks(read(file)).map((f) => `${file}:${f.line} ${f.text}`), [], file);
  }
});

test('sides are logical, physical only where a drawing runs left to right (warns)', (t) => {
  const found = SHEETS.flatMap((file) => physicalSides(read(file), { allow: PHYSICAL }).map((f) => `${file}:${f.line} ${f.text}`));
  for (const line of found) t.diagnostic(`physical side: ${line}`);
});

test('layouts change at the brand\'s widths, 640 and 960 (warns)', (t) => {
  const found = SHEETS.flatMap((file) => layoutWidths(read(file), { containers: FRAME }).map((f) => `${file}:${f.line} ${f.text}`));
  for (const line of found) t.diagnostic(`width off the brand's: ${line}`);
});

test('a table in the editor is laid out to be read: never squeezed letter by letter, its heading row on a ground', () => {
  const css = read('app.css');
  const rule = (selector) => {
    const at = css.indexOf(`${selector} {`);
    assert.ok(at >= 0, `${selector} has a rule`);
    return css.slice(at, css.indexOf('}', at));
  };
  assert.match(rule('.note-editor .tableWrapper'), /overflow-x: auto/, 'a wide table scrolls inside itself');
  assert.match(rule('.note-editor .tableWrapper > table'), /width: max-content/, 'each column as wide as what it holds');
  assert.match(rule('.note-editor .tableWrapper :is(th, td)'), /overflow-wrap: break-word/,
    'a cell breaks a word only when it is longer than the room it has, not the kit’s anywhere');
  assert.match(rule('.note-editor .tableWrapper :is(th, td) > p'), /max-width: 22em/, 'a sentence wraps at a width it reads well at');
  assert.match(rule('.note-editor .tableWrapper th'), /background:/, 'the heading row on a light ground');
});
