# Third-party notices

Notes is licensed under the GNU Affero General Public License v3.0 only (see [LICENSE](LICENSE)).
It includes the third-party code listed below, which keeps its own licence. suite-core, the
submodule at `server/suite`, is a separate repository with its own licence and notices.

## The Tiptap editor bundle: `public/vendor/tiptap.js`

One minified ES module, bundled with esbuild from the npm packages below at exact versions (how
to make it again: [`docs/vendor.md`](docs/vendor.md)). The full text of every licence, with its
copyright lines, is in [`public/vendor/tiptap.LICENSES.txt`](public/vendor/tiptap.LICENSES.txt),
which ships next to the bundle.

| Component | Version | Licence | Copyright |
| --- | --- | --- | --- |
| Tiptap: `@tiptap/core`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/markdown`, `@tiptap/extensions` and the `@tiptap/extension-*` packages listed in `tiptap.LICENSES.txt` | 3.31.4 | MIT | Copyright (c) 2025, Tiptap GmbH |
| `prosemirror-commands` | 1.7.2 | MIT | Copyright (C) 2015-2017 by Marijn Haverbeke and others |
| `prosemirror-dropcursor` | 1.8.4 | MIT | Copyright (C) 2015-2017 by Marijn Haverbeke and others |
| `prosemirror-gapcursor` | 1.4.1 | MIT | Copyright (C) 2015-2017 by Marijn Haverbeke and others |
| `prosemirror-history` | 1.5.1 | MIT | Copyright (C) 2015-2017 by Marijn Haverbeke and others |
| `prosemirror-keymap` | 1.2.3 | MIT | Copyright (C) 2015-2017 by Marijn Haverbeke and others |
| `prosemirror-model` | 1.25.12 | MIT | Copyright (C) 2015-2017 by Marijn Haverbeke and others |
| `prosemirror-schema-list` | 1.5.1 | MIT | Copyright (C) 2015-2017 by Marijn Haverbeke and others |
| `prosemirror-state` | 1.4.4 | MIT | Copyright (C) 2015-2017 by Marijn Haverbeke and others |
| `prosemirror-transform` | 1.12.2 | MIT | Copyright (C) 2015-2017 by Marijn Haverbeke and others |
| `prosemirror-view` | 1.42.6 | MIT | Copyright (C) 2015-2017 by Marijn Haverbeke and others |
| `prosemirror-tables` | 1.8.5 | MIT | Copyright (C) 2015-2016 by Marijn Haverbeke and others |
| `orderedmap` | 2.1.1 | MIT | Copyright (C) 2016 by Marijn Haverbeke and others |
| `w3c-keyname` | 2.2.8 | MIT | Copyright (C) 2016 by Marijn Haverbeke and others |
| `rope-sequence` | 1.3.4 | MIT | Copyright (C) 2016 by Marijn Haverbeke |
| `marked` | 17.0.6 | MIT, plus the BSD-style licence of the original Markdown that it includes | Copyright (c) 2018+, MarkedJS; Copyright (c) 2011-2018, Christopher Jeffrey; Copyright © 2004, John Gruber |
| `linkifyjs` | 4.3.3 | MIT | Copyright (c) 2024 Nick Frasser |

## Lucide icons: `public/js/drawing.js`

The icons of four tools on the drawing sheet (pen, marker, highlighter and eraser, in
`TOOL_PATHS`) are SVG path data from [Lucide](https://lucide.dev) (the icons `pen`, `brush`,
`highlighter` and `eraser`). The other icons the interface shows come from suite-core's web kit.

```text
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

## Trademarks

Third-party product names and marks mentioned in this repository (for example Claude, ChatGPT,
Obsidian, WorkOS, Word or Excel) belong to their respective owners; mentioning them
doesn't imply any endorsement. The Cronum names and logos are covered by
https://github.com/cronumstudio/.github/blob/main/TRADEMARKS.md, not by the AGPL.
