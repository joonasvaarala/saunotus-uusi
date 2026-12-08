// booking_392 / HALL-KASSA-02: pikakassan myynnin haku ja hinnoittelu kaikille tuotteille.
// Tuotefixturet vastaavat tuotannon hinnoittelua (luettu SELECTillä 8.12.2026). Palvelin on ratkaiseva; täällä testataan esikatselun peilaus,
// kassalta lähtevä payload (ei hintoja) ja virhekoodien suomennokset. SQL-puoli: booking/supabase/tests/pos/t392_pos_counter_pricing.sql.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { priceCounter, counterLine, saleInputs, counterEligibility, pricingText, todayHelsinki, isoDow } from '../admin/pos-pricing.js';
import { searchSaleProducts, saleOptions, needsSalePanel, cartAddSale, cartAdd, cartTotal, cartSetQty, cartLineKey, checkoutItems, saleErrorKey, saleNote, checkUnbookedNote, moveHi, enterTarget } from '../admin/pos-logic.js';
import { POS_SALE_TEXTS, posText } from '../admin/pos-texts.js';
import { createAdminMock } from '../admin/options-mock.js';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const md5 = (rel) => createHash('md5').update(readFileSync(new URL(rel, import.meta.url))).digest('hex');
const P = (o) => ({ active: true, vat_rate: 25.5, variants: [], config: {}, ...o });
const V = (o) => ({ active: true, ...o });

// --- tuotannon hinnoittelutyypit ---
const perUnit = P({ id: 82, name: 'Virvoitusjuoma', category: 'product_rental', price_type: 'per_unit', price: 3.5, config: { pos_enabled: true } });
const fixed = P({ id: 13, name: 'Perinnesaunotus ryhmälle', category: 'treatment', price_type: 'fixed', price: 499 });
const perPerson = P({ id: 1, name: 'Yleinen vuoro', category: 'public_sauna', price_type: 'per_person', price: 29, variants: [V({ id: 37, label: 'Joulun ja välipäivien yleinen sauna 24.–30.12.2026', price: 35, valid_from: '2026-12-24', valid_to: '2026-12-30' })] });
const perHour = P({ id: 27, name: 'Perinnesaunotus jälkilöylyille', category: 'ceremony', price_type: 'per_hour', price: 150 });
const hoito = P({ id: 10, name: 'Saunahoito', category: 'treatment', price_type: 'base_plus_extra_person', price: 99, included_persons: 1, extra_person_price: 35 });
const saunotus = P({ id: 11, name: 'Saunotus', category: 'treatment', price_type: 'base_plus_extra_person', price: 210, included_persons: 1, extra_person_price: 60 });
const syva = P({ id: 12, name: 'Syväsaunotus', category: 'treatment', price_type: 'base_plus_extra_person', price: 290, included_persons: 1, extra_person_price: 70 });
const oma = P({ id: 25, name: 'Oma savusaunavuoro', category: 'private_sauna', price_type: 'from', price: 250, extra_person_price: 10, variants: [
  V({ id: 3, label: 'La–su klo 13–14', price: 250, weekdays: [6, 7], extra_person_price: 10, active: false }),
  V({ id: 7, label: 'Pe lyhyt klo 14–16', price: 300, weekdays: [5], extra_person_price: 10 }),
  V({ id: 42, label: 'La klo 13–14', price: 350, weekdays: [6], included_persons: 8, extra_person_price: 10 }),
  V({ id: 43, label: 'Su klo 13–14', price: 300, weekdays: [7], included_persons: 8, extra_person_price: 10 }),
  V({ id: 90, label: 'Vanhentunut', price: 100, valid_to: '2026-01-01' }),
] });
const synt = P({ id: 28, name: 'Perinnesaunotus yksityisvuorolle', category: 'ceremony', price_type: 'from', price: 350, variants: [V({ id: 15, label: '9–16 hlö', price: 525, persons_min: 9, persons_max: 16 }), V({ id: 16, label: '1–8 hlö', price: 350, persons_min: 1, persons_max: 8 })] });
const yksi = P({ id: 70, name: 'Yhden hinnan vuoro', category: 'private_sauna', price_type: 'from', price: 100, variants: [V({ id: 71, label: 'Ma–pe', price: 120 })] });
const deposit = P({ id: 114, name: 'Intro Course', category: 'training', price_type: 'deposit', price: 200, deposit_amount: 200 });
const deposit2 = P({ id: 121, name: 'A Journey Through Finnish Sauna', category: 'training', price_type: 'deposit', price: 570, deposit_amount: 570 });
const variable = P({ id: 50, name: 'Työhyvinvointipäivät ja ryhmät (tarjouspyyntö)', category: 'corporate', price_type: 'variable', price: null });
const gift = P({ id: 38, name: 'Avoin lahjakortti', category: 'gift_card', price_type: 'variable', price: 58 });
const season = P({ id: 99, name: 'Kausikortti', category: 'season_card', price_type: 'fixed', price: 100 });
const off = P({ id: 98, name: 'Poistunut tuote', category: 'treatment', price_type: 'fixed', price: 10, active: false });
const ALL = [perUnit, fixed, perPerson, perHour, hoito, saunotus, syva, oma, synt, yksi, deposit, deposit2, variable, gift, season, off];
const D = '2026-12-10';   // torstai
const price = (p, o, d = D) => { const r = priceCounter(p, o, d); assert.equal(r.ok, true, JSON.stringify(r)); return r.pricing; };

