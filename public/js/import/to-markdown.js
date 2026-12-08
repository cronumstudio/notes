/**
 * HTML, as other apps keep notes in it (Keep's rich text, Evernote's ENML), turned into the
 * Markdown Notes keeps (suite markdown.js): headings, paragraphs and line breaks, lists nested,
 * checklists (`- [ ]` / `- [x]`), quotes, code, rules, tables, and **strong**, *emphasis*,
 * ~~struck~~, `code` and [links](https://…). Notes' editor has no underline nor highlight: an
 * underline keeps its text, a highlight comes in **bold**.
 *
 * Evernote's own marks are read too: `<en-todo checked>` (an old checkbox, at the start of a line
 * a checklist item), the checklists of Evernote 10 (`<ul style="--en-todo:true">` with
 * `<li style="--en-checked:true">`), its code blocks (`--en-codeblock`) and highlights
 * (`--en-highlight`, `-evernote-highlight`). What a note holds that isn't text is asked of the
 * caller: `media(attrs)` for an `<en-media>` (a picture or a file: what the text says there) and
 * `crypt(node)` for an `<en-crypt>` (encrypted text, which can't be read without its passphrase),
 * and `taskGroup(id)` for the place of a group of Evernote 10's tasks (`--en-task-group`). An HTML
 * file among others (a folder of notes) asks `image(attrs)` for an `<img>` and `link(href, text)`
 * for a link to anything but the web: what the text says there, or null for what it would say
 * without them.
 *
 * Colours, fonts, sizes and alignment have no Markdown and are left out; so are links to anything
 * but http, https and mailto (Evernote's links between notes, evernote:///, keep their text).
 */
import { parseMarkup, textOf } from './markup.js';

const BLOCK = new Set([
  'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'table', 'hr',
  'en-note', 'body', 'html', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'center',
  'figure', 'figcaption', 'dl', 'dt', 'dd', 'address', 'details', 'summary', 'form', 'fieldset', 'en-crypt',
]);
const SKIP = new Set(['head', 'title', 'meta', 'link', 'colgroup', 'col']);

/** Markers inside a line of text while it is put together: a line break, a checkbox ticked or not. */
const BR = '\u0000';
const TODO_ON = '\u0001';
const TODO_OFF = '\u0002';

