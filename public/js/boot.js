/**
 * Notes on its own page (index.html): the whole document is its, with the keyboard fitted by
 * the kit and its own service worker. Inside Cronum Work's one-document shell, the shell calls
 * main.js's mount() itself, into a window, and keeps the page's worker and keyboard.
 */
import { mount, revealCaret } from './main.js';
import { registerWorker } from '../suite/worker.js';
import { fitToKeyboard } from '../suite/keyboard.js';
import { el } from '../suite/dom.js';
import { errorMessage } from '../suite/api.js';

// On a phone the keyboard slid the whole view up and the note's head with the bar out of reach:
// the kit fits the frame to the part of the screen it leaves (keyboard.js), and the editor puts
// its caret back above it, clear of the head.
fitToKeyboard({ reveal: revealCaret });

/*
 * Opened again from the taskbar, the start menu or the icon's "New note" with Notes already open,
 * Chrome and Edge bring that window to the front instead of opening another (the manifest's
 * `launch_handler`, as Tasks does). What it was opened for then arrives here
 * instead of in the address: its route, the hash (`#/new`). The first launch reads the address
 * itself, and one without a route only comes to the front.
 */
const opened = window.location.href;
let launches = 0;
window.launchQueue?.setConsumer((params) => {
  launches += 1;
  // The launch that opened this page is its address already, whatever the start made of it since
  // (#/new replaced by the new note's route): read again, it would make a second note.
  if (!params?.targetURL || (launches === 1 && params.targetURL === opened)) return;
  const { hash } = new URL(params.targetURL);
  if (hash && hash !== window.location.hash) window.location.hash = hash;
});

mount(document.body).then(() => {
  // At the app's base: /sw.js on its own, /notes/sw.js as a module of a host, its scope with it;
  // in Cronum Work, the host's one worker at / instead, with this one retired (suite-core worker.js).
  if ('serviceWorker' in navigator) registerWorker();
}).catch((err) => {
  console.error(err);
  document.body.append(el('p', { class: 'kit-error boot-error', text: errorMessage(err) }));
});
