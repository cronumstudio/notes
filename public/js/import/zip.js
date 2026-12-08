/**
 * Reading a .zip in the browser, with nothing but the platform: its index (the central directory,
 * ZIP64 too, for a Takeout of several GB) read from the end of the file, and each file read only
 * when asked for, inflated with DecompressionStream. A file is never read whole into memory to
 * list it: a Blob is sliced.
 *
 *   const files = await readZip(file);        // [{ path, name, dir, size, modified, blob(), text() }]
 *
 * Stored (0) and deflated (8) entries, which is what Takeout, Evernote, Notion and the systems'
 * own "Compress" write. An encrypted entry, or another method, is listed and refused when read.
 *
 * What a zip says is not trusted:
 * - a path is read as a place inside the zip (safePath): one that climbs out of it (`../`) or is
 *   absolute somewhere else (`C:/…`) is left out, and counted in `files.unsafe`;
 * - a file inflates to the size its index declares and no further (a zip bomb lies about it): past
 *   that its reading fails with `zip_too_big`, so a reader that checks `size` first is safe;
 * - an index of more than MAX_ENTRIES files is refused (`zip_too_many`).
 */
export class ZipError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** The most files one zip may list: far past any export, short of what would freeze the page. */
export const MAX_ENTRIES = 200_000;

const u16 = (view, at) => view.getUint16(at, true);
const u32 = (view, at) => view.getUint32(at, true);
const u64 = (view, at) => u32(view, at) + u32(view, at + 4) * 2 ** 32;

async function bytesOf(blob, from, to) {
  return new DataView(await blob.slice(from, to).arrayBuffer());
}

/** Where the index is and how long: the end record, or its ZIP64 one. */
async function endRecord(blob) {
  const tail = Math.min(blob.size, 65_557);
  const view = await bytesOf(blob, blob.size - tail, blob.size);
  for (let at = view.byteLength - 22; at >= 0; at -= 1) {
    if (u32(view, at) !== 0x06054b50) continue;
    let count = u16(view, at + 10);
    let size = u32(view, at + 12);
    let offset = u32(view, at + 16);
    if ((count === 0xffff || size === 0xffffffff || offset === 0xffffffff) && at >= 20 && u32(view, at - 20) === 0x07064b50) {
      const where = u64(view, at - 20 + 8);
      const z64 = await bytesOf(blob, where, where + 56);
      if (u32(z64, 0) !== 0x06064b50) throw new ZipError('zip_damaged');
      count = u64(z64, 32);
      size = u64(z64, 40);
      offset = u64(z64, 48);
    }
    if (count > MAX_ENTRIES) throw new ZipError('zip_too_many');
    if (offset + size > blob.size) throw new ZipError('zip_damaged');
    return { count, size, offset };
  }
  throw new ZipError('not_a_zip');
}

/**
 * A path as a place inside the zip: forward slashes, no leading slash, no `.` parts, a `..` taking
 * the part before it. null when it names nothing, climbs out of the zip, or starts at a drive.
 */
