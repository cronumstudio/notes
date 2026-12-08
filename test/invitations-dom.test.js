/**
 * The invitation cards at the sidebar's top, in the page:
 *  A. answered and gone (404): the card leaves at once, saying «That invitation is no longer there»;
 *  B. gone elsewhere: the notice «your invitations changed» reads the sidebar again;
 *  C. without signal: the cards stay, their buttons greyed out with one line saying why, and
 *     pressing does nothing; drawn again when the signal goes or comes back.
 * With the kit's fake DOM and Notes' page state in Node (browser-state.js).
 *
 *   npm test (node --test test/invitations-dom.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { page } from './browser-state.js';
import { installFakeDom } from '../server/suite/test/fake-dom.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
installFakeDom();
// The same copies views.js reads (not a fresh start): its cards are drawn from this state.
const { state, subscribe, dropInvitation } = await import('../public/js/state.js');
const { invitationCards } = await import('../public/js/views.js');
const { readAgain } = await import('../public/js/notices.js');
const { t } = await import('../server/suite/web/i18n.js');

const owner = { id: 2, name: 'Eva' };
const INVITATIONS = [
  { kind: 'notebook', notebook: { id: 7, name: 'Plan', color: 'blue' }, owner, permission: 'edit' },
  { kind: 'group', group: { id: 7, name: 'Team', color: null }, owner, permission: 'view' },
  { kind: 'note', note: { id: 40, title: 'Minutes', notebook_id: 9, color: null }, owner, permission: 'view' },
];

const pressed = [];
const app = {
  acceptInvitation: (invitation) => pressed.push(['accept', invitation]),
  declineInvitation: (invitation) => pressed.push(['decline', invitation]),
};

const buttons = (nodes) => nodes.flatMap((node) => node.find('button'));
// The kit's cards (suite invitation.js) and its line without signal, inside the section it draws.
const withClass = (nodes, name) => nodes.flatMap((node) => [node, ...node.all()]).filter((node) => (node.className || '').split(' ').includes(name));

test('online, each card has its two answers, pressable, and no line about the signal', () => {
  page.reset();
  state.offline = false;
  state.invitations = INVITATIONS.slice();
  const nodes = invitationCards(app);
  assert.equal(withClass(nodes, 'kit-invite').length, 3);
  assert.equal(withClass(nodes, 'kit-invites__offline').length, 0);
  const all = buttons(nodes);
  assert.equal(all.length, 6);
  assert.ok(all.every((button) => !button.disabled));
  all[1].click();
  assert.equal(pressed.at(-1)[0], 'accept');
  assert.equal(pressed.at(-1)[1], INVITATIONS[0]);
});

test('C. without signal the cards stay, their buttons greyed out, with one line saying why', () => {
  state.invitations = INVITATIONS.slice();
  for (const lost of [() => { page.online = false; }, () => { page.online = true; state.offline = true; }]) {
    page.reset();
    state.offline = false;
    lost();
    const nodes = invitationCards(app);
    const lines = withClass(nodes, 'kit-invites__offline');
    assert.equal(lines.length, 1, 'one line, not one per card');
    assert.equal(lines[0].textContent, t('kit.offline.actions'));
    assert.equal(withClass(nodes, 'kit-invite').length, 3, 'the cards stay in sight');
    assert.ok(buttons(nodes).every((button) => button.disabled));
  }
  // Back: pressable again, the line gone.
  page.reset();
  state.offline = false;
  const back = invitationCards(app);
  assert.ok(buttons(back).every((button) => !button.disabled));
  assert.equal(withClass(back, 'kit-invites__offline').length, 0);
  // Nothing waiting: nothing drawn, not even the line.
  state.invitations = [];
  page.online = false;
  assert.deepEqual(invitationCards(app), []);
  page.reset();
});

/** One of main.js's functions or actions, from its head to the end of its body. */
const body = (source, head, end = '\n}\n') => {
  const from = source.indexOf(head);
  assert.ok(from >= 0, `${head} is in main.js`);
  return source.slice(from, source.indexOf(end, from));
};

