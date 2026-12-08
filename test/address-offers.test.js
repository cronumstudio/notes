/**
 * A notebook, a group or a note offered by email looks the same to its owner whether the address
 * has an account or not (0.75.1): the same pending row, by the address, the
 * same notices on the live channel, and the same ways to change it and take it back. Whoever
 * signs up with that address later, once it is confirmed, finds the invitation.
 *
 *   npm test (node --test test/address-offers.test.js for this alone)
 */
import { after, test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { client as kitClient, createHarness, sleep, startApp } from '../server/suite/tools/test-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
  prefix: 'notes-address-',
  env: { PLANS: '', ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' },
});
after(() => app.stop());
const BASE = app.base;
const client = () => kitClient(BASE, { cookieName: 'notes_sid', headers: { Origin: BASE } });
const skip = app.down ? `the server did not start: ${app.down}` : false;

/** The live channel of whoever holds `cookie`: the numbers of the notices it got, as they come. */
async function channel(cookie) {
  const controller = new AbortController();
  const res = await fetch(`${BASE}/api/events`, { headers: { Cookie: cookie }, signal: controller.signal });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
    } catch { /* closed */ }
  })();
  const changes = () => [...text.matchAll(/id: [\w-]+\.(\d+)\nevent: change\n/g)].map((m) => Number(m[1]));
  for (let i = 0; i < 50 && !/event: hello/.test(text); i++) await sleep(50);
  return {
    /** The notices that came while `fn` ran, once the channel has been quiet a moment. */
    async during(fn) {
      const before = changes().length;
      const out = await fn();
      await sleep(500);
      return { out, seen: changes().slice(before) };
    },
    close: () => controller.abort(),
  };
}

