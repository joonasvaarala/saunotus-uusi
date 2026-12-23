// Vuorokohtainen hintavariantti-ale (äkkilähtö): puhdas logiikka + etusivun viikko-ohjelman renderöinti.
import test from 'node:test';
import assert from 'node:assert/strict';
import { slotVariantDiscount, bestSlotDiscount, variantBadgeText } from '../booking/shop/src/slot-discount.js';
import { buildWeek } from '../booking/shop/src/week-grid-logic.js';
import { weekGridTree, toHtml } from '../booking/shop/src/week-grid-view.js';
import { shopHrefs } from '../booking/shop/src/week-grid.js';
import { gridTexts } from '../src/week-grid.mjs';

test('slotVariantDiscount: laskee alennusprosentin kun vuorohinta < normaalihinta', () => {
  assert.deepEqual(slotVariantDiscount(29.5, 59), { price: 29.5, was: 59, pct: 50 });
  assert.deepEqual(slotVariantDiscount('29.50', '59.00'), { price: 29.5, was: 59, pct: 50 });
  assert.equal(slotVariantDiscount(59, 59), null);
  assert.equal(slotVariantDiscount(65, 59), null);
  assert.equal(slotVariantDiscount(null, 59), null);
  assert.equal(slotVariantDiscount(29.5, null), null);
  assert.equal(slotVariantDiscount(0, 59), null);
});

test('bestSlotDiscount: valitsee halvimman vapaan vuoron ja tunnistaa sekahintaisen päivän', () => {
  const slots = [
    { rule_id: 93, price: 29.5 },
    { rule_id: 98, price: 59 },
  ];
  const best = bestSlotDiscount(slots, 59, (s) => s.price);
  assert.equal(best.price, 29.5);
  assert.equal(best.was, 59);
  assert.equal(best.pct, 50);
  assert.equal(best.hasHigher, true);
  assert.equal(best.discountedSlots.length, 1);

  const onlyDeal = bestSlotDiscount([{ rule_id: 93, price: 29.5 }], 59, (s) => s.price);
  assert.equal(onlyDeal.hasHigher, false);
});

test('variantBadgeText: FI ja EN merkintä', () => {
  assert.equal(variantBadgeText(50, 'fi'), 'Äkkilähtö −50 %');
  assert.equal(variantBadgeText(50, 'en'), 'Last-minute −50%');
});

test('week-grid: tapahtuman alennettu hintavariantti näkyy etusivun kalenterissa terrakotta-merkillä', () => {
  const events = [{
    product_id: 113,
    slug: 'sipoonjoen-joulusauna',
    name: 'Sipoonjoen joulusauna',
    name_en: 'Sipoonjoki Christmas Sauna',
    category: 'event',
    price: 59,
    occurrences: [
      { rule_id: 93, starts_at: '2026-12-23T12:00:00+00:00', ends_at: '2026-12-23T14:00:00+00:00', status: 'available', remaining: 5, price: 29.5 },
      { rule_id: 98, starts_at: '2026-12-23T14:00:00+00:00', ends_at: '2026-12-23T16:00:00+00:00', status: 'available', remaining: 2, price: 59 },
      { rule_id: 103, starts_at: '2026-12-23T16:00:00+00:00', ends_at: '2026-12-23T18:00:00+00:00', status: 'full', remaining: 0, price: 59 },
    ],
  }];
  const model = buildWeek({
    start: '2026-12-23',
    today: '2026-12-23',
    now: Date.parse('2026-12-23T09:45:00Z'),
    rows: [],
    catalog: [],
    care: [],
    events,
    offers: [],
    lang: 'fi',
    hrefs: shopHrefs('/varaa/'),
  });
  const ev = model.days[0].events[0];
  assert.equal(ev.pct, '50');
  assert.equal(ev.priceKind, 'from-per');
  assert.match(ev.price, /29,50/);
  assert.match(ev.was, /59/);
  assert.equal(ev.saleTimes.length, 1);

  const html = weekGridTree(model, gridTexts('fi'), {}).map(toHtml).join('');
  assert.ok(html.includes('vk-evt is-deal'), 'vk-evt is-deal');
  assert.ok(html.includes('vk-deal">Äkkilähtö −50 %</span>'), 'Äkkilähtö −50 % badge');
  assert.ok(html.includes('<s>59 €</s>'), 'strikethrough 59 €');
  assert.ok(html.includes('alk. <b>29,50 €</b> / hlö'), 'alk. 29,50 € / hlö');
  assert.ok(html.includes('vk-t is-deal">' + ev.saleTimes[0] + '</span>'), 'discounted time highlighted');

  const modelEn = buildWeek({
    start: '2026-12-23',
    today: '2026-12-23',
    now: Date.parse('2026-12-23T09:45:00Z'),
    rows: [],
    catalog: [],
    care: [],
    events,
    offers: [],
    lang: 'en',
    hrefs: shopHrefs('/en/book/'),
  });
  const htmlEn = weekGridTree(modelEn, gridTexts('en'), {}).map(toHtml).join('');
  assert.ok(htmlEn.includes('vk-deal">Last-minute −50%</span>'), 'EN badge');
});

test('week-grid: normaalihintainen tapahtuma ei saa ale-merkkiä', () => {
  const events = [{
    product_id: 113,
    slug: 'sipoonjoen-joulusauna',
    name: 'Sipoonjoen joulusauna',
    category: 'event',
    price: 59,
    occurrences: [
      { rule_id: 98, starts_at: '2026-12-23T14:00:00+00:00', ends_at: '2026-12-23T16:00:00+00:00', status: 'available', remaining: 2, price: 59 },
    ],
  }];
  const model = buildWeek({
    start: '2026-12-23',
    today: '2026-12-23',
    now: Date.parse('2026-12-23T09:45:00Z'),
    rows: [],
    catalog: [],
    care: [],
    events,
    offers: [],
    lang: 'fi',
    hrefs: shopHrefs('/varaa/'),
  });
  const html = weekGridTree(model, gridTexts('fi'), {}).map(toHtml).join('');
  assert.ok(!html.includes('vk-deal') && !html.includes('is-deal'), 'ei ale-merkkiä');
});