test('C. pressing without signal does nothing but say so; the sidebar is drawn again when the signal goes or comes back', () => {
  const main = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  for (const head of ['  async acceptInvitation(invitation) {', '  async declineInvitation(invitation) {']) {
    const action = body(main, head, '\n  },\n');
    assert.match(action, /^\s*async \w+\(invitation\) \{\s*if \(answerOffline\(\)\) return;/, `${head.trim()} asks nothing offline`);
  }
  const offline = body(main, 'function answerOffline() {');
  assert.match(offline, /if \(!isOffline\(\)\) return false;/);
  assert.match(offline, /toast\(t\('kit\.offline\.actions'\), \{ error: true \}\)/);
  assert.match(offline, /renderNav\(shell, app\)/);
  // The signal lost or back, as state.js finds out, or as the browser says.
  assert.match(body(main, 'function onSignal(what) {'), /renderNav\(shell, app\)[\s\S]*back\(\)/);
  assert.match(body(main, 'function onOfflineEvent() {'), /renderNav\(shell, app\)/);
  assert.match(main, /window\.addEventListener\('offline', onOfflineEvent, \{ signal \}\)/);
  // Back online, the sidebar, and with it the invitations, is asked for again.
  assert.match(body(main, 'async function back() {'), /refresh\(\)/);
  assert.match(body(main, 'async function refresh() {'), /loadNotebooks\(\)/);
});

test('A. one answered and gone (404) leaves the sidebar at once, saying so; any other error keeps it', () => {
  const main = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  const gone = body(main, 'function invitationGone(err, invitation) {');
  assert.match(gone, /if \(!\(err instanceof ApiError\) \|\| err\.status !== 404\) return false;/);
  assert.match(gone, /dropInvitation\(invitation\);/);
  assert.match(gone, /toast\(t\('errors\.no_pending_invitation'\), \{ error: true \}\)/);
  for (const head of ['  async acceptInvitation(invitation) {', '  async declineInvitation(invitation) {']) {
    const action = body(main, head, '\n  },\n');
    assert.match(action, /catch \(err\) \{\s*if \(!invitationGone\(err, invitation\)\) toast\(errorMessage\(err\), \{ error: true \}\);/);
  }
});

test('A. dropInvitation takes that card alone away, of whatever kind, and draws the sidebar again', () => {
  state.invitations = INVITATIONS.slice();
  const told = [];
  const quiet = new AbortController();
  subscribe((what) => told.push(what), { signal: quiet.signal });
  // A group and a notebook with the same id are different offers.
  dropInvitation({ kind: 'group', group: { id: 7 } });
  assert.deepEqual(state.invitations.map((i) => i.kind), ['notebook', 'note']);
  assert.deepEqual(told, ['nav']);
  dropInvitation({ kind: 'note', note: { id: 40 } });
  dropInvitation({ kind: 'notebook', notebook: { id: 7 } });
  assert.deepEqual(state.invitations, []);
  // One without its kind (a tab of before 0.28.0) is a notebook's.
  state.invitations = [{ notebook: { id: 3 } }, INVITATIONS[2]];
  dropInvitation({ kind: 'notebook', notebook: { id: 3 } });
  assert.deepEqual(state.invitations, [INVITATIONS[2]]);
  quiet.abort();
  state.invitations = [];
});

test('B. the notice «your invitations changed» reads the sidebar again, where the invitations come from', () => {
  assert.deepEqual(readAgain([{ event: 'change', data: { invitations: true, ts: 1 } }]), { note: false, nav: true, list: true });
  const main = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  // The live channel's changes: the sidebar again (refresh, by refreshSoon) when readAgain says so.
  assert.match(main, /if \(again\.list \|\| again\.nav\) refreshSoon\(\{ listOnly: !again\.nav \}\);/);
  const state = readFileSync(path.join(ROOT, 'public', 'js', 'state.js'), 'utf8');
  assert.match(state, /state\.invitations = data\.all_invitations \|\| \[\];/);
});