test('per_unit ja fixed: perushinta, ei henkilö- eikä tuntikenttää', () => {
  assert.equal(price(perUnit, {}).package_price, 3.5);
  assert.equal(price(fixed, {}).package_price, 499);
  assert.equal(price(fixed, {}).persons, undefined);
  assert.deepEqual(saleInputs(perUnit), { variant: false, variantRequired: false, persons: false, hours: false, personsDefault: 1 });
  assert.equal(saleInputs(fixed).persons, false);
});

test('per_person: hinta × henkilöt; oletus 1; joulun hinta valitaan myyntipäivälle automaattisesti', () => {
  assert.equal(price(perPerson, {}).package_price, 29);
  assert.equal(price(perPerson, { persons: 3 }).package_price, 87);
  const xmas = price(perPerson, { persons: 2 }, '2026-12-25');
  assert.equal(xmas.package_price, 70);
  assert.equal(xmas.price_variant_id, 37);
  assert.equal(xmas.variant_auto, true);
  assert.equal(price(perPerson, { persons: 2 }, '2026-12-31').package_price, 58);
  assert.equal(saleInputs(perPerson).persons, true);
  assert.equal(counterLine(price(perPerson, { persons: 3 }), 1).quantity, 3);   // rivi 3 × 29 €, kuten palvelin
});

test('per_hour: hinta × tunnit, desimaalit sallittu, oletus 1 h', () => {
  assert.equal(price(perHour, {}).package_price, 150);
  assert.equal(price(perHour, { hours: 1.5 }).package_price, 225);
  assert.equal(price(perHour, { hours: 0.25 }).package_price, 37.5);
  assert.equal(price(perHour, { hours: 24 }).package_price, 3600);
  assert.equal(priceCounter(perHour, { hours: 25 }, D).code, 'invalid_items');
  assert.equal(priceCounter(perHour, { hours: 1.234 }, D).code, 'invalid_items');
  assert.equal(saleInputs(perHour).hours, true);
});

test('base_plus_extra_person: Saunahoito 1 hlö 99, 2 hlö 134, 3 hlö 169, 4 hlö 204 €', () => {
  assert.deepEqual([1, 2, 3, 4].map((n) => price(hoito, { persons: n }).package_price), [99, 134, 169, 204]);
  assert.equal(price(hoito, {}).package_price, 99);
  assert.deepEqual([1, 2, 3].map((n) => price(saunotus, { persons: n }).package_price), [210, 270, 330]);
  assert.deepEqual([1, 2, 3].map((n) => price(syva, { persons: n }).package_price), [290, 360, 430]);
  const two = price(hoito, { persons: 2 });
  assert.equal(two.extra_persons, 1);
  assert.equal(two.extra_person_price, 35);
  assert.deepEqual(counterLine(two, 1), { quantity: 1, unit_price: 134, line_total: 134 });
  assert.deepEqual(counterLine(two, 2), { quantity: 1, unit_price: 268, line_total: 268 });
  assert.equal(saleInputs(hoito).persons, true);
  assert.equal(priceCounter(hoito, { persons: 0 }, D).code, 'invalid_items');
  assert.equal(priceCounter(hoito, { persons: 201 }, D).code, 'invalid_items');
});

