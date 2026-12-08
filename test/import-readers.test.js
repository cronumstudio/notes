/**
 * What the browser reads of other apps (public/js/import/): HTML and Evernote's ENML as Notes'
 * Markdown, a Takeout of Google Keep and Evernote's .enex files, from the files or from a .zip.
 * The fixtures (test/fixtures/import/) are written as the apps write them: Keep's JSON fields as
 * Takeout gives them, and ENEX after Evernote's DTD (evernote-export4.dtd, enml2.dtd).
 *
 *   npm test (node --test test/import-readers.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { htmlToMarkdown, plainToMarkdown } from '../public/js/import/to-markdown.js';
import { md5 } from '../public/js/import/md5.js';
import { readZip } from '../public/js/import/zip.js';
import { readKeep, isKeepNote } from '../public/js/import/keep.js';
import { readEnex, fromEnexDate, eachNote } from '../public/js/import/enex.js';
import { pieces, kindOf } from '../public/js/import/bundle.js';
import { parseMarkup } from '../public/js/import/markup.js';
import { parseMarkdown } from '../server/suite/web/markdown.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'import');

/** The files of a folder, as the page has them once chosen. */
const local = (dir) => fs.readdirSync(path.join(FIXTURES, dir)).map((name) => {
  const file = path.join(FIXTURES, dir, name);
  return {
    path: `${dir}/${name}`, name, dir, size: fs.statSync(file).size,
    blob: async () => new Blob([fs.readFileSync(file)]), text: async () => fs.readFileSync(file, 'utf8'),
  };
});
const zipOf = (name) => readZip(new Blob([fs.readFileSync(path.join(FIXTURES, name))]));
const KEEP_LABELS = { notebook: 'Google Keep', archived: 'Archived' };
const ENEX_LABELS = { encrypted: 'Encrypted text not imported', source: 'Source' };

test('HTML becomes Notes’ Markdown: marks, lists nested, checklists, tables, code and safe links', () => {
  assert.equal(htmlToMarkdown('<p>A <b>bold</b>, <i>em</i>, <u>under</u> and <s>gone</s> word</p>'),
    'A **bold**, *em*, under and ~~gone~~ word');
  assert.equal(htmlToMarkdown('<ul><li>One<ul><li>Two</li></ul></li><li>Three</li></ul>'), '- One\n  - Two\n- Three');
  assert.equal(htmlToMarkdown('<ol start="3"><li>c</li><li>d</li></ol>'), '3. c\n4. d');
  assert.equal(htmlToMarkdown('<div><en-todo checked="true"/>Done</div><div><en-todo/>Open</div>'), '- [x] Done\n- [ ] Open');
  assert.equal(htmlToMarkdown('<ul style="--en-todo:true"><li style="--en-checked:true">A</li><li>B</li></ul>'), '- [x] A\n- [ ] B');
  assert.equal(htmlToMarkdown('<table><tr><th>K</th><th>V|W</th></tr><tr><td>1</td></tr></table>'), '| K | V\\|W |\n| --- | --- |\n| 1 |  |');
  assert.equal(htmlToMarkdown('<pre>a  *b*\n  c</pre>'), '```\na  *b*\n  c\n```');
  assert.equal(htmlToMarkdown('<a href="javascript:alert(1)">x</a> <a href="evernote:///view/1">Note</a> <a href="https://a.example/x">y</a>'),
    'x Note [y](https://a.example/x)');
  assert.equal(htmlToMarkdown('<p>Line<br>next</p><h2>Title</h2><blockquote>Q</blockquote><hr>'), 'Line\\\nnext\n\n## Title\n\n> Q\n\n---');
  // What would read as Markdown is said as text.
  assert.equal(htmlToMarkdown('<p># not a heading *nor* [a link]</p>'), '\\# not a heading \\*nor\\* \\[a link\\]');
  // Scripts, styles and comments are dropped; entities read.
  assert.equal(htmlToMarkdown('<style>p{}</style><script>x()</script><!-- c --><p>&lt;tag&gt; &amp; &#233;&eacute;&nbsp;!</p>'), '<tag> & éé !');
});

