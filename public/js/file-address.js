/**
 * Where a note's files are. Its text names each one relative to Notes, `api/note-files/12` (the
 * server's files.js), and that is what is kept, what the server looks for in a text, and what the
 * AI and a download read. The browser reads it from Notes' base: on Notes' own page that is the
 * page's address too, but in Cronum Work's one-document shell the page is at `/` and Notes at
 * `/notes/`, and from the page `api/note-files/12` is Work's own /api, which has no such file: a
 * picture showed as a broken one, a PDF's link led nowhere.
 *
 * No imports, so the tests run it as it is; files.js gives it Notes' base (suite base.js).
 */

/** A file as a note's text names it: `api/note-files/12`, maybe with a query (`?download=1`). */
const IN_TEXT = /^api\/note-files\/\d+(?:[?#]\S*)?$/;

/**
 * The address the browser loads a file of a note's text from: at `base` (`/notes/` in a host, `/`
 * on its own). Anything else (another address, a picture from elsewhere) as it is.
 */
export function fileAt(url, base) {
  const text = String(url ?? '');
  return IN_TEXT.test(text) ? `${base}${text}` : url;
}

/**
 * And back: what fileAt() gave, or the whole address a browser makes of it (a picture copied and
 * pasted, `https://…/notes/api/note-files/12`), as the text names it. Anything else as it is.
 * `page` is the page's address, what a relative one is read against.
 */
export function fileIn(url, base, page) {
  const text = String(url ?? '');
  if (!text || IN_TEXT.test(text)) return url;
  let where;
  try {
    where = new URL(text, page);
  } catch {
    return url;
  }
  if (where.origin !== new URL(page).origin || !where.pathname.startsWith(base)) return url;
  const own = where.pathname.slice(base.length) + where.search + where.hash;
  return IN_TEXT.test(own) ? own : url;
}