test('from: hintavaihtoehto vaaditaan, kun niitä on useita; yksi vaihtoehto valitaan itse', () => {
  assert.equal(priceCounter(oma, {}, D).code, 'variant_required');
  assert.equal(saleInputs(oma, D).variantRequired, true);
  assert.equal(price(oma, { variantId: 7 }).package_price, 300);
  assert.equal(price(oma, { variantId: 7 }).variant_auto, false);
  // vaihtoehdossa sisältyvät henkilöt: yli 8 hlö maksaa 10 € / hlö
  assert.equal(price(oma, { variantId: 42 }).package_price, 350);
  assert.equal(price(oma, { variantId: 42, persons: 8 }).package_price, 350);
  assert.equal(price(oma, { variantId: 42, persons: 10 }).package_price, 370);
  assert.equal(price(oma, { variantId: 42, persons: 10 }).extra_persons, 2);
  // ilman sisältyviä henkilöitä lisähenkilö ei lisää hintaa (kuten palvelin), joten kenttää ei näytetä
  assert.equal(price(oma, { variantId: 7, persons: 12 }).package_price, 300);
  assert.equal(saleInputs(oma, D, 7).persons, false);
  assert.equal(saleInputs(oma, D, 42).persons, true);
  assert.equal(saleInputs(oma, D, 42).personsDefault, 8);
  // yksi voimassa oleva vaihtoehto
  assert.equal(price(yksi, {}).package_price, 120);
  assert.equal(price(yksi, {}).variant_auto, true);
  assert.equal(saleInputs(yksi, D).variantRequired, false);
  assert.equal(saleInputs(yksi, D).variant, true);
  // henkilörajat
  assert.equal(price(synt, { variantId: 15, persons: 10 }).package_price, 525);
  assert.equal(priceCounter(synt, { variantId: 15, persons: 4 }, D).code, 'invalid_variant');
  assert.equal(priceCounter(synt, { variantId: 16, persons: 9 }, D).code, 'invalid_variant');
});

test('from: vieras, passiivinen tai vanhentunut hintavaihtoehto hylätään', () => {
  assert.equal(priceCounter(oma, { variantId: 999 }, D).code, 'invalid_variant');
  assert.equal(priceCounter(oma, { variantId: 3 }, D).code, 'invalid_variant');
  assert.equal(priceCounter(oma, { variantId: 90 }, D).code, 'invalid_variant');
  assert.equal(priceCounter(hoito, { variantId: 7 }, D).code, 'invalid_variant');
});

test('deposit: varausmaksu product_config.deposit_amount -arvosta', () => {
  assert.equal(price(deposit, {}).package_price, 200);
  assert.equal(price(deposit2, {}).package_price, 570);
  assert.equal(price(P({ ...deposit, deposit_amount: null, config: { deposit_amount: 150 } }), {}).package_price, 150);
});

test('variable, lahjakortti, kausikortti ja passiivinen tuote eivät kelpaa tuotteena', () => {
  assert.equal(priceCounter(variable, {}, D).code, 'not_counter_product');
  assert.equal(priceCounter(gift, {}, D).code, 'not_counter_product');
  assert.equal(priceCounter(season, {}, D).code, 'not_counter_product');
  assert.equal(priceCounter(off, {}, D).code, 'not_counter_product');
  assert.equal(counterEligibility(variable).reason, 'variable');
  assert.equal(counterEligibility(gift).reason, 'card');
  assert.equal(counterEligibility(off).reason, 'inactive');
  assert.equal(counterEligibility(hoito).ok, true);
});

test('päivä ja viikonpäivä Suomen ajassa', () => {
  assert.equal(isoDow('2026-12-13'), 7);
  assert.equal(isoDow('2026-12-12'), 6);
  assert.equal(isoDow('2026-12-07'), 1);
  assert.equal(todayHelsinki(new Date('2026-12-31T22:30:00Z')), '2027-01-01');
  assert.equal(todayHelsinki(new Date('2026-12-08T10:00:00Z')), '2026-12-08');
});

