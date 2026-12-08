/**
 * A drawing in a note, as on a phone's notes: a sheet over the whole screen
 * with a page to draw on (ink.js) and the tools under it, and what is drawn
 * goes into the note as a picture, a PNG.
 *
 * The PNG carries its strokes inside it (a text chunk of the PNG format that
 * every program skips), so a drawing opened again is edited stroke by stroke,
 * not painted over. It is still a picture like any other: the server, the
 * export, other apps and the AI see a PNG; nothing new is stored anywhere.
 * The paper is white in the file, so the drawing reads the same in a dark
 * theme, a download or another app.
 *
 * The page is as wide as a note at most: drawn on a computer, the picture
 * comes out at the size it was drawn; drawn on a phone, about as wide as the
 * note there. On a tablet, wider than a note, the same page fills the screen,
 * shown larger, so nothing of it is left unused. It zooms in for detail (two fingers, a trackpad's pinch, Ctrl
 * and the wheel), and the zoom shown at the top takes it back to the whole.
 */
import { el } from '../suite/dom.js';
import { t } from '../suite/i18n.js';
import { icon } from '../suite/icons.js';
import { confirmDialog } from '../suite/ui.js';
import { modKey } from '../suite/keyboard.js';
import { createInk, TOOLS } from './ink.js';
import { place } from './place.js';
import { deliverDrawing, createSheetHold } from './kept-drawings.js';
import { crc32 } from './export.js';

/** The key a shortcut takes, as the words name it: ⌘ on a Mac, else Ctrl in the person's language (Strg). */
const modWord = () => (modKey() === '⌘' ? '⌘' : t('editor.ctrl'));

/** The widest page, in CSS pixels: the note's width (app.css, .note). */
const PAGE_MAX = 760;

/** The picture's longest side at most (as the kit's images.js reduces photos), and pixels per unit of the drawing. */
const MAX_SIDE = 2000;
const DENSITY = 2;

/** Room kept around the strokes when the picture is cut to them, top and bottom. */
const MARGIN = 20;

/** Room around the whole page on the sheet, in CSS pixels. */
const PAGE_MARGIN = 12;

/**
 * A new drawing's page in a sheet of `box` (CSS pixels, its margin included): all of it, but never
 * wider than a note. On a touch screen wider than that (a tablet) it is as wide as a note and as
 * tall as keeps the screen's shape, so the sheet shows it larger, filling the screen: on an iPad
 * a page as wide as a note took some 60 % of it.
 */
function pageIn(box, touch) {
  const room = { width: Math.floor(box.width - 2 * PAGE_MARGIN), height: Math.floor(box.height - 2 * PAGE_MARGIN) };
  if (room.width <= PAGE_MAX) return room;
  return { width: PAGE_MAX, height: touch ? Math.floor((room.height * PAGE_MAX) / room.width) : room.height };
}

/** A screen touched with a finger or a pen (a phone, a tablet), not one with a mouse first. */
const touchScreen = () => Boolean(globalThis.matchMedia?.('(pointer: coarse)').matches);

const PAPER = '#ffffff';

/** The colours, as a phone's notes offer them: dark ink first. */
const COLORS = Object.freeze({
  black: '#1c1c1e',
  blue: '#0a64d8',
  green: '#1e9e4a',
  yellow: '#f5c400',
  red: '#e0393e',
  violet: '#7a4fe0',
});

/** Where the last tool, colour and size are remembered, on this device only. */
const REMEMBER = 'notes.drawing.pen';

/** A tool's icon, the kit's: pen, marker, highlighter, eraser, and the eraser that takes whole strokes. */
const toolIcon = (name) => icon(name === 'strokeEraser' ? 'stroke-eraser' : name);

/** The tool, colour and size last used (never the eraser: a drawing starts with something that draws), and the eraser's kind. */
function remembered() {
  try {
    const pen = JSON.parse(localStorage.getItem(REMEMBER) || 'null');
    if (pen && TOOLS[pen.tool] && !TOOLS[pen.tool].erases && Object.values(COLORS).includes(pen.color) && [0, 1, 2].includes(pen.size)) {
      return { ...pen, whole: pen.whole === true };
    }
  } catch { /* nothing kept, or no storage here */ }
  return { tool: 'pen', color: COLORS.black, size: 1, whole: false };
}