test('An offer by email, with or without an account, for a notebook, a group and a note', { skip }, async () => {
  const { check, assertPassed } = createHarness();
  const admin = client();
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  // An account is offered to by its address only once it confirmed it: the admin vouches for it here,
  // unless `confirmed` is false.
  const person = async (username, name, { confirmed = true } = {}) => {
    await admin('POST', '/api/admin/users', { username, display_name: name, password: `${username}-secret-1`, email: `${username}@example.com`, email_verified: confirmed });
    const who = client();
    await who('POST', '/api/auth/login', { username, password: `${username}-secret-1` });
    return { who, id: (await who('GET', '/api/auth/me')).data.user.id };
  };
  const { who: eva } = await person('eva', 'Eva');
  const { who: leo, id: leoId } = await person('leo', 'Leo');
  const notebook = (await eva('POST', '/api/notebooks', { name: 'Trip' })).data;
  const group = (await eva('POST', '/api/notebook-groups', { name: 'Home' })).data;
  const note = (await eva('POST', '/api/notes', { notebook_id: notebook.id, body: '# Packing list' })).data;
  // Opened once those are made, and after their notices: what it hears from here on is the offers'.
  await sleep(300);
  const live = await channel(eva.cookie);
  after(() => live.close());
  const things = [['notebook', `/api/notebooks/${notebook.id}`], ['group', `/api/notebook-groups/${group.id}`], ['note', `/api/notes/${note.id}`]];

  /**
   * The same request for an address without an account, one with, and another without: the owner
   * sees the same notices for each, and the numbers say each published as many in all (the channel
   * numbers every notice, also those that went to somebody else). A group's new permission tells
   * its owner nothing either way.
   */
  const alike = (runs) => {
    const [first, account, second] = runs.map((r) => r.seen);
    if (!first.length) return !account.length && !second.length;
    return first.length === account.length && account.length === second.length
      && account[0] - first[0] === second[0] - account[0];
  };
  const ADDRESSES = ['nobody@example.com', 'leo@example.com', 'nadie@example.com'];

  for (const [kind, at] of things) {
    const offers = [];
    for (const email of ADDRESSES) offers.push(await live.during(() => eva('POST', `${at}/shares`, { email, permission: 'edit' })));
    check(`${kind}: the owner’s tabs get the same notices for an offer to an address with an account or without`,
      alike(offers), JSON.stringify(offers.map((o) => o.seen)));
    check(`${kind}: …and the same answer`, offers.every((o) => o.out.status === 200 && o.out.data.invited === true && o.out.data.share.user.id === null),
      JSON.stringify(offers.map((o) => o.out.data)));

    const { shares } = (await eva('GET', `${at}/shares`)).data;
    const row = (email) => shares.find((s) => s.user.email === email);
    const shape = (s) => s && JSON.stringify({ ...s, user: { ...s.user, id: Math.sign(s.user.id), name: null, email: null }, created_at: typeof s.created_at });
    check(`${kind}: its owner sees the same pending row for each address, by the address`,
      shares.length === 3 && !!row('leo@example.com') && shape(row('leo@example.com')) === shape(row('nobody@example.com'))
      && row('leo@example.com')?.user.name === 'leo@example.com' && row('leo@example.com')?.user.id < 0
      && !JSON.stringify(shares).includes('Leo') && !shares.some((s) => s.user.id === leoId), JSON.stringify(shares));

    // A new permission and taking it back: by the id the row shows, the same answers and notices.
    const changed = [];
    for (const email of ADDRESSES) changed.push(await live.during(() => eva('PATCH', `${at}/shares/${row(email)?.user.id}`, { permission: 'view' })));
    check(`${kind}: a pending offer changes the same way with or without an account`,
      changed.every(({ out }) => out.status === 200 && out.data.permission === 'view' && out.data.accepted === false)
      && shape(changed[0].out.data) === shape(changed[1].out.data) && alike(changed), JSON.stringify(changed));
    const taken = [];
    for (const email of ADDRESSES) taken.push(await live.during(() => eva('DELETE', `${at}/shares/${row(email)?.user.id}`)));
    check(`${kind}: and is taken back the same way, with the same notices`,
      taken.every(({ out }) => out.status === 200 && out.data.ok === true) && alike(taken)
      && (await eva('GET', `${at}/shares`)).data.shares.length === 0, JSON.stringify(taken));
    check(`${kind}: …and the account’s invitation is gone`,
      !(await leo('GET', '/api/notebooks')).data.all_invitations.some((i) => i.kind === kind));
  }

  // Accepted, the account shows by its name; meanwhile it is nobody one knows.
  await eva('POST', `/api/notebooks/${notebook.id}/shares`, { email: 'leo@example.com', permission: 'edit' });
  await eva('POST', `/api/notebooks/${notebook.id}/shares`, { email: 'nobody@example.com', permission: 'edit' });
  const chips = (await eva('GET', '/api/sharing/people')).data.people;
  check('Whoever hasn’t accepted yet is not among the share dialog’s chips', !chips.some((p) => p.id === leoId), JSON.stringify(chips));
  const overview = (await eva('GET', '/api/sharing')).data.mine.find((item) => item.kind === 'notebook' && item.id === notebook.id);
  check('Settings › Sharing lists both offers the same way',
    overview?.people.length === 2 && overview.people.every((p) => p.user.id < 0 && p.user.name === p.user.email && !p.accepted), JSON.stringify(overview));
  const accepted = await leo('POST', `/api/notebooks/${notebook.id}/accept`);
  const afterAccept = (await eva('GET', `/api/notebooks/${notebook.id}/shares`)).data.shares;
  check('Accepting still works, and then the owner sees who accepted, by name',
    accepted.status === 200 && afterAccept.some((s) => s.user.id === leoId && s.user.name === 'Leo' && s.accepted)
    && !afterAccept.some((s) => s.user.email === 'leo@example.com' && s.user.id < 0), JSON.stringify(afterAccept));

  // An address that gets an account only later: its invitation shows once the address is confirmed.
  await eva('POST', `/api/notebooks/${notebook.id}/shares`, { email: 'MIA@example.com', permission: 'view' });
  await eva('POST', `/api/notes/${note.id}/shares`, { email: 'mia@example.com', permission: 'edit' });
  const { who: mia, id: miaId } = await person('mia', 'Mia', { confirmed: false });
  check('Signed up with the address but not confirmed it, nothing comes',
    (await mia('GET', '/api/notebooks')).data.all_invitations.length === 0
    && (await mia('POST', `/api/notebooks/${notebook.id}/accept`)).status === 404);
  // An account that has the address but hasn't confirmed it is offered nothing by it: the offer waits under the address.
  const toUnconfirmed = await eva('POST', `/api/notebook-groups/${group.id}/shares`, { email: 'mia@example.com', permission: 'edit' });
  check('Offered to again before confirming, the answer names no account and nothing comes',
    toUnconfirmed.status === 200 && toUnconfirmed.data.share.user.id === null
    && (await mia('GET', '/api/notebooks')).data.all_invitations.length === 0, JSON.stringify(toUnconfirmed.data));
  const db = new DatabaseSync(path.join(app.dataDir, 'notes.db'));
  db.prepare("UPDATE users SET email_verified_at = '2026-10-29T12:00:00.000Z' WHERE id = ?").run(miaId);
  db.close();
  const invitations = (await mia('GET', '/api/notebooks')).data.all_invitations;
  check('Confirmed, whoever signed up later finds what was offered to the address',
    invitations.some((i) => i.kind === 'notebook' && i.notebook.id === notebook.id && i.permission === 'view')
    && invitations.some((i) => i.kind === 'note' && i.note.id === note.id && i.permission === 'edit')
    && invitations.some((i) => i.kind === 'group' && i.group.id === group.id && i.permission === 'edit'), JSON.stringify(invitations));
  const miaAccepts = await mia('POST', `/api/notebooks/${notebook.id}/accept`);
  check('…and accepts it', miaAccepts.status === 200
    && (await eva('GET', `/api/notebooks/${notebook.id}/shares`)).data.shares.some((s) => s.user.id === miaId && s.accepted));
  check('Only its owner takes back an offer by address',
    [403, 404].includes((await leo('DELETE', `/api/notebooks/${notebook.id}/shares/-1`)).status)
    && [403, 404].includes((await leo('PATCH', `/api/notebooks/${notebook.id}/shares/-1`, { permission: 'view' })).status)
    && (await eva('GET', `/api/notebooks/${notebook.id}/shares`)).data.shares.some((s) => s.user.id < 0));
  assertPassed();
});

