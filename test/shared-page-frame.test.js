/**
 * A note's public page (public/js/shared-page.js) as a visitor sees it, in every state, run in the
 * kit's fake DOM with no catalog (each text shows its key): the bar over it with the way to start
 * one's own, the foot with Cronum's brand, the page that isn't there, the card of a frame its
 * owner's plan doesn't allow, and the page embedded, without the bar and the foot, its links
 * opening outside the frame. What it asks the server, and what each answer draws.
 *
 *   node --test test/shared-page-frame.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installPublicPage } from '../server/suite/test/public-page-dom.js';

const SCRIPT = new URL('../public/js/shared-page.js', import.meta.url);
const page = installPublicPage({ path: '/notes/shared.html', title: 'Notes' });
const open = (options) => page.open(SCRIPT, options);

const WORK = 'https://cronumstudio.com/work';
const BAR = '<header class="sp-bar">'
  + `<a aria-label="shared.bar.brand" class="sp-bar__brand" href="${WORK}" rel="noopener">`
  + '<img alt="" height="22" src="icons/favicon.svg?v=1" width="22"></img><span class="sp-bar__name">shared.bar.brand</span></a>'
  + '<span class="sp-bar__pitch">shared.bar.pitch</span>'
  + `<a class="sp-bar__cta" href="${WORK}" rel="noopener">kit.public.startFree</a></header>`;
const FOOT = '<footer class="sp-foot">'
  + '<span class="sp-foot__made"><img alt="" height="18" src="icons/favicon.svg?v=1" width="18"></img>shared.made</span>'
  + `<a class="sp-foot__link" href="${WORK}" rel="noopener">shared.makeYours</a></footer>`;
const GONE = '<div class="sp-gone"><span aria-hidden="true" class="sp-hero__dot"></span>'
  + '<h1>kit.public.goneTitle</h1><p>errors.public_not_found</p></div>';
const REFUSED = '<div class="sp-refused"><img alt="" height="28" src="icons/favicon.svg?v=1" width="28"></img>'
  + '<p>kit.public.cantEmbed</p>'
  + '<a class="sp-refused__open" href="https://work.example/notes/shared.html?p=a-page-link" rel="noopener" target="_blank">kit.public.openPage</a></div>';

const NOTE = {
  note: {
    title: 'Trip', owner: 'Ana', updated_at: '2026-11-10T10:00:00.000Z',
    body: '# Trip\n\nBring [the map](api/note-files/12) and [another note](#/note/3).',
  },
};
const ok = (body) => ({ status: 200, body });
const opensOutside = (shown) => shown.htmlClass === 'sp-embedded' && shown.head === '<head><base target="_blank"></base></head>';

test('it asks the note by the token of its address, without cookies or a cache', async () => {
  const shown = await open({ answer: ok(NOTE), token: 'the token' });
  assert.deepEqual(shown.asked.map((a) => [a.url, a.options]), [
    ['https://work.example/notes/api/public/the%20token', { credentials: 'omit', cache: 'no-store' }],
  ]);
  assert.equal(shown.busy, false, 'no longer loading');
});

test('there: the bar, the note, the foot; the tab says the note', async () => {
  const shown = await open({ answer: ok(NOTE) });
  assert.equal(shown.parts.length, 3);
  assert.equal(shown.parts[0], BAR);
  assert.match(shown.parts[1], /^<article class="sp-note">/);
  assert.match(shown.parts[1], /<a href="api\/public\/a-page-link\/files\/12" rel="noopener" target="_blank">the map<\/a>/, 'its file through the token, in a tab of its own');
  assert.doesNotMatch(shown.parts[1], /#\/note\/3/, 'a link into the app reads as its words');
  assert.equal(shown.parts[2], FOOT);
  assert.equal(shown.title, 'Trip');
  assert.equal(shown.htmlClass, '');
  assert.equal(shown.head, '<head></head>');
});

test('a note without a title: the tab says so', async () => {
  const shown = await open({ answer: ok({ note: { ...NOTE.note, title: '' } }) });
  assert.equal(shown.title, 'notes.untitled');
});

test('embedded (`embed=1`, or framed without it): the note alone, asked with embed=1, its links outside the frame', async () => {
  for (const how of [{ embed: true }, { framed: true }]) {
    const shown = await open({ answer: ok(NOTE), ...how });
    assert.equal(shown.asked[0].url, 'https://work.example/notes/api/public/a-page-link?embed=1');
    assert.equal(shown.parts.length, 1);
    assert.match(shown.parts[0], /^<article class="sp-note">/);
    assert.ok(!shown.html.includes('sp-bar') && !shown.html.includes('sp-foot'), 'no bar, no foot');
    assert.ok(opensOutside(shown));
  }
});

test('not there (404, another 403, no network, a 5xx, an answer that isn’t the note): said as a page that isn’t there', async () => {
  const answers = [
    { status: 404, body: { error: 'public_not_found' } },
    { status: 403, body: { error: 'forbidden' } },
    'offline',
    { status: 503, body: { error: 'unavailable' } },
    { status: 429, body: { error: 'rate_limited' } },
    { status: 200, text: 'not json' },
    ok({ nothing: true }),
  ];
  for (const answer of answers) {
    const shown = await open({ answer });
    assert.deepEqual(shown.parts, [BAR, GONE, FOOT], JSON.stringify(answer));
    assert.equal(shown.title, 'kit.public.goneTitle');
    assert.equal(shown.busy, false);
  }
  const framed = await open({ embed: true });
  assert.deepEqual(framed.parts, [GONE], 'embedded: no bar, no foot');
});

test('framed where the owner’s plan doesn’t embed: the card with the way to the page itself, and the foot', async () => {
  const shown = await open({ embed: true, answer: { status: 403, body: { error: 'embed_not_allowed' } } });
  assert.deepEqual(shown.parts, [REFUSED, FOOT]);
  assert.equal(shown.title, 'Notes', 'the tab keeps its title');
  assert.ok(opensOutside(shown));
});

test('a table: each column laid out by what it holds, a narrow first column kept in place', async () => {
  const body = [
    '# Offers', '',
    '| Trim | Dealer | Price | Monthly | Notes |',
    '| --- | --- | --- | ---: | --- |',
    '| Pro+ | North | 33.480 € | 300,17 € | Free insurance for a year, 20.000 km a year |',
    '| Max+ | South | $35,000 | 309,84 € | |',
    '', '| Address | Comment |', '| --- | --- |',
    '| A rather long place name, as written | ok |',
  ].join('\n');
  const shown = await open({ answer: ok({ note: { ...NOTE.note, body } }) });
  const cells = [...shown.parts[1].matchAll(/<t[hd] class="([^"]*)"[^>]*>([^<]*)/g)].map(([, cls, text]) => [text, cls]);
  const classOf = (text) => cells.find(([t]) => t === text)?.[1];
  assert.equal(classOf('Trim'), 'sp-cell--short sp-cell--key', 'a narrow first column stays in place, its heading too');
  assert.equal(classOf('Pro+'), 'sp-cell--short sp-cell--key');
  assert.equal(classOf('North'), 'sp-cell--short', 'short values keep to one line');
  assert.equal(classOf('Price'), 'sp-cell--short sp-cell--amount', 'amounts line up on the right, their heading with them');
  assert.equal(classOf('33.480 €'), 'sp-cell--short sp-cell--amount');
  assert.equal(classOf('$35,000'), 'sp-cell--short sp-cell--amount');
  assert.equal(classOf('300,17 €'), 'sp-cell--short', 'a column the note aligns keeps its own alignment');
  assert.equal(classOf('Notes'), 'sp-cell--long', 'a column with a sentence keeps room to read it');
  assert.equal(classOf('A rather long place name, as written'), 'sp-cell--long', 'a wide first column is not held in place');
  assert.equal(classOf('Address'), 'sp-cell--long');
});
