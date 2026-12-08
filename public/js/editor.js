/**
 * The editor: the note as it reads, written in place (Tiptap, docs/vendor.md).
 * What is written is kept as GitHub's Markdown, as Tiptap writes it: the note
 * people and their AI read. A bar puts the marks on and shows the ones under
 * the caret (headings of three sizes, lists, checkboxes, tables of a chosen
 * size, code, links), with Ctrl+B / I / K; Markdown typed as such (`# `, `- `,
 * `[ ] `, `**bold**`) turns into its format. The text is saved a moment after
 * typing stops, and only when it changed: opening a note never saves it.
 * Pictures and PDFs come in from the bar, or pasted or dropped: a picture shows
 * in the note, a PDF is a link to it (files.js, the server's files.js). A
 * picture clicked on is replaced or deleted from the bar's picture button, and
 * opens at its full size in the kit's viewer with a double click (a tap where
 * the note is only read). A drawing (drawing.js) goes in as a picture too, and
 * one clicked on is opened again from the bar's pencil, or with a double click.
 */
import { el } from '../suite/dom.js';
import { t } from '../suite/i18n.js';
import { icon } from '../suite/icons.js';
import { menu, closeMenu, openDialog, field } from '../suite/ui.js';
import { safeHref } from '../suite/markdown.js';
import { focusOnTap, modKey } from '../suite/keyboard.js';
import { celebrate } from '../suite/celebrate.js';
import { pickFiles, accepted, isImage, asIs, fileAt, fileIn, viewPictures } from './files.js';
import { openDrawing, readDrawing } from './drawing.js';
import { place } from './place.js';

// The drawing open over a note goes with the editor, loaded with it: what Notes' window does to it (views.js).
export { pauseDrawing, resumeDrawing, closeDrawing, drawingOpen } from './drawing.js';
import {
  Editor, Extension, StarterKit, TaskList, TaskItem, TableKit, Image, CodeBlock, Placeholder, Markdown,
} from '../vendor/tiptap.js';

/** The key a shortcut takes, as the words name it: ⌘ on a Mac, else Ctrl in the person's language (Strg). */
const modWord = () => (modKey() === '⌘' ? '⌘' : t('editor.ctrl'));

/** How long typing must pause before the text is saved. */
const SAVE_AFTER_MS = 900;

/** The biggest table the picker offers: more is a matter of adding rows from the table's menu. */
const TABLE_MAX = { cols: 6, rows: 8 };

/**
 * A code block's fence is longer than any run of backticks inside it, or a
 * block that holds ``` would end there (Tiptap's own writes three, always).
 */
