// Usean vuosikortin osto (booking_356) ja kortinhaltijat + alkupäivä (booking_357), Joonaksen päätökset 30.11.2026.
// Kassa: määrä 1..max_quantity (hinta = kannan yksikköhinta × määrä), yhteinen koodi (seats N) tai oma koodi jokaiselle (haltijalomakkeet,
// ostaja = haltija 1 tai kaikki N), Voimassa heti / myöhemmin (min_start_date..max_start_date). Koodivaraus 1..max_persons, annual_card_not_started.
// Kiitossivu codes[] + haltijat, sähköposti (ostaja + haltija), hallinta cards[] + holder. Tekstit pending-import-199 (FI+EN).
// SQL-käyttäytyminen: booking/supabase/tests/discounts/t357_annual_multi_holders.sql (paikallinen PG, ei CI:ssä).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, cpSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, dirname, join } from 'node:path';
import * as L from '../shop/src/annual-multi-logic.js';
import { ANNUAL_MULTI_TEXTS } from '../shop/src/annual-multi-texts.js';
import { DISCOUNT_TEXTS } from '../shop/src/discount-texts.js';
import { annualCardModel } from '../admin/annual-card-logic.js';
import { ANNUAL_CARD_TEXTS } from '../admin/annual-card-texts.js';
const tmp = mkdtempSync(join(tmpdir(), 'vk-monta-'));
cpSync(new URL('../shop/src/', import.meta.url), tmp, { recursive: true });
cpSync(new URL('../shared/sb.js', import.meta.url), join(tmp, 'sb.js'));
writeFileSync(join(tmp, 'package.json'), '{"type":"module"}');
const { createShopMock } = await import(pathToFileURL(join(tmp, 'shop-mock.js')).href);
const { createOrderMock } = await import(pathToFileURL(join(tmp, 'order-mock.js')).href);

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const rd = (p) => readFileSync(resolve(root, p), 'utf8');
const md5 = (p) => createHash('md5').update(readFileSync(resolve(root, p))).digest('hex');
const SHOP = rd('booking/shop/src/shop.js'), ORDER = rd('booking/shop/src/order.js');
const M356 = 'booking/supabase/migrations/20261130143947_booking_356_annual_card_multi_seat.sql';
const M357 = 'booking/supabase/migrations/20261130143952_booking_357_annual_card_holders_start.sql';

