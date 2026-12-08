/**
 * Folders of Markdown as the browser reads them (public/js/import/markdown-folder.js,
 * simplenote.js): front matter, titles, tags, links and embeds, the folders as notebooks; and the
 * exports of Obsidian, Apple Notes, Bear and Simplenote, from a .zip and from a folder chosen.
 * The fixtures (test/fixtures/import/) are written as those apps write their exports: an Obsidian
 * vault (obsidian.md/help), Apple Notes' "Export as Markdown" with its Attachments folder, a Bear
 * backup of TextBundles with their info.json (textbundle.org), Simplenote's notes.zip with its
 * source/notes.json.
 *
 *   npm test (node --test test/import-markdown.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readYaml, frontMatter, dateOf, takeTitle, tagsIn, frontTags, propertiesTable, joinPath, fileIndex,
  convertMarkdown, noteContext, placeNotes, newReport, readMarkdownFolder, MAX_TEXT_BYTES,
} from '../public/js/import/markdown-folder.js';
import { readSimplenote } from '../public/js/import/simplenote.js';
import { expandFiles, oneNotebook, readText } from '../public/js/import/bundle.js';
import { parseMarkdown } from '../server/suite/web/markdown.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'import');
const LABELS = { notebook: 'Markdown', property: 'Property', value: 'Value', archived: 'Archived' };

/** A fixture as the person chooses it: a File. */
const chosen = (name) => new File([fs.readFileSync(path.join(FIXTURES, name))], name);