test('The Markdown it writes reads back as the same thing in Notes', () => {
  const md = htmlToMarkdown('<div><en-todo checked="true"/>Passport</div><table><tr><td>Day</td><td>City</td></tr></table><ol><li>A<ul><li>B</li></ul></li></ol>');
  const blocks = parseMarkdown(md).children;
  assert.deepEqual(blocks.map((node) => node.type), ['list', 'table', 'list']);
  assert.equal(blocks[0].items[0].task, true);
  assert.equal(blocks[2].items[0].children.at(-1).type, 'list', 'the nested list stays inside its item');
});

test('Plain text keeps its line breaks and its paragraphs', () => {
  assert.equal(plainToMarkdown('one\ntwo\n\nthree'), 'one\\\ntwo\n\nthree');
  assert.equal(plainToMarkdown('- milk\n- eggs'), '- milk\n- eggs');
  assert.equal(plainToMarkdown('5 * 3 = x_y'), '5 \\* 3 = x\\_y');
});

test('MD5 is the one Evernote names its pictures by', () => {
  for (const text of ['', 'abc', 'x'.repeat(1000), 'ü€😀'.repeat(41)]) {
    assert.equal(md5(text), crypto.createHash('md5').update(text).digest('hex'));
  }
  const bytes = crypto.randomBytes(4097);
  assert.equal(md5(new Uint8Array(bytes)), crypto.createHash('md5').update(bytes).digest('hex'));
});

test('The markup reader forgives what browsers forgive', () => {
  const [p] = parseMarkup('<P class=x>a<b>b</p>c');
  assert.equal(p.tag, 'p');
  assert.deepEqual(p.attrs, { class: 'x' });
  assert.deepEqual(parseMarkup('<x>a</y>b</x>')[0].children, ['ab']);
  assert.deepEqual(parseMarkup('<![CDATA[<b>raw</b>]]>'), ['<b>raw</b>']);
});

test('Google Keep: notes by their shape, checklists, labels, pinned, archived, dates; trash left out', async () => {
  assert.equal(isKeepNote({ title: 'x', textContent: '', isTrashed: false }), true);
  assert.equal(isKeepNote({ some: 'other json' }), false);
  const { notebook, uploads, report } = await readKeep(local('keep'), { labels: KEEP_LABELS });
  assert.equal(notebook.name, 'Google Keep');
  assert.equal(report.found, 4);
  assert.equal(report.notes, 3);
  assert.equal(report.trashed, 1);
  assert.equal(report.archived, 1);
  assert.deepEqual(report.lost, { colors: 1, reminders: 1, audio: 1, files: 0, shared: 1, missing: 0 });
  const byTitle = Object.fromEntries(notebook.notes.map((note) => [note.title, note]));
  assert.equal(byTitle.Shopping.body, '- [x] Milk\n- [ ] Bread');
  assert.equal(byTitle.Shopping.pinned, true);
  assert.deepEqual(byTitle.Shopping.tags, ['Home']);
  assert.equal(byTitle.Shopping.created_at, '2023-11-14T22:13:20.000Z');
  assert.equal(byTitle.Shopping.updated_at, '2023-11-14T22:21:40.000Z');
  // Rich text when Takeout has it, and the links' previews as links.
  assert.equal(byTitle[''].body, '**Blog post:** compare \\*three\\* apps\n\n*with a table*\n\n- [Example site](https://example.com/)');
  // Archived, with its tag; its picture found though Keep named it .jpeg and the file is .jpg.
  assert.deepEqual(byTitle.Receipt.tags, ['Archived']);
  assert.match(byTitle.Receipt.body, /^Old receipt\n\n!\[1ab2c3d4e5f6\.jpeg\]\(import-file:f[0-9a-f]{30}\)$/);
  assert.equal(uploads.length, 1);
  assert.equal((await uploads[0].blob()).size, 68);
  // The oldest first.
  assert.deepEqual(notebook.notes.map((note) => note.title), ['Receipt', 'Shopping', '']);
});

