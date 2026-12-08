/**
 * The rules that let Notes live in a window of Cronum Work's one-document shell, next to the
 * other modules, and be taken off the page and put back without leaving anything behind
 * (suite-core's contract of a mountable module). Read off the code, as the smoke test reads
 * paths: a rule broken shows here before it shows in someone's window.
 *
 *   npm test (node --test "test/*.test.js" for these alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS = path.join(ROOT, 'public', 'js');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
/**
 * Every script of the page but boot.js, the page's own start, which is there to have effects, and
 * shared-page.js, a note's public page: a page of its own (shared.html), never mounted in a window.
 */
const OWN_PAGES = ['boot.js', 'shared-page.js'];
const sources = readdirSync(JS, { recursive: true }).map((f) => f.split(path.sep).join('/')).filter((f) => f.endsWith('.js') && !OWN_PAGES.includes(f))
  .map((file) => ({ file, code: readFileSync(path.join(JS, file), 'utf8') }));
const main = read('public', 'js', 'main.js');

/** The code without its comments, so a rule is read off what runs, not off what is said about it. */
const uncommented = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');

/** The text of a call from its opening parenthesis to the one that closes it. */
function callAt(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '(') depth++;
    else if (code[i] === ')' && --depth === 0) return code.slice(open, i + 1);
  }
  return code.slice(open);
}

/** A function's or method's body, from its head to the line that closes it at the head's indent. */
function bodyOf(code, head) {
  const at = code.indexOf(head);
  if (at < 0) return '';
  const indent = /[ ]*$/.exec(code.slice(0, at))[0];
  const end = code.indexOf(`\n${indent}}`, at);
  return code.slice(at, end < 0 ? undefined : end + indent.length + 2);
}

