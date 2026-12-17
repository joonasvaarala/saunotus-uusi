// KOO-46: Tapahtumat-sivu /tapahtumat/ – tapahtumat-kategorian tuotteet, live-haku selaimessa, valikko, sitemap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { selectEventProducts, priceLabel, datesLine } from '../shop/src/events-page-logic.js';
import { renderEventProducts, showError } from '../shop/src/events-page-render.js';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const catalog = [
  { id: 9, slug: 'perinnesaunotusilta', name: 'Perinnesaunotusilta', category: 'event', price: 59, price_type: 'per_person', short_description: '<p>Seremonia &amp; löylyt</p>' },
  { id: 32, slug: 'naisten-joulusauna', name: 'Naisten jouluinen saunailta', category: 'event', price: 69, price_type: 'per_person', short_description: '<p>Naisten ilta</p>' },
  { id: 33, slug: 'sipoonjoen-kekri', name: 'Sipoonjoen Kekri', category: 'event', price: 79, price_type: 'per_person' },
  { id: 124, slug: 'saunotusrituaali-opiskelijan-vetamana', name: 'Opiskelijarituaali', category: 'event', price: 0 },
  { id: 1, slug: 'yleinensauna', name: 'Yleinen vuoro', category: 'public_sauna', price: 29 },
  { id: 200, slug: 'uusi-tapahtuma', name: 'Uusi tapahtuma', category: 'event', price: 45, price_type: 'per_person' },
];
const events = [
  { product_id: 9, slug: 'perinnesaunotusilta', name: 'Perinnesaunotusilta', category: 'event', occurrences: [
    { rule_id: 2, starts_at: '2027-02-19T15:00:00Z', ends_at: '2027-02-19T16:30:00Z', status: 'available' },
    { rule_id: 1, starts_at: '2027-01-29T15:00:00Z', ends_at: '2027-01-29T16:30:00Z', status: 'available' },
  ] },
  { product_id: 32, slug: 'naisten-joulusauna', name: 'Naisten jouluinen saunailta', category: 'event', occurrences: [
    { rule_id: 3, starts_at: '2026-12-18T14:00:00Z', ends_at: '2026-12-18T17:00:00Z', status: 'available' },
  ] },
  { product_id: 50, slug: 'koulutus', name: 'Koulutus', category: 'training', occurrences: [{ rule_id: 9, starts_at: '2027-03-01T10:00:00Z', ends_at: '2027-03-01T12:00:00Z', status: 'available' }] },
];

test('kaikki tapahtumat-kategorian tuotteet, myös ilman tulevaa kertaa; muut kategoriat ja piilotapahtuma pois', () => {
  const rows = selectEventProducts(catalog, events, { now: NOW });
  assert.deepEqual(rows.map((r) => r.slug), ['naisten-joulusauna', 'perinnesaunotusilta', 'sipoonjoen-kekri', 'uusi-tapahtuma']);
  const kekri = rows.find((r) => r.slug === 'sipoonjoen-kekri');
  assert.equal(kekri.dates, '');
  assert.equal(rows[1].text, 'Seremonia & löylyt');
  assert.equal(rows[0].href, '#/tuote/naisten-joulusauna');
});

test('katalogi puuttuu → public_events-tapahtumat; molemmat puuttuvat → tyhjä', () => {
  assert.deepEqual(selectEventProducts(null, events, { now: NOW }).map((r) => r.slug), ['naisten-joulusauna', 'perinnesaunotusilta']);
  assert.deepEqual(selectEventProducts(null, null, { now: NOW }), []);
});

test('hinta tuotteesta, / hlö; nolla ei näy', () => {
  const rows = selectEventProducts(catalog, events, { now: NOW });
  assert.match(priceLabel(rows[0], 'fi'), /^69\s€ \/ hlö$/);
  assert.equal(priceLabel({ price: 0 }, 'fi'), '');
  assert.equal(priceLabel({ price: null }, 'fi'), '');
});

test('täysi tapahtuma: yksi kerta → jonolinkki', () => {
  const ev = [{ product_id: 32, slug: 'naisten-joulusauna', category: 'event', occurrences: [{ rule_id: 3, starts_at: '2026-12-18T14:00:00Z', ends_at: '2026-12-18T17:00:00Z', status: 'full' }] }];
  const r = selectEventProducts(catalog, ev, { now: NOW }).find((x) => x.slug === 'naisten-joulusauna');
  assert.equal(r.full, true);
  assert.equal(r.href, '#/jono/3/2026-12-18/32');
});

