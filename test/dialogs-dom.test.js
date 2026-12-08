/**
 * Notes' forms and pictures as every module's, the kit's. A notebook's, a group's and a template's
 * form is the kit's formDialog: Enter in a field or Ctrl/Cmd+Enter saves, one save at a time, and a
 * refusal is said inside it, which stays open (it was a notice under it, and Ctrl+Enter did
 * nothing); a plan's limit stays the notice that leads to the plans. A picture opens in the kit's
 * photo viewer, with its zoom and its download: from the Files list (it was a new tab), and from the
 * text (nothing opened it). With the kit's fake DOM and Notes' page state in Node (browser-state.js).
 *
 *   npm test (node --test test/dialogs-dom.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { page } from './browser-state.js';
import { installFakeDom } from '../server/suite/test/fake-dom.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const document = installFakeDom();
document.baseURI = 'http://notes.test/';
const proto = Object.getPrototypeOf(document.createElement('div'));
proto.getBoundingClientRect ??= () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 });
proto.select ??= () => {};
// What the colour picker and the viewer's zoom use: a style that takes custom properties.
Object.defineProperty(proto, 'style', {
  configurable: true,
  get() { return (this.ownStyle ||= { setProperty(name, value) { this[name] = value; }, removeProperty(name) { delete this[name]; } }); },
  set(value) { this.ownStyle = value; },
});

const { state } = await import('../public/js/state.js');
const { notebookDialog, templateDialog, filesDialog } = await import('../public/js/dialogs.js');
const { viewPictures } = await import('../public/js/files.js');
const { loadLanguage, t } = await import('../server/suite/web/i18n.js');

const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });
const event = (props = {}) => {
  const ev = { defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; }, button: 0, ...props };
  return ev;
};

/**
 * Enter in a field, as a browser does it: the field's own keys first, then its form's (where the key
 * goes on to), and a plain Enter not stopped on the way, outside a long text, sends the form through
 * its Save, if that can be pressed.
 */
function enter(field, { ctrl = false } = {}) {
  const ev = event({ key: 'Enter', ctrlKey: ctrl, target: field });
  field.dispatch('keydown', ev);
  const form = field.closest('form');
  if (!form) return ev;
  form.dispatch('keydown', ev);
  const save = form.querySelector('button[type="submit"]');
  if (!ctrl && !ev.defaultPrevented && field.tagName !== 'TEXTAREA' && save && !save.disabled) form.dispatch('submit', event());
  return ev;
}

const open = () => document.body.querySelectorAll('dialog').filter((d) => d.open);
const top = () => open().at(-1);
const errorIn = (dialog) => {
  const node = dialog.querySelector('.kit-dialog__error');
  return node && !node.hasAttribute('hidden') ? node.textContent : '';
};
const toasts = () => document.body.querySelectorAll('.kit-toast').map((n) => n.textContent);
const sentTo = (route) => page.sent.filter((s) => s.route === route);

function fresh() {
  page.reset();
  for (const dialog of open()) dialog.close();
  for (const node of document.body.querySelectorAll('.kit-toast')) node.remove();
  Object.assign(state, { notebooks: [], groups: [], templates: [] });
}

test('a notebook\'s form saves once on Enter, and says a refusal inside, where it is corrected', async () => {
  await loadLanguage('es', { remember: false });
  fresh();
  let tries = 0;
  page.serve('POST /api/notebooks', () => (++tries === 1 ? { status: 409, data: { error: 'notebook_exists' } } : { id: 3, name: 'Casa' }));
  const made = notebookDialog(null);
  const dialog = top();
  const name = dialog.querySelector('input');
  name.value = 'Casa';
  enter(name);
  enter(name);
  await settle();
  assert.equal(sentTo('POST /api/notebooks').length, 1, 'the second Enter waited for the first');
  assert.ok(errorIn(dialog), 'the refusal, inside');
  assert.deepEqual(toasts(), [], 'and not in a notice under it');
  assert.equal(dialog.open, true);
  enter(name);
  await settle();
  assert.equal(dialog.open, false);
  assert.deepEqual(await made, { id: 3, name: 'Casa' });
});

test('a plan\'s limit stays the kit\'s notice, which leads to the plans; the form waits behind it', async () => {
  await loadLanguage('es', { remember: false });
  fresh();
  page.serve('POST /api/notebooks', () => ({ status: 402, data: { error: 'plan_limit', feature: 'notebooks.max' } }));
  notebookDialog(null);
  const dialog = top();
  dialog.querySelector('input').value = 'Otra';
  enter(dialog.querySelector('input'));
  await settle();
  assert.equal(toasts().length, 1);
  assert.equal(errorIn(dialog), '');
  assert.equal(dialog.open, true);
});

