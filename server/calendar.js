/**
 * What Notes puts on Cronum Work's calendar (suite-core calendar.js): someone's
 * daily notes, each on its day, opening at the note as its card does
 * (cards.js). Only theirs, by the same rule as the daily note itself
 * (store.js dailyNote): one they made for a day, in a notebook they still see.
 * One in the trash, by itself or with its notebook, is not that day's any more.
 *
 * On its own Notes has no calendar and none of this is called.
 */
import { all } from './platform.js';
import { VISIBLE, seenBy } from './store.js';
import { wordsFor, notebookName } from './cards.js';

/** At most this many notes a call, the earliest kept (the host asks for six weeks, a year at most). */
const LIMIT = 2000;

export const calendar = {
  /** Their daily notes from `from` to `to`, both days in (YYYY-MM-DD), by day. */
  range(user, { from, to }) {
    const t = wordsFor(user);
    const rows = all(`SELECT n.id, n.title, n.daily_date, nb.name AS nb_name, nb.is_inbox AS nb_is_inbox
      FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
      WHERE n.created_by = ? AND n.daily_date BETWEEN ? AND ? AND n.deleted_at IS NULL AND ${VISIBLE}
      ORDER BY n.daily_date, n.id LIMIT ?`, user.id, from, to, ...seenBy(user.id), LIMIT);
    return rows.map((row) => ({
      type: 'daily',
      id: row.id,
      title: row.title || t('notes.untitled'),
      start: row.daily_date,
      end: row.daily_date,
      state: 'open',
      where: notebookName({ name: row.nb_name, is_inbox: row.nb_is_inbox }, t) ?? '',
      url: `#/all/n/${row.id}`,
    }));
  },
};
