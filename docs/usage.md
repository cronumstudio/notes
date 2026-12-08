# Using Notes

A guide for the people who write in Notes. How it is built is in the [README](../README.md) and
[`CLAUDE.md`](../CLAUDE.md); how an assistant connects, in [`mcp.md`](mcp.md). The names of
buttons and menus below are those of the app in English; in Spanish, French, German or Italian
they say the same in that language.

## The screen

On the left, the sidebar: **All notes**, **Pinned**, **Shared with me** (only when someone has
shared a note with you on its own), **Today**, your notebooks and groups, and your **Tags**; at
its foot, **+** (a new notebook or group) and the **Trash**. In the middle, the list of notes with
the search field on top. On the right, the open note. On a phone the sidebar is a menu (☰), and
the list and the note are two screens.

The **+** over the list, **New note**, starts a note in the notebook you are looking at (in the
Inbox from *All notes*).
Press `/` anywhere to jump to the search.

The list's **⋯** (*More options*) sorts it by **Last changed**, **Newest** or **Title** (the
one in use ticked); pinned notes always come first. In a notebook, the same menu holds that
notebook's options.

## Notebooks and the Inbox

Notes live in notebooks, each with a name and a colour. **+ › New notebook** at the sidebar's foot
makes one. A notebook's options are in the list's **⋯** while it is open: **Edit notebook**
(name, colour, group) and **Group…** first, the order of the list, **Share…**, and **Delete
notebook** last. Only the owner of a notebook renames, shares or deletes it.

Everyone has an **Inbox**: where a note goes when no notebook is named (a new note from *All
notes*, the note of the day, what your AI writes without being told where). It always comes
first, can't be renamed, deleted, shared or put in a group; you can change its colour.

Each note has a number in its notebook (`#12`, at the foot of the note), handy for quoting it
to someone or to your AI. A note moved to another notebook gets the next number there.

Moving a note: **⋯ › Move to another notebook**, the notebook's name at the top of the note, or
drag the note from the list onto a notebook in the sidebar. The notice that follows has
**Undo**. A note of yours moved into someone else's notebook becomes theirs: Notes asks first
(**It will be Ana's**). A note of someone else's moves only among their notebooks; anywhere else
Notes offers **Take a copy**, which is yours, and the original stays where it was.

## Groups of notebooks

Groups put together the notebooks that go together: Work, Home… **+ › New group** at the
sidebar's foot makes one; one level only. Your groups are yours alone, also with notebooks
shared with you: nobody else sees them unless you share a group.

- Put a notebook in a group by dragging it there in the sidebar, with **⋯ › Group…**, or when
  you create or edit it. Drag a group by its heading to change its order.
- A group's arrow folds it (remembered on that device; the group of the notebook open stays
  open), and its name opens its menu: **Edit group**, **New notebook in** that group, **Move
  up**, **Move down**, **Share…**, **Delete group**. Deleting a group asks first: the group goes
  for good, and your own notebooks in it go to the trash with their notes.

## Writing a note

A note opens ready to write: what you read is what you edit, with no Edit or Done button. **The
first line is its title**; there is no separate title field. A note someone shared with you to
read only, or one in the trash, opens the same way but locked.

Notes are kept in Markdown, the plain text format any AI reads and writes, but you don't need
to know it: the bar above the note does it for you, and Markdown typed as such (`# `, `- `,
`[ ] `, `**bold**`) turns into its format as you write.

### The bar

| Button | What it does |
| --- | --- |
| **Undo**, **Redo** | Ctrl+Z, Ctrl+Y |
| **Bold**, **Italic**, **Strikethrough** | Ctrl+B, Ctrl+I |
| **Heading** | **Heading 1**, **Heading 2**, **Heading 3** or back to **Normal text** |
| **List**, **Numbered list**, **Checklist** | They continue on Enter |
| **Indent less**, **Indent more** | A list item one level out or in (Shift+Tab, Tab) |
| **Table** | A new table, or the options of the one you are in (below) |
| **Code** | Code inside a line; on an empty line, a block of code |
| **Link** | Ctrl+K: an **Address** (`https://…` or `mailto:…`) on the selected words, or with its own **Text**; **Remove link** takes it off |
| **Insert a picture**, **Attach a picture or PDF** | Below, under *Pictures and PDFs* |
| **Draw** | A drawing, on a sheet over the note (below, under *Drawings*); on a drawing, opens it again |

The bar always shows what is under the caret: the marks that are on and the heading's size.

### Checklists

