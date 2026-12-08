/**
 * What Notes gives Cronum Work's daily summary (suite-core, a module's `day`: the host's Today page
 * and its morning and evening notices).
 *
 * - No `agenda`: a note has no date to do anything by (a daily note's date is the day it is about,
 *   not a deadline). Without one, Notes isn't in the morning's notice nor offered among its modules
 *   in Settings › Daily summary.
 * - `done`: the notes someone wrote on a day, latest first: made by them or with their words saved
 *   in it that day, each once, at the last time they wrote in it that day, opening at the note as
 *   its card and the calendar do.
 *
 * Who wrote, as Notes keeps it: `created_by` and `created_at` say who made a note and when;
 * `updated_by` and `updated_at`, who saved its text last; and each version kept (note_versions,
 * kept when an editing session ends: someone else starts writing in it, or ten minutes pass) says
 * whose that text was and when they saved it last (`edited_by`, `created_at`). So a shared note
 * someone else wrote in today is theirs today, not its owner's, unless the owner wrote in it too.
 * Moving, pinning or tagging a note writes nothing in it.
 *
 * Not a note in the trash, by itself or with its notebook, nor one the person no longer sees; not
 * an empty one, nor a daily note nobody has written in since it was made (asking for a day's note
 * makes it, its date as its first line: that is not writing).
 *
 * The day is the person's: the host calls this inside `inZoneOf(user, …)`, and a time counts on
 * the day when it falls between the first instant of that day in their zone and the first of the
 * next one.
 *
 * On its own Notes has no daily summary and none of this is called.
 */
import { all } from './platform.js';
import { NOTE_VISIBLE, noteSeenBy, REACHABLE_NOTES, reachableBy } from './store.js';
import { wordsFor, notebookName } from './cards.js';
import { isDay } from './templates.js';
import { currentZone, daySpan } from './suite/time.js';

/** The most notes a day gives: the latest written (the host shows a day, not an archive). */
export const DAY_MAX = 200;

const latest = (a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.id - a.id);

export const day = {
  /** The notes `user` wrote on `day` (YYYY-MM-DD, their zone), latest first. */
  done(user, { day: date } = {}) {
    if (!user?.id || !isDay(date)) return [];
    const { from, to } = daySpan(currentZone(), date);
    const me = user.id;
    // Among the notes they reach (by owner and person, then by notebook and last save): whoever
    // wrote in one that day saved it at or after the day's start, so its last save is too.
    const rows = all(`SELECT n.id, n.title, n.created_by, n.created_at, n.updated_by, n.updated_at,
        nb.name AS nb_name, nb.is_inbox AS nb_is_inbox,
        (SELECT MAX(v.created_at) FROM note_versions v
          WHERE v.note_id = n.id AND v.edited_by = ? AND v.created_at >= ? AND v.created_at < ?) AS kept_at
      FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
      WHERE n.id IN (${REACHABLE_NOTES}) AND ${NOTE_VISIBLE} AND n.deleted_at IS NULL AND n.updated_at >= ?
        AND trim(n.body) <> '' AND NOT (n.daily_date IS NOT NULL AND n.version = 1)
        AND ((n.created_by = ? AND n.created_at >= ? AND n.created_at < ?)
          OR (n.updated_by = ? AND n.updated_at < ?)
          OR EXISTS (SELECT 1 FROM note_versions v
            WHERE v.note_id = n.id AND v.edited_by = ? AND v.created_at >= ? AND v.created_at < ?))`,
    me, from, to, ...reachableBy(me), ...noteSeenBy(me), from, me, from, to, me, to, me, from, to);
    const t = wordsFor(user);
    const inDay = (at) => at >= from && at < to;
    return rows.map((row) => {
      const times = [
        row.created_by === me && inDay(row.created_at) ? row.created_at : null,
        row.updated_by === me && inDay(row.updated_at) ? row.updated_at : null,
        row.kept_at,
      ].filter(Boolean).sort();
      return {
        type: 'note',
        id: row.id,
        title: row.title || t('notes.untitled'),
        at: new Date(times.at(-1)).toISOString(),
        where: notebookName({ name: row.nb_name, is_inbox: row.nb_is_inbox }, t) ?? '',
        url: `#/all/n/${row.id}`,
        kind: 'written',
      };
    }).sort(latest).slice(0, DAY_MAX);
  },
};
