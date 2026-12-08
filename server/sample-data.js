/**
 * Notes' part of Cronum Work's sample data (suite-core sample-data.js, a module's `sampleData`):
 * an example to try the app or record it without typing anything, and, when asked, taken away
 * again. There are two, each a story (`STORIES`), made by the same code:
 *
 * - `cafe`: someone opening a small café; its notebook holds the meeting with the architect, the
 *   coffee tasting, the ideas for social media and the menu.
 * - `app`: a small team shipping version 1.0 of a habit app; its notebook holds what goes in the
 *   1.0, the ideas for the launch, the meeting with the beta testers and the release notes.
 *
 * What a story makes, in the person's language (`sample.<story>.*` in public/i18n, never written
 * here):
 *
 * - a notebook of its own (an icon, a colour of the kit's), made whatever the plan's notebooks.max
 *   says, as the example has to fit any account;
 * - four notes in it, written over the past days so the list looks lived in and the evening's
 *   summary (day.js) doesn't say they were all written today, the first one pinned in the app's
 *   story, the last in the café's. Each a heading, lists, bold and, some, a checklist with boxes
 *   ticked, written as the editor writes them (public/js/editor.js), so opening one or ticking a
 *   box rewrites nothing else of it;
 * - a tag on each: the person's own, made when they have none of that name. One they had is only
 *   used, and stays theirs.
 *
 * Its anchors, for the host to link with the other modules' things of the same part in the story,
 * each a note.
 *
 * Taking it away deletes all of it for good, never through the trash, also what the person changed
 * or added in it (Settings says so before): the notebook with everything in it, their own notes
 * too, in the trash or not; each of its notes wherever it is now in their notebooks, moved to
 * another of theirs too; and each tag it made, once no note left carries it. What hangs from a note
 * goes with it (versions, files, tag links, search rows: store.js eraseNotes, as purgeNote). Whoever
 * the person shared it with hears it gone as when they delete it themselves. Nothing else of theirs
 * is touched. What became someone else's stays theirs (ownership.js): a note the person moved into
 * another's notebook, the notebook put in a group of another's.
 *
 * Both synchronous: the host runs each in a transaction of its own, in the person's zone
 * (`inZoneOf`), so the days are theirs. On its own Notes has no sample data and none of this is
 * called.
 */
import { get, all, run } from './platform.js';
import { createNotebook, createNote, eraseNotes, eraseNotebook } from './store.js';
import { publishPersonal } from './events.js';
import { translator } from './i18n.js';
import { addDays, currentZone, dayStart } from './suite/time.js';
import { kitColor } from './suite/web/palette.js';

/**
 * The stories: each one's notebook (its name's key, an icon, a colour of the kit's, and when it was
 * made) and its notes, in the order they were written (so their #numbers follow it): each with its
 * text's key, its tag's, its anchor, and when it was written. A time is days before `today`, at
 * hours and minutes of that day.
 */
export const STORIES = {
  cafe: {
    notebook: { name: 'sample.cafe.notebook', icon: '☕', color: 'brown', daysAgo: 6, at: [9, 10] },
    notes: [
      { body: 'sample.cafe.note.meeting', tag: 'sample.cafe.tag.works', anchor: 'works', daysAgo: 6, at: [11, 40] },
      { body: 'sample.cafe.note.tasting', tag: 'sample.cafe.tag.suppliers', anchor: 'coffee', daysAgo: 4, at: [17, 20] },
      { body: 'sample.cafe.note.social', tag: 'sample.cafe.tag.brand', anchor: 'social', daysAgo: 2, at: [13, 15] },
      { body: 'sample.cafe.note.menu', tag: 'sample.cafe.tag.menu', anchor: 'menu', daysAgo: 1, at: [18, 40], pinned: true },
    ],
  },
  app: {
    notebook: { name: 'sample.app.notebook', icon: '📱', color: 'blue', daysAgo: 10, at: [9, 30] },
    notes: [
      { body: 'sample.app.note.scope', tag: 'sample.app.tag.product', anchor: 'scope', daysAgo: 10, at: [10, 15], pinned: true },
      { body: 'sample.app.note.ideas', tag: 'sample.app.tag.marketing', anchor: 'launch', daysAgo: 5, at: [16, 30] },
      { body: 'sample.app.note.betaMeeting', tag: 'sample.app.tag.beta', anchor: 'beta', daysAgo: 2, at: [12, 45] },
      { body: 'sample.app.note.releaseNotes', tag: 'sample.app.tag.launch', anchor: 'release-notes', daysAgo: 1, at: [18, 10] },
    ],
  },
};