A **Checklist** line (`- [ ]` in Markdown) has a box you tick with a click, right in the note.
In Cronum Work, a checklist line can become a task in Tasks (see *In Cronum Work*).

### Tables

Outside a table, **Table** shows a grid: choose its size (up to 6 columns by 8 rows, plus a
header row). Inside one, it offers **Row above**, **Row below**, **Column to the left**,
**Column to the right**, **Delete row**, **Delete column** and **Delete table**.

### Pasting

Text pasted keeps its format as far as Markdown has it (no underline or colours). An address
pasted over selected words makes them a link, and a web address you type becomes one. A
picture or a PDF pasted, or dropped on the note, is added as a file (below). From Word or
Excel, which copy a picture of the text along with it, the text is what gets pasted.

### Pictures and PDFs

- **Insert a picture** adds one from a file; on a phone it offers **Camera roll**, **Camera**
  or **File**. **Attach a picture or PDF** (the paperclip) takes either. Or paste or drop them.
- A picture shows on a line of its own after the paragraph you are in; a PDF goes in as a link
  with its name. Large photos are reduced to 2000 px on their long side before they go up, so
  they are quick to send and still readable. One file can be up to 15 MB.
- **Editing a picture**: click it, then the picture button: **Replace picture** puts another one
  in its place, **Delete picture** takes it out. If no other place in the note shows it, Notes
  asks whether to delete the file too (**Delete the file too?**); if you cancel, it stays in the
  note's Files.
- **⋯ › Files** lists every file the note holds, with its size and who added it, marks those the
  text doesn't show any more (*no longer in the note*), opens them, and deletes one for good,
  taking it out of the note too: the notebook's owner deletes any, anyone else only those they
  added. The owner of the notebook also sees how much storage their
  files use.
- Pictures from other websites are never loaded in a note: only the note's own files.

### Drawings

**Draw** opens a sheet over the note with a page to draw on with a finger, a mouse or a pen:
**Pen**, **Marker**, **Highlighter** and **Eraser** (tap it again to erase whole strokes), three
thicknesses and six colours, with **Undo**, **Redo** and **Erase everything**. Two fingers, a
trackpad's pinch, or Ctrl and the wheel zoom in for detail. **Done** puts the drawing in the note
as a picture, which is what everyone else, a download and your AI see. Click a drawing and press
**Draw** to change it stroke by stroke. Without a connection the drawing stays on the device and
appears at the end of its note when you are back online.

### Saving

Notes saves by itself a moment after you stop typing, and when you leave the note (Ctrl+S
saves at once). Next to the notebook's name it says **Saving…**, **Saved**, **Kept on this
device, sending…** or **Offline, kept on this device**. The foot of the note says who changed
it last and when.

## Tags

Tags are your own labels: nobody you share a notebook or a note with sees them, and you can tag
any note you can see, also in notebooks shared with you. **⋯ › Tags** opens them: write new ones
(separated by commas) under **Add tags**, or click the ones you already have to add or take them
off. A note holds up to 30.

Your tags show in the sidebar under **Tags**, with how many notes each has; a tag on a note opens
the list of notes with that tag. A tag no note out of the trash has any more leaves the sidebar and
the tags you pick from: one typed by mistake goes once you take it off, and a note you bring back
from the trash brings its tags back.

## Search

Type in the search field (or press `/`). Every word must be in the note, each also as the start
of a longer word ("meet" finds "meeting"), and accents don't matter. The best matches come
first, with the words found marked. Search looks in every note you can see, also those shared
with you; not in the trash. Escape clears it.

Filters, alone or with words:

| Filter | Finds notes… |
| --- | --- |
| `notebook:Work` | in that notebook (its name or the start of it; `notebook:inbox` for the Inbox) |
| `group:Clients` | in the notebooks of that group, yours or one shared with you |
| `tag:client` | with that tag of yours |
| `is:pinned` | that are pinned |

Use quotes for names with spaces: `notebook:"Big project"`. Without a connection, the search
looks in the notes this device has already shown.

## Pinning

**Pin**, at the top of a note, keeps it at the top of its notebook's list; press it again to
**Unpin**. **Pinned** in the sidebar gathers them all.

## Today's note

**Today** in the sidebar opens the note of the day: made in the Inbox the first time, with the
date as its title. A journal, a log of the day, things to remember. Your AI can write in it too.

## Templates

A note with nothing written yet offers templates above the text (**Start from a template:**);
the first word you write hides them. Four come built in: **Meeting minutes**, **Project brief**,
**Retrospective** and **Journal**.