test('päivärivi: enintään kolme päivää + loput', () => {
  const occ = ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05'].map((d, i) => ({ rule_id: i, starts_at: d + 'T15:00:00Z', ends_at: d + 'T16:00:00Z', status: 'available' }));
  assert.equal(datesLine(occ, 'fi', NOW), '1.1.2027 · 2.1.2027 · 3.1.2027 +2');
});

// --- selainrenderöinti kevyellä DOM-jäljitelmällä ---
function fakeDoc() {
  const mk = (tag) => {
    const n = { tag, children: [], attrs: {}, dataset: {}, className: '', textContent: null, listeners: {},
      setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, f) { this.listeners[k] = f; },
      append(...c) { this.children.push(...c); },
      replaceWith(x) { this.replaced = x; },
      querySelectorAll() { return []; }, querySelector() { return null; },
      cloneNode() { return this; },
    };
    return n;
  };
  return { createElement: mk };
}
const text = (n) => (n.textContent ?? '') + n.children.map(text).join(' ');

test('selain: kortit piirretään ilman innerHTML:ää, linkki kauppaan', () => {
  const doc = fakeDoc();
  const host = doc.createElement('div'); host.ownerDocument = doc;
  host.replaceChildren = function (...c) { this.children = c; };
  const rows = selectEventProducts(catalog, events, { now: NOW });
  const n = renderEventProducts(host, rows, { shopHref: '/varaa/', texts: { book: 'Varaa →', noDates: 'myöhemmin', empty: 'tyhjä' } });
  assert.equal(n, 4);
  const ul = host.children[0];
  assert.equal(ul.children.length, 4);
  const a = ul.children[0].children[1].children[0].children[0];
  assert.equal(a.href, '/varaa/#/tuote/naisten-joulusauna');
  assert.match(text(ul.children[2]), /myöhemmin/);
  assert.match(text(ul.children[0]), /69\s€ \/ hlö/);
});

test('selain: tyhjä lista ja virhetila', () => {
  const doc = fakeDoc();
  const host = doc.createElement('div'); host.ownerDocument = doc;
  host.replaceChildren = function (...c) { this.children = c; };
  host.querySelector = () => null;
  renderEventProducts(host, [], { texts: { empty: 'Ei tapahtumia' } });
  assert.equal(host.children[0].textContent, 'Ei tapahtumia');
  host.children = [];
  assert.equal(showError(host, { shopHref: '/varaa/', texts: { error: 'Virhe', errorCta: 'Avaa' } }), true);
  assert.equal(host.children[0].children[1].href, '/varaa/');
  host.querySelector = () => ({});
  assert.equal(showError(host, {}), false);
});

test('sivu, valikko, footer, sitemap ja skripti', async () => {
  process.env.SITE_URL = 'https://saunotus.fi';
  const { tapahtumatPage } = await import('../../src/tapahtumat-page.mjs');
  const R = await import('../../src/render.mjs');
  const html = tapahtumatPage(NOW);
  assert.match(html, /<link rel="canonical" href="https:\/\/saunotus\.fi\/tapahtumat\/">/);
  assert.match(html, /data-tapahtumat-page/);
  assert.match(html, /<h1>Tapahtumat<\/h1>/);
  const footer = (h) => h.slice(h.indexOf('<footer'));
  assert.match(footer(html), /<a href="\/tapahtumat\/">Tapahtumat<\/a>/);
  assert.match(footer(R.home('fi', { articlesHtml: '' })), /<a href="\/tapahtumat\/">Tapahtumat<\/a>/);
  // Päävalikkoon ei lisätä: ylimääräinen kohta työntää ylätunnisteen yli 1200 px leveydellä (tests/home-week-compact.test.mjs).
  assert.doesNotMatch(R.home('fi', { articlesHtml: '' }).match(/<nav class="nav-desk"[^>]*>([\s\S]*?)<\/nav>/)[1], /tapahtumat/);
  assert.doesNotMatch(R.home('en', { articlesHtml: '' }), /href="\/tapahtumat\/"/);
  const build = readFileSync(new URL('../../scripts/build.mjs', import.meta.url), 'utf8');
  assert.match(build, /abs\(TAPAHTUMAT_PATH\)/);
  const shopBuild = readFileSync(new URL('../shop/build.mjs', import.meta.url), 'utf8');
  assert.match(shopBuild, /events-page\.js/);
});