test('hakuselite: kaikki aktiiviset tuotteet, ei 8 tuloksen rajaa, kortit pois, muuttuva hinta ohjaa vapaaseen riviin', () => {
  const many = Array.from({ length: 30 }, (_, i) => P({ id: 200 + i, name: `Hoito ${i}`, category: 'treatment', price_type: 'fixed', price: 10 + i }));
  const catalog = [{ product_id: 82, name: 'Virvoitusjuoma', price: 3.5, vat_rate: 25.5 }];
  const hit = (q, extra = []) => searchSaleProducts({ products: [...ALL, ...many, ...extra], catalog }, q);
  assert.equal(hit('hoito').filter((r) => /^Hoito \d+$/.test(r.name)).length, 30, 'ei tulosrajaa');
  assert.ok(hit('hoito').length > 8);
  assert.deepEqual(hit('saunahoito').map((r) => r.product_id), [10]);
  assert.equal(hit('saunahoito')[0].pos, false);
  assert.equal(hit('virvoitus')[0].pos, true);
  assert.deepEqual(hit('lahjakortti'), []);
  assert.deepEqual(hit('kausikortti'), []);
  assert.deepEqual(hit('poistunut'), []);
  const v = hit('työhyvinvointi');
  assert.equal(v.length, 1);
  assert.equal(v[0].sellable, false);
  assert.equal(v[0].reason, 'variable');
  assert.deepEqual(hit(''), []);
  // koodi (slug) ja tuotenumero
  assert.deepEqual(hit('peru-yksityinen', [P({ id: 301, name: 'Koodituote', slug: 'peru-yksityinen', category: 'treatment', price_type: 'fixed', price: 5 })]).map((r) => r.product_id), [301]);
  assert.equal(hit('10')[0].product_id, 10);
  // katalogituote, jota ei ole tuotelistassa, löytyy silti (esim. admin_list_products epäonnistui)
  assert.equal(searchSaleProducts({ products: [], catalog }, 'virvo')[0].product_id, 82);
  const opts = saleOptions(hit('saunahoito'), 'saunahoito');
  assert.equal(opts.at(-1).type, 'custom');
  assert.equal(enterTarget(opts, -1).type, 'product');
  assert.equal(enterTarget([], -1), null);
  assert.equal(moveHi(-1, 1, 3), 0);
  assert.equal(moveHi(0, -1, 3), 2);
});

test('paneeli tarvitaan: ei pos-kanavassa, tai hinta riippuu henkilöistä, tunneista tai vaihtoehdosta', () => {
  const it = (p, pos) => ({ product: p, pos });
  assert.equal(needsSalePanel(it(perUnit, true), D), false, 'pikapainike per_unit -> suoraan koriin');
  assert.equal(needsSalePanel(it(fixed, false), D), true, 'ei pos-kanavassa -> ilman varausta -paneeli');
  assert.equal(needsSalePanel(it(hoito, true), D), true);
  assert.equal(needsSalePanel(it(perHour, true), D), true);
  assert.equal(needsSalePanel(it(oma, true), D), true);
});

test('cartAddSale: esikatselu peilaa palvelinta; virheellinen valinta ei lisää riviä', () => {
  const ok = cartAddSale([], { product: hoito, pos: false, persons: 2, note: 'Hunajahoito', date: '2026-12-12' }, D);
  assert.equal(ok.ok, true);
  const row = ok.cart[0];
  assert.equal(row.kind, 'sale');
  assert.equal(row.unit_price, 134);
  assert.equal(row.unbooked, true);
  assert.equal(cartTotal(ok.cart), 134);
  assert.equal(cartLineKey(row), row.line_key);
  assert.equal(cartTotal(cartSetQty(ok.cart, row.line_key, 2)), 268);
  // sama tuote kahdesti: omat rivit, pikapainikkeen rivi ei yhdisty hakuriviin
  const twice = cartAddSale(ok.cart, { product: hoito, pos: false, persons: 4 }, D);
  assert.equal(twice.cart.length, 2);
  assert.equal(cartTotal(twice.cart), 134 + 204);
  assert.equal(cartAdd(cartAdd([], { product_id: 82, name: 'Juoma', price: 3.5, vat_rate: 25.5 }), { product_id: 82, name: 'Juoma', price: 3.5, vat_rate: 25.5 })[0].quantity, 2);
  const bad = cartAddSale([], { product: oma, pos: false }, D);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'variant_required');
  assert.equal(cartAddSale([], { product: variable, pos: false }, D).code, 'not_counter_product');
});

