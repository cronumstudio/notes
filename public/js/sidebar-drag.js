/**
 * Arranging the sidebar by dragging, as in Tasks.
 *
 * Two things can be moved, picked up where they are —held with a finger, or
 * just dragged with a mouse—, with no grip to look for:
 *  · The groups among themselves, by their heading.
 *  · The notebooks into another group, among the notebooks there or on its
 *    heading (the way into an empty or a folded one), or out of any group; and
 *    one's own also in order. Those shared with the person keep their owner's
 *    order: they only change group, which is each person's own. The Inbox
 *    stays first and in no group. One's own dropped in a group someone else
 *    shares with one to edit becomes that group's owner's (after asking).
 *
 * The pointer is the kit's (drag.js): between two rows a dashed gap opens
 * where it would go, and the card says it in words. On release the row is put
 * there and the order and group that result go to the server; the sidebar is
 * then drawn again as the server has it. A note is dragged onto a notebook
 * from the list (views.js). Everything here can also be done from a menu:
 * "Group…" and the group's Move up / Move down.
 */
import { makeDraggable, orderAfterDrop } from '../suite/drag.js';
import { t } from '../suite/i18n.js';
import { state } from './state.js';
import { notebookName } from './views.js';

const notebookOf = (node) => state.notebooks.find((nb) => String(nb.id) === node?.dataset.notebook);
const groupOf = (id) => state.groups.find((g) => String(g.id) === String(id));
const own = (nb) => nb && !nb.owner;

/** The rows a place drops a notebook among: of a group (the person's or shared with them) or of none. */
const boxOf = (place) => (place.dataset.groupDrop !== undefined
  ? place.closest('.kit-nav-group')?.querySelector('[data-notebooks-of], [data-shared-notebooks]')
  : place.parentElement);

/** The person's own notebooks, Inbox aside, in the order the sidebar shows them. */
const ownOrder = (nav) => [...nav.querySelectorAll('[data-notebooks-of] > [data-notebook]')]
  .map(notebookOf).filter((nb) => own(nb) && !nb.is_inbox).map((nb) => nb.id);

/** A notebook, into a group or out of them, and in order among one's own. */
function dragNotebooks(nav, app) {
  function plan(node, place, zone) {
    const nb = notebookOf(node);
    if (!nb) return null;
    const box = boxOf(place);
    if (!box?.matches('[data-notebooks-of], [data-shared-notebooks]')) return null;
    const key = box.dataset.notebooksOf ?? box.dataset.sharedNotebooks;
    // One's own notebooks out of the groups are drawn under Notebooks, the others' under Shared with me.
    if (key === 'shared' && own(nb)) return { verdict: { ok: false, text: t('sidebar.ownInShared') } };
    const group = key && key !== 'shared' ? groupOf(key) : null;
    const groupId = group?.id ?? null;
    const moves = groupId !== (nb.group_id ?? null);
    const into = group ? t('sidebar.toGroup', { name: group.name }) : t('sidebar.out');
    // Someone else's group: shared to edit, one's own notebook goes into it and becomes its owner's.
    if (group?.shared_with_me) {
      if (!moves) return { verdict: { ok: false, text: t('sidebar.groupHere', { name: group.name }) } };
      if (group.role !== 'edit') return { verdict: { ok: false, text: t('sidebar.groupReadOnly') } };
      if (!own(nb)) return { verdict: { ok: false, text: t('sidebar.notYoursToGive') } };
      return { verdict: { ok: true, text: into, detail: t('sidebar.givesTo', { name: group.owner?.name || '' }) }, groupId };
    }
    if (zone === 'whole') {
      return moves
        ? { verdict: { ok: true, text: into }, groupId }
        : { verdict: { ok: false, text: group ? t('sidebar.groupHere', { name: group.name }) : t('sidebar.alreadyOut') } };
    }
    const target = notebookOf(place);
    if (target?.is_inbox && zone === 'before') return { verdict: { ok: false, text: t('sidebar.inboxFirst') } };
    // In the order of one's own as the sidebar would show them with it there.
    const ids = ownOrder(nav);
    const order = target.is_inbox ? [nb.id, ...ids.filter((id) => id !== nb.id)] : orderAfterDrop(ids, nb.id, target.id, zone);
    const changed = order && order.some((id, i) => id !== ids[i]);
    if (!moves && !changed) return { verdict: { ok: false, text: t('sidebar.unchanged') } };
    const where = t(zone === 'before' ? 'kit.dropBefore' : 'kit.dropAfter', { name: notebookName(target) });
    return { verdict: { ok: true, text: where, detail: moves ? into : '' }, groupId, order: changed ? order : null };
  }

  return makeDraggable(nav, {
    items: '[data-notebooks-of] > [data-notebook]',
    targets: '[data-notebooks-of] > [data-notebook], [data-shared-notebooks] > [data-notebook], [data-group-drop]',
    // The Inbox stays where it is: first, in no group.
    canDrag: (node) => Boolean(notebookOf(node)) && !notebookOf(node).is_inbox,
    // Among one's own, in front of one or behind it; on someone else's, into its group.
    zones: (place, node) => (place.dataset.notebook && own(notebookOf(place)) && own(notebookOf(node)) ? 'between' : 'whole'),
    label: (node) => notebookName(notebookOf(node)),
    check: (node, place, { zone }) => plan(node, place, zone)?.verdict || null,
    onDrop: (node, place, { zone }) => {
      const move = plan(node, place, zone);
      if (!move?.verdict.ok) return;
      const box = boxOf(place);
      if (zone === 'before') place.before(node);
      else if (zone === 'after') place.after(node);
      else box.append(node);
      box.querySelector('.kit-nav-group__empty')?.remove();
      app.placeNotebook(notebookOf(node), { groupId: move.groupId, order: move.order });
    },
  });
}

/** A group, by its heading, among the others. */
function dragGroups(nav, app) {
  const groupOfNode = (node) => groupOf(node.dataset.group);
  const ids = () => [...nav.querySelectorAll('.kit-nav-group[data-group]')].map((node) => Number(node.dataset.group));
  function plan(node, place, zone) {
    const order = orderAfterDrop(ids(), Number(node.dataset.group), Number(place.dataset.group), zone);
    if (!order) return { verdict: { ok: false, text: t('sidebar.unchanged') } };
    const where = t(zone === 'before' ? 'kit.dropBefore' : 'kit.dropAfter', { name: groupOfNode(place)?.name || '' });
    return { verdict: { ok: true, text: where }, order };
  }
  return makeDraggable(nav, {
    items: '.kit-nav-group[data-group]',
    // By its heading: its notebooks are picked up on their own.
    skip: '.kit-nav-group__body',
    targets: '.kit-nav-group[data-group]',
    zones: 'between',
    label: (node) => groupOfNode(node)?.name || '',
    check: (node, place, { zone }) => plan(node, place, zone)?.verdict || null,
    onDrop: (node, place, { zone }) => {
      const move = plan(node, place, zone);
      if (!move?.verdict.ok) return;
      if (zone === 'before') place.before(node);
      else place.after(node);
      app.orderGroups(move.order);
    },
  });
}

/** Both drags on the sidebar, once: its rows are found when the pointer goes down, however often it is drawn. */
export function initSidebarDrag(nav, app) {
  const drags = [dragNotebooks(nav, app), dragGroups(nav, app)];
  return { destroy: () => drags.forEach((drag) => drag.destroy()) };
}
