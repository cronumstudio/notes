/**
 * Notion's "Markdown & CSV" export as the browser reads it (public/js/import/notion.js): the ids in
 * names, CSV, Notion's dates, its callouts and toggles, and an export of two parts (a .zip of
 * .zip files) with pages under pages, two databases, pictures, a PDF and links between pages.
 * The fixture (test/fixtures/import/notion/, zipped as notion-export.zip) is written as Notion
 * writes its export: `Title <32 hex>.md`, `Database <id>.csv` and `…_all.csv`, a folder per page
 * with pages or files under it, the row's properties under its title.
 *
 *   npm test (node --test test/import-notion.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitId, readCsv, notionDate, notionBlocks, readNotion } from '../public/js/import/notion.js';
import { expandFiles } from '../public/js/import/bundle.js';
import { parseMarkdown } from '../server/suite/web/markdown.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'import');
const LABELS = { notebook: 'Notion', property: 'Property', value: 'Value', archived: 'Archived' };
const chosen = (name) => new File([fs.readFileSync(path.join(FIXTURES, name))], name);
const local = (y, m, d, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi).toISOString();

/** Files made here, as zip.js lists them. */
const made = (files) => Object.entries(files).map(([filePath, content]) => {
  const parts = filePath.split('/');
  const name = parts.pop();
  const blob = new Blob([content]);
  return { path: filePath, name, dir: parts.join('/'), size: blob.size, modified: null, created: null, blob: async () => blob, text: () => blob.text() };
});

test('Names: the title and the 32-digit id Notion puts after it', () => {
  assert.deepEqual(splitId('Trip plan 5e6f7a8b9c0d41b49506e7f8a9b0c1d2'), { title: 'Trip plan', id: '5e6f7a8b9c0d41b49506e7f8a9b0c1d2' });
  assert.deepEqual(splitId('Old-5E6F7A8B9C0D41B49506E7F8A9B0C1D2'), { title: 'Old', id: '5e6f7a8b9c0d41b49506e7f8a9b0c1d2' });
  assert.deepEqual(splitId('5e6f7a8b9c0d41b49506e7f8a9b0c1d2'), { title: 'Untitled', id: '5e6f7a8b9c0d41b49506e7f8a9b0c1d2' });
  assert.deepEqual(splitId('Notes 2026'), { title: 'Notes 2026', id: null });
});

test('CSV: quotes, doubled quotes, line breaks inside, CRLF; empty lines left out', () => {
  assert.deepEqual(readCsv('Name,Notes\r\n"A, b","say ""hi""\nthen go"\r\n\r\nC,\n'), [['Name', 'Notes'], ['A, b', 'say "hi"\nthen go'], ['C', '']]);
  assert.deepEqual(readCsv('x,y'), [['x', 'y']]);
});

test('Notion’s dates: its words, its numbers, ranges by their start, and none for what isn’t one', () => {
  assert.equal(notionDate('November 2, 2026 9:15 AM'), local(2026, 11, 2, 9, 15));
  assert.equal(notionDate('Nov 2, 2026 12:05 AM'), local(2026, 11, 2, 0, 5));
  assert.equal(notionDate('December 5, 2026'), local(2026, 12, 5));
  assert.equal(notionDate('December 5, 2026 → December 7, 2026'), local(2026, 12, 5));
  assert.equal(notionDate('2026/11/18 15:45'), local(2026, 11, 18, 15, 45));
  assert.equal(notionDate('18/11/2026'), local(2026, 11, 18));
  assert.equal(notionDate('@November 2, 2026 3:45 PM (GMT+1)'), local(2026, 11, 2, 15, 45));
  assert.equal(notionDate('2026-11-18T10:00:00Z'), '2026-11-18T10:00:00.000Z');
  for (const nonsense of ['', 'Someday', 'Smarch 3, 2026', 'February 30, 2026', '2026/13/01']) assert.equal(notionDate(nonsense), null, nonsense);
});

test('Callouts as quotes, toggles as their title in bold, the icon left; code untouched', () => {
  const text = [
    '<aside>',
    '<img src="https://www.notion.so/icons/light-bulb_yellow.svg" alt="icon" width="40px" />',
    '',
    '**Tip**',
    '',
    'Water early.',
    '',
    '</aside>',
    '',
    '<details>',
    '<summary>More</summary>',
    '',
    'Hidden words.<br>Same line.',
    '',
    '</details>',
    '',
    '```html',
    '<aside>kept</aside>',
    '```',
  ].join('\n');
  assert.equal(notionBlocks(text), '> **Tip**\n>\n> Water early.\n\n**More**\n\nHidden words. Same line.\n\n```html\n<aside>kept</aside>\n```');
  assert.equal(parseMarkdown('> **Tip**\n>\n> Water early.').children[0].type, 'quote');
});