/** A folder of the fixtures as a folder chosen in the browser: each file with its path in it. */
function folderChosen(dir) {
  const out = [];
  const walk = (at) => {
    for (const entry of fs.readdirSync(path.join(FIXTURES, at), { withFileTypes: true })) {
      const rel = `${at}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else {
        const file = new File([fs.readFileSync(path.join(FIXTURES, rel))], entry.name, { lastModified: Date.UTC(2026, 10, 30, 12) });
        Object.defineProperty(file, 'webkitRelativePath', { value: rel.slice(rel.indexOf('/', 0) + 1) });
        out.push(file);
      }
    }
  };
  walk(dir);
  return out;
}

/** Files made here, as zip.js lists them. */
const made = (files) => Object.entries(files).map(([filePath, content]) => {
  const parts = filePath.split('/');
  const name = parts.pop();
  const blob = content instanceof Blob ? content : new Blob([content]);
  return { path: filePath, name, dir: parts.join('/'), size: blob.size, modified: Date.UTC(2026, 0, 2), created: null, blob: async () => blob, text: () => blob.text() };
});

const notesOf = (found) => found.notebooks.flatMap((nb) => nb.notes);
const noteBy = (found, title) => notesOf(found).find((note) => note.title === title);

test('Front matter: lists both ways, quotes, blocks, comments; a map inside is no property', () => {
  const data = readYaml([
    'title: "A: quoted title"',
    "tags: [one, 'two, three']",
    'aliases:',
    '  - Home',
    '  - Start',
    'about: |',
    '  line one',
    '  line two',
    'status: draft # still',
    'nested:',
    '  inner: value',
    'empty:',
  ].join('\n'));
  assert.deepEqual(data, {
    title: 'A: quoted title', tags: ['one', 'two, three'], aliases: ['Home', 'Start'],
    about: 'line one\nline two', status: 'draft', nested: null, empty: '',
  });
  assert.deepEqual(frontMatter('---\ntitle: X\n---\n# Body'), { data: { title: 'X' }, body: '# Body' });
  assert.deepEqual(frontMatter('No front matter\n---\n'), { data: null, body: 'No front matter\n---\n' });
  assert.deepEqual(frontTags({ tags: '#a, b', tag: ['c'] }), ['a', 'b', 'c']);
  assert.deepEqual(frontTags({ tags: 'a b' }), ['a', 'b']);
});

test('Dates as files write them; nonsense and far dates are none', () => {
  assert.equal(dateOf('2025-03-01T09:30:00Z'), '2025-03-01T09:30:00.000Z');
  assert.equal(dateOf('2025-03-01 09:30:00+02:00'), '2025-03-01T07:30:00.000Z');
  assert.equal(dateOf('1700000000'), '2023-11-14T22:13:20.000Z');
  assert.equal(dateOf('1700000000123'), '2023-11-14T22:13:20.123Z');
  assert.equal(dateOf('2025-03-01'), new Date(2025, 2, 1).toISOString());
  for (const nonsense of ['', 'tomorrow', '2025-02-30', '1960-01-01', '2999-01-01']) assert.equal(dateOf(nonsense), null, nonsense);
});

test('A note’s title: front matter’s, a first # heading, a first line saying the file’s name, else the name', () => {
  assert.deepEqual(takeTitle('# Real title\n\nBody', { named: 'Named', stem: 'file' }), { title: 'Named', body: '# Real title\n\nBody' });
  assert.deepEqual(takeTitle('# Named\n\nBody', { named: 'Named', stem: 'file' }), { title: 'Named', body: 'Body' });
  assert.deepEqual(takeTitle('\n# Heading #\nBody', { stem: 'file' }), { title: 'Heading', body: 'Body' });
  assert.deepEqual(takeTitle('Shopping list\\\nEggs', { stem: 'Shopping list' }), { title: 'Shopping list', body: 'Eggs' });
  // A list, a quote or a table is never a title, even when it says the name.
  assert.deepEqual(takeTitle('- Groceries\n- Milk', { stem: 'Groceries' }), { title: 'Groceries', body: '- Groceries\n- Milk' });
  assert.deepEqual(takeTitle('Some words', { stem: 'my *note*' }), { title: 'my \\*note\\*', body: 'Some words' });
});

test('Tags: #words and #nested/ones; not headings, numbers, colours, C# nor pieces of an address', () => {
  const tags = new Set();
  tagsIn('#garden and (#idea) #nested/tag-1 # heading #12 #ff8800 #fade C# a.com/#x mail#x #café', tags);
  assert.deepEqual([...tags], ['garden', 'idea', 'nested/tag-1', 'fade', 'café']);
  const bear = new Set();
  tagsIn('#two words# and #one', bear, { multiWord: true });
  assert.deepEqual([...bear], ['two words', 'one']);
});

test('Properties: a small table, empty ones left out, what would break it escaped', () => {
  assert.equal(propertiesTable([['Status', 'Done'], ['Empty', ''], ['Pipe', 'a|b'], ['Star', '*x*']], { property: 'Name', value: 'Said' }),
    '| Name | Said |\n| --- | --- |\n| Status | Done |\n| Pipe | a\\|b |\n| Star | \\*x\\* |');
  assert.equal(propertiesTable([['Empty', ' ']]), '');
  assert.equal(parseMarkdown(propertiesTable([['A', 'B']])).children[0].type, 'table');
});

test('Paths: joined inside the export, never out of it; a file found by path, by name, nearest first', () => {
  assert.equal(joinPath('a/b', '../c.md'), 'a/c.md');
  assert.equal(joinPath('a', './x/./y.png'), 'a/x/y.png');
  assert.equal(joinPath('a', '../../etc/passwd'), null);
  const items = ['A/Note.md', 'B/Note.md', 'B/deep/pic.png', 'pic.png', 'My top.md'].map((p) => {
    const parts = p.split('/');
    const name = parts.pop();
    return { path: p, name, dir: parts.join('/'), isNote: name.endsWith('.md') };
  });
  const index = fileIndex(items);
  assert.equal(index.resolve('Note', 'B').path, 'B/Note.md');
  assert.equal(index.resolve('Note', 'A/sub').path, 'A/Note.md');
  assert.equal(index.resolve('deep/pic.png', 'B').path, 'B/deep/pic.png');
  assert.equal(index.resolve('pic.png', '').path, 'pic.png');
  assert.equal(index.resolve('../My%20top.md', 'A').path, 'My top.md');
  assert.equal(index.resolve('Missing', ''), null);
});

test('A note’s Markdown: links to notes as their words, pictures and PDFs as its files, code as it is', () => {
  const files = made({ 'Note.md': '', 'Other note.md': '', 'img/pic one.png': 'png', 'doc.pdf': 'pdf', 'sheet.xlsx': 'x', 'song.mp3': 'a' })
    .map((file) => ({ file, path: file.path, name: file.name, dir: file.dir, isNote: file.name.endsWith('.md') }));
  const report = newReport();
  const uploads = [];
  const tags = new Set();
  const ctx = noteContext({ index: fileIndex(files), ref: 'md-note', dir: '', uploads, report, tags, app: 'obsidian' });
  const text = [
    'See [[Other note]], [[Other note#Part|that part]] and [the other](Other%20note.md).',
    '![[pic one.png]] ![[pic one.png|300]] ![a pdf](doc.pdf) [[sheet.xlsx]] ![[song.mp3]] ![[gone.png]]',
    '[web](https://example.com/a) ![web picture](https://example.com/p.png) [app](obsidian://open?vault=x) [top](#top)',
    '> [!warning]- Careful',
    '> Hot.',
    '==Bright== words %%hidden%% stay #tagged ^block-1',
    '`[[not a link]] #nope`',
    '```',
    '[[code]] ==code== %%code%%',
    '```',
  ].join('\n');
  const out = convertMarkdown(text, ctx);
  const ref = uploads[0].ref;
  assert.equal(out, [
    'See Other note, that part and the other.',
    `![pic one.png](import-file:${ref}) ![pic one.png](import-file:${ref}) [a pdf](import-file:${uploads[1].ref}) sheet.xlsx *song.mp3* *gone.png*`,
    '[web](https://example.com/a) [web picture](https://example.com/p.png) app top',
    '> **Careful**',
    '> Hot.',
    '**Bright** words stay #tagged',
    '`[[not a link]] #nope`',
    '```',
    '[[code]] ==code== %%code%%',
    '```',
  ].join('\n'));
  assert.deepEqual(uploads.map((file) => file.name), ['pic one.png', 'doc.pdf'], 'a picture shown twice is one file');
  assert.deepEqual([...tags], ['tagged']);
  assert.deepEqual({ links: report.lost.links, files: report.lost.files, audio: report.lost.audio, missing: report.lost.missing, uploaded: report.files },
    { links: 4, files: 1, audio: 1, missing: 1, uploaded: 2 });
});

