// UX-vaihe 3 / osa 4 (HALL-TUOTTEET-04): tuotteen kesto, puskuri ja hintavariantit. Puhdas logiikka, mock-RPC:t ja lähdekooditarkistukset.
// Ei verkkoa eikä tietokantaa. SQL-testi t366 ajetaan paikallisessa PG17:ssä (työnkulussa ei ole Postgresia).
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import test from 'node:test';

const href = (rel) => new URL(rel, import.meta.url);
const read = (rel) => readFileSync(href(rel), 'utf8');
const readRoot = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const P = await import(href('../admin/product-pricing-logic.js'));
const L = await import(href('../admin/product-editor-logic.js'));
const TX = await import(href('../admin/product-pricing-texts.js'));

const treat = () => ({ id: 12, name: 'Hoito', price: 85, vat_rate: 25.5, active: true, category: 'treatment', variants: [],
  config: { audience: 'consumer', sort_order: 1, min_persons: 1, max_persons: 2, pos_sort: 100, age_restricted: false, duration_minutes: 180, buffer_after_min: 60, image_path: null } });
const clone = (o) => JSON.parse(JSON.stringify(o));
const labels = { product: 'P', training: 'K', config: 'Myynti', channels: 'K', image: 'I', suggestions: 'L', variant: (id) => `V${id}` };

test('kesto ja puskuri: lähtökuva, diff ja tallennussuunnitelma (yksi config-kutsu, vain muuttuneet)', () => {
  const base = L.baselineFromProduct(treat());
  assert.equal(base.config.duration_minutes, 180);
  assert.equal(base.config.buffer_after_min, 60);
  const cur = clone(base);
  assert.equal(L.isDirty(L.diffSnapshots(base, cur)), false);
  cur.config.buffer_after_min = 90;
  const d = L.diffSnapshots(base, cur);
  assert.deepEqual(d.config, ['buffer_after_min']);
  assert.deepEqual(L.dirtyTabs(d), ['myynti']);
  const steps = L.buildSavePlan({ productId: 12, base, cur, labels });
  assert.equal(steps.length, 1);
  assert.deepEqual(steps[0].calls, [{ fn: 'admin_update_product_config', args: { p_product_id: 12, p_patch: { buffer_after_min: 90 } } }]);
  cur.config.duration_minutes = 150;
  assert.deepEqual(L.buildSavePlan({ productId: 12, base, cur, labels })[0].calls[0].args.p_patch, { duration_minutes: 150, buffer_after_min: 90 });
});

test('kesto ja puskuri: vanha tuoterivi ilman kenttiä ei saa uusia kenttiä', () => {
  const p = treat(); delete p.config.duration_minutes; delete p.config.buffer_after_min;
  const base = L.baselineFromProduct(p);
  assert.ok(!('duration_minutes' in base.config) && !('buffer_after_min' in base.config));
  assert.deepEqual(L.validateSnapshot(base, base), []);
});

test('kesto ja puskuri: tarkistus (rajat, kokonaisluku, ei tyhjennystä)', () => {
  const base = L.baselineFromProduct(treat());
  const v = (over) => { const c = clone(base); Object.assign(c.config, over); return L.validateSnapshot(c, base).filter((e) => ['duration_minutes', 'buffer_after_min'].includes(e.field)); };
  assert.deepEqual(v({}), []);
  assert.deepEqual(v({ buffer_after_min: 0 }), []);
  assert.deepEqual(v({ buffer_after_min: 240, duration_minutes: 1440 }), []);
  assert.deepEqual(v({ duration_minutes: 5 }), []);
  assert.deepEqual(v({ buffer_after_min: 241 }).map((e) => e.key), ['err_buffer']);
  assert.deepEqual(v({ buffer_after_min: -1 }).map((e) => e.key), ['err_buffer']);
  assert.deepEqual(v({ buffer_after_min: 5.5 }).map((e) => e.key), ['err_buffer']);
  assert.deepEqual(v({ buffer_after_min: null }).map((e) => e.key), ['err_buffer']);
  assert.deepEqual(v({ buffer_after_min: NaN }).map((e) => e.key), ['err_buffer']);
  assert.deepEqual(v({ duration_minutes: 4 }).map((e) => e.key), ['err_duration']);
  assert.deepEqual(v({ duration_minutes: 1441 }).map((e) => e.key), ['err_duration']);
  assert.deepEqual(v({ duration_minutes: 0 }).map((e) => e.key), ['err_duration']);
  assert.deepEqual(v({ duration_minutes: null }).map((e) => e.key), ['err_duration'], 'kestoa ei voi tyhjentää');
  assert.deepEqual(v({ duration_minutes: 90.5 }).map((e) => e.key), ['err_duration']);
  // tuote, jolla ei ole kestoa: tyhjä saa jäädä
  const p = treat(); p.config.duration_minutes = null;
  const b2 = L.baselineFromProduct(p);
  assert.deepEqual(L.validateSnapshot(b2, b2).filter((e) => e.field === 'duration_minutes'), []);
  assert.equal(P.intOrNull('12'), 12); assert.equal(P.intOrNull(''), null); assert.ok(Number.isNaN(P.intOrNull('1,5'))); assert.ok(Number.isNaN(P.intOrNull('abc')));
});