const SAFE_LINK = /^(https?:|mailto:)/i;
const URL_IN_TEXT = /(https?:\/\/[^\s<>"]+)/g;

/** A `style` attribute as { property: value }, names in lower case. */
function styleOf(node) {
  const style = {};
  for (const part of String(node.attrs?.style ?? '').split(';')) {
    const colon = part.indexOf(':');
    if (colon > 0) style[part.slice(0, colon).trim().toLowerCase()] = part.slice(colon + 1).trim().toLowerCase();
  }
  return style;
}

const isTrue = (value) => value === 'true' || value === '1';

/** Text as Markdown says it literally: its marks escaped, an address left whole so it still links. */
export function escapeText(text) {
  return text.split(URL_IN_TEXT).map((part, i) => (i % 2 ? part
    : part.replace(/([\\`*_[\]])/g, '\\$1').replace(/~~/g, '\\~\\~').replace(/==/g, '\\=\\=').replace(/\+\+/g, '\\+\\+')))
    .join('');
}

/** A line that Markdown would read as the start of something else (a heading, a list, a quote): escaped. */
const escapeLineStart = (line) => line.replace(/^(\s*)(#{1,6}(?=\s|$)|>|[-+*](?=\s)|\d{1,9}(?=[.)]\s))/, '$1\\$2');

/** `inner` between two marks, the spaces around it left outside (`** bold **` is no strong). */
function wrap(inner, mark) {
  if (!inner.replace(/[\s\u0000-\u0002]/g, '')) return inner;
  const lead = /^\s*/.exec(inner)[0];
  const trail = /\s*$/.exec(inner)[0];
  return `${lead}${mark}${inner.trim()}${mark}${trail}`;
}

/** The text of a code block: as written, line breaks kept, one line per block inside it. */
function codeText(node) {
  if (typeof node === 'string') return node;
  if (node.tag === 'br') return '\n';
  const inner = node.children.map(codeText).join('');
  return BLOCK.has(node.tag) && node.tag !== 'pre' ? `${inner.replace(/\n$/, '')}\n` : inner;
}

function fence(text) {
  const body = text.replace(/\u00a0/g, ' ').replace(/\n+$/, '');
  const longest = Math.max(2, ...(body.match(/`+/g) || []).map((ticks) => ticks.length));
  const ticks = '`'.repeat(longest + 1);
  return `${ticks}\n${body}\n${ticks}`;
}

const isCodeBlock = (style) => isTrue(style['--en-codeblock']) || isTrue(style['-en-codeblock']) || isTrue(style['-evernote-codeblock']);

/** The inline Markdown of some nodes, with BR and the checkbox markers still in it. */
function inline(nodes, ctx, marks = new Set()) {
  let out = '';
  for (const node of nodes) {
    if (typeof node === 'string') {
      out += escapeText(node.replace(/[\t\n\r ]+/g, ' ').replace(/\u00a0/g, ' '));
      continue;
    }
    out += inlineNode(node, ctx, marks);
  }
  return out;
}

function inlineNode(node, ctx, marks) {
  const { tag } = node;
  if (SKIP.has(tag)) return '';
  if (tag === 'br') return BR;
  if (tag === 'en-todo') return isTrue(node.attrs.checked) ? TODO_ON : TODO_OFF;
  if (tag === 'input' && node.attrs.type === 'checkbox') return 'checked' in node.attrs ? TODO_ON : TODO_OFF;
  if (tag === 'en-media') return ctx.media ? ctx.media(node.attrs) : '';
  if (tag === 'en-crypt') return ctx.crypt ? ctx.crypt(node) : '';
  if (tag === 'img') {
    const own = ctx.image ? ctx.image(node.attrs) : null;
    if (own != null) return own;
    const src = node.attrs.src || '';
    return SAFE_LINK.test(src) ? `[${escapeText(node.attrs.alt || src)}](${src})` : escapeText(node.attrs.alt || '');
  }
  if (tag === 'code' || tag === 'tt' || tag === 'kbd' || tag === 'samp') {
    const text = textOf(node).replace(/\s+/g, ' ');
    if (!text.trim()) return text;
    const ticks = '`'.repeat(Math.max(0, ...(text.match(/`+/g) || []).map((t) => t.length)) + 1);
    return `${ticks}${text.startsWith('`') || text.endsWith('`') ? ` ${text} ` : text}${ticks}`;
  }
  if (tag === 'a') {
    const href = (node.attrs.href || '').trim();
    const inner = inline(node.children, ctx, marks);
    if (!SAFE_LINK.test(href)) return (ctx.link && href ? ctx.link(href, inner) : null) ?? inner;
    const label = inner.replace(/\u0000/g, ' ').trim();
    return label ? `[${label}](${href.replace(/[()\s]/g, encodeURIComponent)})` : href;
  }
  if (BLOCK.has(tag)) {
    // A block inside a line (a <div> in a <span>, as pasted text has): its own line.
    return `${BR}${inline(node.children, ctx, marks)}${BR}`;
  }
  const style = styleOf(node);
  const wanted = [];
  const weight = style['font-weight'];
  // Notes' editor has no underline nor highlight (editor.js): an underline is left out, and a
  // highlight, which marks what matters, is said in bold.
  const highlight = tag === 'mark' || isTrue(style['--en-highlight']) || isTrue(style['-evernote-highlight']) || style['--en-highlight'];
  if (tag === 'b' || tag === 'strong' || weight === 'bold' || Number(weight) >= 600 || highlight) wanted.push('**');
  if (tag === 'i' || tag === 'em' || tag === 'cite' || style['font-style'] === 'italic') wanted.push('*');
  const decoration = style['text-decoration'] || style['text-decoration-line'] || '';
  if (tag === 's' || tag === 'strike' || tag === 'del' || decoration.includes('line-through')) wanted.push('~~');
  const fresh = wanted.filter((mark) => !marks.has(mark));
  const inner = inline(node.children, ctx, new Set([...marks, ...fresh]));
  return fresh.reduceRight((text, mark) => wrap(text, mark), inner);
}

/**
 * The blocks a run of inline nodes makes: its lines, split where it breaks, a checkbox at the
 * start of a line making that line a checklist item. → [{ text, tight }], tight for list items.
 */
function paragraphs(nodes, ctx) {
  const lines = inline(nodes, ctx).split(BR).map((line) => line.replace(/[ \t]+/g, ' ').trim());
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length) out.push({ text: run.map(escapeLineStart).join('\\\n'), tight: false });
    run = [];
  };
  for (const line of lines) {
    const todo = /^[\u0001\u0002]/.test(line) ? line[0] : null;
    const text = line.replace(/\u0001/g, '[x] ').replace(/\u0002/g, '[ ] ');
    if (todo) {
      flush();
      out.push({ text: `- [${todo === TODO_ON ? 'x' : ' '}] ${line.slice(1).trim().replace(/\u0001/g, '[x] ').replace(/\u0002/g, '[ ] ')}`.trimEnd(), tight: true });
    } else if (!text) flush();
    else run.push(text);
  }
  flush();
  return out;
}

/** The lines of `text` indented by `width` spaces, the first one too unless `first` is false. */
const indent = (text, width, first = true) => text.split('\n')
  .map((line, i) => (line && (i > 0 || first) ? ' '.repeat(width) + line : line)).join('\n');

function list(node, ctx) {
  const ordered = node.tag === 'ol';
  const todo = isTrue(styleOf(node)['--en-todo']);
  let number = Number.parseInt(node.attrs.start, 10);
  if (!Number.isInteger(number) || number < 0) number = 1;
  const items = [];
  for (const child of node.children) {
    if (typeof child === 'string') {
      if (child.trim()) items.push(`- ${escapeText(child.trim())}`);
      continue;
    }
    if (child.tag === 'ul' || child.tag === 'ol') {
      // A list put straight in a list, as some editors write a deeper level: under the item before.
      const nested = indent(list(child, ctx), 2);
      if (items.length) items[items.length - 1] += `\n${nested}`;
      else items.push(nested);
      continue;
    }
    const content = joinBlocks(blocks(child.tag === 'li' ? child.children : [child], ctx), { item: true });
    const checked = isTrue(styleOf(child)['--en-checked']);
    let marker;
    if (todo) marker = `- [${checked ? 'x' : ' '}] `;
    else if (ordered) marker = `${number++}. `;
    else marker = '- ';
    // An item that is already a checkbox (an old <en-todo> in it) is one, not a list item holding one.
    if (!todo && !ordered && /^- \[[ x]\] /.test(content)) {
      items.push(indent(content, 2, false));
      continue;
    }
    const width = todo ? 2 : marker.length;
    items.push(`${marker}${indent(content, width, false)}`.trimEnd());
  }
  return items.join('\n');
}

function table(node, ctx) {
  const rows = [];
  const walk = (nodes) => {
    for (const child of nodes) {
      if (typeof child === 'string') continue;
      if (child.tag === 'tr') rows.push(child.children.filter((cell) => typeof cell !== 'string' && (cell.tag === 'td' || cell.tag === 'th')));
      else if (child.tag !== 'table') walk(child.children);
    }
  };
  walk(node.children);
  if (!rows.length) return '';
  const inCell = { ...ctx, cell: true };
  const cellText = (cell) => joinBlocks(blocks(cell.children, inCell)).replace(/\n+/g, ' ').replace(/\|/g, '\\|').trim();
  const cells = rows.map((row) => row.map(cellText));
  // A table inside a cell has no Markdown: its rows as one line, its cells apart by a slash.
  // (A mark escaped because it began a line begins none here.)
  if (ctx.cell) {
    return cells.map((row) => row.map((text) => text.replace(/^\\([-+*>#])/, '$1')).filter(Boolean).join(' / '))
      .filter(Boolean).join('; ');
  }
  const columns = Math.max(1, ...cells.map((row) => row.length));
  const line = (row) => `| ${Array.from({ length: columns }, (_, i) => row[i] ?? '').join(' | ')} |`;
  return [line(cells[0]), line(Array(columns).fill('---')), ...cells.slice(1).map(line)].join('\n');
}

/** The blocks of some nodes: [{ text, tight }]. */
function blocks(nodes, ctx) {
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length) out.push(...paragraphs(run, ctx));
    run = [];
  };
  for (const node of nodes) {
    if (typeof node === 'string' || !BLOCK.has(node.tag)) {
      if (typeof node !== 'string' && SKIP.has(node.tag)) continue;
      run.push(node);
      continue;
    }
    flush();
    const { tag } = node;
    const style = styleOf(node);
    if (isTrue(style['--en-task-group']) && ctx.taskGroup) {
      // Evernote 10's tasks: the note keeps a placeholder where they go, the tasks come apart.
      const text = ctx.taskGroup(style['--en-id'] ?? '');
      if (text) out.push({ text, tight: false, list: true });
    } else if (/^h[1-6]$/.test(tag)) {
      const text = inline(node.children, ctx).replace(/[\u0000]/g, ' ').replace(/[\u0001]/g, '[x] ').replace(/[\u0002]/g, '[ ] ')
        .replace(/\s+/g, ' ').trim();
      if (text) out.push({ text: `${'#'.repeat(Number(tag[1]))} ${text}`, tight: false });
    } else if (tag === 'ul' || tag === 'ol') {
      const text = list(node, ctx);
      if (text.trim()) out.push({ text, tight: false, list: true });
    } else if (tag === 'pre' || isCodeBlock(style)) {
      out.push({ text: fence(codeText(node)), tight: false });
    } else if (tag === 'blockquote') {
      const text = joinBlocks(blocks(node.children, ctx));
      if (text) out.push({ text: text.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n'), tight: false });
    } else if (tag === 'hr') {
      out.push({ text: '---', tight: false });
    } else if (tag === 'table') {
      const text = table(node, ctx);
      if (text) out.push({ text, tight: false });
    } else if (tag === 'en-crypt') {
      const text = ctx.crypt ? ctx.crypt(node) : '';
      if (text) out.push({ text, tight: false });
    } else {
      out.push(...blocks(node.children, ctx));
    }
  }
  flush();
  return out;
}

/**
 * Blocks as one text: a blank line between them, none between two checklist items, nor before a
 * list inside a list item (`item`: a blank line there makes the outer list a loose one).
 */
function joinBlocks(list, { item = false } = {}) {
  let text = '';
  list.forEach((block, i) => {
    if (!block.text) return;
    const close = (list[i - 1]?.tight && block.tight) || (item && (block.list || block.tight));
    if (text) text += close ? '\n' : '\n\n';
    text += block.text;
  });
  return text;
}

/** A tree's Markdown (markup.js parseMarkup). */
export function treeToMarkdown(nodes, { media = null, crypt = null, taskGroup = null, image = null, link = null } = {}) {
  return joinBlocks(blocks(nodes, { media, crypt, taskGroup, image, link })).replace(/\n{3,}/g, '\n\n').trim();
}

/** Some HTML's Markdown. */
export const htmlToMarkdown = (html, options) => treeToMarkdown(parseMarkup(html), options);

/**
 * Plain text as Markdown that reads the same: its marks escaped, a line break kept where it was
 * (a backslash at the end of the line), a blank line still a new paragraph. A line that starts a
 * list or a heading stays one: that is how people write them in plain text.
 */
export function plainToMarkdown(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map((line) => escapeText(line.replace(/\u00a0/g, ' ')).trimEnd());
  const starts = (line) => /^\s*(#{1,6}\s|>|[-+*]\s|\d{1,9}[.)]\s|```|~~~)/.test(line);
  return lines.map((line, i) => {
    const next = lines[i + 1];
    return line && next && !starts(line) && !starts(next) ? `${line}\\` : line;
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