const NotesCodeBlock = CodeBlock.extend({
  renderMarkdown(node) {
    const text = (node.content || []).map((child) => child.text || '').join('');
    const longest = Math.max(0, ...(text.match(/`+/g) || []).map((run) => run.length));
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return `${fence}${node.attrs?.language || ''}\n${text}\n${fence}`;
  },
});

/**
 * An empty line between blocks is written `&nbsp;`, every one of them. Tiptap's
 * own writes nothing for the first (only for a second in a row), and nothing
 * reads back as no line: the note lost it the next time its text came from the
 * server (someone else's save in a shared notebook), and Enter seemed to do
 * nothing. In a cell or a list an empty paragraph stays as Tiptap writes it.
 * The StarterKit's paragraph isn't exported on its own: it is taken from the kit.
 *
 * A line with only a picture is read as a line with that picture in it. Tiptap's
 * takes the picture out of its line, for pictures that are blocks; here they are
 * inline, and one left loose in the note made it invalid: nothing could be
 * deleted or changed around it (ProseMirror refuses every such step).
 */
const NotesParagraph = StarterKit.config.addExtensions.call({ options: {} })
  .find((extension) => extension.name === 'paragraph')
  .extend({
    parseMarkdown(token, helpers) {
      const tokens = token.tokens || [];
      if (tokens.length === 1 && tokens[0].type === 'image') return helpers.createNode('paragraph', undefined, helpers.parseInline(tokens));
      return this.parent(token, helpers);
    },
    renderMarkdown(node, helpers, context) {
      if (context?.parentType === 'doc' && !node.content?.length) return '&nbsp;';
      return this.parent(node, helpers, context);
    },
  });

/**
 * A note's files are named in its text relative to Notes (`api/note-files/12`), and the browser
 * would read that from the page's address: in Cronum Work's one-document shell that is `/`, not
 * Notes' `/notes/`, and pictures showed broken there (file-address.js). So the picture's `src` and
 * the link's `href` are drawn at Notes' base and read back as the text names them, which is what
 * the document keeps, the Markdown written and every lookup by address (`gone`, `known`) uses.
 * The StarterKit's link isn't exported on its own either: it is taken from the kit.
 */
const atNotes = (name, attribute = {}) => ({
  ...attribute,
  parseHTML: (element) => fileIn(element.getAttribute(name)),
  renderHTML: (attrs) => ({ [name]: fileAt(attrs[name]) }),
});

const NotesImage = Image.extend({
  addAttributes() {
    const own = this.parent?.() || {};
    return { ...own, src: atNotes('src', own.src) };
  },
});

const NotesLink = StarterKit.config.addExtensions.call({ options: {} })
  .find((extension) => extension.name === 'link')
  .extend({
    addAttributes() {
      const own = this.parent?.() || {};
      return { ...own, href: atNotes('href', own.href) };
    },
  });

/**
 * @param {object} options
 * @param {string} options.value
 * @param {boolean} [options.editable]  false: read-only, without the bar
 * @param {Function} [options.onChange] (text) → save it (after a pause, and on leaving)
 * @param {Function} [options.onInput]  () → on every change (the save state above follows it)
 * @param {Function} [options.onSettled] () → a pause or a leave that found nothing to save: what was
 *                                      typed came back to the text saved (a letter and its Backspace)
 * @param {Function} [options.toTasks]  (text) → in Cronum Work, the checkbox line under the caret as a
 *                                      task of Tasks; its button shows once `offerTasks(true)`
 * @param {Function} [options.onDrawing]  (file, { data, was }) → takes a drawing: what was stored, or null when it
 *        waits on the device for a signal; throws what stops it, with the words to say, and the sheet stays
 * @param {Function} [options.onDrawingAway] (stored, { data, was }) → a drawing stored once this editor had gone
 *        (its note closed or drawn again under the sheet): for the app to put in its note
 * @param {Function} [options.onFiles]  (files) → sends pictures and PDFs, → [{ url, name, mime }] of those
 *                                      stored; without it, none can be added
 * @param {Function} [options.onFileGone] (url, { ask }) → a picture replaced or deleted from the bar, whose
 *                                      address the text shows nowhere else any more: its file may go too
 *                                      (`ask: false`, a drawing's earlier copy, without asking)
 */
export function createEditor({
  value, editable = true, onChange = () => {}, onInput = () => {}, onSettled = () => {}, toTasks = null, onFiles = null, onDrawing = null,
  onDrawingAway = null, onSheet = null, onFileGone = null,
}) {
  let timer = null;
  let tasksOffered = false;
  /** The text as the server has it, and what the editor writes for it untouched. */
  let saved = value;
  let untouched = '';
  /**
   * The document as it was when last saved or set from the server. Documents never change in
   * place (each change makes a new one), so while it is still the editor's nothing was written
   * since, and nothing needs writing out as Markdown to know it. Writing out a long note on every
   * key (to know whether it was empty, or whether someone is writing) made typing in it lag.
   */
  let clean = null;
  /** The Markdown of one document, kept: asked again for the same document, it is not written out again. */
  let written = { doc: null, markdown: '' };
  const markdown = () => {
    const { doc } = editor.state;
    if (written.doc !== doc) written = { doc, markdown: editor.getMarkdown() };
    return written.markdown;
  };
  const tools = [];

  const shortcuts = Extension.create({
    name: 'notesShortcuts',
    addKeyboardShortcuts: () => ({
      'Mod-k': () => { link(); return true; },
      'Mod-s': () => { save(); return true; },
    }),
  });

  const editor = new Editor({
    editable,
    extensions: [
      StarterKit.configure({
        // Standard Markdown only: no underline. No empty line added at the end
        // either, which would change a note just by clicking in it.
        underline: false,
        trailingNode: false,
        codeBlock: false,
        paragraph: false,
        link: false,
      }),
      NotesLink.configure({
        // Opened by handleClick below: Tiptap opens them without noopener.
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        markdownLinks: true,
        defaultProtocol: 'https',
        // The kit's rule for links: http, https, mailto, or within the app.
        isAllowedUri: (url, { defaultValidate }) => defaultValidate(url) && Boolean(safeHref(url)),
      }),
      NotesParagraph,
      NotesCodeBlock,
      TaskList,
      TaskItem.configure({ nested: true, onReadOnlyChecked: () => false }),
      TableKit.configure({ table: { resizable: false } }),
      NotesImage.configure({ inline: true, allowBase64: false }),
      Placeholder.configure({ placeholder: t('editor.placeholder') }),
      Markdown,
      shortcuts,
    ],
    content: value,
    contentType: 'markdown',
    editorProps: {
      // A link clicked while editing opens as Tiptap opened it (its target, a new tab), but in a
      // tab that can't reach back into this one: without window.opener the page it opens can't
      // send this one (all of Cronum Work, in a module) elsewhere.
      handleClick: (view, pos, event) => {
        if (event.button !== 0 || !view.editable) return false;
        const anchor = event.target?.closest?.('a[href]');
        if (!anchor || !view.dom.contains(anchor)) return false;
        window.open(anchor.href, anchor.target || '_blank', 'noopener,noreferrer');
        return true;
      },
      // A picture or a PDF pasted or dropped goes up and into the note, where it was put. Excel,
      // Word and the like put a picture of what was copied next to its text: then the text is
      // what was meant, and it is pasted as such.
      handlePaste: (view, event) => {
        const files = accepted(event.clipboardData?.files);
        if (!onFiles || !files.length || event.clipboardData.getData('text/plain').trim()) return false;
        send(files);
        return true;
      },
      handleDrop: (view, event, slice, moved) => {
        const files = moved ? [] : accepted(event.dataTransfer?.files);
        if (!onFiles || !files.length) return false;
        event.preventDefault();
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (at) editor.commands.setTextSelection(at.pos);
        send(files);
        return true;
      },
      // The caret is kept clear of the note's head (with the bar) on top, and of the screen's foot.
      scrollMargin: { top: 130, bottom: 90, left: 0, right: 0 },
      scrollThreshold: { top: 130, bottom: 90, left: 0, right: 0 },
      attributes: {
        class: 'kit-md note-editor', spellcheck: 'true', autocapitalize: 'sentences',
        'aria-label': t('editor.label'),
      },
    },
  });
  untouched = markdown();
  clean = editor.state.doc;

  // A box of a checklist ticked: the suite's confetti and "ding", as a task done in the other
  // modules (one choice for all, in Settings › Language and theme). Unticking stays quiet.
  editor.view.dom.addEventListener('change', (event) => {
    const box = event.target;
    if (editor.isEditable && box.type === 'checkbox' && box.checked && box.closest('ul[data-type="taskList"] > li')) {
      celebrate(box, { root: place.root });
    }
  });

  /** What the editor holds now, as Markdown; the server's text while nobody changed it. */
  const text = () => {
    if (editor.state.doc === clean) return saved;
    const now = markdown();
    return now === untouched ? saved : now;
  };
  /** Whether nothing is written: one empty line, as a new note opens. Read off the document, not its Markdown. */
  const blank = () => {
    const { doc } = editor.state;
    if (doc.childCount !== 1) return false;
    const line = doc.firstChild;
    return line.type.name === 'paragraph' && line.content.size === line.textContent.length && !line.textContent.trim();
  };
  /**
   * Written out once per pause in typing (and on leaving): only then is the note's Markdown made.
   * Nothing to save is said too (`onSettled`): every key showed «Saving…», and a letter typed and
   * taken back, or a text set from the server under a pause, left it there for good.
   */
  const save = () => {
    clearTimeout(timer);
    timer = null;
    if (editor.state.doc === clean) return onSettled();
    const now = markdown();
    clean = editor.state.doc;
    if (now === untouched) return onSettled();
    untouched = now;
    saved = now;
    return onChange(now);
  };
  editor.on('update', () => {
    onInput();
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_AFTER_MS);
  });
  editor.on('blur', save);

  // On a phone, the tap that starts writing puts the caret where the finger lifted and focuses
  // without the browser sliding the view up (the kit's keyboard.js): the note's head with the bar
  // stays on top. A tap while writing, a checkbox and a link are the browser's.
  focusOnTap(editor.view.dom, {
    skip: 'a[href], input, label, button, img',
    focus: ({ x, y }) => {
      const hit = editor.isEditable && editor.view.posAtCoords({ left: x, top: y });
      if (!hit) return false;
      editor.commands.setTextSelection(hit.pos);
      editor.view.focus();
      return true;
    },
  });

  /* ------------------------------- the bar -------------------------------- */

  const chain = () => editor.chain().focus();

  function headingMenu(button) {
    menu(button, [1, 2, 3, 0].map((level) => ({
      label: t(`editor.headings.${level}`),
      // The one in use ticked by the kit (`current`), as every menu's.
      current: level ? editor.isActive('heading', { level }) : editor.isActive('paragraph'),
      onClick: () => (level ? chain().setHeading({ level }).run() : chain().setParagraph().run()),
    })));
  }

  /** In a table, what can be done to it; elsewhere, a grid to pick a new one's size. */
  function tableMenu(button) {
    if (editor.isActive('table')) {
      const run = (command) => () => chain()[command]().run();
      menu(button, [
        { label: t('editor.table.rowBefore'), iconName: 'plus', onClick: run('addRowBefore') },
        { label: t('editor.table.rowAfter'), iconName: 'plus', onClick: run('addRowAfter') },
        { label: t('editor.table.columnBefore'), iconName: 'plus', onClick: run('addColumnBefore') },
        { label: t('editor.table.columnAfter'), iconName: 'plus', onClick: run('addColumnAfter') },
        'separator',
        { label: t('editor.table.deleteRow'), iconName: 'minus', onClick: run('deleteRow') },
        { label: t('editor.table.deleteColumn'), iconName: 'minus', onClick: run('deleteColumn') },
        { label: t('editor.table.delete'), iconName: 'trash', danger: true, onClick: run('deleteTable') },
      ]);
      return;
    }
    const label = el('div', { class: 'table-pick__size', 'aria-hidden': 'true', text: t('editor.tablePick') });
    const cells = [];
    const show = (cols, rows) => {
      label.textContent = t('editor.tableSize', { cols, rows });
      for (const cell of cells) cell.classList.toggle('is-on', Number(cell.dataset.col) <= cols && Number(cell.dataset.row) <= rows);
    };
    for (let rows = 1; rows <= TABLE_MAX.rows; rows++) {
      for (let cols = 1; cols <= TABLE_MAX.cols; cols++) {
        cells.push(el('button', {
          type: 'button', class: 'table-pick__cell', 'data-col': String(cols), 'data-row': String(rows),
          'aria-label': t('editor.tableSize', { cols, rows }),
          onPointerenter: () => show(cols, rows),
          onFocus: () => show(cols, rows),
          // The header row apart: the caret waits in its first cell.
          onClick: () => { closeMenu(); chain().insertTable({ rows: rows + 1, cols, withHeaderRow: true }).run(); },
        }));
      }
    }
    const grid = el('div', { class: 'table-pick__grid', role: 'group', 'aria-label': t('editor.tablePick'), style: `grid-template-columns:repeat(${TABLE_MAX.cols}, 1fr)` }, cells);
    menu(button, [], { header: el('div', { class: 'table-pick' }, grid, label) });
    cells[0].focus();
  }

  /** Inline code; on an empty line, a code block. */
  function code() {
    const { empty, $from } = editor.state.selection;
    if (editor.isActive('codeBlock') || (empty && $from.parent.type.name === 'paragraph' && !$from.parent.textContent)) {
      chain().toggleCodeBlock().run();
    } else {
      chain().toggleCode().run();
    }
  }

  /** The address of a link: a new one on the selection (or with its own text), changed, or taken off. */
  function link() {
    if (!editor.isEditable) return;
    const { from, to, empty } = editor.state.selection;
    const current = editor.getAttributes('link').href || '';
    const address = el('input', { class: 'kit-input', type: 'url', inputmode: 'url', value: current, placeholder: 'https://', autocomplete: 'off' }); // i18n-exempt: an address
    const words = el('input', { class: 'kit-input', autocomplete: 'off' });
    const asksText = empty && !current;
    // The change is made here, on Save or Enter; closing only gives the caret back.
    const apply = () => {
      const href = address.value.trim();
      if (href && !safeHref(href)) {
        address.setCustomValidity(t('editor.linkBad'));
        address.reportValidity();
        return false;
      }
      const next = editor.chain().setTextSelection({ from, to });
      if (!href) next.extendMarkRange('link').unsetLink().run();
      else if (asksText) next.insertContent({ type: 'text', text: words.value.trim() || href, marks: [{ type: 'link', attrs: { href } }] }).run();
      else next.extendMarkRange('link').setLink({ href }).run();
      return true;
    };
    const unlink = () => { editor.chain().setTextSelection({ from, to }).extendMarkRange('link').unsetLink().run(); };
    const { close } = openDialog({
      title: t('editor.linkTitle'),
      content: el('div', { class: 'kit-stack' },
        field(t('editor.linkAddress'), address),
        asksText ? field(t('editor.linkText'), words) : null),
      actions: [
        current ? { label: t('editor.linkRemove'), onClick: unlink } : { label: t('kit.cancel') },
        { label: t('kit.save'), primary: true, onClick: apply },
      ],
      // The address waits for Save: a tap outside only puts the keyboard away (the kit's dialog).
      keepTyped: true,
      onClose: () => editor.commands.focus(),
    });
    address.addEventListener('input', () => address.setCustomValidity(''));
    for (const input of [address, words]) {
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          if (apply()) close();
        }
      });
    }
    address.focus();
  }

  /**
   * Files that were stored, on lines of their own after the block the caret is
   * in (in its place when that line is empty), so they never land in the
   * middle of a title or a sentence: each picture shown on its line, the PDFs
   * together on one, as links with their names.
   */
  const insertFiles = (files, { atEnd = false } = {}) => {
    if (!files.length || editor.isDestroyed) return;
    const isPicture = (file) => String(file.mime).startsWith('image/');
    const blocks = files.filter(isPicture).map((file) => ({ type: 'paragraph', content: [{ type: 'image', attrs: { src: file.url, alt: file.name } }] }));
    const documents = files.filter((file) => !isPicture(file)).flatMap((file, i) => [
      ...(i ? [{ type: 'text', text: ' · ' }] : []),
      { type: 'text', text: file.name, marks: [{ type: 'link', attrs: { href: file.url } }] },
    ]);
    if (documents.length) blocks.push({ type: 'paragraph', content: documents });
    // Not where the caret is now, with someone maybe writing there: what arrives by itself goes last.
    if (atEnd) {
      editor.chain().insertContentAt(editor.state.doc.content.size, blocks).run();
      return;
    }
    const { $from } = editor.state.selection;
    if (!$from.depth) {
      chain().insertContentAt(editor.state.doc.content.size, blocks).run();
      return;
    }
    const block = $from.node(1);
    const emptyLine = block.type.name === 'paragraph' && !block.content.size;
    chain().insertContentAt(emptyLine ? { from: $from.before(1), to: $from.after(1) } : $from.after(1), blocks).run();
  };
  async function send(files) {
    if (!onFiles || !files.length) return;
    insertFiles(await onFiles(files));
  }

  /** The picture clicked on (the selection is that one node): `{ src, pos }`, or null. */
  const selectedImage = () => {
    const { selection } = editor.state;
    return selection.node?.type.name === 'image' ? { src: selection.node.attrs.src, pos: selection.from } : null;
  };

  /** Where that picture is now: where it was, or where the text moved it meanwhile (someone else's save). */
  const findImage = ({ src, pos }) => {
    const { doc } = editor.state;
    const there = doc.nodeAt(pos);
    if (there?.type.name === 'image' && there.attrs.src === src) return pos;
    let found = null;
    doc.descendants((node, at) => {
      if (found === null && node.type.name === 'image' && node.attrs.src === src) found = at;
      return found === null;
    });
    return found;
  };

  /** Whether the text still shows an address: `api/note-files/12` anywhere, but not as part of `…/123`. */
  const shows = (url) => {
    const now = markdown();
    for (let at = now.indexOf(url); at !== -1; at = now.indexOf(url, at + 1)) {
      if (!/\d/.test(now[at + url.length] || '')) return true;
    }
    return false;
  };
  /** A picture taken out of the text: its file may go too, when nothing else in the note shows it. */
  const gone = (src, options = {}) => {
    if (src && onFileGone && !editor.isDestroyed && !shows(src)) onFileGone(src, options);
  };

  /** Another picture in the same place: the one chosen goes up, and the node takes its address and name. */
  async function replaceImage(picture) {
    const [file] = (await pickFiles({ accept: 'image/*', multiple: false })).filter(isImage);
    if (!file || !onFiles || editor.isDestroyed) return;
    const [stored] = await onFiles([file]);
    if (!stored || editor.isDestroyed) return;
    const at = findImage(picture);
    // Gone from the text while it went up: it is put in as a new one.
    if (at === null) {
      insertFiles([stored]);
      return;
    }
    chain().setNodeSelection(at).updateAttributes('image', { src: stored.url, alt: stored.name }).run();
    gone(picture.src);
  }

  /** The picture out of the text; alone on its line, the line goes with it. */
  function deleteImage(picture, options) {
    const at = findImage(picture);
    if (at === null) return;
    const $at = editor.state.doc.resolve(at);
    if ($at.depth && $at.parent.type.name === 'paragraph' && $at.parent.childCount === 1) {
      chain().deleteRange({ from: $at.before(), to: $at.after() }).run();
    } else {
      chain().setNodeSelection(at).deleteSelection().run();
    }
    gone(picture.src, options);
  }

  /**
   * Which pictures are drawings made here, and their strokes: asked once per
   * address (the picture is already in the browser's cache), when it is
   * clicked on. `known` holds the answers that came: the strokes, or null.
   */
  const asked = new Map();
  const known = new Map();
  const drawn = (src, data) => {
    asked.set(src, Promise.resolve(data));
    known.set(src, data);
  };
  /** → the strokes of the picture at `src`, or null when it isn't a drawing; asked once. */
  function lookUp(src) {
    if (!asked.has(src)) {
      asked.set(src, fetch(new URL(fileAt(src), document.baseURI))
        .then((response) => (response.ok ? response.blob() : null))
        .then((blob) => (blob?.type === 'image/png' ? readDrawing(blob) : null))
        .catch(() => null)
        .then((data) => {
          known.set(src, data);
          if (!editor.isDestroyed) paintBar();
          return data;
        }));
    }
    return asked.get(src);
  }
  /** The drawing clicked on: `{ src, pos, data }`, or null (no picture, or one that isn't a drawing). */
  const selectedDrawing = () => {
    const picture = selectedImage();
    const data = picture && known.get(picture.src);
    return data ? { ...picture, data } : null;
  };

  /**
   * A drawing that has gone up, into the text. New, where the caret is (`atEnd`: one that arrives by
   * itself, last). Drawn over `was`, in its place (not a step Ctrl+Z goes back over: the old copy's
   * file is given up, unasked, and stays while the note's versions show it).
   */
  function putDrawing(stored, data, was = null, { atEnd = false } = {}) {
    drawn(stored.url, data);
    const at = was ? findImage(was) : null;
    if (at === null) {
      insertFiles([stored], { atEnd });
      return;
    }
    editor.chain().setMeta('addToHistory', false).setNodeSelection(at).updateAttributes('image', { src: stored.url, alt: stored.name }).run();
    gone(was.src, { ask: false });
  }

  /**
   * The sheet, and what comes of it: the drawing is taken before the sheet goes (`onDrawing`), so
   * one that can't be saved stays on it. With every stroke of the one it was drawn over erased, that
   * picture goes. `settled`, for a drawing kept on the device: told once it is saved or left on purpose.
   * `held`: the key of the strokes it goes on with, left by a sheet that went without an answer.
   */
  async function drawOn({ data = null, was = null, unsaved = false, settled = null, held = null } = {}) {
    let stored = null;
    /**
     * Into this note's text; with this editor gone (the note closed, or drawn again, under the
     * sheet), to the app, which puts it in its note: it went up to the note's Files and was left
     * out of its text without a word.
     */
    const into = (data) => {
      if (!editor.isDestroyed) putDrawing(stored, data, was);
      else onDrawingAway?.(stored, { data, was });
    };
    const result = await openDrawing({
      data,
      unsaved,
      holding: onSheet?.({ key: held, was }) ?? null,
      save: async (file, strokes) => {
        stored = await onDrawing(asIs(file), { data: strokes, was });
      },
      // Taken once the sheet had gone without an answer (Back while it was going up): up all the same.
      late: (answer) => { if (stored) into(answer.data); },
    });
    if (!result) return;
    await settled?.();
    if (result.dropped) return;
    if (result.empty) {
      if (was && !editor.isDestroyed) deleteImage(was, { ask: false });
      return;
    }
    // None: no signal, kept on the device, and it comes into the note when there is one (kept-drawings.js).
    if (stored) into(result.data);
  }

  /** A new drawing, or the one clicked on, opened again. */
  function draw() {
    if (!onDrawing) return;
    const drawing = selectedDrawing();
    drawOn({ data: drawing?.data, was: drawing ? { src: drawing.src, pos: drawing.pos } : null });
  }

  /**
   * A picture: on a phone from the camera roll, the camera or a file; elsewhere, a file. With a
   * picture clicked on, it is replaced or deleted from here too.
   */
  function imageMenu(button) {
    const pick = (options) => pickFiles({ accept: 'image/*', ...options }).then((files) => send(accepted(files)));
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const picture = selectedImage();
    if (!coarse && !picture) {
      pick();
      return;
    }
    const own = picture ? [
      ...(selectedDrawing() ? [{ label: t('editor.image.editDrawing'), iconName: 'edit', onClick: draw }] : []),
      { label: t('editor.image.replace'), iconName: 'refresh', onClick: () => replaceImage(picture) },
      { label: t('editor.image.delete'), iconName: 'trash', danger: true, onClick: () => deleteImage(picture) },
      'separator',
    ] : [];
    menu(button, [...own, ...(coarse ? [
      { label: t('editor.image.roll'), iconName: 'image', onClick: () => pick() },
      { label: t('editor.image.camera'), iconName: 'camera', onClick: () => pick({ capture: 'environment', multiple: false }) },
      { label: t('editor.image.file'), iconName: 'folder', onClick: () => pick() },
    ] : [
      { label: t('editor.image.insert'), iconName: 'image', onClick: () => pick() },
    ])]);
  }

  /** The list item the caret is in (a task's or a list's), the nearest one: what Tab moves. */
  const itemType = () => {
    const { $from } = editor.state.selection;
    for (let depth = $from.depth; depth > 0; depth--) {
      const name = $from.node(depth).type.name;
      if (name === 'listItem' || name === 'taskItem') return name;
    }
    return null;
  };
  const indent = () => itemType() && chain().sinkListItem(itemType()).run();
  const outdent = () => itemType() && chain().liftListItem(itemType()).run();

  /** The words of the checkbox line the caret is on, without those of the items under it; '' elsewhere. */
  const taskLine = () => {
    const { $from } = editor.state.selection;
    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth);
      if (node.type.name === 'taskItem') return node.firstChild?.textContent.replace(/\s+/g, ' ').trim() || '';
      if (node.type.name === 'listItem') return '';
    }
    return '';
  };

  // `run` gets its button: the heading and the table open their menu under it.
  // `active`: the mark or block is on where the caret is. `enabled`: a button that would do
  // nothing there stays greyed. `group`: a line after it, between kinds of buttons. `shown`:
  // a button only some people have.
  tools.push(
    { name: 'undo', run: () => chain().undo().run(), enabled: () => editor.can().undo() },
    { name: 'redo', run: () => chain().redo().run(), enabled: () => editor.can().redo(), group: true },
    { name: 'bold', run: () => chain().toggleBold().run(), active: () => editor.isActive('bold') },
    { name: 'italic', run: () => chain().toggleItalic().run(), active: () => editor.isActive('italic') },
    { name: 'strike', run: () => chain().toggleStrike().run(), active: () => editor.isActive('strike') },
    { name: 'heading', menu: true, run: headingMenu, active: () => editor.isActive('heading') },
    { name: 'list', run: () => chain().toggleBulletList().run(), active: () => editor.isActive('bulletList') },
    { name: 'numbered', run: () => chain().toggleOrderedList().run(), active: () => editor.isActive('orderedList') },
    { name: 'checklist', run: () => chain().toggleTaskList().run(), active: () => editor.isActive('taskList') },
    { name: 'outdent', run: outdent, enabled: () => Boolean(itemType()) && editor.can().liftListItem(itemType()) },
    { name: 'indent', run: indent, enabled: () => Boolean(itemType()) && editor.can().sinkListItem(itemType()) },
    { name: 'table', menu: true, run: tableMenu, active: () => editor.isActive('table') },
    { name: 'code', run: code, active: () => editor.isActive('code') || editor.isActive('codeBlock') },
    { name: 'link', run: link, active: () => editor.isActive('link') },
    // Pictures and PDFs, for whoever may add them (the note's files.js). On with a picture clicked on.
    { name: 'image', menu: true, run: imageMenu, active: () => Boolean(selectedImage()), shown: () => Boolean(onFiles) },
    // A drawing, new; on with a drawing clicked on, which it opens again.
    { name: 'draw', run: draw, active: () => Boolean(selectedDrawing()), shown: () => Boolean(onDrawing) },
    { name: 'attach', run: () => pickFiles().then((files) => send(accepted(files))), shown: () => Boolean(onFiles) },
    // In Cronum Work: the checkbox line under the caret, as a task of Tasks linked with the note.
    { name: 'toTasks', run: () => toTasks?.(taskLine()), enabled: () => Boolean(taskLine()), shown: () => tasksOffered },
  );
  // Lucide's, like every icon of the kit's (suite-core/web/icons.js).
  const TOOL_ICON = {
    undo: 'undo-2', redo: 'redo-2', bold: 'bold', italic: 'italic', strike: 'strikethrough', heading: 'heading', list: 'list', numbered: 'list-ordered',
    checklist: 'list-todo', outdent: 'list-indent-decrease', indent: 'list-indent-increase', table: 'table', code: 'code-xml', link: 'link',
    image: 'image', draw: 'edit', attach: 'clip', toTasks: 'external',
  };
  const buttons = tools.map((tool) => {
    const button = el('button', {
      type: 'button', class: `note-format__btn note-format__btn--${tool.name}`, title: t(`editor.tools.${tool.name}`, { mod: modWord() }),
      'aria-label': t(`editor.tools.${tool.name}`, { mod: modWord() }), 'aria-pressed': tool.active ? 'false' : null,
      ...(tool.menu ? { 'aria-haspopup': 'menu' } : {}),
      // The editor keeps the focus and the selection the button works on.
      onMousedown: (ev) => ev.preventDefault(),
      onClick: () => tool.run(button),
    }, icon(TOOL_ICON[tool.name]));
    return { tool, button };
  });
  const headingButton = buttons.find((b) => b.tool.name === 'heading').button;
  let headingIcon = 'heading';
  /** The bar says what is under the caret: the marks on, what can be done, and the heading's size. */
  const paintBar = () => {
    // A picture clicked on may be a drawing: asked here, the bar painted again when the answer comes.
    const picture = onFiles && selectedImage();
    if (picture) lookUp(picture.src);
    for (const { tool, button } of buttons) {
      if (tool.shown) button.hidden = !tool.shown();
      if (button.hidden) continue;
      if (tool.active) button.setAttribute('aria-pressed', String(tool.active()));
      if (tool.enabled) button.disabled = !tool.enabled();
    }
    const level = [1, 2, 3].find((l) => editor.isActive('heading', { level: l }));
    const name = level ? `heading-${level}` : 'heading';
    if (name !== headingIcon) {
      headingIcon = name;
      headingButton.replaceChildren(icon(name));
    }
  };
  editor.on('transaction', paintBar);
  /** The picture tapped, at its full size in the kit's viewer, as a photo of Tasks or Projects opens. */
  const viewPicture = (img) => viewPictures([{ src: fileIn(img.getAttribute('src')), name: img.getAttribute('alt') }]);
  if (editable) {
    // A double click (or tap) on a drawing opens it, as a phone's notes do; on a photo, the viewer.
    // A single one selects the picture, for the bar's tools.
    editor.view.dom.addEventListener('dblclick', async (ev) => {
      const img = ev.target;
      if (img.tagName !== 'IMG') return;
      ev.preventDefault();
      const strokes = await lookUp(fileIn(img.getAttribute('src')));
      if (editor.isDestroyed) return;
      if (!strokes) viewPicture(img);
      else if (selectedDrawing()) draw();
    });
  } else {
    // In a note one only reads there is nothing to select: a tap on a picture opens it, a drawing too.
    editor.view.dom.addEventListener('click', (ev) => {
      const img = ev.target;
      if (img.tagName === 'IMG' && !img.closest('a[href]')) viewPicture(img);
    });
  }
  const bar = editable ? el('div', { class: 'note-format', role: 'toolbar', 'aria-label': t('editor.format') },
    buttons.flatMap(({ tool, button }) => (tool.group ? [button, el('span', { class: 'note-format__sep', role: 'separator' })] : [button]))) : null;
  paintBar();

  return {
    element: editor.options.element,
    /** The format bar (none when locked), for the note's head to hold. */
    bar,
    /** Shows "Send to Tasks" in the bar, for someone who uses Tasks in Cronum Work. */
    offerTasks(on) {
      tasksOffered = Boolean(on) && Boolean(toTasks);
      if (!editor.isDestroyed) paintBar();
    },
    focus: (where = 'start') => editor.commands.focus(where, { scrollIntoView: false }),
    /** The caret back in sight, clear of the head and of the keyboard (main.js, when the keyboard comes up). */
    revealCaret: () => {
      if (!editor.view.hasFocus()) return false;
      editor.commands.scrollIntoView();
      return true;
    },
    /** Saves now what is pending (leaving the note, the tab going to the background). */
    flush: save,
    /**
     * Saved now and the caret let go: its window put away in Cronum Work (main.js pause). A
     * hidden editor kept the focus, and the keys typed in another window went into the note.
     */
    blur: () => {
      save();
      if (!editor.isDestroyed && editor.isFocused) editor.commands.blur();
    },
    /** A drawing kept on the device, gone up now: into this note, last or in the place of the one it was drawn over. */
    putDrawing: (stored, data, was) => {
      if (editor.isDestroyed) return false;
      putDrawing(stored, data, was, { atEnd: true });
      return true;
    },
    /** A drawing kept on the device that the server refused, or left half done, back on the sheet to be saved or left. */
    drawAgain: (kept, settled, held = null) => drawOn({ data: kept.data, was: kept.was, unsaved: true, settled, held }),
    /** A file deleted takes itself out of the text: its pictures go, its links stay as words. → whether it was there. */
    forget(url) {
      if (editor.isDestroyed) return false;
      const { state } = editor;
      const linkType = state.schema.marks.link;
      const tr = state.tr;
      const pictures = [];
      state.doc.descendants((node, pos) => {
        if (node.type.name === 'image' && node.attrs.src === url) pictures.push(pos);
        if (node.isText && linkType && node.marks.some((mark) => mark.type === linkType && mark.attrs.href === url)) {
          tr.removeMark(pos, pos + node.nodeSize, linkType);
        }
      });
      // From the end: deleting one doesn't move those before it.
      for (const pos of pictures.reverse()) tr.delete(pos, pos + 1);
      if (!tr.docChanged) return false;
      editor.view.dispatch(tr);
      return true;
    },
    /** A whole text written as if typed (a template): saved and undone like any change, the caret at its end. */
    fill(next) {
      editor.chain().setContent(next, { contentType: 'markdown', emitUpdate: true }).focus('end', { scrollIntoView: false }).run();
    },
    get value() { return text(); },
    /** Whether nothing is written (the templates to start from show): without writing the note out. */
    get blank() { return blank(); },
    /** Whether something written here isn't saved yet: a save waits, or the document changed since the last one. */
    get pending() { return timer !== null || editor.state.doc !== clean; },
    /** A new text from the server, when nothing is being written here: the caret stays near where it was. */
    setValue(next) {
      if (next === saved) return;
      const { from, to } = editor.state.selection;
      saved = next;
      // Not a step to undo: Ctrl+Z goes back over what was written here, not over the server's text.
      editor.chain().setMeta('addToHistory', false).setContent(next, { contentType: 'markdown', emitUpdate: false }).run();
      untouched = markdown();
      clean = editor.state.doc;
      const end = editor.state.doc.content.size;
      if (editor.isFocused) editor.commands.setTextSelection({ from: Math.min(from, end), to: Math.min(to, end) });
    },
    destroy: () => {
      save();
      editor.destroy();
    },
  };
}
