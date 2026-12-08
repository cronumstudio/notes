/**
 * What a .zip says is not trusted (public/js/import/zip.js, bundle.js expandFiles): paths that climb
 * out of it, a file that inflates past the size it declares (a zip bomb), an index of too many
 * files, names in the old DOS code page, and a .zip of .zip files (Notion's parts). The zips are
 * made here, byte by byte, as a hostile one would be.
 *
 *   npm test (node --test test/import-zip.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { readZip, safePath, MAX_ENTRIES } from '../public/js/import/zip.js';
import { expandFiles } from '../public/js/import/bundle.js';
import { readMarkdownFolder } from '../public/js/import/markdown-folder.js';

/**
 * A zip of `entries` [{ name (string or bytes), data, method (0 stored, 8 deflated), size (declared,
 * the data's own unless said), utf8 (the name's flag) }], its CRCs left at 0 (zip.js doesn't read them).
 */
function makeZip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = typeof entry.name === 'string' ? Buffer.from(entry.name, 'utf8') : Buffer.from(entry.name);
    const raw = Buffer.from(entry.data ?? '');
    const method = entry.method ?? 0;
    const packed = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const size = entry.size ?? raw.length;
    const flags = entry.utf8 === false ? 0 : 0x800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0x5a21, 12);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(flags, 8);
    head.writeUInt16LE(method, 10);
    head.writeUInt16LE(0x5a21, 14);
    head.writeUInt32LE(packed.length, 20);
    head.writeUInt32LE(size, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    central.push(head, name);
    offset += local.length + name.length + packed.length;
  }
  const index = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Blob([Buffer.concat([...locals, index, end])]);
}

test('A path is a place inside the zip, or nothing', () => {
  assert.equal(safePath('Vault/Notes/a.md'), 'Vault/Notes/a.md');
  assert.equal(safePath('Vault\\Notes\\.\\a.md'), 'Vault/Notes/a.md');
  assert.equal(safePath('/Vault/a.md'), 'Vault/a.md');
  assert.equal(safePath('Vault/x/../a.md'), 'Vault/a.md');
  for (const bad of ['../a.md', 'Vault/../../a.md', 'C:/Windows/a.md', 'c:\\a.md', '', '/', './.']) assert.equal(safePath(bad), null, bad);
});

test('Files whose paths leave the zip are left out and counted; the rest are read', async () => {
  const blob = makeZip([
    { name: 'Vault/Good.md', data: '# Good\n\nKept.' },
    { name: '../Evil.md', data: '# Evil' },
    { name: 'Vault/../../Evil2.md', data: '# Evil' },
    { name: 'C:/Evil3.md', data: '# Evil' },
  ]);
  const files = await readZip(blob);
  assert.deepEqual(files.map((file) => file.path), ['Vault/Good.md']);
  assert.equal(files.unsafe, 3);
  const found = await readMarkdownFolder(await expandFiles([new File([blob], 'vault.zip')]), {});
  assert.deepEqual(found.notebooks.flatMap((nb) => nb.notes.map((note) => note.title)), ['Good']);
  assert.equal(found.report.lost.unsafe, 3);
});

test('A file that inflates past the size it declares fails to read: a zip bomb goes no further', async () => {
  const files = await readZip(makeZip([
    { name: 'small.md', data: 'x'.repeat(4_000_000), method: 8, size: 10 },
    { name: 'honest.md', data: 'y'.repeat(100_000), method: 8 },
  ]));
  assert.equal(files[0].size, 10, 'what it says, which readers check against their limits');
  await assert.rejects(files[0].text(), (err) => err.code === 'zip_too_big');
  assert.equal((await files[1].text()).length, 100_000);
});

