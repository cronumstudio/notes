/**
 * What Notes left in its queue on this device when it was taken off the page (its window closed in
 * Cronum Work, or put away by the shell to open another), sent without Notes on the page: from the
 * last save of its editor on closing, and when the shell asks for the copy to be brought up to date
 * (state.js flush and refreshCopy). It waited until Notes was opened again on this device, often
 * as a conflict copy by then.
 *
 * What goes cleanly goes, in order, through the kit's `sendWhileAway` (outbox.js): a note made
 * offline too, whose provisional id the kit swaps in the stored queue and `onCreated` everywhere else
 * this device keeps it (state.js madeReal). It waited for Notes as well, and a note written on a
 * phone that then went to another module stayed off the server for days.
 * A drawing kept on the device (its picture goes through Notes' own queue) or an answer that isn't a
 * plain yes (a conflict, a refusal) stops it, and that change and the rest wait for Notes' own queue
 * to settle them with the person in front: the conflict copy, the notice. Under the kit's lock, so a
 * tab sending the same queue isn't doubled; each change carries its own key, so one sent twice is
 * done once anyway.
 */

import { isDrawing } from './kept-drawings.js';

/**
 * @param {object} options
 * @param {Function} options.sendAway the kit's `sendWhileAway` (outbox.js), given by state.js: this file
 *                                    needs nothing of the page, and the test runs it with the kit's own
 * @param {object} options.local      the device's store (suite local.js): its `outbox`
 * @param {*} options.owner           who is signed in (a change of anyone else's, or nobody known, waits)
 * @param {Function} options.write    (method, path, body, { key }) → the answer (suite api.js write)
 * @param {Function} [options.onCreated] ({ op, tempId, id, answer }) → a note made offline has its real id
 * @param {object} [options.locks]    navigator.locks
 * @param {Function} [options.online]
 * @param {string} [options.lockName] the kit's outbox lock
 * → true when nothing is left waiting.
 */
export async function sendLeftBehind({ sendAway, local, owner, write, onCreated, locks, online, lockName }) {
  const report = await sendAway({
    local, owner, onCreated, locks, online, lockName,
    send: (op) => write(op.method, op.path, op.body, { key: op.id }),
    skip: isDrawing,
  });
  return report.left === 0;
}