test('Folders as notebooks: the root’s name, a folder each, a folder of folders a group, deeper ones said', () => {
  const note = (title) => ({ ref: `n-${title}`, title, body: title, created_at: null, updated_at: null, pinned: false, tags: [] });
  const books = placeNotes([
    { note: note('Root'), folders: [] },
    { note: note('Daily'), folders: ['Daily'] },
    { note: note('Project'), folders: ['Work'] },
    { note: note('Client'), folders: ['Work', 'Clients'] },
    { note: note('Old'), folders: ['Work', 'Clients', 'Archive', '2024'] },
    { note: note('Row 2'), folders: ['Work', 'Tasks'], database: 1, rank: 1 },
    { note: note('Row 1'), folders: ['Work', 'Tasks'], database: 1, rank: 0 },
  ], { rootName: 'Vault', refPrefix: 'mdb' });
  assert.deepEqual(books.map((book) => [book.name, book.stack, book.notes.map((n) => n.title)]), [
    ['Vault', 'Vault', ['Root']],
    ['Daily', 'Vault', ['Daily']],
    ['Work', 'Work', ['Project']],
    ['Clients', 'Work', ['Client', 'Old']],
    ['Tasks', 'Work', ['Row 1', 'Row 2']],
  ]);
  assert.equal(books[3].notes[1].body, '📁 Archive / 2024\n\nOld');
  assert.ok(books.every((book) => /^mdb-[0-9a-f]{32}$/.test(book.ref)));
  // One folder alone has no group.
  assert.equal(placeNotes([{ note: note('A'), folders: ['Only'] }], { rootName: 'Vault' })[0].stack, null);
});