test('Google Keep from the Takeout’s .zip reads the same as from its files', async () => {
  const files = await zipOf('takeout-keep.zip');
  assert.ok(files.some((file) => file.path === 'Takeout/Keep/Shopping.json'));
  const fromZip = await readKeep(files, { labels: KEEP_LABELS });
  const fromFiles = await readKeep(local('keep'), { labels: KEEP_LABELS });
  assert.deepEqual(fromZip.notebook.notes.map(({ body, title, tags }) => ({ body, title, tags })),
    fromFiles.notebook.notes.map(({ body, title, tags }) => ({ body, title, tags })));
  assert.equal((await fromZip.uploads[0].blob()).size, 68);
  // The same Takeout chosen twice, in the zip and loose: each note once, each picture once.
  const twice = await readKeep([...files, ...local('keep')], { labels: KEEP_LABELS });
  assert.equal(twice.notebook.notes.length, fromZip.notebook.notes.length);
  assert.equal(twice.uploads.length, fromZip.uploads.length);
});

test('The same .enex chosen twice is one notebook', async () => {
  const once = await readEnex(local('evernote'), { labels: ENEX_LABELS });
  const twice = await readEnex([...local('evernote'), ...local('evernote')], { labels: ENEX_LABELS });
  assert.equal(twice.notebooks.length, 1);
  assert.equal(twice.notebooks[0].notes.length, once.notebooks[0].notes.length);
  assert.equal(twice.uploads.length, once.uploads.length);
});

