/* Service worker: the suite's (web kit, suite/sw-core.js), with Notes' shell.
   Data (/api, /mcp), sign-in and /version always go to the network; code,
   styles and texts network first, with the copy offline. The kit's own files
   join the shell by themselves; every file added to public/js or public/vendor goes here.

   Every path is relative to the worker, so the same file serves Notes on its
   own (/) and as a module of a host (/notes/, suite-core host.js); the kit
   reads the rest from its scope.

   Bumping the version wipes the previous cache when it activates. v2: paths
   relative to the worker, and the kit's base.js in the copy. v3: the kit's
   links.js, the Linked row of a note in Cronum Work. v4: js/diff.js, what
   each version changed. v5: js/files.js, pictures
   and PDFs in notes. v6: js/device.js, the start drawn from the device's copy. v8: js/export.js,
   a note downloaded with its files. v9: js/ink.js and js/drawing.js, drawings in notes. v11:
   js/boot.js, the page's start, and js/place.js, Notes' routes on its page or in a window of
   Cronum Work's one-document shell. v12: js/notices.js, what a live notice reads again. v13: the
   colour swatches and the Clean sidebar are the kit's (suite-core 0.176.0). v14: js/fresh.js, what Cronum
   Work imports to bring the copy up to date while Notes isn't on screen. v15: js/file-address.js,
   a note's files read from Notes' base in Cronum Work's shell. v16: js/kept-drawings.js, a drawing
   that waits on the device, and js/conflict-copies.js. v18: js/import/, Settings › Bring from
   other apps (Google Keep, Evernote). v19: js/import/markdown-folder.js, notion.js and simplenote.js,
   folders of Markdown, Notion, Apple Notes, Obsidian, Bear and Simplenote.

   A note's public page (shared.html, its script and its sheet; server/public-page.js) is never
   kept: it is for whoever has the link, without the app, and the smoke test keeps its script out
   of the shell. Pages go to the network first (sw-core.js), as Next's public page does; no `skip`
   here, because Cronum Work reads this file to build its one worker and has no registration. */
importScripts('suite/sw-core.js');

suiteWorker({
  version: 'notes-v19',
  shell: [
    './',
    'index.html',
    'css/app.css',
    'js/boot.js',
    'js/main.js',
    'js/place.js',
    'js/state.js',
    'js/views.js',
    'js/editor.js',
    'js/dialogs.js',
    'js/diff.js',
    'js/files.js',
    'js/file-address.js',
    'js/settings.js',
    'js/standing.js',
    'js/sidebar-drag.js',
    'js/device.js',
    'js/export.js',
    'js/ink.js',
    'js/drawing.js',
    'js/notices.js',
    'js/fresh.js',
    'js/left-behind.js',
    'js/kept-drawings.js',
    'js/conflict-copies.js',
    'js/import/page.js',
    'js/import/bundle.js',
    'js/import/zip.js',
    'js/import/md5.js',
    'js/import/markup.js',
    'js/import/to-markdown.js',
    'js/import/keep.js',
    'js/import/enex.js',
    'js/import/markdown-folder.js',
    'js/import/notion.js',
    'js/import/simplenote.js',
    // Tiptap, the editor (docs/vendor.md): every file in public/vendor goes here too.
    'vendor/tiptap.js',
    // Written by the server, not in public/js, but the kit's update.js imports it.
    'js/app-version.js',
    'i18n/en.json',
    'manifest.webmanifest',
    'icons/icon-192.png?v=1',
    'icons/favicon.png?v=1',
    'icons/favicon-32.png?v=1',
    'icons/favicon.svg?v=1',
  ],
  optional: ['i18n/es.json', 'i18n/fr.json', 'i18n/de.json', 'i18n/it.json'],
});
