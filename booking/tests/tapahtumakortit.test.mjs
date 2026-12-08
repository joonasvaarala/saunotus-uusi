// booking_158: etusivun tapahtumakortit (src/event-cards.mjs + render.mjs eventsHtml). Uusi data (kb.json events_shop = public_events)
// vs. vanha (kb.event_dates + cards.json), menneet ja täydet/suljetut pois, linkki aina kaupan tuotesivulle FI/EN, XSS.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const repo = join(dirname(fileURLToPath(import.meta.url)), '../..');
delete process.env.SITE_URL; delete process.env.SITE_ENV;
const C = await import(pathToFileURL(join(repo, 'src/event-cards.mjs')).href);
const lib = await import(pathToFileURL(join(repo, 'src/lib.mjs')).href);
const R = await import(pathToFileURL(join(repo, 'src/render.mjs')).href);
const XSS = '<img src=x onerror="alert(1)">';
const NOW = Date.parse('2026-10-24T12:00:00Z');
const ev = (over = {}, occ = []) => ({ product_id: 31, slug: 'perinnesaunotusilta', name: 'Perinnesaunotusilta', name_en: 'Traditional sauna evening', category: 'event', price: 69, sale_open: true, occurrences: occ, ...over });
const o = (starts_at, ends_at, status = 'available') => ({ rule_id: 1, starts_at, ends_at, status });

test('selectShopEvents: tulevat vapaat ja täydet; closed ja menneet pois; aikajärjestys; tyhjä/virheellinen → []', () => {
  const list = [
    ev({}, [o('2026-11-14T14:00:00Z', '2026-11-14T17:00:00Z'), o('2026-10-01T14:00:00Z', '2026-10-01T17:00:00Z'), o('2026-11-21T14:00:00Z', '2026-11-21T17:00:00Z', 'closed')]),
    ev({ product_id: 32, slug: 'naisten-joulusauna', name: 'Naisten joulusauna' }, [o('2026-11-07T14:00:00Z', '2026-11-07T17:00:00Z', 'full')]),
    ev({ product_id: 33, slug: 'saunottajakoulutus', name: 'Koulutus', category: 'training' }, [o('2026-11-28T07:00:00Z', '2026-11-29T14:00:00Z')]),
    ev({ product_id: 34, slug: 'vanha', name: 'Mennyt' }, [o('2026-09-01T14:00:00Z', '2026-09-01T17:00:00Z')]),
    ev({ product_id: 35, slug: 'kiinni', name: 'Kiinni', sale_open: false }, [o('2026-12-01T14:00:00Z', '2026-12-01T17:00:00Z', 'closed')]),
  ];
  const sel = C.selectShopEvents(list, NOW);
  assert.deepEqual(sel.map((x) => x.slug), ['naisten-joulusauna', 'perinnesaunotusilta']);
  assert.equal(C.eventIsFull(sel[0]), true);
  assert.equal(C.eventIsFull(sel[1]), false);
  assert.equal(sel[1].occurrences.length, 1, 'vain available-kerta, closed ja mennyt pois');
  assert.equal(C.eventWaitlistPath(sel[0]), '/jono/1/2026-11-07/32');
  assert.equal(C.eventWaitlistPath(sel[1]), '');
  assert.equal(C.linkTarget, undefined, 'Johku-linkkivaihtoehto poistettu');
  for (const bad of [undefined, null, {}, 'x', []]) assert.deepEqual(C.selectShopEvents(bad, NOW), []);
  assert.equal(C.selectShopEvents([ev({ sale_open: false }, [o('2026-11-14T14:00:00Z', '2026-11-14T17:00:00Z', 'closed')])], NOW).length, 0);
  const full = C.selectShopEvents([ev({ sale_open: true }, [o('2026-11-14T14:00:00Z', '2026-11-14T17:00:00Z', 'full')])], NOW);
  assert.equal(full.length, 1);
  assert.equal(C.eventIsFull(full[0]), true);
});