test('A Notion export in parts: pages as notes, the page tree as notebooks, each database a notebook', async () => {
  const files = await expandFiles([chosen('notion-export.zip')], { nested: true });
  assert.ok(files.some((file) => file.path.startsWith('Home ')), 'the parts are opened, their files at the root');
  assert.ok(files.every((file) => file.archive === 'notion-export.zip'));
  const found = await readNotion(files, { labels: LABELS });

  assert.deepEqual(found.notebooks.map((nb) => [nb.name, nb.stack, nb.notes.map((note) => note.title)]), [
    ['Notion', 'Notion', ['Quick note']],
    ['Home', 'Home', ['Home']],
    ['Reading list', 'Home', ['The Long Orbit', 'Small Gardens', 'Unwritten Book']],
    ['Trip plan', 'Home', ['Trip plan', 'Packing']],
    ['Tasks', 'Notion', ['Write the report']],
  ]);
  assert.ok(found.notebooks.every((nb) => /^nnb-[0-9a-f]{32}$/.test(nb.ref)));
  const note = (title) => found.notebooks.flatMap((nb) => nb.notes).find((one) => one.title === title);

  // A row: its properties from the CSV in a table on top (the lines Notion wrote under its title gone),
  // its tags and dates from their columns, a relation as the page's name.
  const orbit = note('The Long Orbit');
  assert.equal(orbit.ref, 'notion-3c4d5e6f7a8b40929304c5d6e7f8a9b0');
  assert.deepEqual(orbit.tags, ['sci-fi', 'space']);
  assert.equal(orbit.created_at, local(2026, 11, 2, 9, 15));
  assert.equal(orbit.body, [
    '| Property | Value |', '| --- | --- |', '| Author | R. Vale |', '| Status | Finished |', '| Tags | sci-fi, space |',
    '| Rating | 5 |', '| Related | Small Gardens |', '| Created time | November 2, 2026 9:15 AM |',
    '', 'A slow, careful book about a ship that never lands.',
  ].join('\n'));
  assert.equal(parseMarkdown(orbit.body).children[0].type, 'table');
  // A row with no page of its own still comes, from the CSV.
  assert.match(note('Unwritten Book').ref, /^notion-r[0-9a-f]{30}$/);
  assert.match(note('Unwritten Book').body, /\| Status \| Wishlist \|/);
  assert.equal(note('Write the report').updated_at, local(2026, 12, 1, 16, 0));
  assert.doesNotMatch(note('Write the report').body, /Assignee/, 'an empty property is left out');

  // A page: its callout, toggle, to-dos, files and links to other pages as words.
  const trip = note('Trip plan');
  assert.match(trip.body, /^> \*\*Before leaving\*\*\n>\n> Check the passports\.\n\n\*\*Day by day\*\*\n\nDay 1: the old town\./);
  assert.match(trip.body, /- \[x\] Flights\n- \[ \] Ferry/);
  assert.match(trip.body, /!\[Untitled\]\(import-file:f[0-9a-f]{30}\)\n\n\[tickets\.pdf\]\(import-file:f[0-9a-f]{30}\)\n\nbudget\.xlsx/);
  assert.match(trip.body, /Read The Long Orbit on the way\. Pack with Packing\./);
  assert.equal(note('Home').body, 'Everything starts here. Read the Trip plan and the Reading list.\n\nAlso see Quick note.');
  assert.deepEqual(found.uploads.map((file) => [file.note, file.name]), [
    ['notion-5e6f7a8b9c0d41b49506e7f8a9b0c1d2', 'Untitled.png'],
    ['notion-5e6f7a8b9c0d41b49506e7f8a9b0c1d2', 'tickets.pdf'],
  ]);
  const { tagNames, archivedRefs, databaseRefs, ...report } = found.report;
  assert.deepEqual(archivedRefs, []);
  assert.equal(databaseRefs.length, 2, 'each database is a notebook');
  assert.ok(databaseRefs.every((nbRef) => found.notebooks.some((nb) => nb.ref === nbRef)));
  assert.deepEqual(report, {
    found: 8, notes: 8, files: 2, trashed: 0, tags: 3, archived: 0, databases: 2, relations: 1,
    lost: { links: 5, audio: 0, files: 1, missing: 0, unlinked: 0, others: 0, tooBig: 0, unsafe: 0, locked: 0 },
  });
  for (const one of found.notebooks.flatMap((nb) => nb.notes)) {
    assert.doesNotMatch(one.body, /<\/?(aside|details|summary)|notion\.so|%20/, one.title);
  }
});

test('The same part chosen twice is read once; a CSV without its _all keeps what it has', async () => {
  const files = made({
    'Ideas 0123456789abcdef0123456789abcdef.csv': 'Name,Tags\nFirst,"a, b"\n',
    'Ideas 0123456789abcdef0123456789abcdef/First 11111111111111111111111111111111.md': '# First\n\nTags: a, b\n\nBody.',
  });
  const found = await readNotion([...files, ...files], { labels: LABELS });
  assert.equal(found.report.notes, 1);
  const [book] = found.notebooks;
  assert.deepEqual([book.name, book.stack, book.notes[0].tags], ['Ideas', null, ['a', 'b']]);
  assert.equal(book.notes[0].body, '| Property | Value |\n| --- | --- |\n| Tags | a, b |\n\nBody.');
});