test('1. importing any of Notes’ scripts does nothing: only declarations at the top', () => {
  const allowed = /^(import\b|export\b|const\b|let\b|var\b|function\b|async function\b|class\b|[}\])]|$)/;
  const effects = [];
  for (const { file, code } of sources) {
    const lines = uncommented(code).replace(/`(?:\\.|[^`\\])*`/g, '``').split('\n');
    for (const [i, line] of lines.entries()) {
      if (!/^\S/.test(line)) continue;
      if (!allowed.test(line)) effects.push(`${file}:${i + 1} ${line.trim().slice(0, 60)}`);
      // A declaration whose value starts something: a listener, a timer, a request, a connection.
      const init = /^(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=\s*(.*)$/.exec(line)?.[1] || '';
      if (/^(await\b|window\.|document\.|globalThis\.|navigator\.|setTimeout|setInterval|requestAnimationFrame|fetch\(|new (IntersectionObserver|ResizeObserver|MutationObserver|EventSource|WebSocket|BroadcastChannel|AbortController)\b|createOutbox\(|connectLive\(|watchUpdates\(|createShell\()/.test(init)) {
        effects.push(`${file}:${i + 1} ${line.trim().slice(0, 60)}`);
      }
    }
  }
  assert.deepEqual(effects, []);
});

test('…and boot.js is what starts Notes on its own page, which loads it instead of main.js', () => {
  const html = read('public', 'index.html');
  const boot = read('public', 'js', 'boot.js');
  assert.match(html, /<script type="module" src="js\/boot\.js"><\/script>/);
  assert.doesNotMatch(html, /src="js\/main\.js"/);
  assert.match(boot, /mount\(document\.body\)/);
  assert.match(boot, /registerWorker\(\)/);
  assert.match(boot, /fitToKeyboard\(/);
  // The page's worker, its address and the notice of a new version are the shell's in Cronum Work.
  assert.doesNotMatch(main, /registerWorker|fitToKeyboard\(/);
  assert.match(bodyOf(main, 'async function start() {'), /if \(!place\.embedded\) \{\n\s+tidyAddress\(\);/);
  assert.match(bodyOf(main, 'async function start() {'), /if \(!place\.embedded\) \{\n\s+updates = watchAppVersion\(\{ app: APP, show: \(id, options\) => shell\.showBanner\(id, options\) \}\);/);
});

test('mount(root, ctx) answers how to put Notes away and take it off', () => {
  assert.match(main, /^export async function mount\(root, ctx = null\) \{$/m);
  const mount = bodyOf(main, 'export async function mount(root, ctx = null) {');
  for (const part of ['title: ()', 'open(route)', 'pause({ resizing = false } = {})', 'resume()', 'unmount,']) {
    assert.ok(mount.includes(part), `mount() answers ${part}`);
  }
  const unmount = bodyOf(mount, 'function unmount() {');
  for (const step of ['listening.abort()', 'routing?.abort()', 'clearTimeout(soon)', 'live?.stop()', 'updates?.stop()', 'list?.destroy()',
    'forgetViews()', 'shell?.destroy?.()', 'closeState()', 'root.replaceChildren()', 'placeGone()']) {
    assert.ok(unmount.includes(step), `unmount() does ${step}`);
  }
  // Taken off the page, the outbox stops but stays: a save made as Notes goes is kept for the next
  // mount, and a send under way finishes on the outbox it began with, not on a null one.
  const stateCode = uncommented(read('public', 'js', 'state.js'));
  const closeCode = bodyOf(stateCode, 'export function closeState() {');
  assert.match(closeCode, /outbox\?\.stop\(\);/);
  assert.doesNotMatch(closeCode, /outbox = null/);
  const flushCode = bodyOf(stateCode, 'export async function flush({ force = false } = {}) {');
  assert.match(flushCode, /const box = outbox;/);
  assert.doesNotMatch(flushCode, /outbox\./);
  // Taken off the page while it starts: start() draws no frame after it, on the page's body least of all.
  const start = bodyOf(main, 'async function start() {');
  assert.match(start, /if \(signal\.aborted\) return;\n\s+if \(!place\.embedded\) applyTheme\(user\.theme\);/);
  assert.match(start, /if \(signal\.aborted\) return;\n\s+if \(askedSettings\) \{/);
  assert.match(bodyOf(main, 'async function drawFromDevice(kept) {'), /if \(signal\.aborted\) return null;\n\s+unconfirmed = true;/);
  // In a window, a link to a section of Notes' Settings (`?settings=`) opens it, on mount and by open(route).
  assert.match(mount, /askedSettings = Promise\.resolve\(sectionOf\(ctx\.route\(\)\)\);/);
  assert.match(mount, /if \(section\) settings\(section\);/);
  // Put away, the note is saved and lets go of the caret, and a drawing over it stops.
  assert.match(bodyOf(read('public', 'js', 'views.js'), 'export function pauseNote() {'), /openEditor\?\.blur\(\);\n\s+editorKit\?\.pauseDrawing\(\);/);
  assert.match(read('public', 'js', 'editor.js'), /blur: \(\) => \{\n\s+save\(\);/);
  assert.match(read('public', 'js', 'ink.js'), /pause\(\) \{[\s\S]*?cancelAnimationFrame\(frame\);[\s\S]*?observer\.disconnect\(\);/);
  // In a window: the frame without Work's rail, the shell's theme, the shell's language.
  assert.match(bodyOf(main, 'function buildShell() {'), /root: place\.root,\n\s+embedded: place\.embedded,/);
  // The theme the kit's way (app-start.js applyAppTheme): told to the shell only when it is another one.
  assert.match(main, /const applyTheme = \(theme\) => applyAppTheme\('notes', theme, \{ embedded: place\.embedded, services: place\.services, ifOther: true \}\);/);
  assert.doesNotMatch(main, /dataset\.theme =|\.setItem\('notes\.theme'/);
  assert.match(mount, /place\.services\?\.language\?\.onChange\?\.\(/);
});

test('in a window the account’s theme is the shell’s: Notes applies the server’s and the copy’s only on its own page', () => {
  const calls = [...uncommented(main).matchAll(/^.*\bapplyTheme\(([^)]*)\).*$/gm)].map((m) => m[0].trim());
  const ownTheme = calls.filter((line) => /applyTheme\((?:kept\.)?user\.theme\)/.test(line));
  assert.equal(ownTheme.length, 2, calls.join(' | '));
  for (const line of ownTheme) assert.match(line, /^if \(!place\.embedded\) applyTheme\(/, line);
  assert.match(bodyOf(main, 'async function drawFromDevice(kept) {'), /unconfirmed = true;\n\s+if \(!place\.embedded\) applyTheme\(kept\.user\.theme\);/);
  // The person's own choice in Settings still goes to the shell (applyTheme as Settings' option).
  assert.match(bodyOf(main, 'async function settings(start = null) {'), /app: APP, start, live, updates, applyTheme,/);
});

test('2. Notes finds its own parts inside its root, never by an id on the page', () => {
  const found = sources.filter(({ code }) => /getElementById\(|querySelector(All)?\(\s*['"`]#/.test(uncommented(code))).map(({ file }) => file);
  assert.deepEqual(found, []);
});