test('migraatiot 355–357 repossa tavu-identtisinä (md5), rollbackit olemassa, vain booking-skeemaa', () => {
  assert.equal(md5('booking/supabase/migrations/20261130131905_booking_355_annual_code_preview_contact.sql'), '4fc83cfa3218b5f41c2b74da8a094581');
  assert.equal(md5(M356), '99b3b41f461d221150c72dd77e2703cd');
  assert.equal(md5(M357), '2691f7e1870a7571f08420d9d4034f0c');
  for (const f of ['20261130131905_booking_355', '20261130143947_booking_356', '20261130143952_booking_357']) assert.ok(existsSync(resolve(root, `booking/supabase/rollbacks/${f}_ROLLBACK.sql`)), f);
  for (const p of [M356, M357]) { const s = rd(p); assert.doesNotMatch(s, /\bpublic\.\w+\(/i); assert.doesNotMatch(s, /set\s+annual_card_sale_enabled|update booking\.settings/i); }
  const rb = rd('booking/supabase/rollbacks/20261130143952_booking_357_ROLLBACK.sql');
  assert.match(rb, /drop function if exists booking\.public_buy_annual_card\(text, text, text, boolean, text, jsonb, integer, text, jsonb, date\)/);
  assert.match(rb, /grant execute on function booking\.public_buy_annual_card\(text, text, text, boolean, text, jsonb, integer, text\) to anon, authenticated, service_role/);
});

test('logiikka: määrä, hinta kannan yksikköhinnasta, koodimuodot, vanha kutsu yhdelle kortille', () => {
  assert.equal(L.annualQtyMax({ max_quantity: 10 }), 10);
  assert.equal(L.annualQtyMax({ max_quantity: 99 }), 10);
  assert.equal(L.annualQtyMax({}), 1, 'vanha palvelin → ei määrävalintaa');
  assert.equal(L.clampQty(0, 10), 1); assert.equal(L.clampQty(11, 10), 10); assert.equal(L.clampQty('3', 10), 3);
  assert.equal(L.annualTotal(290, 3), 870); assert.equal(L.annualTotal(289.9, 3), 869.7);
  assert.deepEqual(L.annualCodeModes({ code_modes: ['shared', 'separate'] }), ['shared', 'separate']);
  assert.deepEqual(L.annualCodeModes({ code_modes: ['shared', 'separate'] }, { separateEnabled: false }), ['shared']);
  assert.deepEqual(L.annualCodeModes({}), ['shared']);
  assert.equal(L.defaultCodeMode({ default_code_mode: 'shared', code_modes: ['shared', 'separate'] }), 'shared');
  assert.equal(L.sharedMaxPersons({ max_persons_per_card: 1 }, 4), 4);
  assert.deepEqual(L.annualBuyArgs({ qty: 1 }), {}, 'yksi kortti heti = vanha kutsu');
  assert.deepEqual(L.annualBuyArgs({ qty: 3, mode: 'shared' }), { p_quantity: 3, p_code_mode: 'shared' });
  assert.deepEqual(L.annualBuyArgs({ qty: 1, startDate: '2027-01-15' }), { p_start_date: '2027-01-15' });
  assert.deepEqual(L.annualBuyArgs({ qty: 2, mode: 'separate', holders: [{ slot: 2, name: ' Kalle ', email: 'k@x.fi', phone: '040 1' }] }),
    { p_quantity: 2, p_code_mode: 'separate', p_holders: [{ name: 'Kalle', email: 'k@x.fi', phone: '040 1' }] }, 'slot ei mene palvelimelle');
});

test('logiikka: haltijalomakkeet (ostaja = haltija 1 → N−1, muuten N), virheet oikean haltijan kohdalle, alkupäivä rajoissa', () => {
  assert.deepEqual(L.holderSlots(3, 'separate', true), [2, 3]);
  assert.deepEqual(L.holderSlots(3, 'separate', false), [1, 2, 3]);
  assert.deepEqual(L.holderSlots(3, 'shared'), []); assert.deepEqual(L.holderSlots(1, 'separate'), []);
  const v = (x) => [...(!x.name ? [{ field: 'name', key: 'reqName' }] : []), ...(!/@/.test(x.email || '') ? [{ field: 'email', key: 'invalidEmail' }] : [])];
  const errs = L.annualHolderErrors([{ slot: 2, name: '', email: 'a@x.fi' }, { slot: 3, name: 'C', email: 'A@x.fi ' }], v, { email: 'o@x.fi' });
  assert.deepEqual(errs.map((e) => `${e.slot}:${e.field}:${e.key}`), ['2:name:reqName', '3:email:holderDuplicate']);
  assert.deepEqual(L.annualHolderErrors([{ slot: 2, name: 'B', email: 'O@x.fi' }], v, { email: 'o@x.fi' }).map((e) => e.key), ['holderDuplicate'], 'ostajan sähköposti haltijalla 2');
  for (const [code, field] of [['holder_invalid_name', 'name'], ['holder_invalid_email', 'email'], ['holder_invalid_phone', 'phone'], ['holder_duplicate', 'email']])
    assert.deepEqual(L.holderErrorTarget({ code, holder_index: 2 }), { slot: 2, field });
  assert.equal(L.holderErrorTarget({ code: 'invalid_holders' }), null);
  const r = L.annualStartRange({ min_start_date: '2026-11-30', max_start_date: '2027-05-29' });
  assert.deepEqual(r, { min: '2026-11-30', max: '2027-05-29' });
  assert.equal(L.annualStartRange({}), null, 'vanha palvelin → ei alkupäivää');
  assert.deepEqual(L.annualStartDate('now', '2027-01-01', r), { date: null });
  assert.deepEqual(L.annualStartDate('later', '', r), { error: 'required' });
  assert.deepEqual(L.annualStartDate('later', '2026-11-29', r), { error: 'range' });
  assert.deepEqual(L.annualStartDate('later', '2027-05-30', r), { error: 'range' });
  assert.deepEqual(L.annualStartDate('later', '2027-01-15', r), { date: '2027-01-15' });
});

test('logiikka: koodivarauksen henkilömäärä min_persons..max_persons, vanha vastaus kiinteä; koodilista ja haltijat', () => {
  assert.deepEqual(L.annualPersonsRange({ persons: 1 }), { min: 1, max: 1, fixed: true });
  assert.deepEqual(L.annualPersonsRange({ min_persons: 1, max_persons: 3, persons: 2 }), { min: 1, max: 3, fixed: false });
  assert.deepEqual(L.annualPersonsRange({ min_persons: 1, max_persons: 1 }), { min: 1, max: 1, fixed: true }, 'vuosikorttialennuskoodi');
  const rg = { min: 1, max: 3 };
  assert.equal(L.clampAnnualPersons(5, rg), 3); assert.equal(L.clampAnnualPersons(0, rg), 1); assert.equal(L.clampAnnualPersons(3, rg, 2), 2, 'vuoron vapaat paikat');
  assert.deepEqual(L.annualCodesOf({ code: 'ILVES07', valid_from: 'a', valid_to: 'b' }).map((c) => c.code), ['ILVES07']);
  const cs = L.annualCodesOf({ codes: [{ code: 'A1', max_persons: 3, seats: 3, holder_name: 'Aada', holder_is_buyer: true }, { code: ' ' }, { code: 'B2', holder_name: 'Kalle' }] });
  assert.deepEqual(cs.map((c) => [c.code, c.max_persons, c.holder_name, c.holder_is_buyer]), [['A1', 3, 'Aada', true], ['B2', 1, 'Kalle', false]]);
});

test('mock: tarjous, osto (määrä, koodimuoto, haltijat holder_index, alkupäivä) ja koodin esikatselu (RYHMA03, ALKAA01)', async () => {
  globalThis.location = { search: '?mock=1&annual=1' };
  const m = createShopMock({ storage: null });
  const o = await m.rpc('public_annual_card_offer', {});
  assert.equal(o.max_quantity, 10); assert.deepEqual(o.code_modes, ['shared', 'separate']); assert.ok(o.min_start_date < o.max_start_date);
  const base = { p_name: 'Aada Ostaja', p_email: 'aada@test.fi', p_phone: '0401234567' };
  const buy = (x) => m.rpc('public_buy_annual_card', { ...base, ...x });
  assert.equal((await buy({})).total, 290, 'vanha kutsu');
  assert.equal((await buy({ p_quantity: 3, p_code_mode: 'shared' })).total, 870);
  assert.equal((await buy({ p_quantity: 11 })).code, 'invalid_quantity');
  assert.equal((await buy({ p_quantity: 2, p_code_mode: 'x' })).code, 'invalid_code_mode');
  assert.equal((await buy({ p_quantity: 3, p_code_mode: 'separate', p_holders: [] })).code, 'invalid_holders');
  const h2 = { name: 'Kalle', email: 'kalle@test.fi', phone: '0407654321' };
  assert.deepEqual(await buy({ p_quantity: 2, p_code_mode: 'separate', p_holders: [{ ...h2, email: 'kalle@virhe.test' }] }).then((r) => [r.code, r.holder_index]), ['holder_invalid_email', 2]);
  assert.deepEqual(await buy({ p_quantity: 2, p_code_mode: 'separate', p_holders: [{ ...h2, email: 'AADA@test.fi' }] }).then((r) => [r.code, r.holder_index]), ['holder_duplicate', 2]);
  assert.deepEqual(await buy({ p_quantity: 2, p_code_mode: 'separate', p_holders: [{ ...h2, phone: 'x' }, h2] }).then((r) => [r.code, r.holder_index]), ['holder_invalid_phone', 1], 'kaikki N: 1 = ensimmäinen lomake');
  const ok = await buy({ p_quantity: 2, p_code_mode: 'separate', p_holders: [h2], p_start_date: o.max_start_date });
  assert.equal(ok.ok, true); assert.deepEqual(ok.holders.map((x) => x.is_buyer), [true, false]); assert.equal(ok.start_date, o.max_start_date);
  assert.equal((await buy({ p_start_date: '2000-01-01' })).code, 'invalid_start_date');
  const chk = (c, p = 1) => m.rpc('public_check_code', { p_code: c, p_rule_id: 6, p_date: '2026-12-06', p_persons: p, p_email: null, p_phone: null });
  const g = await chk('RYHMA03', 5);
  assert.deepEqual([g.persons, g.min_persons, g.max_persons], [3, 1, 3]);
  const ns = await chk('ALKAA01');
  assert.equal(ns.code, 'annual_card_not_started'); assert.match(ns.valid_from, /^\d{4}-\d{2}-\d{2}$/);
});

test('mock: kiitossivu – yhteinen koodi seats, erilliset koodit haltijoineen, odottava tilaus alkupäivällä', async () => {
  globalThis.location = { search: '?mock=1&scenario=annual&qty=3' };
  let r = await createOrderMock({ scenario: 'annual', storage: null }).rpc('public_annual_card_purchase_code', { p_token: 'x' });
  assert.equal(r.codes[0].max_persons, 3);
  globalThis.location = { search: '?mock=1&scenario=annualsep&start=2027-01-15' };
  r = await createOrderMock({ scenario: 'annualsep', storage: null }).rpc('public_annual_card_purchase_code', { p_token: 'x' });
  assert.deepEqual(r.codes.map((c) => [c.holder_name, c.holder_is_buyer, c.valid_from]), [['Aada Testi', true, '2027-01-15'], ['Kalle Kortinhaltija', false, '2027-01-15']]);
  globalThis.location = { search: '?mock=1&scenario=annualpending&start=2027-01-15' };
  r = await createOrderMock({ scenario: 'annualpending', storage: null }).rpc('public_annual_card_purchase_code', { p_token: 'x' });
  assert.equal(r.has_card, true); assert.equal(r.code, null); assert.equal(r.start_date, '2027-01-15');
});

test('kassa (shop.js): määrä, koodimuoto, haltijalomakkeet, alkupäivä, palvelimen haltijavirhe oikeaan kenttään', () => {
  assert.match(SHOP, /\.\.\.annualBuyArgs\(\{ qty: st\.qty, mode: st\.mode, holders, startDate: sd\.date \}\)/);
  assert.match(SHOP, /total\.textContent = money\(annualTotal\(o\.price, st\.qty\)\)/, 'hinta kannan yksikköhinnasta');
  assert.match(SHOP, /holderSlots\(st\.qty, st\.mode, st\.buyerIsHolder\)/);
  assert.match(SHOP, /const fieldEl = \(slot, field\) => \(slot === 1 && st\.buyerIsHolder \? form\.elements\[field\] : form\.elements\[`holder_\$\{slot\}_\$\{field\}`\]\)/);
  assert.match(SHOP, /const tg = holderErrorTarget\(r\)/);
  assert.match(SHOP, /type: 'date', min: srange\?\.min, max: srange\?\.max/);
  assert.match(SHOP, /'data-testid': 'annual-buyer-holder'/);
  assert.doesNotMatch(SHOP, /price: 290|290 \*/, 'ei kovakoodattua hintaa');
  // koodivaraus: henkilömäärä koodin rajoissa, alkamaton kortti päivämäärällä
  assert.match(SHOP, /n = clampAnnualPersons\(n, annualRange\(\), max\)/);
  assert.doesNotMatch(SHOP, /n = \+code\.quote\.persons \|\| 1/, 'pakotettu 1 henkilö poistettu');
  assert.match(SHOP, /notStartedText\(r\) \|\| codeFailText/);
  assert.match(SHOP, /r\.code === 'annual_card_persons' && \+r\.max_persons > 1/);
});

test('kiitossivu (order.js): koodilista, henkilöraja, haltija, myöhempi alku', () => {
  assert.match(ORDER, /annualCodesOf\(annual\)/);
  assert.match(ORDER, /t\.annualCodeSeats\.replace\('\{n\}', c\.max_persons\)/);
  assert.match(ORDER, /c\.holder_is_buyer \? t\.annualCodeHolderYou : t\.annualCodeHolder/);
  assert.match(ORDER, /t\.annualCodeStartsLater/); assert.match(ORDER, /t\.annualCodeStartChosen/);
});

test('hallinta: cards[] + seats + holder; vanha vastaus ennallaan', () => {
  const base = { ok: true, has_season_card: true, payment_status: 'paid', has_customer: true, email: { status: 'sent', to: 'o@x.fi' } };
  const old = annualCardModel({ ...base, card: { id: 1, code: 'ILVES07', valid_from: '2026-10-24', valid_to: '2027-10-23', active: true } });
  assert.equal(old.cards.length, 1); assert.equal(old.multi, false); assert.equal(old.maxPersons, 1);
  const shared = annualCardModel({ ...base, card: { id: 1, code: 'ILVES07' }, cards: [{ id: 1, code: 'ILVES07', seats: 3, max_persons: 3, holder: { name: 'O', is_buyer: true } }] });
  assert.equal(shared.maxPersons, 3); assert.equal(shared.cards[0].holderMailKey, null);
  const sep = annualCardModel({ ...base, card: { id: 1, code: 'A1' }, cards: [{ id: 1, code: 'A1', holder: { name: 'O', email: 'o@x.fi', is_buyer: true } },
    { id: 2, code: 'B2', holder: { name: 'K', email: 'k@x.fi', phone: '040', is_buyer: false }, holder_email_status: 'failed' }] });
  assert.equal(sep.multi, true); assert.equal(sep.cards[1].holder.name, 'K'); assert.equal(sep.cards[1].holderMailKey, 'ui.admin.annual_card.holder_email_failed');
  const panel = rd('booking/admin/views/annual-card-panel.js');
  assert.match(panel, /'data-testid': 'annual-card-holder'/); assert.match(panel, /ui\.admin\.annual_card\.tell_seats/);
});

test('tekstit: pending-import-199 FI+EN = koodin oletukset (kauppa, tilaussivu, hallinta, sähköposti), ei < eikä linkkejä', async () => {
  const rows = JSON.parse(rd('content/site-texts.pending-import-199.json'));
  const { collectDefaults } = await import('../shop/src/text-registry.js');
  const { collectFunctionDefaults, tokensOf } = await import('../../src/function-texts.mjs');
  const def = new Map([...collectDefaults(), ...collectFunctionDefaults()].map((r) => [`${r.key}|${r.lang}`, r.text]));
  for (const l of ['fi', 'en']) for (const [k, v] of Object.entries(ANNUAL_CARD_TEXTS[l])) def.set(`${k}|${l}`, v);
  const keys = new Set(rows.map((r) => r.key));
  assert.equal(rows.length, keys.size * 2);
  for (const r of rows) {
    const w = `${r.key} [${r.lang}]`;
    assert.equal(r.text, def.get(`${r.key}|${r.lang}`), w);
    assert.equal(r.kind, 'plain', w); assert.deepEqual(r.placeholders, tokensOf(r.text), w);
    assert.ok(r.max_len >= r.text.length && r.reason, w);
    assert.doesNotMatch(r.text, /[<>]|https?:\/\/|www\./, w);
    if (r.lang === 'en') assert.doesNotMatch(r.text, /\b(Kiitos|koodi|vuosikortti|haltija)\b/i, w);
  }
  // jokainen ANNUAL_MULTI_TEXTS-avain tuonnissa
  const snake = (k) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  for (const k of Object.keys(ANNUAL_MULTI_TEXTS.fi)) assert.ok(keys.has(`ui.shop.${snake(k)}`), k);
  assert.deepEqual(Object.keys(ANNUAL_MULTI_TEXTS.fi), Object.keys(ANNUAL_MULTI_TEXTS.en));
  assert.ok(keys.has('ui.shop.code_errors.annual_card_not_started') && DISCOUNT_TEXTS.en.codeErrors.annual_card_not_started);
  for (const k of ['email.annual_card_holder.intro', 'email.annual_card.how_3_holder', 'email.annual_card.starts_later', 'ui.admin.annual_card.holder', 'ui.order.annual_code_holder']) assert.ok(keys.has(k), k);
});

test('CI: testi on pages.yml:ssä', () => {
  assert.match(rd('.github/workflows/pages.yml'), /node --test booking\/tests\/vuosikortti-monta-356-357\.test\.mjs/);
});