test('An index of more files than any export has is refused before it is read', async () => {
  // ZIP64's end record says how many; the index itself need not be there. A first file's header
  // makes it look like a zip from its start.
  const first = Buffer.alloc(31);
  first.writeUInt32LE(0x04034b50, 0);
  first.writeUInt16LE(1, 26);
  first.write('a', 30);
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4);
  record.writeBigUInt64LE(BigInt(MAX_ENTRIES + 1), 24);
  record.writeBigUInt64LE(BigInt(MAX_ENTRIES + 1), 32);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(first.length), 8);
  locator.writeUInt32LE(1, 16);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0xffff, 8);
  end.writeUInt16LE(0xffff, 10);
  end.writeUInt32LE(0xffffffff, 12);
  end.writeUInt32LE(0xffffffff, 16);
  const blob = new Blob([first, record, locator, end]);
  await assert.rejects(readZip(blob), (err) => err.code === 'zip_too_many');
  await assert.rejects(expandFiles([new File([blob], 'huge.zip')]), (err) => err.code === 'zip_too_many');
});

test('Names without the UTF-8 flag: UTF-8 when they are, else the old DOS code page', async () => {
  const files = await readZip(makeZip([
    { name: 'Caf\u00e9.md', data: 'a', utf8: false },
    { name: new Uint8Array([0x4e, 0x82, 0x2e, 0x6d, 0x64]), data: 'b', utf8: false },
  ]));
  assert.deepEqual(files.map((file) => file.name), ['Caf\u00e9.md', 'N\u00e9.md']);
});

/** A name in the old DOS code page: text and single bytes (numbers), as a zip without the UTF-8 flag keeps it. */
const oem = (...parts) => Buffer.concat(parts.map((part) => (typeof part === 'number' ? Buffer.from([part]) : Buffer.from(part, 'latin1'))));

test('A zip made by Windows\' "Compressed (zipped) folder": names in code page 850, capitals with accents included', async () => {
  // As Windows 11 writes it on a Western European system: no UTF-8 flag, its folders listed too, and the
  // names in code page 850, where \u00c1, \u00cd, \u00d3, \u00da, \u00c0, \u00c8, \u00ce, \u00e3, \u00f5 and \u00f8 are box drawings or Greek letters in 437.
  const blob = makeZip([
    { name: 'Trips/', utf8: false },
    { name: oem('Trips/', 0xb5, 'vila day trip.md'), data: 'The walls at sunset.', utf8: false },
    { name: oem('Trips/', 0xe0, 'bidos.md'), data: 'a', utf8: false },
    { name: oem('Trips/S', 0xc6, 'o Paulo.md'), data: 'b', utf8: false },
    { name: oem('Trips/', 0x9d, 'resund bridge.md'), data: 'c', utf8: false },
    { name: oem('Trips/', 0xd7, 'le de R', 0x82, '.md'), data: 'd', utf8: false },
    { name: oem(0xe9, 'beda/', 0xb7, ' la carte menu.md'), data: 'e', utf8: false },
    { name: oem('Trips/', 0xd4, 'ze.md'), data: 'g', utf8: false },
    { name: oem('Kitchen/Cr', 0x8a, 'me br', 0x96, 'l', 0x82, 'e.md'), data: 'f', utf8: false },
  ]);
  const files = await readZip(blob);
  assert.deepEqual(files.map((file) => file.path), [
    'Trips/\u00c1vila day trip.md',
    'Trips/\u00d3bidos.md',
    'Trips/S\u00e3o Paulo.md',
    'Trips/\u00d8resund bridge.md',
    'Trips/\u00cele de R\u00e9.md',
    '\u00dabeda/\u00c0 la carte menu.md',
    'Trips/\u00c8ze.md',
    'Kitchen/Cr\u00e8me br\u00fbl\u00e9e.md',
  ]);
  assert.ok(files.every((file) => !/[\u2500-\u25ff\u0391-\u03c9]/.test(file.path)), 'no box drawings or Greek letters');
  const found = await readMarkdownFolder(await expandFiles([new File([blob], 'Trips.zip')]), { app: 'obsidian' });
  assert.deepEqual(found.notebooks.map((nb) => nb.name).sort(), ['Kitchen', 'Trips', '\u00dabeda']);
  assert.ok(found.notebooks.flatMap((nb) => nb.notes.map((note) => note.title)).includes('\u00c1vila day trip'));
});