To make one of your own, write a note as you want it and choose **⋯ › Save as template**. Write
`{date}` where the day it is used should go. Rename, change or delete your templates in
**Settings › Templates**; notes made from a template don't change. In Cronum Work templates are
part of Pro: on Free they aren't offered (the note of the day is in every plan).

## Earlier versions

**⋯ › Earlier versions** shows the note as it is now (**Now**) and the versions kept, with who
wrote each and when. A version is kept each time someone comes back to edit the note after a
pause of ten minutes or more, or after someone else edited it. With **Mark the changes** on, each version shows what it
changed from the one before it: what was written in green, what was taken out struck through.
**Bring this one back** restores a version; the text before it is kept as a version too.

## Conflict copies

Nothing is ever overwritten without a word. If someone changed a note while you were writing
it (or while your changes waited offline), your text is kept as a new note in the same notebook,
titled with *conflict copy* and the time, and Notes says: "This note changed elsewhere (another
device, someone else or your AI) before your change got there. Your text was kept as a copy."
**Open the copy** to compare and merge them.

## The trash

**⋯ › Move to the trash** deletes a note; the notice has **Undo**. In a notebook shared with you,
you may delete only the notes you wrote: the rest are its owner's (*This isn't yours: ask Ana to
remove it or delete it*). Deleting a notebook sends it to the trash with all its notes, without
a question: the notice has **Undo**, and restoring it brings exactly those back. Whoever you
shared a notebook, a group or a note with hears it when you delete it.

In **Trash**, at the sidebar's foot, a note opens with **Restore** and **Delete for good**; a
notebook shows with **Restore**. Its **⋯ › Empty trash** deletes everything there for good. Both
ask first, as nothing comes back from them. In Cronum Work, Free keeps the trash 90 days and Pro
until you empty it.

## Sharing

You can share a **notebook**, a **group** of notebooks or a **single note** by email, so that
another person can read it (**Read only**) or also change it (**Can edit**). Only the owner shares.
The other person doesn't need an account yet. Notes answers the same whether the address has one or
not: with an account that confirmed that address, they get the invitation (at most one email a day to
the same person from you); without one, an email to create the account, with the invitation waiting
inside. An account that has the address but hasn't confirmed it finds the invitation once it does.
Nothing is shared until they accept.

- **A notebook**: the list's **⋯ › Share…** while it is open.
- **A group**: its heading's menu, **Share…**. Whoever accepts it sees every notebook of yours in
  that group, also those you put in it later; one you move out is no longer shared that way.
  Notebooks others shared with you that you keep there are not passed on.
- **A note**: **⋯ › Share…**. Whoever accepts it sees only that note, with its files and
  versions, under **Shared with me**. It stays in your notebook.

In the dialog, write **Their email**, or pick one or several of the people you already share
with (they show as chips under the email), choose **Can edit** or **Read only**, and press
**Invite**. Under **Who has it**, change what each person may do or take it back from them; an
invitation not answered yet says **Invited, no answer yet**.

They are told by email, and the invitation waits at the top of their sidebar with **Accept** and
**No, thanks**. Notebooks shared with you show under **Shared notebooks**, groups after your own
with the owner's name, notes under **Shared with me**; what is shared carries a small mark. If
something reaches you two ways (a notebook and its group, say), the higher permission counts.
You may leave anything shared with you (**Leave this notebook**, **Leave this group**, **Leave
this note**), from the same menu, which then says **Who has it**.

**Settings › Sharing** puts it all in one place: **Shared by you**, with who has each thing and
what they may do (changed there, or **Stop sharing**), and **Shared with you**, accepted or
waiting (**Accept**, **Decline**, **Leave**).

## Public page

**⋯ › Public page**, on a note in one of your notebooks, makes a link anyone can open without an
account to read the note, always up to date; nobody can change anything from it. It shows the
note's text with its pictures, drawings and PDFs, when it last changed, and your name if you set
one; never its earlier versions, its tags, its notebook or your other notes. Turning it off stops
the link at once, and turning it on again makes a new one. The same dialog gives a code to show
the page inside a website (in Cronum Work, part of Pro). A note that passes to someone else stops
being public.

## Writing offline

Without a connection Notes keeps working: notes you have opened, your notebooks and lists are
on the device, and what you write waits there and is sent when you are back. A banner says how
many changes are waiting. If you sign out with changes still waiting, Notes warns you first,
since they would be lost.

## Downloading a note

**⋯ › Download as Markdown** saves the note as a file named after its title, which opens in any
text editor or Markdown app. It starts with a few lines about the note (title, notebook, tags,
when it was created and last changed) that Obsidian and most Markdown tools read.

