# Code from others: `public/vendor/`

Notes has no npm dependencies and no build. The one exception is the editor:
[Tiptap](https://tiptap.dev) (MIT), which shows a note formatted while it is written and keeps it
as GitHub's Markdown. It lives in **one file, already bundled and minified**, committed as it is:
`public/vendor/tiptap.js`, an ES module that `public/js/editor.js` imports.
Nothing is installed or built in this repository; the file is made elsewhere with the recipe
below, and only when the versions change.

Like every module the interface loads, it is in the shell of `public/sw.js` (the smoke test checks
it), so the editor opens offline. The smoke test's check for texts written in the code skips this
folder: it is others' code.

## What it holds

Exact versions, all MIT (`marked` also carries the BSD-style licence of the original Markdown):

| Package | Version |
| --- | --- |
| `@tiptap/core`, `@tiptap/pm` | 3.31.4 |
| `@tiptap/starter-kit` | 3.31.4 |
| `@tiptap/extension-list` (task lists) | 3.31.4 |
| `@tiptap/extension-table` (`TableKit`) | 3.31.4 |
| `@tiptap/extension-image` | 3.31.4 |
| `@tiptap/extension-code-block` | 3.31.4 |
| `@tiptap/extensions` (`Placeholder`) | 3.31.4 |
| `@tiptap/markdown` (with `marked` 17.0.6) | 3.31.4 |
| `esbuild`, to bundle it | 0.28.2 |

About 493 KB minified, 158 KB compressed. Their licences, and those of what they bring with them
(ProseMirror, `marked`, `linkifyjs`…), are in `public/vendor/tiptap.LICENSES.txt`, which ships
next to the bundle; [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) sums them up.

## How to make it again

In an empty folder **outside this repository**:

```bash
npm init -y
npm install --save-exact @tiptap/core@3.31.4 @tiptap/pm@3.31.4 @tiptap/starter-kit@3.31.4 @tiptap/extension-list@3.31.4 @tiptap/extension-table@3.31.4 @tiptap/extension-image@3.31.4 @tiptap/extension-code-block@3.31.4 @tiptap/extensions@3.31.4 @tiptap/markdown@3.31.4 esbuild@0.28.2
```

`entry.js`, what the editor imports:

```js
// Notes' editor: Tiptap and the extensions it uses, in one ES module.
export { Editor, Extension, mergeAttributes } from '@tiptap/core';
export { default as StarterKit } from '@tiptap/starter-kit';
export { TaskList, TaskItem } from '@tiptap/extension-list';
export { TableKit } from '@tiptap/extension-table';
export { default as Image } from '@tiptap/extension-image';
export { default as CodeBlock } from '@tiptap/extension-code-block';
export { Placeholder } from '@tiptap/extensions';
export { Markdown } from '@tiptap/markdown';
```

```bash
npx esbuild entry.js --bundle --format=esm --minify --target=es2022 --outfile=tiptap.js --metafile=meta.json
```

The licences: the `LICENSE` file of every package `meta.json` lists among its inputs, each text
once with the packages that share it, into `tiptap.LICENSES.txt`.

Copy both files into `public/vendor/`, update the versions in `THIRD_PARTY_NOTICES.md`, run
`npm test`, and try the editor in the browser: open a note without touching it (it must not be
saved), write in it, tick a box, make a table and a link. To upgrade, change every version above
together and write the new ones here.

## How Notes uses it

`public/js/editor.js` sets it up: the StarterKit without underline (standard Markdown only) and
without the empty line it adds at the end, task lists that nest, tables, inline images, links
limited to the kit's rule (`safeHref`), and a code block that writes a fence longer than any run of
backticks inside it (Tiptap's own always writes three), and a paragraph that writes every empty line
between blocks as `&nbsp;` (Tiptap's own writes nothing for the first, which then never reads back:
the paragraph is taken from the StarterKit, which doesn't export it). What is saved is Tiptap's Markdown: GFM with
escapes (`\~`, `\_`, `\*`) and entities (`&lt;`, `&nbsp;` for an empty line), which the kit reads
since suite-core 0.44.0. A note written elsewhere takes that form the first time it is changed
here; opening it changes nothing.
