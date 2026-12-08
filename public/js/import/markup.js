/**
 * A small, forgiving reader of HTML and XML, for what other apps export: Keep's notes in HTML,
 * Evernote's ENEX (XML) and the ENML inside it (XHTML). It turns text into a plain tree, with no
 * DOM, so the converters run the same in the browser and in the tests (node --test), and nothing
 * read is ever put in the page as HTML.
 *
 *   parseMarkup('<p>Hi <b>there</b></p>') → [{ tag: 'p', attrs: {}, children: ['Hi ', { tag: 'b', … }] }]
 *
 * Forgiving as browsers are: a tag closed that isn't open is ignored, one left open is closed by
 * its parent's end, `<br>` and the like need no end, `<x/>` is empty. CDATA is text; comments,
 * `<?xml?>`, `<!DOCTYPE>`, `<script>` and `<style>` are dropped. Entities are decoded.
 */

/** Elements with no end and no content in HTML. */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
/** Elements whose text is not markup, and which are dropped. */
const RAW = new Set(['script', 'style']);

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·',
  copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', yen: '¥', cent: '¢', deg: '°', times: '×', divide: '÷',
  iexcl: '¡', iquest: '¿', ordf: 'ª', ordm: 'º', sect: '§', para: '¶', shy: '­', zwj: '‍', zwnj: '‌',
};

// The accented letters HTML names (&eacute; &Ntilde; &uuml;…), made of their letter and its mark.
const MARKS = { acute: '́', grave: '̀', circ: '̂', uml: '̈', tilde: '̃', ring: '̊', cedil: '̧' };
const ACCENTED = Object.fromEntries([...'aeiouyAEIOUYncNC'].flatMap((letter) => Object.entries(MARKS)
  .map(([mark, combining]) => [`${letter}${mark}`, `${letter}${combining}`.normalize('NFC')])
  .filter(([, made]) => made.length === 1)));
const LETTERS = { ...ACCENTED, szlig: 'ß', aelig: 'æ', AElig: 'Æ', oslash: 'ø', Oslash: 'Ø' };

/** Text with its entities read: `&amp;` `&#233;` `&#xE9;` and the names above; an unknown one stays as written. */
export function decodeEntities(text) {
  if (!text.includes('&')) return text;
  return text.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/gi, (found, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '�';
    }
    return NAMED[name] ?? LETTERS[name] ?? NAMED[name.toLowerCase()] ?? found;
  });
}

const ATTR = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function readAttrs(text) {
  const attrs = {};
  for (const match of text.matchAll(ATTR)) {
    const name = match[1].toLowerCase();
    if (!(name in attrs)) attrs[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

/** The tree of a text: an array of nodes, each a string (text) or { tag, attrs, children }. */
export function parseMarkup(source) {
  const text = String(source ?? '');
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const addText = (value) => {
    if (!value) return;
    const children = top().children;
    if (typeof children[children.length - 1] === 'string') children[children.length - 1] += value;
    else children.push(value);
  };
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt < 0) {
      addText(decodeEntities(text.slice(i)));
      break;
    }
    if (lt > i) addText(decodeEntities(text.slice(i, lt)));
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      i = end < 0 ? text.length : end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      addText(text.slice(lt + 9, end < 0 ? text.length : end));
      i = end < 0 ? text.length : end + 3;
      continue;
    }
    if (text[lt + 1] === '!' || text[lt + 1] === '?') {
      const end = text.indexOf('>', lt + 2);
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    const closing = text[lt + 1] === '/';
    const nameMatch = /^[A-Za-z][\w:.-]*/.exec(text.slice(lt + (closing ? 2 : 1), lt + (closing ? 2 : 1) + 64));
    if (!nameMatch) {
      addText('<');
      i = lt + 1;
      continue;
    }
    const name = nameMatch[0].toLowerCase();
    // The tag's end: the first > outside quotes.
    let end = lt + (closing ? 2 : 1) + nameMatch[0].length;
    let quote = null;
    for (; end < text.length; end += 1) {
      const c = text[end];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    const inner = text.slice(lt + (closing ? 2 : 1) + nameMatch[0].length, end);
    i = end + 1;
    if (closing) {
      const at = stack.map((node) => node.tag).lastIndexOf(name);
      if (at > 0) stack.length = at;
      continue;
    }
    const selfClosing = inner.trimEnd().endsWith('/');
    if (RAW.has(name)) {
      if (selfClosing) continue;
      const close = text.toLowerCase().indexOf(`</${name}`, i);
      const after = close < 0 ? text.length : text.indexOf('>', close);
      i = after < 0 ? text.length : after + 1;
      continue;
    }
    const node = { tag: name, attrs: readAttrs(selfClosing ? inner.trimEnd().slice(0, -1) : inner), children: [] };
    top().children.push(node);
    if (!selfClosing && !VOID.has(name)) stack.push(node);
  }
  return root.children;
}

/** The first element named `tag` in a tree, depth first, or null. */
export function find(nodes, tag) {
  for (const node of nodes) {
    if (typeof node === 'string') continue;
    if (node.tag === tag) return node;
    const inner = find(node.children, tag);
    if (inner) return inner;
  }
  return null;
}

/** The elements named `tag` among `nodes` (not below them). */
export const childrenNamed = (nodes, tag) => nodes.filter((node) => typeof node !== 'string' && node.tag === tag);

/** The text in a node and everything below it. */
export function textOf(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  return node.children.map(textOf).join('');
}