- A note with only text comes as a `.md` file.
- A note with pictures or PDFs comes as a `.zip`: the `.md` file and a `files` folder with them,
  the text pointing at each one there, so the pictures show in any Markdown app.
- Without a connection only the text is downloaded: its files need one, and Notes says so.

**⋯ › Print or save as PDF** opens the browser's print dialog with the note alone, its pictures
included, on a white page. Choose *Save as PDF* there to keep it as a PDF.

To take all your notes at once, see *Your data* below.

## Installing the app

Notes is a web app you can install like any other: on a computer, with the install option of the
browser's address bar or menu (Chrome, Edge); on Android, **Install app** in the browser's menu;
on an iPhone or iPad, **Share › Add to Home Screen** in Safari. It then opens in its own window,
also without a connection. Where the system offers shortcuts, a long press on its icon offers
**New note**.

## Connecting your AI

Claude, ChatGPT or another assistant can find, read and write your notes, with the same
permissions as you. **Settings › Your AI** gives the address to paste among its connectors, lists
the **Connected applications** (and disconnects them), and makes tokens for clients that can't
sign in. Under **Instructions for your AI** it has the instruction that makes your assistant use
Notes on its own, without being asked: **Copy the instruction** and paste it once into the
assistant's own instructions, as it says where. Everything about it is in [`mcp.md`](mcp.md).

## Settings

**Settings**, in your account's menu, has the sections of your account (**Profile**, **Language
and theme**, how you sign in, **Your AI**) and Notes' own: **Templates** (when your plan has
them), **Sharing** and **Your data**.

### Your data

- **Download my data**: everything you have in Notes, in a `.zip` you can keep or take to another
  installation.
- **Import**: a copy made that way, here or elsewhere. **Check the copy** first says what it would
  bring; nothing changes until you press **Import**. **Replace what I have now** deletes what you
  have before the copy comes in.
- **Erase my data…**: everything you have in Notes goes, and your account stays.
- **Delete my account…**: your account and everything in it go after the days it tells you;
  until then it can't be used, and signing in before that date takes it back.

Both ask you to type `DELETE`. The notebooks you share pass, with every note in them, to whoever
has been in them longest.

### Bring from other apps

Notes reads another app's export in your browser and brings what it can: Google Keep (a
Takeout), Evernote (`.enex` files), Notion (its "Markdown & CSV" export, as downloaded), Apple
Notes ("Export as Markdown"), an Obsidian vault, a Bear backup (`.bear2bk`), Simplenote's
`notes.zip`, and any folder of `.md`, `.txt` or `.html` files. Each says there how to get its export.

- Choose the files, a `.zip` or a folder. Before anything comes in you see how many notes and
  notebooks would, and **What stays behind**: what Notes can't keep (links between notes keep their
  words, audio and other files their names, Notion's comments and formulas).
- Folders become notebooks, and a folder with folders inside a group of them; a Notion page with
  pages under it does the same, and each database is a notebook whose rows carry their properties
  in a small table at the top. A Notion export made without folders for subpages has no page tree:
  its pages come in one notebook, and each database's rows still come once, in its own. Pictures
  and PDFs come as the note's files.
- When your plan has no room for so many notebooks, they can all come in one, each note saying
  under its title where it was.
- Importing the same export again later brings only what is new.

## In Cronum Work

In Cronum Work, Notes is one module at `/notes/`, next to Tasks, Projects and Next, with one
account and one sign-in for all of them. What changes:

- **Settings** are one for the whole app. Notes has its group there, with **Templates**,
  **Sharing** and **Your data** (only what you have in Notes); **Your AI** holds the instruction
  of every module, Notes' among them. **Delete my account** is Cronum Work's, and takes every
  module with it. **Settings › Modules** turns Notes on or off for you.
- **Linked**, under a note's tags, shows what it is linked with in the other modules. **Link**
  adds a link: **Add to** another module (**Add to Tasks…**, say) makes something new there,
  **Link existing…** picks something that is already there.
- If you use Tasks, the bar has **Send this line to Tasks**: with the caret on a checklist line,
  it makes a task of it, linked with the note.
- Your AI connects once, to Cronum Work, and reaches Notes with the same tools, named
  `notes_…` ([`mcp.md`](mcp.md)).
- Plans: Free keeps earlier versions 7 days and the trash 90, holds up to 10 notebooks of your
  own besides the Inbox and 10 files per note, and has 50 MB for the files of every module;
  Pro keeps everything until you delete it, has no caps, 5 GB, and templates. Notes themselves
  are never capped. A copy of Notes installed on your own server has no limits unless whoever
  runs it sets them.