test('hintavariantin lomake: luonti vaatii nimen ja hinnan, kentät normalisoidaan', () => {
  const ok = P.parseVariantForm({ label: ' Kesä ', price: '12,5', valid_from: '2027-06-01', valid_to: '2027-08-31', weekdays: [7, 6, 6], time_start: '13:00', time_end: '15:00', duration_minutes: '120', persons_min: '1', persons_max: '10', included_persons: '10', extra_person_price: '0', notes: ' ', active: true });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.data, { label: 'Kesä', price: 12.5, active: true, valid_from: '2027-06-01', valid_to: '2027-08-31', weekdays: [6, 7], time_start: '13:00', time_end: '15:00', duration_minutes: 120, persons_min: 1, persons_max: 10, included_persons: 10, extra_person_price: 0 });
  const bad = (form, key, field) => { const r = P.parseVariantForm({ label: 'x', price: '5', ...form }); assert.ok(r.errors.some((e) => e.key === key && (!field || e.field === field)), `${JSON.stringify(form)} → ${key}: ${JSON.stringify(r.errors)}`); };
  bad({ label: ' ' }, 'err_label', 'label');
  bad({ price: '' }, 'err_price', 'price');
  bad({ price: '-1' }, 'err_price');
  bad({ price: '100001' }, 'err_price');
  bad({ price: '5,123' }, 'err_price');
  bad({ price: 'abc' }, 'err_price');
  bad({ valid_from: '2027-02-30' }, 'err_date', 'valid_from');
  bad({ valid_to: 'huomenna' }, 'err_date', 'valid_to');
  bad({ valid_from: '2027-05-01', valid_to: '2027-04-01' }, 'err_range_dates', 'valid_to');
  bad({ time_start: '25:00' }, 'err_time', 'time_start');
  bad({ time_start: '15:00', time_end: '13:00' }, 'err_range_times', 'time_end');
  bad({ persons_min: '5', persons_max: '2' }, 'err_range_persons', 'persons_max');
  bad({ persons_min: '0' }, 'err_int', 'persons_min');
  bad({ included_persons: '1,5' }, 'err_int', 'included_persons');
  bad({ duration_minutes: '3' }, 'err_duration', 'duration_minutes');
  bad({ extra_person_price: '-2' }, 'err_money', 'extra_person_price');
  assert.equal(P.parseVariantForm({ label: 'x', price: '5', weekdays: [] }).data.weekdays, undefined, 'ei päiviä = kaikki päivät (ei lähetetä)');
});