export function safePath(raw) {
  const parts = [];
  const all = String(raw ?? '').replace(/\\/g, '/').split('/');
  if (/^[a-z]:$/i.test(all[0])) return null;
  for (const part of all) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

/** A DOS date and time (the zip's own, local, to two seconds) as milliseconds; null for none. */
function dosTime(date, time) {
  if (!date) return null;
  const when = new Date(1980 + (date >> 9), ((date >> 5) & 15) - 1, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2);
  const ms = when.getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** Windows' FILETIME (100 ns since 1601), as NTFS' extra field keeps it, as milliseconds. */
const fileTime = (view, at) => Math.round((u32(view, at) + u32(view, at + 4) * 2 ** 32) / 10_000 - 11_644_473_600_000);

const utf8 = new TextDecoder('utf-8');
const strict = new TextDecoder('utf-8', { fatal: true });
/**
 * The old DOS code page a name is in when the zip doesn't say UTF-8 and it isn't UTF-8 anyway: 850,
 * the one Windows' "Compressed (zipped) folder" writes names in on most Western European and Latin
 * American systems (437 is the US one). It has what 437 has for every lowercase letter with an accent
 * and for the few capitals 437 has; where 437 has box drawings, Greek letters and maths, which no file
 * name holds, it has the other capitals with an accent (A, I, O and U with an acute, A and E with a
 * grave…) and a few more letters: read as 437, a name that starts with an A with an acute would start
 * with a box drawing.
 */
const CP850 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00AD±‗¾¶§÷¸°¨·¹³²■\u00A0'; // i18n-exempt: a code page's characters, not words
function nameOf(bytes, flags) {
  if (flags & 0x800) return utf8.decode(bytes);
  try {
    return strict.decode(bytes);
  } catch {
    return Array.from(bytes, (b) => (b < 128 ? String.fromCharCode(b) : CP850[b - 128])).join('');
  }
}

/**
 * The files in a zip (folders left out), each read when asked: `blob()` the bytes, `text()` as
 * UTF-8. `modified` and `created` are milliseconds when the zip says (created only where NTFS'
 * times were kept), else null. `files.unsafe` counts the paths left out (safePath).
 */
export async function readZip(blob) {
  const { count, size, offset } = await endRecord(blob);
  const index = await bytesOf(blob, offset, offset + size);
  const files = [];
  let unsafe = 0;
  let at = 0;
  for (let i = 0; i < count && at + 46 <= index.byteLength; i += 1) {
    if (u32(index, at) !== 0x02014b50) throw new ZipError('zip_damaged');
    const flags = u16(index, at + 8);
    const method = u16(index, at + 10);
    let modified = dosTime(u16(index, at + 14), u16(index, at + 12));
    let created = null;
    let packed = u32(index, at + 20);
    let length = u32(index, at + 24);
    const nameLength = u16(index, at + 28);
    const extraLength = u16(index, at + 30);
    const commentLength = u16(index, at + 32);
    let local = u32(index, at + 42);
    const raw = nameOf(new Uint8Array(index.buffer, index.byteOffset + at + 46, nameLength), flags);
    // ZIP64: the sizes and the place that don't fit in 32 bits, in this order, in extra field 1.
    // 0x5455: the time in UTC (Info-ZIP, macOS); 0x000a: NTFS' times, the creation one too.
    let extra = at + 46 + nameLength;
    const extraEnd = Math.min(extra + extraLength, index.byteLength);
    while (extra + 4 <= extraEnd) {
      const id = u16(index, extra);
      const fieldLength = u16(index, extra + 2);
      const field = extra + 4;
      if (id === 0x0001 && field + fieldLength <= extraEnd) {
        let next = field;
        if (length === 0xffffffff) { length = u64(index, next); next += 8; }
        if (packed === 0xffffffff) { packed = u64(index, next); next += 8; }
        if (local === 0xffffffff) local = u64(index, next);
      } else if (id === 0x5455 && fieldLength >= 5 && field + 5 <= extraEnd && (index.getUint8(field) & 1)) {
        modified = u32(index, field + 1) * 1000;
      } else if (id === 0x000a && fieldLength >= 32 && field + 32 <= extraEnd && u16(index, field + 4) === 1 && u16(index, field + 6) >= 24) {
        modified = fileTime(index, field + 8);
        created = fileTime(index, field + 24);
      }
      extra = field + fieldLength;
    }
    at = at + 46 + nameLength + extraLength + commentLength;
    if (raw.endsWith('/') || raw.endsWith('\\')) continue;
    const path = safePath(raw);
    if (!path) {
      unsafe += 1;
      continue;
    }
    const parts = path.split('/');
    files.push(entry(blob, {
      path, name: parts.pop(), dir: parts.join('/'), size: length, packed, method, local,
      encrypted: Boolean(flags & 1), modified, created,
    }));
  }
  files.unsafe = unsafe;
  return files;
}

/** A stream that ends in an error once more than `max` bytes went through it. */
function capped(stream, max) {
  let seen = 0;
  return stream.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > max) controller.error(new ZipError('zip_too_big'));
      else controller.enqueue(chunk);
    },
  }));
}

function entry(blob, info) {
  const { method, local, packed, encrypted, size } = info;
  const read = async () => {
    if (encrypted) throw new ZipError('zip_encrypted');
    if (method !== 0 && method !== 8) throw new ZipError('zip_method');
    const head = await bytesOf(blob, local, local + 30);
    if (u32(head, 0) !== 0x04034b50) throw new ZipError('zip_damaged');
    const start = local + 30 + u16(head, 26) + u16(head, 28);
    if (start + packed > blob.size) throw new ZipError('zip_damaged');
    const raw = blob.slice(start, start + packed);
    if (method === 0) return raw;
    // Never more than the index says: a file that inflates past it is refused, not kept.
    return new Response(capped(raw.stream().pipeThrough(new DecompressionStream('deflate-raw')), size)).blob();
  };
  return {
    path: info.path, name: info.name, dir: info.dir, size, modified: info.modified, created: info.created,
    blob: read,
    text: async () => (await read()).text(),
  };
}

/** Whether a file is a zip, by its first bytes (a name can say anything). */
export async function isZip(blob) {
  if (blob.size < 4) return false;
  const view = await bytesOf(blob, 0, 4);
  return u32(view, 0) === 0x04034b50 || u32(view, 0) === 0x06054b50;
}