function remember(pen) {
  try {
    localStorage.setItem(REMEMBER, JSON.stringify(pen));
  } catch { /* private window: it is only a convenience */ }
}

/**
 * Whether a pen has drawn on this device: then a new sheet starts with fingers not drawing, as the
 * hand rests on the glass before the pencil touches it (ink.js). Kept
 * on the device, and for this page when there is no storage.
 */
const PEN_SEEN = 'notes.drawing.penSeen';
let penHere = false;
function penSeenHere() {
  if (penHere) return true;
  try {
    penHere = localStorage.getItem(PEN_SEEN) === '1';
  } catch { /* no storage here */ }
  return penHere;
}
function sawPen() {
  penHere = true;
  try {
    localStorage.setItem(PEN_SEEN, '1');
  } catch { /* private window: this page remembers it */ }
}

/** The sheet open now, if any: what Notes' window does to it when it is put away or taken off (main.js). */
let openSheet = null;

/** Its window hidden in Cronum Work: the page stops following the screen and drawing frames. */
export const pauseDrawing = () => openSheet?.pause();
export const resumeDrawing = () => openSheet?.resume();
/** Notes taken off the page: the sheet goes without asking, and what is on it stays held on the device. */
export const closeDrawing = () => openSheet?.close();
/** Whether a sheet is open, put away or not: one at a time. */
export const drawingOpen = () => Boolean(openSheet);