test('3. every listener on the page’s window or document goes with a signal; shortcuts only while Notes has the focus', () => {
  const loose = [];
  const keys = [];
  for (const { file, code } of sources) {
    const plain = uncommented(code);
    for (const match of plain.matchAll(/\b(window|document|globalThis|matchMedia\([^)]*\)|prefersDark\(\))\.addEventListener\(/g)) {
      const call = callAt(plain, match.index + match[0].length - 1);
      if (!/\bsignal\b/.test(call)) loose.push(`${file}: ${match[0]}${call.slice(1, 50)}`);
      if (/^\(\s*['"]key(down|up|press)['"]/.test(call) && !/place\.active/.test(call)) keys.push(`${file}: ${call.slice(0, 50)}`);
    }
  }
  assert.deepEqual(loose, []);
  assert.deepEqual(keys, []);
});

test('4. Notes’ own sheets and files go in its root; only the printed note goes in the page’s body', () => {
  const printing = bodyOf(main, '  print(note) {');
  const outside = [];
  for (const { file, code } of sources) {
    const plain = uncommented(file === 'main.js' ? code.replace(printing, '') : code);
    if (/document\.body\.(append|appendChild|prepend|insertBefore)\(/.test(plain)) outside.push(file);
  }
  assert.deepEqual(outside, []);
  assert.match(printing, /document\.body\.append\(sheet\)/);
  assert.match(printing, /'data-owner': place\.embedded \? mountOf\(BASE\) : null/);
  assert.match(read('public', 'js', 'drawing.js'), /place\.root\.append\(sheet\);\n\s+sheet\.showModal\(\);/);
  assert.match(read('public', 'js', 'files.js'), /place\.root\.append\(input\)/);
});

test('5. routes go through place.js, never the page’s location or history', () => {
  const direct = [];
  for (const { file, code } of sources) {
    if (file === 'place.js') continue;
    const plain = uncommented(code);
    for (const m of plain.matchAll(/\b(?:window\.)?location\.(?:hash|href|search|pathname|assign|replace|reload)\b|\bhistory\.(?:pushState|replaceState|back|forward|go)\(/g)) {
      direct.push(`${file}: ${m[0]}`);
    }
  }
  assert.deepEqual(direct, []);
});

test('6. what Notes keeps in the browser is named after it', () => {
  const unnamed = [];
  for (const { file, code } of sources) {
    for (const [, key] of code.matchAll(/localStorage\.(?:get|set|remove)Item\(\s*([^,)]+)/g)) {
      const literal = /^['"`]([^'"`]*)['"`]$/.exec(key.trim())?.[1]
        ?? new RegExp(`const ${key.trim()} = ['"]([^'"]*)['"]`).exec(code)?.[1];
      if (!literal?.startsWith('notes.')) unnamed.push(`${file}: ${key.trim()} (${literal})`);
    }
  }
  assert.deepEqual(unnamed, []);
});

test('Notes’ narrow layouts follow its width: @container notes, the frame being the container', () => {
  const css = read('public', 'css', 'app.css');
  // The frame is the container (the whole screen on Notes' own page), never the page's body,
  // where it would hold the fixed frame and leave it no height.
  assert.match(css, /^\.kit-app \{ container-name: kit-app notes; \}$/m);
  assert.match(css, /^\.notes-app:not\(body\) \{ container: notes \/ inline-size; \}$/m);
  assert.doesNotMatch(css, /^\.notes-app \{[^}]*container/m);
  assert.match(bodyOf(main, 'export async function mount(root, ctx = null) {'), /root\.classList\.add\('notes-app'\)/);
  // What still goes by the screen's width covers the screen itself: the drawing's sheet, the history's dialog.
  const byScreen = [...css.matchAll(/@media[^{]*\b(?:max|min)-width[^{]*\{([\s\S]*?)\n\}/g)]
    .flatMap(([, rules]) => [...rules.matchAll(/^\s*([^{}\n]+)\{/gm)].map(([, selector]) => selector.trim()))
    .filter((selector) => !/^\.(ink-|history)/.test(selector));
  assert.deepEqual(byScreen, []);
  assert.ok((css.match(/@container notes \(max-width: 640px\)/g) || []).length >= 2);
});

test('notes and notebooks say what they are, for another window to link them by dropping', () => {
  const views = read('public', 'js', 'views.js');
  assert.match(views, /`notes:note:\$\{note\.id\}`/);
  assert.match(views, /'data-ref': ref, 'data-title': ref \?/);
  assert.match(views, /ref: `notes:notebook:\$\{nb\.id\}`, title: notebookName\(nb\)/);
});

test('every new script is in the service worker’s shell, under a new cache', () => {
  const sw = read('public', 'sw.js');
  assert.match(sw, /'js\/boot\.js'/);
  assert.match(sw, /'js\/place\.js'/);
  assert.match(sw, /'js\/notices\.js'/);
  assert.match(sw, /'js\/fresh\.js'/);
  assert.match(sw, /'js\/file-address\.js'/);
  assert.match(sw, /'js\/import\/page\.js'/);
  assert.match(sw, /'js\/import\/markdown-folder\.js'/);
  assert.match(sw, /'js\/import\/notion\.js'/);
  assert.match(sw, /'js\/import\/simplenote\.js'/);
  assert.match(sw, /version: 'notes-v19'/);
});

test('Cronum Work keeps the copy of Notes not on screen up to date from js/fresh.js, not the whole app', () => {
  const fresh = read('public', 'js', 'fresh.js');
  assert.match(fresh, /^export \{ refreshCopy as refreshDevice \} from '\.\/state\.js';$/m);
  assert.match(main, /export \{ refreshDevice \} from '\.\/fresh\.js';/);
});