test('payload: kassalta lähtee vain tuote, määrä ja valinnat; hintaa, ALV:tä tai laskettua summaa ei lähetetä', () => {
  let cart = cartAddSale([], { product: hoito, pos: false, persons: 2, date: '2026-12-12', note: 'Hunajahoito' }, D).cart;
  cart = cartAddSale(cart, { product: oma, pos: false, price_variant_id: 42, persons: 10 }, D).cart;
  cart = cartAddSale(cart, { product: perHour, pos: true, hours: 1.5 }, D).cart;
  cart = cartAddSale(cart, { product: fixed, pos: false }, D).cart;
  cart = cartAdd(cart, { product_id: 82, name: 'Virvoitusjuoma', price: 3.5, vat_rate: 25.5 });
  const items = checkoutItems(cart, 'fi');
  assert.deepEqual(items[0], { product_id: 10, quantity: 1, unbooked: true, note: '12.12.2026, 2 hlö, Hunajahoito', persons: 2 });
  assert.deepEqual(items[1], { product_id: 25, quantity: 1, unbooked: true, note: 'La klo 13–14, 10 hlö', persons: 10, price_variant_id: 42 });
  assert.deepEqual(items[2], { product_id: 27, quantity: 1, hours: 1.5 }, 'pos-kanavan tuoteriville ei notea eikä unbooked-merkintää');
  assert.deepEqual(items[3], { product_id: 13, quantity: 1, unbooked: true });
  assert.deepEqual(items[4], { product_id: 82, quantity: 1 });
  const flat = JSON.stringify(items);
  assert.equal(/unit_price|price"|vat_rate|total|package_price|line_total/.test(flat.replace(/price_variant_id/g, '')), false, flat);
  assert.equal(saleNote({ persons: 1, date: '', note: '' }, 'en'), '1 guest');
});

test('muistiinpano: enintään 200 merkkiä, ei kulmasulkua', () => {
  assert.equal(checkUnbookedNote('x'.repeat(200)).ok, true);
  assert.equal(checkUnbookedNote('x'.repeat(201)).error, 'note_len');
  assert.equal(checkUnbookedNote('a<b').error, 'note_lt');
});

test('palvelimen BK001-koodit -> suomenkielinen tekstiavain', () => {
  for (const code of ['variant_required', 'invalid_variant', 'not_counter_product', 'price_locked']) {
    const key = saleErrorKey({ code });
    assert.equal(key, `sale_err_${code}`);
    assert.ok(posText(key, 'fi') !== key && /[a-zäö]{4}/.test(posText(key, 'fi')), `${key} FI`);
    assert.ok(posText(key, 'en') !== posText(key, 'fi'), `${key} EN`);
  }
  assert.equal(saleErrorKey({ code: 'invalid_items' }), null, 'invalid_items näyttää palvelimen oman viestin');
  assert.equal(saleErrorKey({ code: 'x', details: { details: 'variant_required' } }), 'sale_err_variant_required');
  assert.equal(saleErrorKey(null), null);
});

test('hintaerittely: suomi ja englanti', () => {
  assert.equal(pricingText(price(hoito, { persons: 2 }), { fmt: (n) => `${n} €` }), '99 € + 1 lisähenkilö × 35 €, 2 hlö');
  assert.equal(pricingText(price(hoito, { persons: 3 }), { lang: 'en', fmt: (n) => `${n} €` }), '99 € + 2 extra guests × 35 €, 3 guests');
  assert.equal(pricingText(price(perHour, { hours: 1.5 }), { fmt: (n) => `${n} €` }), '1,5 h × 150 €');
  assert.equal(pricingText(price(perPerson, { persons: 3 }), { fmt: (n) => `${n} €` }), '3 hlö × 29 €');
  assert.equal(pricingText(price(oma, { variantId: 42, persons: 10 }), { fmt: (n) => `${n} €` }), 'La klo 13–14, 350 € + 2 lisähenkilöä × 10 €, 10 hlö');
  assert.equal(pricingText(null), '');
});

// --- mock vastaa palvelimen sääntöjä (kokeilutila ja UI-testit) ---
test('mock admin_pos_checkout: hinnoittelu, unbooked, price_locked ja BK001-koodit kuten palvelimella', async () => {
  const mock = createAdminMock({ delay: 0 });
  const call = (items) => mock.rpc('admin_pos_checkout', { p_items: items, p_locale: 'fi', p_email: null });
  const st = mock.state;
  st.products.push(P({ id: 910, name: 'Mock hoito', category: 'treatment', price_type: 'base_plus_extra_person', price: 99, included_persons: 1, extra_person_price: 35, config: {} }));
  st.products.push(P({ id: 911, name: 'Mock vuoro', category: 'private_sauna', price_type: 'from', price: 250, config: {}, variants: [V({ id: 1, label: 'A', price: 250 }), V({ id: 2, label: 'B', price: 300 })] }));
  const o = await call([{ product_id: 910, quantity: 1, unbooked: true, persons: 2, note: 'x' }]);
  assert.equal(o.total, 134);
  assert.equal(o.lines[0].pricing.package_price, 134);
  assert.equal(o.lines[0].unbooked, true);
  await assert.rejects(call([{ product_id: 911, quantity: 1, unbooked: true }]), (e) => e.code === 'variant_required');
  assert.equal((await call([{ product_id: 911, quantity: 1, unbooked: true, price_variant_id: 2 }])).total, 300);
  await assert.rejects(call([{ product_id: 910, quantity: 1, unbooked: true, unit_price: 1 }]), (e) => e.code === 'price_locked');
  await assert.rejects(call([{ product_id: 910, quantity: 1, persons: 2 }]), (e) => e.code === 'not_counter_product');
  await assert.rejects(call([{ product_id: 910, quantity: 1, unbooked: true, persons: 0 }]), (e) => e.code === 'invalid_items');
});

// --- migraatio 392 repossa ---
test('booking_392 repossa: PROD-versionimi, otsikkoon vain ajettu- ja rollback-rivit, rollback tavu-identtinen', () => {
  const mig = 'booking/supabase/migrations/20261208110446_booking_392_counter_pricing_all_products.sql';
  const rb = 'booking/supabase/rollbacks/20261208110446_booking_392_ROLLBACK.sql';
  const text = read(`../../${mig}`);
  const lines = text.split('\n');
  assert.match(lines[0], /^-- Ajettu: DEV 20261208110425, PROD 20261208110446/);
  assert.match(lines[1], /^-- Rollback: rollbacks\/20261208110446_booking_392_ROLLBACK\.sql$/);
  const body = lines.slice(2).join('\n');
  assert.equal(createHash('md5').update(body).digest('hex'), 'ab90aa36d669e90fad99ecac44a5285d', 'SQL-runko = Bottiavustuksen ajama lähde');
  assert.equal(md5(`../../${rb}`), '4ced24854dc773b8726278851016e4cd');
  assert.match(body, /create or replace function booking\._counter_price\(/);
  assert.match(body, /create function booking\._counter_lines\(/);
  assert.match(body, /\bpricing jsonb\b/);
  assert.match(body, /variant_required/);
});

// --- tuonti 221 ---
test('pending-import-221: vain uudet ui.pos-avaimet, FI, normal, vastaa koodin sanakirjaa', () => {
  const rows = JSON.parse(read('../../content/site-texts.pending-import-221.json'));
  assert.equal(rows.length, Object.keys(POS_SALE_TEXTS.fi).length);
  assert.ok(rows.length >= 30);
  const seen = new Set();
  for (const r of rows) {
    assert.equal(r.lang, 'fi');
    assert.equal(r.class, 'normal');
    assert.equal(r.kind, 'plain');
    assert.match(r.key, /^ui\.pos\.[a-z_]+$/);
    assert.ok(!seen.has(r.key), `kaksoisavain ${r.key}`);
    seen.add(r.key);
    assert.equal(r.text, POS_SALE_TEXTS.fi[r.key.slice('ui.pos.'.length)], r.key);
    assert.ok(r.text.length <= r.max_len);
    assert.deepEqual(r.placeholders, []);
  }
  // jokaiselle FI-avaimelle on EN-vastine varasanakirjassa
  assert.deepEqual(Object.keys(POS_SALE_TEXTS.en).sort(), Object.keys(POS_SALE_TEXTS.fi).sort());
  // ei päällekkäin aiempien tuontien kanssa (create-only): avaimet eivät ole vanhoissa ui.pos-sanakirjoissa
  const old = new Set();
  for (const f of ['12', '16', '17', '18', '113', '159', '179', '182', '192', '200', '211']) {
    try { for (const r of JSON.parse(read(`../../content/site-texts.pending-import-${f}.json`))) old.add(r.key); } catch { /* ei tiedostoa */ }
  }
  for (const r of rows) assert.equal(old.has(r.key), false, `${r.key} on jo tuotu`);
});

test('pos-screen: haku ei rajaa tuloksia, paneeli lähettää valinnat, summan poikkeama estää maksun', () => {
  const src = read('../admin/pos-screen.js');
  assert.match(src, /searchSaleProducts\(\{ products: allProducts, catalog, lang: getLang\(\) \}, sale\.q\)/);
  assert.doesNotMatch(src, /searchSaleProducts\([^)]*,\s*8\)/);
  assert.match(src, /const saleMismatch = /);
  assert.match(src, /if \(saleMismatch\(res\)\) \{[\s\S]*?await voidOpen\(\);[\s\S]*?return;/);
  assert.match(src, /if \(saleMismatch\(created\)\) throw/);
  assert.match(src, /saleErrorKey\(e\)/);
  assert.match(src, /pricingText\(l\.pricing/);
});