/** "2026-10-22 14.05": when a drawing was made, for its file's name (no colons: Windows refuses them). */
function stamp(date = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}.${two(date.getMinutes())}`;
}

/**
 * The sheet, open until the drawing is done or left.
 *
 * @param {object} [options]
 * @param {object} [options.data]  the strokes of a drawing made before (readDrawing), to go on with it
 * @param {Function} [options.save] (file, data) → takes the drawing; while it does the sheet waits,
 *        and if it throws the sheet stays, says why (the error's message) and «Done» works again
 * @param {boolean} [options.unsaved] the strokes given were never saved (a drawing the server refused,
 *        kept on the device): «Done» saves them even with nothing changed
 * @param {Function} [options.holding] (strokes) → keeps what is on the sheet on the device while it is
 *        open; (null) → nothing to keep any more. It goes on when the sheet goes with nobody answering.
 * @param {Function} [options.late] ({ file, data }) → the drawing was taken after the sheet went with nobody
 *        answering (Back while «Done» was going up): it is up, and what was held of it is let go
 * @returns {Promise<null|{ empty: true }|{ dropped: true }|{ file: File, data: object }>}  null: left,
 *          or nothing changed; `empty`: every stroke of a drawing made before was erased; `dropped`:
 *          an `unsaved` drawing left on purpose; `file`: the PNG to put in the note, and `data` the
 *          strokes it carries
 */
export function openDrawing({ data = null, save = null, unsaved = false, holding = null, late = null } = {}) {
  return new Promise((resolve) => {
    let ink = null;
    let pen = remembered();
    let leaving = false;

    // A new drawing with everything erased is nothing to keep; one made before and erased is.
    const holder = createSheetHold({
      strokes: () => (ink?.canUndo && !(ink.isEmpty && !data) ? ink.toJSON() : null),
      hold: (strokes) => holding?.(strokes),
      letGo: () => holding?.(null),
      unsaved,
    });
    // The page may go from here without a word: a phone lets go of an app it has put away.
    const goingAway = () => {
      if (document.visibilityState === 'hidden') holder.now();
    };
    const listening = new AbortController();

    const stage = el('div', { class: 'ink-stage' });

    const button = (name, label, onClick, child) => el('button', {
      type: 'button', class: `ink-btn ink-btn--${name}`, title: label, 'aria-label': label, onClick,
    }, child);
    const undo = button('undo', t('kit.undo'), () => ink?.undo(), icon('undo-2'));
    const redo = button('redo', t('drawing.redo'), () => ink?.redo(), icon('redo-2'));
    const wipe = button('clear', t('drawing.clear'), () => ink?.clear(), icon('trash'));
    // How far in the page is, while it is, over the page's corner: a tap shows the whole page again.
    const zoom = el('button', {
      type: 'button', class: 'ink-zoom', title: t('drawing.zoomReset', { mod: modWord() }), 'aria-label': t('drawing.zoomReset', { mod: modWord() }), hidden: true,
      onClick: () => ink?.resetView(),
    });
    stage.append(zoom);
    const done = el('button', { type: 'button', class: 'kit-btn kit-btn--primary', text: t('drawing.done'), onClick: () => finish() });
    const leave = el('button', { type: 'button', class: 'kit-btn kit-btn--quiet', text: t('kit.cancel'), onClick: () => cancel() });

    const tools = ['pen', 'marker', 'highlighter', 'eraser'].map((name) => el('button', {
      type: 'button', role: 'radio', class: `ink-tool ink-tool--${name}`, 'data-tool': name,
      title: t(`drawing.tools.${name}`), 'aria-label': t(`drawing.tools.${name}`),
      // The eraser tapped again changes kind, as on a phone's notes: what it covers, or whole strokes.
      onClick: () => {
        if (name === 'eraser' && pen.tool === 'eraser') {
          choose({ whole: !pen.whole });
          tell(t(pen.whole ? 'drawing.hint.strokeEraser' : 'drawing.hint.eraser'));
        } else {
          choose({ tool: name });
        }
      },
    }, toolIcon(name)));
    const eraser = tools.at(-1);
    let eraserKind = 'eraser';

    // A word over the page for a moment, where the screen is looked at while drawing.
    const hint = el('div', { class: 'ink-hint', role: 'status', 'aria-live': 'polite' });
    stage.append(hint);
    let hintTimer = 0;
    function tell(text, { ms = 1800 } = {}) {
      hint.textContent = text;
      hint.classList.add('is-on');
      clearTimeout(hintTimer);
      if (ms) hintTimer = setTimeout(() => hint.classList.remove('is-on'), ms);
    }
    const sizes = [0, 1, 2].map((size) => el('button', {
      type: 'button', role: 'radio', class: 'ink-size', 'data-size': String(size),
      title: t(`drawing.sizes.${size}`), 'aria-label': t(`drawing.sizes.${size}`),
      onClick: () => choose({ size }),
    }, el('span', { class: 'ink-size__dot' })));
    const colors = Object.entries(COLORS).map(([name, color]) => el('button', {
      type: 'button', role: 'radio', class: 'ink-color', 'data-color': color, style: `--ink:${color}`,
      title: t(`drawing.colors.${name}`), 'aria-label': t(`drawing.colors.${name}`),
      onClick: () => choose({ color, ...(pen.tool === 'eraser' ? { tool: 'pen' } : {}) }),
    }));

    // A line drawn sideways on a phone is the drawing's, never Cronum Work's swipe to the module
    // beside (suite-core windows.js, `data-own-swipe`): it took Notes away with the sheet still
    // open over the page, and nothing could be touched any more.
    const sheet = el('dialog', { class: 'ink-sheet', 'aria-label': t('drawing.title'), 'data-own-swipe': true },
      el('header', { class: 'ink-sheet__head' },
        leave,
        el('div', { class: 'ink-sheet__steps' }, undo, redo, wipe),
        done),
      stage,
      el('footer', { class: 'ink-sheet__tray' },
        el('div', { class: 'ink-group', role: 'radiogroup', 'aria-label': t('drawing.tool') }, tools),
        el('div', { class: 'ink-group', role: 'radiogroup', 'aria-label': t('drawing.size') }, sizes),
        el('div', { class: 'ink-group', role: 'radiogroup', 'aria-label': t('drawing.color') }, colors)));

    /** The tray and the steps say what is chosen and what can be done. */
    function paint() {
      for (const b of tools) b.setAttribute('aria-checked', String(b.dataset.tool === pen.tool));
      for (const b of sizes) b.setAttribute('aria-checked', String(Number(b.dataset.size) === pen.size));
      for (const b of colors) b.setAttribute('aria-checked', String(pen.tool !== 'eraser' && b.dataset.color === pen.color));
      sheet.style.setProperty('--ink-now', pen.tool === 'eraser' ? 'var(--kit-muted)' : pen.color);
      sheet.dataset.tool = pen.tool;
      const kind = pen.whole ? 'strokeEraser' : 'eraser';
      if (kind !== eraserKind) {
        eraserKind = kind;
        eraser.replaceChildren(toolIcon(kind));
        eraser.title = t(`drawing.tools.${kind}`);
        eraser.setAttribute('aria-label', t(`drawing.tools.${kind}`));
      }
      undo.disabled = !ink?.canUndo;
      redo.disabled = !ink?.canRedo;
      wipe.disabled = !ink || ink.isEmpty;
      const level = ink?.zoom ?? 1;
      zoom.hidden = level <= 1.01;
      zoom.textContent = `${Math.round(level * 100)} %`;
    }

    function choose(next) {
      pen = { ...pen, ...next };
      ink?.use(pen);
      remember(pen.tool === 'eraser' ? { ...remembered(), whole: pen.whole } : pen);
      paint();
    }

    let unansweredAway = false;
    function close(answer, { unanswered = false } = {}) {
      if (leaving) {
        // «Done» was going up when the sheet went without an answer: the drawing is taken all the
        // same, and the strokes held for it would offer back one already in the note.
        if (unansweredAway && answer?.file) {
          unansweredAway = false;
          holder.settled();
          late?.(answer);
        }
        return;
      }
      leaving = true;
      unansweredAway = unanswered;
      clearTimeout(hintTimer);
      listening.abort();
      if (unanswered) holder.now();
      else holder.settled();
      openSheet = null;
      ink?.destroy();
      sheet.close();
      sheet.remove();
      resolve(answer);
    }

    async function cancel() {
      if (leaving) return;
      if ((ink?.canUndo || unsaved) && !(await confirmDialog(t('drawing.discard'), { title: t('drawing.discardTitle'), confirm: t('drawing.discardButton') }))) return;
      close(unsaved ? { dropped: true } : null);
    }

    async function finish() {
      if (leaving || done.disabled) return;
      if (!ink?.canUndo && !unsaved) {
        close(null);
        return;
      }
      const box = ink.bounds();
      if (!box) {
        close(data ? { empty: true } : null);
        return;
      }
      done.disabled = true;
      const { width, height } = ink.size;
      const area = { left: 0, right: width, top: Math.max(0, box.top - MARGIN), bottom: Math.min(height, box.bottom + MARGIN) };
      const scale = Math.min(DENSITY, MAX_SIDE / Math.max(width, area.bottom - area.top));
      const canvas = ink.render({ area, scale, background: PAPER });
      const png = await new Promise((ok) => canvas.toBlob(ok, 'image/png'));
      const blob = png && await withStrokes(png, ink.toJSON());
      if (!blob) {
        done.disabled = false;
        return;
      }
      // Taken before the sheet goes, and nothing drawn meanwhile: what goes is what is on the page.
      stage.inert = true;
      tell(t('drawing.saving'), { ms: 0 });
      await deliverDrawing({
        save,
        file: new File([blob], `${t('drawing.file', { when: stamp() })}.png`, { type: 'image/png' }),
        data: ink.toJSON(),
        close,
        stay: (error) => {
          stage.inert = false;
          done.disabled = false;
          tell(t('drawing.notSaved', { reason: error?.message || '' }), { ms: 8000 });
        },
      });
    }

    sheet.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      cancel();
    });
    sheet.addEventListener('keydown', (ev) => {
      if (!(ev.ctrlKey || ev.metaKey) || !ink) return;
      const key = ev.key.toLowerCase();
      if (key === 'z' && !ev.shiftKey) ink.undo();
      else if (key === 'y' || (key === 'z' && ev.shiftKey)) ink.redo();
      else if (key === '0') ink.resetView();
      else return;
      ev.preventDefault();
    });

    // In Notes' frame (its window in Cronum Work, where its styles reach); a modal sheet still covers the screen.
    place.root.append(sheet);
    sheet.showModal();
    // Notes' window hidden in Cronum Work (a notice, a link to another module): the sheet stops
    // being modal, or the hidden sheet would keep everything else from being touched; back, it is
    // modal again, with the drawing as it was.
    openSheet = {
      pause: () => {
        ink?.pause();
        if (sheet.open) sheet.close();
        holder.now();
      },
      resume: () => {
        if (leaving) return;
        if (!sheet.open) sheet.showModal();
        ink?.resume();
      },
      close: () => close(null, { unanswered: true }),
    };
    document.addEventListener('visibilitychange', goingAway, { signal: listening.signal });
    window.addEventListener('pagehide', holder.now, { signal: listening.signal });
    done.focus();

    // The page's size is known once the sheet is laid out: a new drawing is as large as it.
    // A new one goes on following it while nothing is drawn: a phone's keyboard may still be going down.
    const pageFor = (box) => pageIn(box, touchScreen());
    const page = pageFor({ width: stage.clientWidth, height: stage.clientHeight });
    const width = data?.width || page.width;
    const height = data?.height || page.height;
    ink = createInk(stage, {
      width, height, data, margin: PAGE_MARGIN, paper: PAPER, onView: paint, blankPage: data ? null : pageFor,
      penSeen: penSeenHere(), onPen: sawPen,
      onChange: () => {
        paint();
        holder.soon();
      },
    });
    ink.use(pen);
    paint();
  });
}

/* ------------------------------ the PNG's strokes ----------------------------- */

/** The name of the text chunk that holds the strokes. */
const KEYWORD = 'cronum-ink';
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];


const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

/**
 * How large the strokes of one drawing may be once inflated: hours of handwriting, short of a PNG
 * made to inflate into gigabytes, which only opening a picture of a shared note was enough to
 * unpack whole.
 */
export const STROKES_MAX_BYTES = 16 * 1024 * 1024;

/** Deflated bytes inflated, but no further than `max`: past it, an error and the rest never read. */
export async function inflate(bytes, max = STROKES_MAX_BYTES) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      reader.cancel().catch(() => {});
      throw new RangeError('drawing too large');
    }
    parts.push(value);
  }
  return concat(...parts);
}

/** Each chunk of a PNG: { type, start (of its data), length }; null when it isn't a PNG. */
function chunks(bytes) {
  if (bytes.length < 8 || SIGNATURE.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found = [];
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    found.push({ type, start: at + 8, length, at });
    at += 12 + length;
  }
  return found;
}

/**
 * The PNG with the strokes in it, before its end: compressed (zTXt) where the
 * browser can, as plain text (tEXt) where it can't; the JSON is plain ASCII.
 */
async function withStrokes(png, data) {
  const bytes = new Uint8Array(await png.arrayBuffer());
  const end = chunks(bytes)?.find((chunk) => chunk.type === 'IEND');
  if (!end) return png;
  const json = new TextEncoder().encode(JSON.stringify(data));
  const keyword = new TextEncoder().encode(KEYWORD);
  const zipped = window.CompressionStream ? await through(json, new CompressionStream('deflate')) : null;
  const type = new TextEncoder().encode(zipped ? 'zTXt' : 'tEXt');
  const body = zipped ? concat(keyword, [0, 0], zipped) : concat(keyword, [0], json);
  const head = new Uint8Array(4);
  new DataView(head.buffer).setUint32(0, body.length);
  const crc = new Uint8Array(4);
  new DataView(crc.buffer).setUint32(0, crc32(concat(type, body)));
  return new Blob([bytes.subarray(0, end.at), head, type, body, crc, bytes.subarray(end.at)], { type: 'image/png' });
}

/** The strokes a picture carries, when it is a drawing made here: its data, or null. */
export async function readDrawing(blob) {
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    for (const chunk of chunks(bytes) || []) {
      if (chunk.type !== 'zTXt' && chunk.type !== 'tEXt') continue;
      const body = bytes.subarray(chunk.start, chunk.start + chunk.length);
      const zero = body.indexOf(0);
      if (new TextDecoder('latin1').decode(body.subarray(0, zero)) !== KEYWORD) continue;
      const json = chunk.type === 'zTXt'
        ? await inflate(body.subarray(zero + 2))
        : body.subarray(zero + 1);
      const data = JSON.parse(new TextDecoder().decode(json));
      return data && typeof data === 'object' ? data : null;
    }
  } catch { /* not a drawing, or one this browser can't read: a picture like any other */ }
  return null;
}