test('UTF-8 names stay as they were: flagged, as PowerShell\'s Compress-Archive writes them (with \\ or /), or not', async () => {
  const files = await readZip(makeZip([
    { name: 'Second brain\\Trips\\\u00c1vila day trip.md', data: 'a' },
    { name: 'Second brain/Trips/S\u00e3o Paulo.md', data: 'b' },
    { name: 'Second brain/Kitchen/Cr\u00e8me br\u00fbl\u00e9e.md', data: 'c' },
    { name: 'Second brain/Trips/\u00d3bidos.md', data: 'd', utf8: false },
    { name: 'Second brain/Trips/\u00cele de R\u00e9.md', data: 'e', utf8: false },
  ]));
  assert.deepEqual(files.map((file) => file.path), [
    'Second brain/Trips/\u00c1vila day trip.md',
    'Second brain/Trips/S\u00e3o Paulo.md',
    'Second brain/Kitchen/Cr\u00e8me br\u00fbl\u00e9e.md',
    'Second brain/Trips/\u00d3bidos.md',
    'Second brain/Trips/\u00cele de R\u00e9.md',
  ]);
});

test('A .zip of .zip files: its parts opened when asked, one level down, at the same root', async () => {
  const part = (n) => makeZip([{ name: `Page ${n}.md`, data: `# Page ${n}` }]);
  const outer = makeZip([
    { name: 'Export-Part-1.zip', data: Buffer.from(await part(1).arrayBuffer()) },
    { name: 'Export-Part-2.zip', data: Buffer.from(await part(2).arrayBuffer()) },
    { name: 'Not a zip.zip', data: 'plain text' },
  ]);
  const flat = await expandFiles([new File([outer], 'export.zip')]);
  assert.deepEqual(flat.map((file) => file.path), ['Export-Part-1.zip', 'Export-Part-2.zip', 'Not a zip.zip']);
  const nested = await expandFiles([new File([outer], 'export.zip')], { nested: true });
  assert.deepEqual(nested.map((file) => file.path), ['Page 1.md', 'Page 2.md', 'Not a zip.zip']);
  assert.ok(nested.every((file) => file.archive === 'export.zip'));
  assert.equal(await nested[1].text(), '# Page 2');
});

/** Files as a folder chosen in the browser gives them: each with its path in the folder. */
const inFolder = (entries) => entries.map(({ name, data }) => {
  const file = new File([data], name.split('/').pop());
  Object.defineProperty(file, 'webkitRelativePath', { value: name });
  return file;
});

test('A folder chosen keeps the zips in it as files: a .xlsx is one file, a broken one breaks nothing', async () => {
  const sheet = Buffer.from(await makeZip([
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: 'xl/workbook.xml', data: '<workbook/>' },
    { name: 'xl/worksheets/sheet1.xml', data: '<worksheet/>' },
  ]).arrayBuffer());
  const broken = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.alloc(64, 7)]);
  const entries = [
    { name: 'My notes/Trips/Kyoto.md', data: '# Kyoto\n\nThe budget is in [the sheet](budget.xlsx).' },
    { name: 'My notes/Trips/budget.xlsx', data: sheet },
    { name: 'My notes/Home/Garden.md', data: 'Plant tulips.' },
    { name: 'My notes/Home/old plan.xlsx', data: broken },
  ];
  const files = await expandFiles(inFolder(entries));
  assert.deepEqual(files.map((file) => file.path), entries.map((entry) => entry.name), 'each file as it is, none opened');
  const fromFolder = await readMarkdownFolder(files, { app: 'markdown' });
  const fromZip = await readMarkdownFolder(await expandFiles([new File([makeZip(entries)], 'My notes.zip')]), { app: 'markdown' });
  const shape = (found) => found.notebooks.map((nb) => [nb.ref, nb.name, nb.notes.map((note) => [note.ref, note.title, note.body])]);
  assert.deepEqual(shape(fromFolder), shape(fromZip), 'the same notes as from its .zip, so bringing either again brings nothing twice');
  assert.deepEqual(fromFolder.notebooks.map((nb) => nb.name).sort(), ['Home', 'Trips']);
  assert.equal(fromFolder.rootName, 'My notes');
  assert.deepEqual([fromFolder.report.notes, fromFolder.report.lost.files, fromFolder.report.lost.others], [2, 1, 1]);
  // Chosen on its own, a .zip is still the export to open.
  assert.deepEqual((await expandFiles([new File([sheet], 'sheet.zip')])).map((file) => file.path),
    ['[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
});
