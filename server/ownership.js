/**
 * Whose something is in Notes (suite-core ownership.js): made once, for
 * store.js and files.js. A notebook is its owner's, and so is every note in it and every file of
 * those notes. Whoever edits may change them but not destroy them or take them away: a note goes
 * to the trash by its owner or by whoever wrote it (`notes.created_by`), a file is deleted by its
 * owner or by whoever sent it (`note_files.user_id`), and a note moved out of its owner's
 * notebooks by someone else is a copy instead. When an owner deletes a notebook, a group or a
 * note they shared, whoever had it hears (`tellGone`), by push and by email, once a day from the
 * same person whatever was deleted (the suite's brake on those notices, one for the whole install).
 *
 * The suite's (suite.ownership), in Notes' words (the `texts` platform.js gives the suite), with
 * the suite's email, push and brake as they are when a notice goes.
 */
import { suite } from './platform.js';

export const { ownership } = suite;

/** Tells whoever had it that its owner deleted it, never failing the request that did it. */
export const tellGone = (notice) => { ownership.tellGone(notice).catch(() => {}); };
