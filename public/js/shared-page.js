/**
 * A note's public page (shared.html): what its owner's link shows to anyone, without an account
 * and read only (server/public-page.js says what the server gives it, and what never).
 *
 * The note as it reads in the app: its text drawn by the kit's renderMarkdown(), the same that
 * prints it (headings, lists, checkboxes, tables, code, links, pictures), which never reads HTML:
 * a tag in a note shows as the text it is. Its first line is its title, as in the app, and under
 * it whose note it is and when it last changed. Before drawing it, the page goes over the text:
 *
 *   - its pictures, drawings and PDFs (`api/note-files/12`, which needs a session) are asked
 *     through the page's token (`api/public/<token>/files/12`), which serves only that note's;
 *   - a link to anything else of the app (another note, a notebook, another module) reads as its
 *     words: nobody outside could open it, and its address would say what else there is;
 *   - a picture from anywhere else shows its words too, so the page asks nothing of anyone else.
 *
 * It needs nothing of the app: no session, no service worker (sw.js leaves it alone), no device
 * copy. Its texts are Notes' (public/i18n, `shared.*`), in the visitor's language.
 *
 * The page around the note is the kit's (suite/public-frame.js): reading it by its token, the bar
 * over it and the foot under it, a page that isn't there, and embedded in another site (`&embed=1`,
 * the code its owner copies from dialogs.js, or any frame: the plain link framed counts too, or
 * anyone could embed it on Free) the note without the bar and the foot when its owner's plan embeds
 * (Pro), a small card that says so and opens the page in a tab of its own when it doesn't.
 */
import { el } from '../suite/dom.js';
import { t, shortDate } from '../suite/i18n.js';
import { parseMarkdown, renderMarkdown } from '../suite/markdown.js';
import { startPublicPage } from '../suite/public-frame.js';

/** The token the page is asked by, and its files too. */
const token = new URLSearchParams(location.search).get('p') || '';
/** A note's file, as its text names it (server files.js), and where the page asks for it instead. */
const NOTE_FILE = /^api\/note-files\/(\d+)$/;
const fileAt = (id) => `api/public/${encodeURIComponent(token)}/files/${id}`;

/**
 * Whether a link leads outside the app, where anyone may follow it: the web and email. Another
 * public page of this install is anyone's too; any other address of it (a note, `#/notebook/3`)
 * isn't.
 */
function outside(href) {
  if (/^mailto:/i.test(href)) return true;
  if (!/^https?:/i.test(href)) return false;
  try {
    const url = new URL(href);
    return url.origin !== location.origin || /\/shared\.html$/.test(url.pathname);
  } catch {
    return false;
  }
}

/** Inline nodes as the page shows them: the note's files through the token, the app's links as words. */
function inline(nodes) {
  return (nodes || []).flatMap((node) => {
    if (node.type === 'image') {
      const file = NOTE_FILE.exec(String(node.src || '').trim());
      return file ? [{ ...node, src: fileAt(file[1]) }] : node.alt ? [{ type: 'text', text: node.alt }] : [];
    }
    if (node.type === 'link') {
      const children = inline(node.children);
      const href = String(node.href || '').trim();
      const file = NOTE_FILE.exec(href);
      if (file) return [{ ...node, href: fileAt(file[1]), children }];
      return outside(href) ? [{ ...node, children }] : children;
    }
    return node.children ? [{ ...node, children: inline(node.children) }] : [node];
  });
}

/** The same over blocks: what each holds, in paragraphs, quotes, lists and tables. */
function blocks(nodes) {
  return (nodes || []).map((node) => {
    switch (node.type) {
      case 'heading':
      case 'paragraph': return { ...node, children: inline(node.children) };
      case 'quote': return { ...node, children: blocks(node.children) };
      case 'list': return { ...node, items: node.items.map((item) => ({ ...item, children: blocks(item.children) })) };
      case 'table': return { ...node, head: node.head.map(inline), rows: node.rows.map((row) => row.map(inline)) };
      default: return node;
    }
  });
}