/** An instant `daysAgo` days before `today`, at `hours:minutes` of that day in the person's zone. */
const when = (today, daysAgo, [hours, minutes]) =>
  new Date(dayStart(currentZone(), addDays(today, -daysAgo)) + (hours * 60 + minutes) * 60_000).toISOString();

/** The host's ids are strings; a row's is a number. */
const rowId = (id) => {
  const number = Number(id);
  return Number.isInteger(number) && number > 0 ? number : null;
};

export const sampleData = {
  /** The story `example` in `locale`, its dates around `today` (YYYY-MM-DD, the person's). */
  seed({ userId, locale, today, example }) {
    if (!Object.hasOwn(STORIES, String(example))) throw new TypeError(`no example called ${example}`);
    const story = STORIES[example];
    const t = translator(locale);
    const tagsBefore = new Set(all('SELECT id FROM tags WHERE user_id = ?', userId).map((tag) => tag.id));
    const notebook = createNotebook(userId, {
      name: t(story.notebook.name), icon: story.notebook.icon, color: kitColor(story.notebook.color).hex,
    }, { capped: false });
    const items = [{ type: 'notebook', id: notebook.id }];
    const anchors = {};
    const made = new Set();
    let last = null;
    for (const spec of story.notes) {
      const note = createNote(userId, { notebookId: notebook.id, body: t(spec.body), pinned: Boolean(spec.pinned), tags: [t(spec.tag)] });
      // Written then, and not touched since: made and last saved at the same time.
      last = when(today, spec.daysAgo, spec.at);
      run('UPDATE notes SET created_at = ?, updated_at = ? WHERE id = ?', last, last, note.id);
      items.push({ type: 'note', id: note.id });
      anchors[spec.anchor] = { type: 'note', id: note.id };
      // A tag of that name they had is theirs and stays: only one made here is the example's.
      for (const tag of note.tags) if (!tagsBefore.has(tag.id)) made.add(tag.id);
    }
    run('UPDATE notebooks SET created_at = ?, updated_at = ? WHERE id = ?',
      when(today, story.notebook.daysAgo, story.notebook.at), last, notebook.id);
    for (const id of made) items.push({ type: 'tag', id });
    // The notes' tags were set without a notice of their own (createNote): the sidebar's list hears it once.
    publishPersonal(userId, 'tags');
    return { items, anchors };
  },

  /** All of what the seed made goes for good, with whatever the person put in its notebook. */
  remove({ userId, items = [] }) {
    const removed = [];
    const asked = (type) => items.filter((item) => item?.type === type && rowId(item.id));
    const gone = (item) => removed.push({ type: item.type, id: item.id });
    // The notebook first, with everything in it, the person's own notes and the trash included.
    for (const item of asked('notebook')) {
      const notebook = get('SELECT id, owner_id FROM notebooks WHERE id = ?', rowId(item.id));
      // A notebook put in a group of someone else's became theirs (ownership.js): not the person's to empty.
      if (notebook && notebook.owner_id !== userId) continue;
      if (notebook) eraseNotebook(userId, notebook.id);
      gone(item);
    }
    // Then each of its notes still somewhere else among the person's notebooks, where they moved it.
    const notes = [];
    for (const item of asked('note')) {
      const note = get('SELECT n.*, nb.owner_id FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE n.id = ?', rowId(item.id));
      if (note && note.owner_id !== userId) continue;
      if (note) notes.push(note);
      gone(item);
    }
    eraseNotes(userId, notes);
    // Its tags, once no note left carries them: one the person put on a note of their own stays theirs.
    for (const item of asked('tag')) {
      const tag = get('SELECT id, user_id FROM tags WHERE id = ?', rowId(item.id));
      if (tag && (tag.user_id !== userId || get('SELECT 1 AS x FROM note_tags WHERE tag_id = ? LIMIT 1', tag.id))) continue;
      if (tag) run('DELETE FROM tags WHERE id = ?', tag.id);
      gone(item);
    }
    publishPersonal(userId, 'tags');
    return { removed };
  },
};
