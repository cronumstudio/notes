# Notes

Notes is a notebook in Markdown that people and their AI assistants read and write together.
Notes live in notebooks, and groups of notebooks, that can be shared by email to read or to edit.
There is full-text search, tags of each person's own, earlier versions of every note, a trash,
drawings and a read-only public page per note, and writing goes on without a connection. It is a
web app that installs on a phone or a computer (a PWA) and an MCP server at `/mcp`, so Claude,
ChatGPT or any other MCP client can find, read and write notes with the same permissions as the
person who connected it. It runs on Node.js with one SQLite file and has no npm dependencies.

## Part of Cronum Work

Notes is a module of [Cronum Work](https://github.com/cronumstudio/work), next to Tasks, Projects
and Next. Cronum Work mounts it at `/notes/` with one account, one sign-in, one `/admin` and one
MCP connector for every module (there its tools are named `notes_…`). This repository is where
the Notes module is developed. It is built on
[suite-core](https://github.com/cronumstudio/suite-core), the shared server and web kit, which is
a git submodule at `server/suite`.

**To self-host, run Cronum Work, which includes this module.** The `Dockerfile` and
`docker-compose.dev.yml` in this repository are development tools for working on Notes on its
own, not a supported way to deploy it.

## Status

Notes is under active development and versioned `0.x` (see `package.json`): the REST API, the
MCP tools and the database schema can still change between minor versions. Migrations run when
the server starts and can't be undone, so keep a copy of the data folder before moving to a
newer version.

## Documentation

- [`docs/usage.md`](docs/usage.md): how to use Notes, screen by screen.
- [`docs/mcp.md`](docs/mcp.md): the MCP connector, its 21 tools and how to try them.
- [`docs/vendor.md`](docs/vendor.md): the editor bundle in `public/vendor/` and how to rebuild it.
- [`CLAUDE.md`](CLAUDE.md): the data model, the project rules and how Notes runs as a module, for
  contributors and coding agents alike.
- suite-core's [`docs/architecture.md`](https://github.com/cronumstudio/suite-core/blob/main/docs/architecture.md):
  accounts, sign-in, OAuth for MCP clients, plans, sharing and the host that brings the modules
  together.

## Development

You need Node.js 24 or newer and git. There is nothing to install: Notes has no npm dependencies
and no build step (SQLite is Node's built-in `node:sqlite`), so there is no `npm ci` either.

```bash
git clone --recurse-submodules https://github.com/cronumstudio/notes.git
cd notes
npm run dev      # http://localhost:3462, user "admin", password "development"
npm test         # the unit tests, then the smoke test: a real server on a temporary database
npm run i18n     # the catalogs: the same keys, placeholders and plural forms in every language
```

If you cloned without `--recurse-submodules`, run `git submodule update --init` first.

`npm run dev` restarts when a file changes and keeps its database in `data-dev/`, which git
ignores; delete that folder to start again from scratch. `scripts/as-module.js` runs Notes the
way Cronum Work does, mounted at `/notes/` in a bare host (its header says how to start it, and
`test/host.test.js` uses it).
`node scripts/data.js` makes and imports copies of one account or of the whole install from the
command line.

### In a container

`docker-compose.dev.yml` runs Notes on its own in a container, with `server/`, `public/` and
`scripts/` mounted from your clone, so a change needs no rebuild: the page picks it up on reload,
and the server restarts itself (`HOT_RELOAD`).

```bash
cp .env.example .env
docker compose -f docker-compose.dev.yml up --build
```

The data goes to `./data`: `notes.db`, and the pictures and PDFs of notes in `uploads/`. Sign in
as `admin` with the password printed once in the log on the first start, or set `ADMIN_PASSWORD`
in `.env` before it.

## Configuration

An install is configured through environment variables; [`.env.example`](.env.example) lists them
with what each one does. What matters while developing:

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3462` | The port the server listens on |
| `DATA_DIR` | `./data`; `data-dev/` with `npm run dev`; `/data` in the container | Where `notes.db` and the uploaded files live |
| `BASE_URL` | `http://localhost:3462` | The public address: links in emails, OAuth for MCP clients, and whether cookies are `Secure` |
| `ADMIN_USER`, `ADMIN_PASSWORD` | `admin`, and a random password printed once in the log (`development` with `npm run dev`) | The administrator created on the first start |
| `PLANS`, `DEFAULT_PLAN` | empty | Empty: every feature, no limits, nothing swept. A JSON catalog turns on limits such as `history.days`, `retention.days` or `notebooks.max` |
| `AUTH_PROVIDER` | local accounts | `oidc` for an OpenID Connect provider, `workos` for WorkOS AuthKit |
| `MAIL_PROVIDER` | `log` | Without a mail server, confirmations and invitations are written to the server's log |
| `HOT_RELOAD` | `false` (`true` in the development compose) | Stop the server when something in `server/` changes, for Docker to start it again with the new code: only for the development compose |
| `TZ` | `UTC` | The server's time zone for "today" and the dates of notes, an IANA name such as `Europe/Berlin`; UTC when empty, never the machine's own |

## What is where

| Path | What |
| --- | --- |
| `server/store.js` | Every rule: notebooks, notes, versions, tags, groups, trash, search, sweeps |
| `server/api.js` | The REST API (`/api/notebooks`, `/api/notes`, `/api/search`…) |
| `server/mcp-tools.js`, `server/mcp.js`, `server/mcp-prompts.js` | The assistant's tools, instructions and the `setup_notes` prompt (`docs/mcp.md`) |
| `server/migrations.js` | The schema, numbered |
| `server/ownership.js` | Whose a notebook, a note and a file are, and what someone else may do with them |
| `server/public-page.js` | A note's read-only public page and its link |
| `server/portable.js` | What a copy of the data holds |
| `server/invitations.js` | The push or the email that tells someone a notebook, a group or a note was shared with them (the engine is suite-core's `sharing.js`) |
| `server/files.js` | Pictures and PDFs in notes, and the storage they take |
| `server/templates.js` | The built-in templates and the dates of templates and daily notes |
| `server/suite.config.js` | Notes as a product: name, colour, port, languages, modules, plan features |
| `server/platform.js`, `server/module.js`, `server/index.js` | Notes on suite-core, as what `createApp` gets: on its own, or mounted at `/notes/` by a host (Cronum Work) |
| `server/cards.js`, `server/calendar.js`, `server/day.js` | A note and a notebook as the other modules of Cronum Work see them (links), daily notes on Work's calendar, and the daily summary |
| `server/events.js` | The live notices: which notebook or note changed, never its content |
| `public/js/` | The interface: `main.js` (routes, actions), `views.js`, `editor.js`, `drawing.js` and `ink.js` (drawings), `state.js` (offline), `device.js` (the start drawn from the device's copy), `dialogs.js`, `settings.js`, `shared-page.js` (the public page), `diff.js`, `files.js`, `notices.js`… |
| `public/vendor/` | Tiptap, the editor: one bundled file, the only third-party code besides four icons in `public/js/drawing.js` (`docs/vendor.md`) |
| `public/i18n/` | The texts in English, Spanish, French, German and Italian |
| `server/suite/` | suite-core: accounts, sessions, OAuth, MCP transport, live channel, web kit… |
| `scripts/` | `dev.js`, `smoke-test.js`, `data.js` (copies from the command line), `as-module.js` (Notes in a bare host, at `/notes/`) |
| `test/` | The `node --test` files; `npm test` runs them before the smoke test |

## Contributing

Contributions are welcome. Read the organization's
[contributing guide](https://github.com/cronumstudio/.github/blob/main/CONTRIBUTING.md) first;
[`CLAUDE.md`](CLAUDE.md) has this module's rules (English in code and docs, no npm dependencies,
the DOM built only through `el()`, every text in the catalogs). A pull request needs `npm test`
and `npm run i18n` to pass, and its authors sign the
[Contributor License Agreement](https://github.com/cronumstudio/.github/blob/main/CLA.md) by
commenting on the pull request as the bot asks.

## Security

Please don't report a security problem in a public issue: follow the
[security policy](https://github.com/cronumstudio/.github/blob/main/SECURITY.md).

## Third-party code

The editor bundle in `public/vendor/` and four icons of the drawing tools are third-party code
under their own licences: see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## License

Copyright (C) 2026 Martin Andersen (Cronum Studio).

The code of Notes is free software: you can use, study, change and share it under the
GNU Affero General Public License, version 3 only (AGPL-3.0-only), as published by the Free
Software Foundation. The full text is in [LICENSE](LICENSE). It comes without any warranty and
without liability for damages, to the extent the law allows (sections 15 and 16 of the licence).

In short, if you share it, changed or not, the licence asks you to pass it on under the same terms
with its source code; and if you run a changed version for other people over a network, to offer
them the source code of that version (section 13). The licence itself is what counts.

Third-party material in this repository (the editor bundle and four icons) keeps its own
licence: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

**Names and logos.** The AGPL covers the code, not Cronum Studio's names and logos. As
[NOTICE.md](NOTICE.md) sets out under section 7 of the licence, it grants no trademark rights in
them, and a version that you change and make available to others needs its own name and logos. The
app icons in `public/icons/` aren't under the AGPL either: keep them in unmodified copies, and
replace them in a changed version that you make available to others. How you may use the names and
logos is explained in our
[trademark policy](https://github.com/cronumstudio/.github/blob/main/TRADEMARKS.md). Other product
names mentioned here are trademarks of their respective owners.

Contributions are accepted under the
[Contributor License Agreement](https://github.com/cronumstudio/.github/blob/main/CLA.md).