test('Each change to an offer not answered counts as one made again, with an account behind its address or none', { skip }, async () => {
  const { check, assertPassed } = createHarness();
  const admin = client();
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  // Confirmed addresses, as an offer by email reaches only an account that confirmed its own.
  const person = async (username) => {
    await admin('POST', '/api/admin/users', { username, display_name: username, password: `${username}-secret-1`, email: `${username}@example.com`, email_verified: true });
    const who = client();
    await who('POST', '/api/auth/login', { username, password: `${username}-secret-1` });
    return { who, id: (await who('GET', '/api/auth/me')).data.user.id };
  };
  /** PATCHes `at` until the brake answers, view and edit by turns: → how many went through, and the refusal. */
  const changeUntilRefused = async (who, at) => {
    let through = 0;
    for (let i = 0; i < 60; i++) {
      const answer = await who('PATCH', at, { permission: i % 2 ? 'edit' : 'view' });
      if (answer.status !== 200) return { through, refusal: answer };
      through++;
    }
    return { through, refusal: null };
  };
  const [{ who: ona }, { who: uma }, { who: vic }, { who: rui, id: ruiId }] = [await person('ona'), await person('uma'), await person('vic'), await person('rui')];
  await person('pia');

  // Ona's offer waits under an address with an account behind it, Uma's under one with none.
  const onaBook = (await ona('POST', '/api/notebooks', { name: 'Ona' })).data;
  const umaBook = (await uma('POST', '/api/notebooks', { name: 'Uma' })).data;
  await ona('POST', `/api/notebooks/${onaBook.id}/shares`, { email: 'pia@example.com' });
  await uma('POST', `/api/notebooks/${umaBook.id}/shares`, { email: 'nadie-mas@example.com' });
  const rowOf = async (who, book) => (await who('GET', `/api/notebooks/${book.id}/shares`)).data.shares[0].user.id;
  const withAccount = await changeUntilRefused(ona, `/api/notebooks/${onaBook.id}/shares/${await rowOf(ona, onaBook)}`);
  const withNone = await changeUntilRefused(uma, `/api/notebooks/${umaBook.id}/shares/${await rowOf(uma, umaBook)}`);
  check('Changed again and again before anyone answers, an offer by address finds the limit, and as soon with an account behind it as with none',
    withAccount.refusal?.data.error === 'share_limit' && withNone.refusal?.data.error === 'share_limit'
    && withAccount.through === withNone.through && withAccount.through < 60, JSON.stringify([withAccount, withNone]));

  // Picked by id (Rui offered Vic something, so Vic knows him): each change tells him while he hasn't answered.
  await rui('POST', `/api/notebooks/${(await rui('POST', '/api/notebooks', { name: 'Rui' })).data.id}/shares`, { email: 'vic@example.com' });
  const vicBook = (await vic('POST', '/api/notebooks', { name: 'Vic' })).data;
  const picked = await vic('POST', `/api/notebooks/${vicBook.id}/shares`, { user_id: ruiId, permission: 'view' });
  const byId = await changeUntilRefused(vic, `/api/notebooks/${vicBook.id}/shares/${ruiId}`);
  check('…and so does an offer by id, its permission changed again and again before he answers',
    picked.status === 200 && byId.refusal?.data.error === 'share_limit' && byId.through < 60, JSON.stringify([picked.data, byId]));
  await rui('POST', `/api/notebooks/${vicBook.id}/accept`);
  check('Once he accepted, what he may do changes freely', (await vic('PATCH', `/api/notebooks/${vicBook.id}/shares/${ruiId}`, { permission: 'edit' })).status === 200);
  assertPassed();
});