test('päivät ja kellonajat: yksipäiväinen ja monipäiväinen FI/EN', () => {
  const one = o('2026-11-14T14:00:00Z', '2026-11-14T17:00:00Z'), two = o('2026-11-28T07:00:00Z', '2026-11-29T14:00:00Z');
  const nextYear = o('2027-02-06T14:00:00Z', '2027-02-06T17:00:00Z');
  assert.equal(C.occDates(one, 'fi', NOW), '14.11.');
  assert.equal(C.occDates(two, 'fi', NOW), '28.11.–29.11.');
  assert.equal(C.occDates(two, 'en', NOW), '28 Nov–29 Nov');
  assert.equal(C.occDates(nextYear, 'fi', NOW), '6.2.2027');
  assert.equal(C.occDates(nextYear, 'en', NOW), '6 Feb 2027');
  assert.equal(C.occTime(one, 'fi'), 'klo 16.00–19.00');
  assert.equal(C.occTime(one, 'en'), '16:00–19:00');
  assert.equal(C.occTime(two, 'fi'), '');
});

const soon = (d, h = 3, status = 'available') => o(new Date(Date.now() + d * 864e5).toISOString(), new Date(Date.now() + d * 864e5 + h * 36e5).toISOString(), status);

test('linkki: aina kaupan tuotesivu FI /varaa/#/tuote/<slug>, EN /en/book/#/tuote/<slug>, samaan välilehteen; myös myynnin ollessa pois', () => {
  assert.equal(lib.pageHref('book', 'fi', C.shopHash('perinnesaunotusilta')), '/varaa/#/tuote/perinnesaunotusilta');
  assert.equal(lib.pageHref('book', 'en', C.shopHash('perinnesaunotusilta')), '/en/book/#/tuote/perinnesaunotusilta');
  assert.equal(C.shopHash('a b/"x'), '/tuote/a%20b%2F%22x');
  const saved = lib.kb.events_shop;
  try {
    process.env.EVENT_LINK_TARGET = 'johku';   // vanha lippu ei enää vaikuta
    lib.kb.events_shop = [ev({ sale_open: true }, [soon(5, 3, 'available')])];
    const fi = R.eventsHtml('fi', 'tyhjä'), en = R.eventsHtml('en', 'empty');
    assert.match(fi, /href="\/varaa\/#\/tuote\/perinnesaunotusilta"/);
    assert.match(en, /href="\/en\/book\/#\/tuote\/perinnesaunotusilta"/);
    assert.doesNotMatch(fi + en, /johku\.com|target="_blank"/, 'ei Johkua, oma kauppa samaan välilehteen');
    assert.match(fi, /Perinnesaunotusilta/);
    assert.match(en, /Traditional sauna evening|Perinnesaunotusilta/);
  } finally { lib.kb.events_shop = saved; delete process.env.EVENT_LINK_TARGET; }
});

test('vanha data (events_shop puuttuu tai tyhjä): kortit kb.event_dates + cards.json, linkki silti kaupan tuotesivulle', () => {
  const saved = lib.kb.events_shop;
  try {
    delete lib.kb.events_shop;
    const legacy = R.eventsHtml('fi', 'tyhjä'), legacyEn = R.eventsHtml('en', 'empty');
    lib.kb.events_shop = [];
    assert.equal(R.eventsHtml('fi', 'tyhjä'), legacy);
    assert.doesNotMatch(legacy + legacyEn, /johku\.com|target="_blank"/, 'vanha data ei linkitä Johkuun');
    const ups = R.upcomingEvents('fi');
    for (const { p } of ups) {
      assert.ok(legacy.includes(`href="${lib.e(lib.pageHref('book', 'fi', C.shopHash(p.slug)))}"`), `FI ${p.slug}`);
      assert.ok(legacyEn.includes(`href="${lib.e(lib.pageHref('book', 'en', C.shopHash(p.slug)))}"`), `EN ${p.slug}`);
    }
  } finally { if (saved === undefined) delete lib.kb.events_shop; else lib.kb.events_shop = saved; }
});