test('hintavariantin muokkaus: vain muuttuneet kentät, hintaa ei lähetetä', () => {
  const ex = { id: 5, label: 'Talvi', price: 18, notes: null, active: true, weekdays: [1, 2], time_start: '13:00:00', time_end: '15:00:00', duration_minutes: 120, valid_from: '2026-11-01', valid_to: '2027-03-31', rules_active: 0, rules_all: 0 };
  const same = P.parseVariantForm(P.variantFormOf(ex), { mode: 'update', existing: ex });
  assert.deepEqual(same.data, {}, 'sama lomake ei ole muutos (ajat 13:00:00 ≈ 13:00)');
  const f = P.variantFormOf(ex); f.valid_to = '2027-04-30'; f.active = false; f.price = '999';
  const r = P.parseVariantForm(f, { mode: 'update', existing: ex });
  assert.deepEqual(r.data, { active: false, valid_to: '2027-04-30' });
  assert.ok(!('price' in r.data));
  const f2 = P.variantFormOf(ex); f2.weekdays = [1, 2, 3];
  assert.deepEqual(P.parseVariantForm(f2, { mode: 'update', existing: ex }).data, { weekdays: [1, 2, 3] });
  const f3 = P.variantFormOf(ex); f3.valid_from = '';
  assert.deepEqual(P.parseVariantForm(f3, { mode: 'update', existing: ex }).data, { valid_from: null });
});

test('käyttö ja lukitus: vuoroon liitetty variantti, vahvistus ja voimassaolon tila', () => {
  assert.deepEqual(P.variantUsage({ rules_active: 2, rules_all: 3 }), { kind: 'active', n: 2 });
  assert.deepEqual(P.variantUsage({ rules_active: 0, rules_all: 1 }), { kind: 'inactive', n: 1 });
  assert.deepEqual(P.variantUsage({ rules_active: 0, rules_all: 0 }), { kind: 'none', n: 0 });
  assert.equal(P.usageKnown({ id: 1 }), false); assert.equal(P.usageKnown({ rules_all: 0 }), true);
  assert.equal(P.shapeLocked({ rules_all: 1, rules_active: 0 }), true);
  assert.equal(P.shapeLocked({ rules_all: 0 }), false);
  assert.equal(P.needsValidityConfirm({ rules_active: 1 }, { valid_to: '2027-01-01' }), true);
  assert.equal(P.needsValidityConfirm({ rules_active: 1 }, { notes: 'x' }), false);
  assert.equal(P.needsValidityConfirm({ rules_active: 0, rules_all: 2 }, { valid_to: '2027-01-01' }), false);
  assert.equal(P.validityStatus({}, '2027-01-01'), 'always');
  assert.equal(P.validityStatus({ valid_from: '2027-06-01' }, '2027-01-01'), 'upcoming');
  assert.equal(P.validityStatus({ valid_from: '2026-06-01', valid_to: '2027-06-01' }, '2027-01-01'), 'current');
  assert.equal(P.validityStatus({ valid_to: '2026-12-31' }, '2027-01-01'), 'ended');
});

test('uusi variantti ei ole tallentamaton muutos: lähtökuva täydentyy, hinta ei muutu', () => {
  const base = L.baselineFromProduct({ ...treat(), variants: [{ id: 1, label: 'A', price: 10 }] });
  const vars = [{ id: 1, label: 'A', price: 10 }, { id: 2, label: 'B', price: '12.50' }];
  base.variants = P.syncVariantBaseline(base.variants, vars);
  assert.deepEqual(base.variants, { 1: 10, 2: 12.5 });
  const cur = clone(base);
  assert.equal(L.isDirty(L.diffSnapshots(base, cur)), false);
  cur.variants[2] = 13;
  assert.deepEqual(L.diffSnapshots(base, cur).variants, ['2']);
  // olemassa olevaa hintaa ei kirjoiteta yli (käyttäjän tallentamaton muutos säilyy)
  assert.equal(P.syncVariantBaseline({ 1: 10 }, [{ id: 1, price: 99 }])[1], 10);
});

test('viikonpäivät ja päivämäärät tekstinä', () => {
  assert.equal(P.weekdaysText(null), 'Kaikki päivät');
  assert.equal(P.weekdaysText([1, 2, 3, 4, 5]), 'Ma–Pe');
  assert.equal(P.weekdaysText([6, 7]), 'La, Su');
  assert.equal(P.weekdaysText([1, 7]), 'Ma, Su');
  assert.equal(P.fiDate('2027-06-01'), '1.6.2027');
  assert.equal(P.validityText({ valid_from: '2027-06-01', valid_to: '2027-08-31' }), '1.6.2027–31.8.2027');
  assert.equal(P.validityText({}), '');
});

