/**
 * Pictures and PDFs on their way into a note: picked and made ready.
 *
 * Making a photo ready to travel —reduced to 2000 px, turned upright, on a
 * white ground, a GIF as it is— is the kit's (suite/images.js, the same code
 * as Tasks and Projects). What is Notes' own is here: what the editor takes,
 * the file picker, and the pictures the page made itself (a drawing), which go
 * as they are.
 */
import { el } from '../suite/dom.js';
import { BASE } from '../suite/base.js';
import { prepareUpload, isImage, isPdf } from '../suite/images.js';
import { photoViewer } from '../suite/files.js';
import * as address from './file-address.js';
import { place } from './place.js';

export { isImage };

/**
 * A note's file where the browser finds it (`api/note-files/12` → `/notes/api/note-files/12` in
 * Cronum Work), and back to how the text names it: at Notes' base, never the page's (file-address.js).
 */
export const fileAt = (url) => address.fileAt(url, BASE);
export const fileIn = (url) => address.fileIn(url, BASE, document.baseURI);

/**
 * Pictures at their full size in the kit's viewer, as Tasks' and Projects' photos open: its zoom, its
 * download and its arrows between them. `pictures` [{ src, name }], `src` as the text names it
 * (`api/note-files/12`), shown from `start`; a picture from elsewhere is shown and saved as it is.
 */
export function viewPictures(pictures, start = null) {
  const own = (src) => fileAt(src) !== src;
  return photoViewer({
    photos: pictures.map((picture) => ({ id: picture.src, name: picture.name || '' })),
    start: start ? { id: start.src } : null,
    fileUrl: (photo, { download = false } = {}) => fileAt(download && own(photo.id) ? `${photo.id}?download=1` : photo.id),
  });
}

/** The links to a note's files in what the kit's renderMarkdown() drew, made to lead to them, in a tab of their own. */
export function linkFiles(root) {
  for (const link of root.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href');
    if (fileAt(href) === href) continue;
    link.href = fileAt(href);
    link.target = '_blank';
    link.rel = 'noopener';
  }
  return root;
}

/** What the editor takes: pictures and PDFs, nothing else. */
export const accepted = (files) => [...(files || [])].filter((file) => isImage(file) || isPdf(file));

/**
 * Files from the device: `accept` as an <input type=file> takes it, `capture`
 * for the camera itself. → the files chosen, or [] when nothing was.
 */
export function pickFiles({ accept = 'image/*,application/pdf', capture = null, multiple = true } = {}) {
  return new Promise((resolve) => {
    const input = el('input', { type: 'file', accept, capture, multiple, hidden: true });
    input.addEventListener('change', () => {
      resolve([...(input.files || [])]);
      input.remove();
    });
    input.addEventListener('cancel', () => {
      resolve([]);
      input.remove();
    });
    place.root.append(input);
    input.click();
  });
}

/** Pictures made here that go as they are: a drawing's PNG carries its strokes, which a JPEG would lose. */
const madeHere = new WeakSet();
export const asIs = (file) => {
  madeHere.add(file);
  return file;
};

/**
 * A file ready to send: `{ blob, name }` (the kit's prepareUpload). A drawing made here goes as it
 * is; `maxBytes` is what the server takes per file (uploadLimit of /api/auth/config).
 */
export const prepare = (file, { maxBytes } = {}) => prepareUpload(file, { asIs: madeHere.has(file), maxBytes });