/** "30 Oct", or "30 Oct 2025" when it isn't this year: the kit's short date, as every module's page. */
const dayOf = (iso) => shortDate(iso);

/* --------------------------------- tables -------------------------------- */

/** Longer than this, a cell is a sentence, not a value: its column wraps. */
const SHORT = 24;
/** A first column this narrow (what each row is: "Pro+", "Monday") stays in place as the rest scrolls. */
const KEY = 12;
/** A cell that is an amount: "33.480", "-1.000", "$12.50", "1,99 %", "(5)", "24k". */
const AMOUNT = /^[(+\-−]?\s*[$€£¥]?\s*\d[\d.,\s'’]*\s*(?:[$€£¥%‰]|k|K|M)?\)?$/u;

/**
 * Each column of each table, as the page lays it out (shared.css): a column of short values keeps
 * each on one line (`sp-cell--short`), a column with a sentence in it keeps room to read it
 * (`sp-cell--long`), and a column of amounts lines them up on the right (`sp-cell--amount`),
 * unless the note aligns it itself. Its heading wraps between words, so a long one doesn't
 * widen the column. A table wider than the sheet scrolls inside itself, its first column in place
 * when it is narrow (`sp-cell--key`): a wide one held in place would hide the rest on a phone.
 */
function layTables(text) {
  for (const table of text.querySelectorAll('table')) {
    const [head = [], ...rows] = [...table.querySelectorAll('tr')].map((row) => [...row.children]);
    head.forEach((th, k) => {
      const cells = rows.map((row) => row[k]).filter(Boolean);
      const words = cells.map((cell) => cell.textContent.trim()).filter(Boolean);
      const kind = words.some((w) => w.length > SHORT) ? 'sp-cell--long' : 'sp-cell--short';
      const aligned = /text-align/.test(th.getAttribute('style') || '');
      const amount = !aligned && words.length > 0 && words.every((w) => AMOUNT.test(w));
      const key = k === 0 && [th.textContent.trim(), ...words].every((w) => w.length <= KEY);
      for (const cell of [th, ...cells]) {
        cell.classList.add(kind, ...(amount ? ['sp-cell--amount'] : []), ...(key ? ['sp-cell--key'] : []));
      }
    });
  }
}

/* --------------------------------- parts --------------------------------- */

/**
 * The note: its text as the kit draws it, its first line as the page's title (as in the app),
 * and under it whose it is and when it last changed.
 */
function noteOf(note) {
  const tree = parseMarkdown(note.body || '');
  const text = renderMarkdown({ ...tree, children: blocks(tree.children) });
  // Its files open in a page of their own: a PDF read in the frame of a website would be lost there.
  for (const link of text.querySelectorAll('a[href^="api/public/"]')) {
    link.target = '_blank';
    link.rel = 'noopener';
  }
  layTables(text);
  const by = el('p', { class: 'sp-note__by' },
    note.owner ? el('span', { text: t('shared.by', { name: note.owner }) }) : null,
    el('time', { datetime: note.updated_at, text: t('shared.updated', { date: dayOf(note.updated_at) }) }));
  const first = text.firstElementChild;
  if (first && /^(?:H[1-6]|P)$/.test(first.tagName)) {
    first.classList.add('sp-note__title');
    first.after(by);
  } else {
    text.prepend(by);
  }
  return el('article', { class: 'sp-note' }, text);
}

/* --------------------------------- start --------------------------------- */

startPublicPage({
  key: 'note',
  icon: 'icons/favicon.svg?v=1',
  words: { brand: 'shared.bar.brand', pitch: 'shared.bar.pitch', made: 'shared.made', makeYours: 'shared.makeYours' },
  title: (data) => data.note.title || t('notes.untitled'),
  // The way to the page itself, when refused, as the bar's button looks (shared.css).
  openClass: 'sp-refused__open',
  draw: (data) => [noteOf(data.note)],
});