test('mock: kesto ja puskuri tallentuvat ja virheet palautuvat kuten palvelimella', async () => {
  const { createAdminMock } = await import(href('../admin/options-mock.js'));
  const m = createAdminMock({ role: 'manager', delay: 0 });
  const cfg = async (id = 10) => (await m.rpc('admin_list_products')).find((x) => x.id === id).config;
  assert.equal((await cfg()).buffer_after_min, 60);
  await m.rpc('admin_update_product_config', { p_product_id: 10, p_patch: { buffer_after_min: 15, duration_minutes: 120 } });
  assert.equal((await cfg()).buffer_after_min, 15); assert.equal((await cfg()).duration_minutes, 120);
  for (const bad of [{ buffer_after_min: 241 }, { buffer_after_min: -1 }, { buffer_after_min: 2.5 }, { buffer_after_min: '5' }, { buffer_after_min: null }, { duration_minutes: 4 }, { duration_minutes: 1441 }, { duration_minutes: null }]) {
    await assert.rejects(() => m.rpc('admin_update_product_config', { p_product_id: 10, p_patch: bad }), (e) => e.code === 'invalid_value', JSON.stringify(bad));
  }
  assert.equal((await cfg()).buffer_after_min, 15, 'virheet eivät muuttaneet arvoa');
  const staff = createAdminMock({ role: 'staff', perms: ['bookings.manage'] });
  await assert.rejects(() => staff.rpc('admin_update_product_config', { p_product_id: 10, p_patch: { buffer_after_min: 5 } }), (e) => e.code === 'forbidden');
});

test('mock: hintavariantin luonti, muokkaus, lukitus ja vahvistus', async () => {
  const { createAdminMock } = await import(href('../admin/options-mock.js'));
  const m = createAdminMock({ role: 'manager', delay: 0 });
  const vars = async () => (await m.rpc('admin_price_variants_list', { p_product_id: 3 })).variants;
  const list0 = await vars();
  assert.equal(list0.find((v) => v.id === 901).rules_active, 1);
  assert.equal(list0.find((v) => v.id === 902).rules_all, 0);
  // vanha avain toimii
  await m.rpc('admin_update_price_variant', { p_variant_id: 902, p_patch: { price: 17 } });
  // liitetty (901): muoto lukittu, voimassaolo vaatii vahvistuksen
  await assert.rejects(() => m.rpc('admin_update_price_variant', { p_variant_id: 901, p_patch: { weekdays: [6, 7] } }), (e) => e.code === 'variant_in_use');
  await assert.rejects(() => m.rpc('admin_update_price_variant', { p_variant_id: 901, p_patch: { valid_to: '2027-04-30' } }), (e) => e.code === 'confirm_required');
  await m.rpc('admin_update_price_variant', { p_variant_id: 901, p_patch: { valid_to: '2027-04-30', confirm_in_use: true } });
  assert.equal((await vars()).find((v) => v.id === 901).valid_to, '2027-04-30');
  // liittämätön (902): muoto vapaa
  await m.rpc('admin_update_price_variant', { p_variant_id: 902, p_patch: { weekdays: [6, 7], time_start: '13:00', time_end: '15:00', valid_to: '2027-10-31' } });
  assert.deepEqual((await vars()).find((v) => v.id === 902).weekdays, [6, 7]);
  await assert.rejects(() => m.rpc('admin_update_price_variant', { p_variant_id: 902, p_patch: { valid_from: '2027-12-01' } }), (e) => e.code === 'invalid_range');
  await assert.rejects(() => m.rpc('admin_update_price_variant', { p_variant_id: 902, p_patch: { zzz: 1 } }), (e) => e.code === 'unknown_field');
  // luonti
  const created = await m.rpc('admin_create_price_variant', { p_product_id: 3, p_data: { label: 'Kausi', price: 20, valid_from: '2027-11-01', valid_to: '2028-03-31' } });
  assert.ok(created.ok && created.id > 902);
  assert.equal((await vars()).find((v) => v.id === created.id).rules_all, 0, 'uusi variantti ei ole liitetty');
  await assert.rejects(() => m.rpc('admin_create_price_variant', { p_product_id: 3, p_data: { label: 'KAUSI', price: 1, valid_from: '2027-11-01', valid_to: '2028-03-31' } }), (e) => e.code === 'duplicate_variant');
  await assert.rejects(() => m.rpc('admin_create_price_variant', { p_product_id: 3, p_data: { price: 1 } }), (e) => e.code === 'invalid_label');
  await assert.rejects(() => m.rpc('admin_create_price_variant', { p_product_id: 3, p_data: { label: 'x', price: 1.234 } }), (e) => e.code === 'invalid_price');
  await assert.rejects(() => m.rpc('admin_create_price_variant', { p_product_id: 999, p_data: { label: 'x', price: 1 } }), (e) => e.code === 'not_found');
  const staff = createAdminMock({ role: 'staff', perms: ['bookings.manage'] });
  await assert.rejects(() => staff.rpc('admin_create_price_variant', { p_product_id: 3, p_data: { label: 'x', price: 1 } }), (e) => e.code === 'forbidden');
});