test('Evernote: ENML as Markdown, pictures matched by MD5, PDFs, encrypted text said, tasks, dates and tags', async () => {
  assert.equal(fromEnexDate('20230514T081500Z'), '2023-05-14T08:15:00.000Z');
  assert.equal(fromEnexDate('20231340T000000Z'), null);
  const { notebooks, uploads, report } = await readEnex(local('evernote'), { labels: ENEX_LABELS });
  assert.equal(notebooks.length, 1);
  assert.equal(notebooks[0].name, 'Travel');
  assert.equal(notebooks[0].stack, null);
  const [trip, meeting] = notebooks[0].notes;
  assert.equal(trip.title, 'Trip to Portugal');
  assert.deepEqual(trip.tags, ['travel', '2023']);
  assert.equal(trip.created_at, '2023-05-14T08:15:00.000Z');
  assert.equal(trip.updated_at, '2023-06-01T19:00:00.000Z');
  for (const part of [
    'Packing list for **Lisbon** & *Porto*',
    '- [x] Passport\n- [ ] Charger',
    '- [x] Book hotel\n- [ ] Rent a car',
    '| Day | City |\n| --- | --- |\n| Mon | Lisbon |',
    'See [the guide](https://www.visitportugal.com/) and Other note.',
    '🔒 *Encrypted text not imported*',
    '**Highlighted**',
    '```\nlet x = 1;\nx * 2\n```',
    '*voice.amr*',
    'Source: https://example.com/article',
  ]) assert.ok(trip.body.includes(part), `${part}\n— in —\n${trip.body}`);
  assert.match(trip.body, /!\[beach\.png\]\(import-file:f[0-9a-f]{30}\)/);
  assert.match(meeting.body, /^# Minutes\n\n1\. Budget\n {3}- Approved\n2\. Hiring\n\n\[agenda\.pdf\]\(import-file:f[0-9a-f]{30}\)\n\n- \[ \] Send the minutes\n- \[x\] Book the room$/);
  assert.deepEqual(report.lost, { audio: 1, files: 0, encrypted: 1, reminders: 1 });
  assert.equal(report.tasks, 2);
  assert.deepEqual(uploads.map((file) => [file.name, file.type]), [['beach.png', 'image/png'], ['agenda.pdf', 'application/pdf']]);
  const png = await uploads[0].blob();
  // Its ref is the MD5 of its bytes, the hash its <en-media> named it by.
  assert.equal(uploads[0].ref, `f${md5(new Uint8Array(await png.arrayBuffer())).slice(0, 30)}`);
});

test('Evernote 10’s tasks go where their group was, in their order; a table in a cell is one line', async () => {
  // As Evernote 10 exports them (seen in Joplin's tasks.enex): the note keeps a placeholder per
  // group of tasks, with a text saying older apps can't show them; the tasks come after it.
  const group = (id) => `<div style="--en-task-group:true; --en-id:${id};color:#868686"><div>Content not supported</div>`
    + '<div>This block is a placeholder for Tasks.</div></div>';
  const task = (title, status, weight, id) => `<task><title>${title}</title><taskStatus>${status}</taskStatus>`
    + `<sortWeight>${weight}</sortWeight><taskGroupNoteLevelID>${id}</taskGroupNoteLevelID></task>`;
  const enml = `<en-note><div>List 1</div>${group('AA-1')}<div>List 2</div>${group('bb-2')}<table><tr><td>Hosting</td>`
    + '<td><table><tr><td>Breakdown</td></tr><tr><td>- Compute</td><td>$900</td></tr></table></td></tr></table></en-note>';
  const xml = `<?xml version="1.0"?><en-export><note><title>Plan</title><content><![CDATA[${enml}]]></content>`
    + `${task('Clara', 'completed', 'J', 'aa-1')}${task('Bob', 'open', 'B', 'aa-1')}${task('Jeff', 'open', 'A', 'bb-2')}`
    + `${task('Lost', 'open', 'C', 'zz-9')}</note></en-export>`;
  const file = { path: 'Plan.enex', name: 'Plan.enex', dir: '', size: xml.length, blob: async () => new Blob([xml]), text: async () => xml };
  const { notebooks, report } = await readEnex([file], { labels: ENEX_LABELS });
  assert.equal(notebooks[0].notes[0].body, [
    'List 1', '- [ ] Bob\n- [x] Clara', 'List 2', '- [ ] Jeff',
    '| Hosting | Breakdown; - Compute / $900 |\n| --- | --- |', '- [ ] Lost',
  ].join('\n\n'));
  assert.equal(report.tasks, 4);
});

test('Evernote from a .zip: a folder per stack, a notebook per file', async () => {
  const { notebooks } = await readEnex(await zipOf('evernote-stacks.zip'), { labels: ENEX_LABELS });
  assert.deepEqual(notebooks.map((nb) => [nb.stack, nb.name, nb.notes.length]), [['Holidays', 'Travel', 2], ['Work', 'Meetings', 2]]);
  // The same note in two notebooks is two notes.
  assert.notEqual(notebooks[0].notes[1].ref, notebooks[1].notes[1].ref);
});

test('An .enex is read a note at a time, however the stream cuts it', async () => {
  const text = fs.readFileSync(path.join(FIXTURES, 'evernote', 'Travel.enex'), 'utf8');
  const chunks = [];
  for (let i = 0; i < text.length; i += 7) chunks.push(text.slice(i, i + 7));
  const stream = new Blob(chunks);
  const seen = [];
  await eachNote(stream, (xml) => seen.push(xml.slice(0, 12)));
  assert.deepEqual(seen, ['<note><title', '<note><title']);
  await assert.rejects(eachNote(new Blob(['<html>' + 'x'.repeat(5000)]), () => {}), { code: 'not_enex' });
});

test('A big notebook goes in pieces under a request’s size, every note once', () => {
  const notes = Array.from({ length: 30 }, (_, i) => ({ ref: `note-${String(i).padStart(4, '0')}`, body: 'x'.repeat(60_000) }));
  const list = pieces({ source: 'evernote', import_id: 'run-00000001' }, { ref: 'nb-000001', name: 'Big', notes });
  assert.ok(list.length > 1);
  for (const piece of list) assert.ok(JSON.stringify(piece).length < 1024 * 1024);
  assert.deepEqual(list.flatMap((piece) => piece.notebooks[0].notes.map((note) => note.ref)), notes.map((note) => note.ref));
  assert.equal(kindOf('image/jpeg'), 'image');
  assert.equal(kindOf('', 'scan.PDF'), 'pdf');
  assert.equal(kindOf('audio/3gpp'), 'audio');
  assert.equal(kindOf('application/msword', 'a.doc'), null);
});