test('Obsidian: the vault’s folders as notebooks, its properties, tags, callouts, files, and what stays', async () => {
  const found = await readMarkdownFolder(await expandFiles([chosen('obsidian-vault.zip')]), { app: 'obsidian', labels: { ...LABELS, notebook: 'Obsidian' } });
  assert.equal(found.rootName, 'Garden Vault');
  assert.deepEqual(found.notebooks.map((nb) => [nb.name, nb.stack, nb.notes.map((note) => note.title)]), [
    ['Garden Vault', 'Garden Vault', ['Seeds', 'Welcome to the garden']],
    ['Daily', 'Garden Vault', ['2026-11-30']],
    ['Projects', 'Projects', ['Website']],
    ['Clients', 'Projects', ['Acme', 'Old client']],
  ]);
  const welcome = noteBy(found, 'Welcome to the garden');
  assert.deepEqual(welcome.tags, ['garden', 'idea', 'start', 'garden/plan']);
  assert.equal(welcome.created_at, '2025-03-01T09:30:00.000Z');
  assert.equal(welcome.updated_at, '2025-03-04T18:00:00.000Z');
  assert.match(welcome.body, /^\| Property \| Value \|\n\| --- \| --- \|\n\| status \| growing \|\n\nThis vault/);
  assert.doesNotMatch(welcome.body, /aliases|Home \|/, 'aliases are about the file, not the note');
  assert.match(welcome.body, /See the website and Seeds › Spring, or Missing note\./);
  assert.match(welcome.body, /!\[map\.png\]\(import-file:f[0-9a-f]{30}\)/);
  assert.match(welcome.body, /> \*\*Water early\*\*\n> Before the sun is high\./);
  assert.match(welcome.body, /\*\*Never\*\* forget the compost\.\n/);
  assert.match(welcome.body, /const notATag = '#nope'; \/\/ \[\[not a link\]\]/);
  assert.match(welcome.body, /- \[ \] Plant the beans$/);
  assert.equal(noteBy(found, 'Old client').body, '📁 Archive\n\nFinished in 2024.');
  assert.equal(noteBy(found, 'Website').updated_at, new Date(2026, 11, 1, 10, 30).toISOString(), 'without dates in it, the file’s');
  assert.deepEqual(found.uploads.map((file) => file.name).sort(), ['brief.pdf', 'map.png', 'sketch one.png']);
  const { tagNames, archivedRefs, ...report } = found.report;
  assert.deepEqual(archivedRefs, []);
  assert.deepEqual(report, {
    found: 6, notes: 6, files: 3, trashed: 1, tags: 6, archived: 0,
    lost: { links: 5, audio: 1, files: 0, missing: 0, unlinked: 1, others: 1, tooBig: 0, unsafe: 0, locked: 0 },
  });
  assert.ok(tagNames.has('garden/plan'));
  for (const note of notesOf(found)) {
    assert.doesNotThrow(() => parseMarkdown(note.body), note.title);
    assert.doesNotMatch(note.body.replace(/```[\s\S]*?```/g, ''), /\[\[|%%/, note.title);
  }
});

test('A vault chosen as a folder reads as its .zip does', async () => {
  const fromZip = await readMarkdownFolder(await expandFiles([chosen('obsidian-vault.zip')]), { app: 'obsidian', labels: LABELS });
  const fromFolder = await readMarkdownFolder(await expandFiles(folderChosen('obsidian')), { app: 'obsidian', labels: LABELS });
  const shape = (found) => found.notebooks.map((nb) => [nb.ref, nb.name, nb.stack, nb.notes.map((note) => [note.ref, note.title, note.body.replace(/import-file:\w+/g, 'F'), note.tags])]);
  assert.deepEqual(shape(fromFolder), shape(fromZip));
  assert.equal(fromFolder.rootName, 'Garden Vault');
  assert.equal(noteBy(fromFolder, 'Seeds').updated_at, '2026-11-30T12:00:00.000Z', 'the file’s own date, as the browser gives it');
});

test('Apple Notes: one notebook, #tags, checklists and tables, the Attachments as the note’s files', async () => {
  const found = await readMarkdownFolder(await expandFiles([chosen('apple-notes.zip')]), { app: 'apple-notes', fixedName: true, labels: { ...LABELS, notebook: 'Apple Notes' } });
  assert.deepEqual(found.notebooks.map((nb) => [nb.name, nb.stack, nb.notes.map((note) => note.title)]),
    [['Apple Notes', null, ['Groceries', 'Trip to Lisbon', 'Voice idea']]]);
  const trip = noteBy(found, 'Trip to Lisbon');
  assert.deepEqual(trip.tags, ['travel', 'summer']);
  const blocks = parseMarkdown(trip.body).children.map((node) => node.type);
  assert.ok(blocks.includes('list') && blocks.includes('table'), blocks.join());
  assert.deepEqual(found.uploads.map((file) => file.name), ['IMG_0042.jpeg', 'Scan.pdf']);
  assert.equal(noteBy(found, 'Voice idea').body, '*Recording.m4a*');
  assert.equal(found.report.lost.audio, 1);
});

test('Bear’s backup: TextBundles with their dates, pinned, archived, two-word tags; trashed and locked left', async () => {
  const found = await readMarkdownFolder(await expandFiles([chosen('bear-backup.bear2bk')]), { app: 'bear', fixedName: true, labels: { ...LABELS, notebook: 'Bear' } });
  assert.deepEqual(found.notebooks.map((nb) => [nb.name, nb.notes.map((note) => note.title)]), [['Bear', ['Pie recipe', 'Someday']]]);
  const pie = noteBy(found, 'Pie recipe');
  assert.equal(pie.pinned, true);
  assert.deepEqual(pie.tags.sort(), ['cooking', 'two words']);
  assert.equal(pie.created_at, '2024-05-01T10:00:00.000Z');
  assert.equal(pie.updated_at, '2024-05-02T11:00:00.000Z');
  assert.match(pie.body, /!\[pie\.jpg\]\(import-file:\w+\)\n\n!\[crust\.png\]\(import-file:\w+\)$/, 'a picture of the bundle no text shows comes at its end');
  assert.deepEqual(noteBy(found, 'Someday').tags, ['Archived']);
  assert.deepEqual([found.report.trashed, found.report.archived, found.report.lost.locked, found.report.notes], [1, 1, 1, 2]);
});

test('Bear’s own marks: a picture’s size and underline left out, a note with an empty first heading named by its text', async () => {
  const info = JSON.stringify({ 'net.shinyfrog.bear': { creationDate: '2024-05-03T09:00:00Z', modificationDate: '2024-05-03T09:30:00Z' } });
  const at = 'Bear Notes.bear2bk';
  const found = await readMarkdownFolder(made({
    [`${at}/Pasta night.textbundle/text.md`]: [
      '# Pasta night',
      '',
      '![](assets/pasta.png)<!-- {"width":388} -->',
      '',
      'Buy ~fresh~ basil, ~~dried~~ is out. [Menu](assets/menu.pdf)<!-- {"embed":"true"} -->',
      '',
      '`~code~ <!-- {"width":1} -->`',
    ].join('\n'),
    [`${at}/Pasta night.textbundle/info.json`]: info,
    [`${at}/Pasta night.textbundle/assets/pasta.png`]: 'png',
    [`${at}/Pasta night.textbundle/assets/menu.pdf`]: 'pdf',
    [`${at}/2024-05-03 09.00.00.textbundle/text.md`]: '# \n\nCall the plumber\nabout the sink',
    [`${at}/2024-05-03 09.00.00.textbundle/info.json`]: info,
  }), { app: 'bear', fixedName: true, labels: { ...LABELS, notebook: 'Bear' } });
  const pasta = noteBy(found, 'Pasta night');
  assert.match(pasta.body, /^!\[pasta\.png\]\(import-file:\w+\)\n\nBuy fresh basil, ~~dried~~ is out\. \[Menu\]\(import-file:\w+\)\n\n`~code~ <!-- \{"width":1\} -->`$/);
  assert.equal(found.uploads.length, 2);
  const untitled = notesOf(found).find((note) => note !== pasta);
  assert.deepEqual([untitled.title, untitled.body, untitled.created_at], ['', 'Call the plumber\nabout the sink', '2024-05-03T09:00:00.000Z']);
  // Another app's tildes are its own: only Bear underlines with one.
  const other = await readMarkdownFolder(made({ 'Notes/Prices.md': '# Prices\n\nFrom ~5~ to ~6~ euros' }), { labels: LABELS });
  assert.equal(noteBy(other, 'Prices').body, 'From ~5~ to ~6~ euros');
});

test('Simplenote: notes.json, its tags, pinned, Markdown or plain; trash and sharing said', async () => {
  const found = await readSimplenote(await expandFiles([chosen('simplenote-notes.zip')]), { labels: { ...LABELS, notebook: 'Simplenote' } });
  assert.deepEqual(found.notebooks.map((nb) => [nb.ref, nb.name, nb.notes.length]), [['simplenote-notes', 'Simplenote', 3]]);
  const list = noteBy(found, 'Shopping list');
  assert.deepEqual([list.pinned, list.tags, list.body], [true, ['home'], 'Eggs\\\nCoffee']);
  assert.equal(list.created_at, '2024-02-01T08:00:00.000Z');
  assert.equal(noteBy(found, 'Reading').body, '*Short* notes in **Markdown**.');
  assert.equal(noteBy(found, '').body, '- first item is a list\n- second', 'a list first is no title');
  assert.deepEqual([found.report.trashed, found.report.lost.shared], [1, 1]);
});

test('Simplenote without notes.json: its .txt files, the trash left out', async () => {
  const files = (await expandFiles([chosen('simplenote-notes.zip')])).filter((file) => !file.path.endsWith('notes.json'));
  const found = await readSimplenote(files, { labels: { ...LABELS, notebook: 'Simplenote' } });
  assert.deepEqual(notesOf(found).map((note) => note.title).sort(), ['', 'Reading', 'Shopping list']);
  assert.ok(notesOf(found).every((note) => !/Old/.test(note.title)));
});

test('Text in any encoding; HTML notes with their pictures inside; junk, hidden and too big left out', async () => {
  const utf16 = new Uint8Array([0xff, 0xfe, ...Array.from('Wide note\nwith ü', (c) => [c.charCodeAt(0), 0]).flat()]);
  const cp1252 = new Uint8Array([...new TextEncoder().encode('Old note\ncaf'), 0xe9]);
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const big = { ...made({ 'Big.md': 'x' })[0], size: MAX_TEXT_BYTES + 1 };
  const files = [
    ...made({
      'Notes/Wide note.txt': new Blob([utf16]),
      'Notes/Old note.txt': new Blob([cp1252]),
      'Notes/Page.html': `<html><head><title>Saved page</title></head><body><p>Hello <b>you</b></p><img src="data:image/png;base64,${pixel}" alt="dot"><img src="https://example.com/x.png"></body></html>`,
      'Notes/.git/config.md': 'hidden',
      'Notes/__MACOSX/._Page.html': 'junk',
      'Notes/.DS_Store': 'junk',
    }),
    { ...big, path: 'Notes/Big.md', dir: 'Notes' },
  ];
  assert.equal(await readText(files[0]), 'Wide note\nwith ü');
  assert.equal(await readText(files[1]), 'Old note\ncafé');
  const found = await readMarkdownFolder(files, { labels: LABELS });
  assert.deepEqual(notesOf(found).map((note) => note.title), ['Old note', 'Saved page', 'Wide note']);
  const page = noteBy(found, 'Saved page');
  assert.match(page.body, /^Hello \*\*you\*\*\n\n!\[dot\]\(import-file:\w+\)/);
  assert.match(page.body, /\[https:\/\/example\.com\/x\.png\]\(https:\/\/example\.com\/x\.png\)$/, 'a picture elsewhere is a link');
  assert.equal(found.uploads.length, 1);
  assert.equal((await found.uploads[0].blob()).type, 'image/png');
  assert.equal(found.report.lost.tooBig, 1);
  assert.equal(found.rootName, 'Notes');
});

test('All the notebooks as one, each note saying where it was', () => {
  const nb = (name, stack, ...titles) => ({ ref: `r-${name}`, name, stack, notes: titles.map((title) => ({ ref: `n-${title}`, title, body: title.startsWith('deep') ? '📁 Old\n\nx' : 'x' })) });
  const [one] = oneNotebook([nb('Vault', 'Vault', 'a'), nb('Clients', 'Work', 'b', 'deep c')], { ref: 'obsidian-all', name: 'Vault' });
  assert.deepEqual([one.ref, one.name, one.stack], ['obsidian-all', 'Vault', null]);
  assert.deepEqual(one.notes.map((note) => note.body), ['x', '📁 Work / Clients\n\nx', '📁 Work / Clients / Old\n\nx']);
});