test('a template\'s text keeps Enter for its lines, and Ctrl+Enter saves it', async () => {
  await loadLanguage('es', { remember: false });
  fresh();
  page.serve('PATCH /api/note-templates/4', ({ body }) => ({ id: 4, ...body }));
  const saved = templateDialog({ id: 4, name: 'Acta', body: '# Acta' });
  const dialog = top();
  const text = dialog.querySelector('textarea');
  const plain = enter(text);
  await settle();
  assert.equal(plain.defaultPrevented, false, 'a new line');
  assert.equal(sentTo('PATCH /api/note-templates/4').length, 0);
  const ctrl = enter(text, { ctrl: true });
  await settle();
  assert.equal(ctrl.defaultPrevented, true);
  assert.equal(sentTo('PATCH /api/note-templates/4').length, 1);
  assert.equal(dialog.open, false);
  assert.equal((await saved).name, 'Acta');
});

test('in the Files list a picture opens in the kit\'s viewer, with the note\'s others; a PDF, and a click with a key, in a tab', async () => {
  await loadLanguage('es', { remember: false });
  fresh();
  const files = [
    { id: 1, url: 'api/note-files/1', name: 'plano.jpg', mime: 'image/jpeg', size: 1000 },
    { id: 2, url: 'api/note-files/2', name: 'informe.pdf', mime: 'application/pdf', size: 2000 },
    { id: 3, url: 'api/note-files/3', name: 'foto.png', mime: 'image/png', size: 3000 },
  ];
  page.serve('GET /api/notes/9/files', () => ({ files, storage: null }));
  await filesDialog({ id: 9, role: 'owner' });
  const list = top();
  const links = list.find('a');
  assert.equal(links.length, 3);
  assert.ok(links.every((a) => a.getAttribute('target') === '_blank'), 'each still a link');

  const withKey = event({ ctrlKey: true });
  links[0].dispatch('click', withKey);
  assert.equal(withKey.defaultPrevented, false, 'a click with a key is the browser\'s: a tab');
  assert.equal(open().length, 1);
  const pdf = event();
  links[1].dispatch('click', pdf);
  assert.equal(pdf.defaultPrevented, false, 'a PDF opens in a tab');

  const tap = event();
  links[2].dispatch('click', tap);
  assert.equal(tap.defaultPrevented, true);
  const viewer = top();
  assert.notEqual(viewer, list);
  assert.match(viewer.getAttribute('class'), /kit-dialog--viewer/);
  assert.equal(viewer.querySelector('img').getAttribute('src') ?? viewer.querySelector('img').src, '/api/note-files/3');
  assert.equal(viewer.querySelector('.kit-viewer__counter').textContent, t('kit.photo.counter', { index: 2, total: 2 }), 'the note\'s two pictures, from this one');
  viewer.close();
});

test('the viewer reads a note\'s picture at Notes\' base and downloads it as a file; a picture from elsewhere, as it is', () => {
  fresh();
  const own = viewPictures([{ src: 'api/note-files/12', name: 'plano.jpg' }]);
  const download = own.dialog.querySelector('.kit-dialog__footer').querySelector('a');
  assert.equal(download.href ?? download.getAttribute('href'), '/api/note-files/12?download=1');
  assert.equal(download.getAttribute('download'), 'plano.jpg');
  own.close();
  const away = viewPictures([{ src: 'https://example.com/a.png', name: '' }]);
  assert.equal(away.dialog.querySelector('img').src ?? away.dialog.querySelector('img').getAttribute('src'), 'https://example.com/a.png');
  away.close();
});

test('in the text, a double tap opens a photo in the viewer and a drawing to be drawn on; where the note is only read, a tap opens it', () => {
  const editor = readFileSync(path.join(ROOT, 'public', 'js', 'editor.js'), 'utf8');
  const from = editor.indexOf('const viewPicture = ');
  const block = editor.slice(from, editor.indexOf('const bar = editable', from));
  assert.match(block, /viewPictures\(\[\{ src: fileIn\(img\.getAttribute\('src'\)\), name: img\.getAttribute\('alt'\) \}\]\)/);
  assert.match(block, /addEventListener\('dblclick', async \(ev\) => \{[^]*const strokes = await lookUp\(fileIn\(img\.getAttribute\('src'\)\)\);[^]*if \(!strokes\) viewPicture\(img\);\n\s+else if \(selectedDrawing\(\)\) draw\(\);/);
  assert.match(block, /\} else \{[^]*addEventListener\('click', \(ev\) => \{[^]*if \(img\.tagName === 'IMG' && !img\.closest\('a\[href\]'\)\) viewPicture\(img\);/);
  // What tells a drawing from a photo is asked once per picture, and waited for.
  assert.match(editor, /function lookUp\(src\) \{\n\s+if \(!asked\.has\(src\)\) \{/);
  assert.match(editor, /return asked\.get\(src\);/);
});