test('täysi kortti: himmennys, Täynnä ja Liity jonoon; vapaa kortti säilyttää Varaa', () => {
  const full = ev({ product_id: 33, slug: 'kekri' }, [o('2026-11-07T14:00:00Z', '2026-11-07T17:00:00Z', 'full')]);
  const open = ev({}, [o('2026-11-14T14:00:00Z', '2026-11-14T17:00:00Z')]);
  const html = C.shopEventsHtml([full, open], 'fi', {
    e: lib.e, money: lib.money, fullText: 'Täynnä', fullCta: 'Liity jonoon →', arrow: 'Varaa →',
    link: (x) => lib.pageHref('book', 'fi', C.eventWaitlistPath(x) || C.shopHash(x.slug)), img: () => '',
  });
  assert.match(html, /class="card ev is-full"/);
  assert.match(html, /class="pill full">Täynnä/);
  assert.match(html, /href="\/varaa\/#\/jono\/1\/2026-11-07\/33"/);
  assert.match(html, /Liity jonoon →/);
  assert.match(html, /href="\/varaa\/#\/tuote\/perinnesaunotusilta"/);
  assert.match(html, /Varaa →/);
  assert.doesNotMatch(html.split('is-full')[1] || '', /class="card ev is-full"/);
});

test('XSS: tietokannan nimet, kuvaukset ja slug escapattuina; kuvaus pelkkänä tekstinä', () => {
  const html = C.shopEventsHtml([{ ...ev({ slug: 'x"><script>', name: XSS, description_short: `<p>Hei ${XSS}</p>` }), occurrences: [o('2026-11-14T14:00:00Z', '2026-11-14T17:00:00Z')] }], 'fi', {
    e: lib.e, money: lib.money, link: (x) => lib.pageHref('book', 'fi', C.shopHash(x.slug)), img: () => '',
  });
  assert.doesNotMatch(html, /<img|<script|onerror="/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /href="\/varaa\/#\/tuote\/x%22%3E%3Cscript%3E"/);
  assert.equal(C.plainText('<p>A&nbsp;<b>B</b></p>'), 'A B');
});


test('selectHomeEvents: Sipoonjoen joulusauna etusivulle, Naisten jouluista saunailtaa ei nosteta', () => {
  const list = [
    ev({ product_id: 32, slug: 'naisten-joulusauna', name: 'Naisten jouluinen saunailta' }, [o('2026-12-18T14:00:00Z', '2026-12-18T17:00:00Z')]),
    ev({ product_id: 113, slug: 'sipoonjoen-joulusauna', name: 'Sipoonjoen joulusauna', price: 59 }, [o('2026-12-19T12:00:00Z', '2026-12-19T14:00:00Z')]),
    ev({}, [o('2026-11-14T14:00:00Z', '2026-11-14T17:00:00Z')]),
  ];
  assert.deepEqual(C.selectShopEvents(list, NOW).map((x) => x.slug), ['perinnesaunotusilta', 'naisten-joulusauna', 'sipoonjoen-joulusauna']);
  assert.deepEqual(C.selectHomeEvents(list, NOW).map((x) => x.slug), ['perinnesaunotusilta', 'sipoonjoen-joulusauna']);
  const html = C.shopEventsHtml(C.selectHomeEvents(list, NOW), 'fi', {
    e: lib.e, money: lib.money, arrow: 'Varaa →',
    link: (x) => lib.pageHref('book', 'fi', C.shopHash(x.slug)), img: () => '',
  });
  assert.match(html, /data-hide-events="naisten-joulusauna,saunotusrituaali-opiskelijan-vetamana"/);
  assert.match(html, /href="\/varaa\/#\/tuote\/sipoonjoen-joulusauna"/);
  assert.match(html, /Sipoonjoen joulusauna/);
  assert.match(html, /59/);
  assert.doesNotMatch(html, /Naisten jouluinen saunailta/);
  assert.doesNotMatch(html, /href="\/varaa\/#\/tuote\/naisten-joulusauna"/);
});

test('kb-vienti ja snapshot: events_shop public_eventsistä, vain julkiset kentät, puuttuessa pois', () => {
  const sql = readFileSync(join(repo, 'docs/kb-export.sql'), 'utf8');
  assert.match(sql, /'events_shop', booking\.public_events\(current_date, 'shop'\)/);
  const snap = readFileSync(join(repo, 'scripts/kb-snapshot.mjs'), 'utf8');
  assert.match(snap, /if \(Array\.isArray\(raw\.events_shop\)\)/);
  assert.doesNotMatch(snap.slice(snap.indexOf('events_shop')), /'remaining'|'email'|'phone'/);
});

// Piilotapahtuma (UNLISTED_EVENT_SLUGS): ei kortteihin (FI/EN) eikä /varaa/-listalle, mutta viikko-ohjelma, päivänäkymä ja suora linkki toimivat.
test('piilotapahtuma saunotusrituaali-opiskelijan-vetamana: ei etusivun korteissa, data-hide-events FI ja EN; kaupan data säilyy', async () => {
  const W = await import(pathToFileURL(join(repo, 'booking/shop/src/week-live.js')).href);
  const slug = 'saunotusrituaali-opiskelijan-vetamana';
  const list = [
    ev({ product_id: 124, slug, name: 'Saunotusrituaali opiskelijan vetämänä', name_en: 'Sauna ritual led by a student', price: 20 }, [o('2026-12-11T12:00:00Z', '2026-12-11T12:30:00Z'), o('2026-12-11T13:00:00Z', '2026-12-11T13:30:00Z')]),
    ev({ product_id: 113, slug: 'sipoonjoen-joulusauna', name: 'Sipoonjoen joulusauna', price: 59 }, [o('2026-12-19T12:00:00Z', '2026-12-19T14:00:00Z')]),
  ];
  assert.equal(W.isUnlistedEvent({ slug }), true);
  assert.equal(W.isUnlistedEvent({ slug: 'naisten-joulusauna' }), false, 'naisten-joulusauna pysyy /varaa-listalla');
  assert.equal(W.isUnlistedEvent(null), false);
  assert.ok(C.selectShopEvents(list, NOW).some((x) => x.slug === slug), 'kaupan/viikko-ohjelman data sisältää tapahtuman');
  assert.deepEqual(C.selectHomeEvents(list, NOW).map((x) => x.slug), ['sipoonjoen-joulusauna']);
  for (const lang of ['fi', 'en']) {
    const html = C.shopEventsHtml(C.selectHomeEvents(list, NOW), lang, { e: lib.e, money: lib.money, arrow: '→', link: (x) => lib.pageHref('book', lang, C.shopHash(x.slug)), img: () => '' });
    assert.match(html, /data-hide-events="[^"]*saunotusrituaali-opiskelijan-vetamana[^"]*"/, lang);
    assert.doesNotMatch(html, /href="[^"]*tuote\/saunotusrituaali-opiskelijan-vetamana"/, lang);
    assert.doesNotMatch(html, /Saunotusrituaali opiskelijan/, lang);
  }
});

test('/varaa-lista suodattaa piilotapahtumat vain listanäkymässä (päivänäkymä ja tuotesivu eivät käytä suodatinta)', () => {
  const src = readFileSync(join(repo, 'booking/shop/src/shop.js'), 'utf8');
  assert.equal((src.match(/isUnlistedEvent/g) || []).length, 2, 'import + yksi käyttö');
  assert.match(src, /const cat = listedProducts\([^\n]*\)\.filter\(\(p\) => !isUnlistedEvent\(p\)\);/);
  assert.match(src, /import \{ isUnlistedEvent \} from '\.\/week-live\.js';/);
});