/**
 * An export made without "Create folders for subpages": every file side by side, as Notion writes
 * it then (a BOM before the CSV's header, the row's properties under its title, the database's page
 * linked from its parent's).
 */
const FLAT = {
  'Home 0123456789abcdef0123456789abcd01.md': [
    '# Home', '', 'Plans for the week.', '', '![photo.png](photo.png)', '', '[bill.pdf](bill.pdf)', '',
    '[Errands](Errands%200123456789abcdef0123456789abcd02.csv)',
  ].join('\n'),
  'photo.png': 'png',
  'bill.pdf': '%PDF',
  'Errands 0123456789abcdef0123456789abcd02.csv': '﻿Name,Tags,Due,Priority\nBuy gifts,"home, shopping",December 23 2026,High\nRenew insurance,work,,Medium\n',
  'Errands 0123456789abcdef0123456789abcd02_all.csv': '﻿Name,Due,Priority,Tags\nBuy gifts,December 23 2026,High,"home, shopping"\nRenew insurance,,Medium,work\n',
  'Buy gifts 0123456789abcdef0123456789abcd03.md': '# Buy gifts\n\nDue: December 23 2026\nPriority: High\nTags: home, shopping',
  'Renew insurance 0123456789abcdef0123456789abcd04.md': '# Renew insurance\n\nPriority: Medium\nTags: work\n\nCall before noon.',
};

test('An export without folders for subpages: a database’s rows beside its CSV come once, as its rows', async () => {
  const found = await readNotion(made(FLAT), { labels: LABELS });
  assert.deepEqual(found.notebooks.map((nb) => [nb.name, nb.notes.map((note) => note.title)]), [
    ['Notion', ['Home']],
    ['Errands', ['Buy gifts', 'Renew insurance']],
  ]);
  assert.equal(found.report.notes, 3);
  assert.equal(found.report.databases, 1);
  const [gifts, insurance] = found.notebooks[1].notes;
  // The row keeps its page's ref, so importing it again finds it.
  assert.equal(gifts.ref, 'notion-0123456789abcdef0123456789abcd03');
  assert.deepEqual(gifts.tags, ['home', 'shopping']);
  // The properties from the _all CSV, in its order; the lines under the title gone.
  assert.equal(gifts.body, '| Property | Value |\n| --- | --- |\n| Due | December 23 2026 |\n| Priority | High |\n| Tags | home, shopping |');
  assert.equal(insurance.body, '| Property | Value |\n| --- | --- |\n| Priority | Medium |\n| Tags | work |\n\nCall before noon.');
  assert.deepEqual(found.uploads.map((file) => file.name), ['photo.png', 'bill.pdf']);
});

test('Beside a CSV, a page that only shares a row’s title stays a page, and one page is one row', async () => {
  const found = await readNotion(made({
    'Errands 0123456789abcdef0123456789abcd02.csv': 'Name,Priority\nBuy gifts,High\nSomeday,\n',
    // Its lines are no properties of the database: a page of its own, and the row comes from the CSV.
    'Buy gifts 0123456789abcdef0123456789abcd03.md': '# Buy gifts\n\nShops: two\n\nA list for later.',
    // A record with nothing to say: a page with its title is its row, and only one of two such pages.
    'Someday 0123456789abcdef0123456789abcd05.md': '# Someday\n\nMaybe.',
    'Someday 0123456789abcdef0123456789abcd06.md': '# Someday\n\nAnother page.',
  }), { labels: LABELS });
  const refs = (nb) => nb.notes.map((note) => [note.title, note.ref.replace(/^notion-r[0-9a-f]{30}$/, 'from the CSV'), note.body]);
  assert.deepEqual(found.notebooks.map((nb) => [nb.name, refs(nb)]), [
    ['Notion', [
      ['Buy gifts', 'notion-0123456789abcdef0123456789abcd03', 'Shops: two\n\nA list for later.'],
      ['Someday', 'notion-0123456789abcdef0123456789abcd06', 'Another page.'],
    ]],
    ['Errands', [
      ['Buy gifts', 'from the CSV', '| Property | Value |\n| --- | --- |\n| Priority | High |'],
      ['Someday', 'notion-0123456789abcdef0123456789abcd05', 'Maybe.'],
    ]],
  ]);
});

test('Notion’s columns in other languages give tags and dates too', async () => {
  const found = await readNotion(made({
    'Liste 0123456789abcdef0123456789abcdef_all.csv': 'Name,Schlagwörter,Erstellt am\nEins,"rot, blau","2026/11/18 15:45"\n',
  }), { labels: LABELS });
  const [row] = found.notebooks[0].notes;
  assert.deepEqual(row.tags, ['rot', 'blau']);
  assert.equal(row.created_at, local(2026, 11, 18, 15, 45));
});