test('tekstit: koodi = tuonti 206, vain FI, paikkamerkit täsmäävät, ei hintoja eikä EN-avaimia koodissa', () => {
  const imp = JSON.parse(readRoot('content/site-texts.pending-import-206.json'));
  assert.equal(imp.length, Object.keys(TX.PRICING_TEXTS_FI).length);
  assert.ok(imp.every((r) => r.lang === 'fi' && r.class === 'normal' && r.kind === 'plain' && r.max_len >= r.text.length && r.key.startsWith('ui.admin.pricing.')));
  assert.equal(new Set(imp.map((r) => r.key)).size, imp.length);
  for (const r of imp) {
    assert.equal(TX.PRICING_TEXTS_FI[r.key], r.text, `${r.key}: koodin ja tuonnin teksti samat`);
    assert.deepEqual([...new Set(r.text.match(/\{\{var:[a-z_]+\}\}/g) || [])].sort(), [...r.placeholders].sort(), `${r.key}: paikkamerkit`);
    assert.match(r.key, /^[a-z0-9_]+(\.[a-z0-9_-]+)+$/);
    assert.ok(!/€|https?:|%/.test(r.text), `${r.key}: ei hintoja eikä osoitteita`);
  }
  assert.equal(TX.PRICING_TEXTS.en, undefined, 'EN jää Kääntäjälle');
  assert.equal(TX.pricingText('dur_title'), 'Kesto ja puskuri');
  assert.equal(TX.pricingText('var_use_active', { n: 2 }), 'Käytössä 2 aktiivisessa vuorosäännössä');
  assert.equal(TX.pricingText('dur_title', null, 'en'), 'Kesto ja puskuri', 'puuttuva EN → FI');
  // kaikki koodissa käytetyt avaimet ovat sanakirjassa
  const src = ['../admin/views/product-variants.js', '../admin/views/product-editor.js'].map(read).join('\n');
  for (const m of src.matchAll(/\bT\('([a-z_0-9]+)'|pricingText\('([a-z_0-9]+)'|T\(`var_status_\$\{st\}`\)/g)) {
    const k = m[1] || m[2];
    if (k) assert.ok(`ui.admin.pricing.${k}` in TX.PRICING_TEXTS_FI || !src.includes(`pricingText('${k}'`), `puuttuva avain: ${k}`);
  }
  for (const k of ['var_status_always', 'var_status_current', 'var_status_upcoming', 'var_status_ended', 'wd_1', 'wd_7']) assert.ok(`ui.admin.pricing.${k}` in TX.PRICING_TEXTS_FI, k);
});

test('migraatio 366: rakenne, oikeudet, rollback ja koskemattomat funktiot', () => {
  const dir = 'booking/supabase/migrations';
  const f = existsSync(new URL(`../../${dir}/20261203153000_booking_366_product_duration_buffer_variants.sql`, import.meta.url)) ? '20261203153000' : null;
  const name = f ? `${dir}/${f}_booking_366_product_duration_buffer_variants.sql` : null;
  assert.ok(name, 'migraatio 366 on olemassa (versio voi vaihtua tuotantoversioon)');
  const mig = readRoot(name);
  assert.match(mig, /alter function booking\.admin_update_product_config\(bigint, jsonb\) rename to admin_update_product_config_base_366/);
  assert.match(mig, /revoke all on function booking\.admin_update_product_config_base_366\(bigint, jsonb\) from public, anon, authenticated/);
  assert.match(mig, /create or replace function booking\.admin_update_price_variant\(p_variant_id bigint, p_patch jsonb\)/);
  assert.match(mig, /create function booking\.admin_create_price_variant\(p_product_id bigint, p_data jsonb\)/);
  assert.match(mig, /create function booking\.admin_price_variants_list\(p_product_id bigint\)/);
  assert.match(mig, /_require_permission\('catalog\.edit'\)/);
  assert.match(mig, /_require_staff\(\)/);
  assert.match(mig, /revoke all on function booking\.admin_price_variants_list\(bigint\) from public, anon/);
  assert.match(mig, /variant_in_use/); assert.match(mig, /confirm_required/); assert.match(mig, /duplicate_variant/);
  assert.match(mig, /'ADMIN_CREATE'/); assert.match(mig, /'ADMIN_UPDATE'/);
  // ei kosketa saatavuus-/hinnanlaskufunktioihin, hintoihin, ALV:iin, osoitteisiin eikä kytkimiin
  assert.doesNotMatch(mig, /(create|alter|drop)( or replace)? function booking\.(_sessions|_resolve_session|_rule_price|_plan_legs|_treatment_availability_core|public_[a-z_]+)\b/);
  assert.doesNotMatch(mig, /\b(update|insert into|delete from)\s+(kb\.products|booking\.schedule_rules|booking\.settings)\b/i);
  assert.doesNotMatch(mig, /insert into kb\.product_price_variants[^;]*\bselect\b/i, 'ei massa-lisäystä: ei kausihintarivejä');
  assert.doesNotMatch(mig, /annual_card_sale_enabled|receipt_auto_send|call_button_enabled|'procountor'/i);
  assert.doesNotMatch(mig, /\bpublic\./, 'ei public-skeemaa');
  const rb = readRoot('booking/supabase/rollbacks/20261203153000_booking_366_ROLLBACK.sql');
  assert.match(rb, /drop function if exists booking\.admin_create_price_variant\(bigint, jsonb\)/);
  assert.match(rb, /drop function if exists booking\.admin_price_variants_list\(bigint\)/);
  assert.match(rb, /rename to admin_update_product_config/);
  assert.ok(existsSync(new URL('../supabase/tests/t366_product_duration_buffer_variants.sql', import.meta.url)), 'SQL-testi t366 on paikallaan');
});

test('lähde: editori käyttää uusia osia, Hinnat-välilehti ja Myynti-välilehti, reititys ennallaan', () => {
  const ed = read('../admin/views/product-editor.js');
  assert.match(ed, /from '\.\/product-variants\.js'/);
  assert.match(ed, /data-testid': 'product-duration-buffer'/);
  assert.match(ed, /buffer_after_min/);
  assert.match(ed, /loadPricingTexts\(rpc\)/);
  const pv = read('../admin/views/product-variants.js');
  for (const k of ['admin_create_price_variant', 'admin_update_price_variant', 'admin_price_variants_list', 'confirm_in_use', 'variant-add']) assert.ok(pv.includes(k), k);
  assert.ok(!/\bprice\b[^\n]*admin_update_price_variant/.test(pv.split('submit')[1] || ''), 'ikkuna ei lähetä hintaa päivityksessä');
  assert.deepEqual(L.TAB_IDS, ['perustiedot', 'hinnat', 'myynti', 'kuva', 'valinnat', 'lisamyynti']);
  assert.ok(!/import .*\.\.\/sb\.js/.test(read('../admin/product-pricing-logic.js')) && !/import/.test(read('../admin/product-pricing-logic.js').replace(/\/\/.*$/gm, '')), 'puhdas logiikka ei tuo mitään');
  // työnkulussa on testi
  assert.match(readRoot('.github/workflows/pages.yml'), /tuote-kesto-kausihinnat-366\.test\.mjs/);
});
