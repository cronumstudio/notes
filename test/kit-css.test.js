/**
 * What Notes drew for itself and the kit has now (suite-core 0.176.0): the colour swatches of a
 * notebook or a group, and the Clean look's sidebar. Since 0.93.0 (suite-core 0.247.0, the same in
 * every module) the sidebar's groups and its foot, the floating +, and a view's «…»; since 0.94.1
 * (suite-core 0.249.0) the search's word and its «/». Notes' sheet and code keep only what is their own.
 *
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
// place.js is the kit's createPlace, which it imports from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';

const read = (...parts) => fs.readFileSync(new URL(`../${parts.join('/')}`, import.meta.url), 'utf8');

/** A menu's items as the kit's menu() shows them: no falsy one, no separator with nothing to separate. */
function tidy(items) {
  const kept = [];
  for (const item of items) {
    if (!item || (item === 'separator' && (!kept.length || kept.at(-1) === 'separator'))) continue;
    kept.push(item);
  }
  if (kept.at(-1) === 'separator') kept.pop();
  return kept.map((item) => (item === 'separator' ? '—' : `${item.label}${item.current ? ' ✓' : ''}${item.danger ? ' (danger)' : ''}`));
}

test('the colour swatches are the kit\'s: its palette and its picker, as in every module', () => {
  const dialogs = read('public', 'js', 'dialogs.js');
  assert.match(dialogs, /import \{ colorPicker \} from '\.\.\/suite\/pickers\.js';/);
  assert.match(dialogs, /const colorChoice = \(initial\) => colorPicker\(\{ value: initial, label: t\('notebooks\.color'\) \}\);/);
  assert.doesNotMatch(dialogs, /NOTEBOOK_COLORS|class: 'kit-swatch'/, 'no palette of its own');
  const kit = read('server', 'suite', 'web', 'kit.css');
  assert.match(kit, /\.kit-swatch:is\(\[aria-pressed="true"\], \[aria-checked="true"\], \.kit-swatch--on\) \{/);
  assert.doesNotMatch(read('public', 'css', 'app.css'), /color-choice/);
});

test('the Clean sidebar is the kit\'s, not repeated here', () => {
  const css = read('public', 'css', 'app.css');
  assert.doesNotMatch(css, /\.kit-nav__item/);
  const kit = read('server', 'suite', 'web', 'kit.css');
  assert.match(kit, /:root\[data-look="clean"\] \.kit-nav__item \{ min-height: 40px; padding-block: 8px; font-size: var\(--look-callout\); \}/);
  assert.match(kit, /:root\[data-look="clean"\] \.kit-nav__item\[aria-current="page"\] \{ font-weight: 500; \}/);
});

test('a group of notebooks is the kit\'s navGroup: its name opens its menu, it has no + of its own, and it is dragged by the kit\'s classes', () => {
  const views = read('public', 'js', 'views.js');
  const from = views.indexOf('function groupBlock(');
  const block = views.slice(from, views.indexOf('\n}\n', from));
  assert.match(block, /return navGroup\(\{/);
  assert.match(block, /onName: \(event, name\) => app\.groupMenu\(name, group\)/);
  // Folded on each device as before, and open while the notebook open is in it.
  assert.match(views, /const FOLDED_KEY = 'notes\.groups\.folded';/);
  assert.match(block, /open: !foldedGroups\(\)\.has\(group\.id\)/);
  assert.match(block, /onToggle: \(open\) => setFolded\(group\.id, !open\)/);
  assert.match(block, /keep: state\.route\.view === 'notebook' && notebooks\.some\(\(nb\) => nb\.id === state\.route\.id\)/);
  // Where a notebook is dropped, and what picks a group up (one shared with the person isn't).
  assert.match(block, /data: theirs \? null : \{ group: group\.id \}/);
  assert.match(block, /headData: \{ groupDrop: group\.id \}/);
  assert.match(block, /bodyData: theirs \? \{ sharedNotebooks: group\.id \} : \{ notebooksOf: group\.id \}/);
  // A notebook in a group is made from its menu only.
  assert.doesNotMatch(views, /\{ groupId: group\.id \}|nav-group__add/);
  assert.match(read('public', 'js', 'main.js'), /\{ label: t\('groups\.newNotebookIn', \{ name: group\.name \}\), iconName: 'plus', onClick: \(\) => app\.newNotebook\(\{ groupId: group\.id \}\) \}/);
  const drag = read('public', 'js', 'sidebar-drag.js');
  assert.match(drag, /items: '\.kit-nav-group\[data-group\]',\n\s*\/\/[^\n]*\n\s*skip: '\.kit-nav-group__body',\n\s*targets: '\.kit-nav-group\[data-group\]',/);
  assert.match(drag, /place\.closest\('\.kit-nav-group'\)/);
  assert.match(drag, /box\.querySelector\('\.kit-nav-group__empty'\)/);
  assert.doesNotMatch(drag, /\.nav-group/);
  // The group's look is the kit's, the Clean one's too: Notes styles only what it puts after the name.
  const css = read('public', 'css', 'app.css');
  assert.doesNotMatch(css, /\.nav-group|\.nav-gap/);
  assert.doesNotMatch(css, /:root\[data-look="clean"\][^{]*nav-group/);
  // A shared group's mark is the kit's one (sharedMark), placed after the name by kit.css.
  assert.match(block, /extra: \[group\.shared \? sharedMark\(\) : null,/);
  assert.doesNotMatch(css, /\.nav-shared/);
  const kit = read('server', 'suite', 'web', 'kit.css');
  assert.match(kit, /^\.kit-nav-group__name > \.kit-nav__shared \{ position: static; flex: none; \}$/m);
  assert.match(kit, /^\.kit-nav-group__head \{/m);
  assert.match(kit, /^:root\[data-look="clean"\] \.kit-nav-group__head \{/m);
});

test('a group\'s menu goes in every module\'s order: edit, a notebook in it, its place, share, and delete or leave last', () => {
  const main = read('public', 'js', 'main.js');
  const from = main.indexOf('  groupMenu(anchor, group) {');
  const source = main.slice(from, main.indexOf('\n  },\n', from));
  const groupMenu = new Function('menu', 't', 'ownGroups', 'app', `return ({ ${source}\n  } }).groupMenu;`);
  const shown = (group, own = [group]) => {
    let items = [];
    groupMenu((anchor, list) => { items = list; }, (key, vars) => (vars?.name ? `${key}:${vars.name}` : key), () => own, {})(null, group);
    return tidy(items);
  };
  const home = { id: 1, name: 'Home' };
  const work = { id: 2, name: 'Work' };
  assert.deepEqual(shown(home), ['kit.group.edit', 'groups.newNotebookIn:Home', 'kit.share.action', '—', 'kit.group.delete (danger)']);
  assert.deepEqual(shown(work, [home, work, { id: 3 }]),
    ['kit.group.edit', 'groups.newNotebookIn:Work', 'kit.moveUp', 'kit.moveDown', 'kit.share.action', '—', 'kit.group.delete (danger)']);
  assert.deepEqual(shown({ id: 4, name: 'From Eva', shared_with_me: true }), ['kit.share.people', '—', 'groups.leave (danger)']);
});

test('nothing is made among the sidebar\'s entries: a note with the floating +, a notebook or a group at the sidebar\'s foot', () => {
  const main = read('public', 'js', 'main.js');
  const shell = main.slice(main.indexOf('  shell = createShell({'), main.indexOf('\n  });\n', main.indexOf('  shell = createShell({')));
  assert.match(shell, /create: \{ label: t\('notes\.new'\), onClick: \(\) => app\.create\(\) \},/);
  assert.match(shell, /foot: \{\n\s*create: \{\n\s*items: \(\) => \[\n\s*\{ label: t\('notebooks\.new'\), iconName: 'book', onClick: \(\) => app\.newNotebook\(\) \},\n\s*\{ label: t\('kit\.group\.new'\), iconName: 'folder', onClick: \(\) => app\.newGroup\(\) \},\n\s*\],/);
  const views = read('public', 'js', 'views.js');
  assert.doesNotMatch(views, /app\.newNotebook|app\.newGroup/);
  // The floating + is over the list at every width: room for it under the last row. The rows' box
  // starts at the margin, as every module's, not their text 12 px out of it.
  assert.match(read('public', 'css', 'app.css'), /^\.note-list \{ padding: 6px var\(--look-gutter\) 96px; \}$/m);
});

test('the list\'s "…" is the kit\'s, in every module\'s order: the notebook\'s settings, the order (the one in use ticked), sharing, and deleting it last', () => {
  const views = read('public', 'js', 'views.js');
  assert.match(views, /import \{[^}]*\bmoreButton\b[^}]*\} from '\.\.\/suite\/ui\.js';/);
  // Named as every module's "…", the kit's "More options" (kit.more).
  assert.match(views, /actions\.append\(moreButton\(listOptions\)\);/);
  for (const lang of ['en', 'es', 'fr', 'de', 'it']) {
    assert.equal(JSON.parse(read('public', 'i18n', `${lang}.json`))['list.options'], undefined, `${lang}: no name of its own`);
  }
  // A notebook's options are one function (notebookOptions), its «…»'s and its sidebar entry's menu's.
  assert.match(views, /function listOptions\(\) \{\n\s*const \{ view, id \} = state\.route;\n\s*return notebookOptions\(app, view === 'notebook' \? state\.notebooks\.find\(\(nb\) => nb\.id === id\) : null\);/);
  assert.match(views, /menu: \(\) => notebookOptions\(app, nb\),/);
  const from = views.indexOf('export function notebookOptions(app, notebook) {');
  const source = views.slice(from, views.indexOf('\n}\n', from) + 2).replace('export ', '');
  const options = (state) => new Function('state', 't', `${source}\nreturn notebookOptions;`)(state, (key) => key);
  const shown = (route, notebooks = [], sort) => {
    const notebook = route.view === 'notebook' ? notebooks.find((nb) => nb.id === route.id) : null;
    return tidy(options({ route, notebooks, user: { prefs: { sort } } })({}, notebook));
  };
  const order = ['sort.updated ✓', 'sort.created', 'sort.title'];
  assert.deepEqual(shown({ view: 'all' }), order);
  assert.deepEqual(shown({ view: 'pinned' }, [], 'title'), ['sort.updated', 'sort.created', 'sort.title ✓']);
  assert.deepEqual(shown({ view: 'notebook', id: 3 }, [{ id: 3, role: 'owner' }]),
    ['notebooks.edit', 'groups.choose', '—', ...order, '—', 'kit.share.action', '—', 'notebooks.delete (danger)']);
  // The Inbox: edited, never put in a group, shared or deleted.
  assert.deepEqual(shown({ view: 'notebook', id: 1 }, [{ id: 1, role: 'owner', is_inbox: 1 }]), ['notebooks.edit', '—', ...order]);
  // Shared with the person: its group (each person's own) and who has it.
  assert.deepEqual(shown({ view: 'notebook', id: 5 }, [{ id: 5, role: 'edit' }]), ['groups.choose', '—', ...order, '—', 'kit.share.people']);
  // Its sidebar entry's menu while another view is open: the same, without the order of the list in sight.
  assert.deepEqual(tidy(options({ route: { view: 'all' }, user: { prefs: {} } })({}, { id: 3, role: 'owner' })),
    ['notebooks.edit', 'groups.choose', '—', 'kit.share.action', '—', 'notebooks.delete (danger)']);
});

/** A function of views.js nested in another (two spaces in), from its head to its closing line. */
function nested(views, head) {
  const from = views.indexOf(`  function ${head}`);
  assert.ok(from > 0, head);
  return `${views.slice(from, views.indexOf('\n  }\n', from))}\n  }`;
}

test('the search is every module\'s: the kit\'s "Search" in it, Notes\' words its name, and «/» the kit\'s, said nowhere', () => {
  const main = read('public', 'js', 'main.js');
  // Told by the kit as every module's search is (onSearch: a moment after the last key, at once with Enter).
  assert.match(main, /search: \{ label: t\('search\.label'\), onSearch: \(text\) => list\?\.search\(text\) \},/);
  assert.match(main, /onNew: \(\) => app\.create\(\),/, '«n», the kit\'s: a new note');
  assert.doesNotMatch(main, /search\.placeholder|ev\.key === '\/'/, 'no words of its own in it, nor a «/» of its own');
  for (const lang of ['es', 'en', 'fr', 'de', 'it']) {
    const catalog = JSON.parse(read('public', 'i18n', `${lang}.json`));
    assert.equal(catalog['search.placeholder'], undefined, lang);
    assert.ok(Object.values(catalog).every((text) => !String(text).includes('( / )')), `${lang}: «/» is said nowhere`);
  }
});

test('a note\'s detail is every module\'s: ← or ×, which Escape is too, its notebook, its pin and one "…", the kit\'s', async () => {
  const views = read('public', 'js', 'views.js');
  const main = read('public', 'js', 'main.js');
  // The kit's head: the notebook and the save state first, then the pin where it was and the kit's «…».
  assert.match(views, /lead: \[notebookButton, canEdit \? saving\.node : null\],\n\s*actions: \[canEdit \? pinButton : null, moreButton\(noteOptions\)\],/);
  // No "…" made by hand, nor its word: the kit's says "More options".
  assert.doesNotMatch(views, /const moreButton =|notes\.more|\bmenu\(/);
  for (const lang of ['en', 'es', 'fr', 'de', 'it']) {
    assert.equal(JSON.parse(read('public', 'i18n', `${lang}.json`))['notes.more'], undefined, `${lang}: notes.more`);
  }
  // ← on a phone, × beside the list (the kit's), and Escape all close it the same way, to the list or
  // the blank of no note; Escape with the focus on nothing only while Notes' window is in front.
  const shell = main.slice(main.indexOf('  shell = createShell({'), main.indexOf('\n  });\n', main.indexOf('  shell = createShell({')));
  assert.match(shell, /onBack: \(\) => app\.closeNote\(\),\n\s*active: \(\) => place\.active,/);
  // place.active: always Notes' on its own page; in a window, what the shell says of it, nothing said being no.
  const { place, placeIn } = await import('../public/js/place.js');
  placeIn(null, null, null);
  assert.equal(place.active, true);
  for (const [said, active] of [[true, true], [false, false], [undefined, false], [null, false]]) {
    placeIn({ route: () => '', navigate() {}, onRoute() {}, active: () => said }, {}, null);
    assert.equal(place.active, active, `the shell said ${said}`);
  }
  placeIn(null, null, null);
  assert.match(main, /if \(!id\) \{\n\s*current = null;\n\s*renderNoNote\(shell, app\);\n\s*shell\.showList\(\);/);
  // None of Notes' own: the kit's, which leaves the editor's Escape alone.
  assert.doesNotMatch(main + views, /'Escape'|kit-head__close/);
});

test('a note\'s "…" goes in every module\'s order: its own actions, share, public page, and the trash last, in red', () => {
  const views = read('public', 'js', 'views.js');
  const noteOptions = new Function('note', 'trashed', 'canMove', 'canTrash', 'state', 't', 'app', 'isTempId', 'printable',
    'mayTrash', 'tellNotYours', 'ownerNameOf', 'notebookOf',
    `${nested(views, 'noteOptions() {')}\nreturn noteOptions;`);
  const asked = [];
  const told = [];
  const app = new Proxy({}, { get: (_, name) => (note) => asked.push([name, note.id]) });
  const isTempId = (id) => typeof id === 'string' && id.startsWith('tmp-');
  const state = { user: { id: 7 } };
  // The page's own (views.js, at the top level): whether it is theirs to trash, and whose it is.
  const mayTrash = new Function('isTempId', 'state', `return ${views.match(/^const mayTrash = ([^\n]+);$/m)[1]};`)(isTempId, state);
  const ownerNameOf = new Function(`return ${views.match(/^const ownerNameOf = ([^\n]+);$/m)[1]};`)();
  const items = (note, { canMove = false, canTrash = false, templates = true, print = true, nb = null } = {}) => noteOptions(
    note, Boolean(note.deleted_at), canMove, canTrash, { ...state, templatesAllowed: templates }, (key) => key, app,
    isTempId, () => print, mayTrash, (owner) => told.push(owner), ownerNameOf, () => nb)();
  const shown = (...args) => tidy(items(...args));
  const own = ['notes.tags', 'notes.move', 'notes.history', 'files.title', 'notes.download', 'notes.print', 'templates.save'];
  // Its notebook's owner: everything, the trash last.
  assert.deepEqual(shown({ id: 1, role: 'owner' }, { canMove: true, canTrash: true }),
    [...own, 'kit.share.action', 'kit.public.action', '—', 'notes.delete (danger)']);
  // Written by the person in a notebook they edit: no sharing, theirs to trash.
  assert.deepEqual(shown({ id: 2, role: 'edit' }, { canMove: true, canTrash: true }), [...own, '—', 'notes.delete (danger)']);
  // Shared with them on its own: who has it, never moved out of its owner's notebook, but a copy of
  // it taken into one of theirs.
  assert.deepEqual(shown({ id: 3, role: 'edit', owner: { name: 'Eva' } }),
    ['notes.tags', 'notes.takeCopy', ...own.slice(2), 'kit.share.people']);
  assert.deepEqual(shown({ id: 3, role: 'view', owner: { name: 'Eva' } }), ['notes.tags', 'notes.takeCopy', ...own.slice(2), 'kit.share.people'],
    'only to read too');
  // Someone else's note where they edit: the trash is there, and says whom to ask.
  const hers = items({ id: 10, role: 'edit', created_by: { id: 3 } }, { canMove: true, canTrash: true, nb: { owner: { name: 'Eva' } } });
  hers.at(-1).onClick();
  assert.deepEqual(told, ['Eva']);
  assert.deepEqual(asked, [], 'nothing went to the trash');
  // Just made, not named by the server yet: no sharing nor public page; no printing or templates where there are none.
  assert.deepEqual(shown({ id: 'tmp-4', role: 'owner' }, { canMove: true, canTrash: true, templates: false, print: false }),
    ['notes.tags', 'notes.move', 'notes.history', 'files.title', 'notes.download', '—', 'notes.delete (danger)']);
  // In the trash: no sharing, nothing to trash (its banner restores it or deletes it for good).
  assert.deepEqual(shown({ id: 5, role: 'owner', deleted_at: '2026-11-11T10:00:00Z' }), own.filter((key) => key !== 'notes.move'));
  // Each entry does what it says, the trash at once (main.js trash, with Undo).
  for (const item of items({ id: 1, role: 'owner' }, { canMove: true, canTrash: true })) item?.onClick?.();
  assert.deepEqual(asked.map(([name]) => name), ['editTags', 'moveNote', 'history', 'noteFiles', 'download', 'print', 'saveTemplate', 'shareNote', 'publicPage', 'trash']);
  assert.ok(asked.every(([, id]) => id === 1));
  asked.length = 0;
  for (const item of items({ id: 3, role: 'view', owner: { name: 'Eva' } })) if (item?.label === 'notes.takeCopy') item.onClick();
  assert.deepEqual(asked, [['takeCopy', 3]]);
  assert.equal(items({ id: 1 }, { canTrash: true }).at(-1).iconName, 'trash');
});

test('a note\'s row swipes as in every module: to the left to the trash, to the right pinned or not, where it may; the trash\'s rows keep the finger', () => {
  const views = read('public', 'js', 'views.js');
  assert.match(views, /import \{ rowSwipe, keepSwipe, trashAction \} from '\.\.\/suite\/swipe\.js';/);
  assert.match(views, /noteSwipe\(row, note, nb\);\n\s*return row;/);
  const kept = [];
  const swiped = [];
  const asked = [];
  const isTempId = (id) => typeof id === 'string' && id.startsWith('tmp-');
  const state = { user: { id: 7 } };
  const mayTrash = new Function('isTempId', 'state', `return ${views.match(/^const mayTrash = ([^\n]+);$/m)[1]};`)(isTempId, state);
  const ownerNameOf = new Function(`return ${views.match(/^const ownerNameOf = ([^\n]+);$/m)[1]};`)();
  const noteSwipe = new Function('rowSwipe', 'keepSwipe', 'trashAction', 'isTempId', 'state', 't', 'app', 'mayTrash', 'tellNotYours', 'ownerNameOf',
    `${nested(views, 'noteSwipe(row, note, nb) {')}\nreturn noteSwipe;`)(
    (row, options) => { swiped.push({ row, ...options }); return { destroy() {} }; },
    (row) => { kept.push(row); return { destroy() {} }; },
    (run) => ({ label: 'kit.delete', iconName: 'trash', tone: 'danger', run }),
    isTempId, state, (key) => key,
    { trash: (note) => asked.push(['trash', note.id]), togglePin: (note) => asked.push(['togglePin', note.id]) },
    mayTrash, (owner) => asked.push(['notYours', owner]), ownerNameOf);
  const swipe = (note, nb) => {
    const row = { note: note.id };
    kept.length = 0;
    swiped.length = 0;
    noteSwipe(row, note, nb);
    if (kept.length) return 'kept';
    const [made] = swiped;
    assert.equal(made.row, row);
    assert.equal(made.content, row, 'the row is a button: it slides itself, the colour beside it');
    assert.equal(typeof made.right, 'function', 'its words read as the swipe starts');
    return { left: made.left.map(({ label, tone }) => `${label} ${tone}`), right: made.right().map(({ label, iconName, tone }) => `${label} ${iconName} ${tone}`), made };
  };
  // In a notebook of the person's own: both ways.
  const mine = { id: 1, pinned: false };
  const own = swipe(mine, { role: 'owner' });
  assert.deepEqual([own.left, own.right], [['kit.delete danger'], ['notes.pin pin accent']]);
  own.made.left[0].run();
  own.made.right()[0].run();
  assert.deepEqual(asked, [['trash', 1], ['togglePin', 1]]);
  mine.pinned = true;
  assert.deepEqual(own.made.right().map(({ label }) => label), ['notes.swipeUnpin'], 'pinned meanwhile: «Quitar»');
  // In a notebook shared with them to edit: pinned, and the trash there too, which for someone
  // else's note says whom to ask instead of doing nothing.
  const others = swipe({ id: 2 }, { role: 'edit', owner: { name: 'Eva' } });
  assert.deepEqual([others.left, others.right], [['kit.delete danger'], ['notes.pin pin accent']]);
  asked.length = 0;
  others.made.left[0].run();
  assert.deepEqual(asked, [['notYours', 'Eva']], 'told whose it is, nothing to the trash');
  asked.length = 0;
  swipe({ id: 'tmp-3' }, { role: 'edit' }).made.left[0].run();
  swipe({ id: 4, created_by: { id: 7 } }, { role: 'edit' }).made.left[0].run();
  assert.deepEqual(asked, [['trash', 'tmp-3'], ['trash', 4]], 'just made here, or written by them: to the trash');
  assert.deepEqual(swipe({ id: 'tmp-3' }, { role: 'edit' }).left, ['kit.delete danger'], 'just made here');
  assert.deepEqual(swipe({ id: 4, created_by: { id: 7 } }, { role: 'edit' }).left, ['kit.delete danger'], 'written by them');
  // A note shared on its own says its role, its notebook isn't among theirs.
  assert.deepEqual(swipe({ id: 5, role: 'edit', owner: { name: 'Eva' } }, { name: 'Hers' }).right, ['notes.pin pin accent']);
  // Only to read, in the trash, or of no known role: the finger kept, nothing done.
  assert.equal(swipe({ id: 6 }, { role: 'view' }), 'kept');
  assert.equal(swipe({ id: 7, role: 'view', owner: { name: 'Eva' } }, null), 'kept');
  assert.equal(swipe({ id: 8, deleted_at: '2026-11-11T10:00:00Z' }, { role: 'owner' }), 'kept');
  assert.equal(swipe({ id: 9 }, undefined), 'kept');
  // A notebook in the trash comes back with its Restore, never by a swipe.
  assert.match(nested(views, 'deletedNotebookRow(nb) {'), /keepSwipe\(row\);\n\s*return row;/);
  // Swiped, the list isn't drawn again under the finger (redrawInPlace waits), and nothing scrolls sideways.
  assert.match(views, /redrawInPlace\(rows, \(\) => \{\n\s*clear\(rows\);/);
  const css = read('public', 'css', 'app.css');
  assert.match(css, /^\.note-list \{ overflow-x: clip; \}$/m);
  assert.doesNotMatch(css, /\.note-(row|list)[^{]*\{[^}]*touch-action/, 'the row\'s finger is the kit\'s (.kit-swipe)');
  for (const lang of ['en', 'es', 'fr', 'de', 'it']) {
    assert.ok(JSON.parse(read('public', 'i18n', `${lang}.json`))['notes.swipeUnpin'], `${lang}: notes.swipeUnpin`);
  }
});
