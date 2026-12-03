// UX-vaihe 3 / osa 5 (HALL-TILAT-01/02): Aukiolot. Puhdas logiikka, mock-RPC:t ja lähdekooditarkistukset.
// Ei verkkoa eikä tietokantaa. SQL-testi t367 ajetaan paikallisessa PG17:ssä (työnkulussa ei ole Postgresia).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import test from 'node:test';

const href = (rel) => new URL(rel, import.meta.url);
const read = (rel) => readFileSync(href(rel), 'utf8');
const readRoot = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const L = await import(href('../admin/opening-hours-logic.js'));
const TX = await import(href('../admin/opening-hours-texts.js'));
const NAV = await import(href('../admin/admin-navigation.js'));
const { viewsMockHandlers } = await import(href('../admin/views-mock.js'));

const rule = (o = {}) => ({ id: 1, product_id: 2, label: 'Miesten sauna ma 16–19', kind: 'regular', mode: 'shared', weekdays: [1], start_time: '16:00', duration_minutes: 180,
  valid_from: null, valid_to: null, min_persons: 1, max_persons: 16, deadline_minutes: 0, active: true, splittable: true, price: { price_mode: 'per_person', price: 29, variant_id: null, variant_label: null }, ...o });
const TODAY = '2026-12-03';   // torstai

test('päivät ja ajat: viikonpäivä, päivän lisäys, loppuaika, suomalainen päivämäärä', () => {
  assert.equal(L.isoDow('2026-12-07'), 1);
  assert.equal(L.isoDow('2026-12-06'), 7);
  assert.equal(L.addDaysIso('2026-12-31', 1), '2027-01-01');
  assert.equal(L.endTime('16:00', 180), '19:00');
  assert.equal(L.endTime('14:30:00', 90), '16:00');
  assert.equal(L.fiDate('2026-12-07'), '7.12.2026');
  assert.equal(L.rangeText(null, '2026-12-31'), '– 31.12.2026');
  assert.equal(L.rangeText('2026-12-07', null), '7.12.2026 – …');
});

test('viikkopohja: säännöt sellaisinaan viikonpäiville, tuleva merkitään, päättynyt ja pois päältä jätetään pois', () => {
  const rules = [rule(), rule({ id: 6, weekdays: [6, 7], start_time: '14:00', label: 'Yleinen la–su 14' }), rule({ id: 7, weekdays: [6], start_time: '13:00', valid_from: '2027-01-01' }),
    rule({ id: 8, weekdays: [6], valid_to: '2026-11-30' }), rule({ id: 9, weekdays: [6], active: false })];
  const w = L.weekTemplate(rules, TODAY);
  assert.deepEqual(w[1].map((r) => r.id), [1]);
  assert.deepEqual(w[6].map((r) => [r.id, r.state]), [[7, 'future'], [6, 'current']]);
  assert.deepEqual(w[7].map((r) => r.id), [6]);
  assert.deepEqual(w[2], []);
  // ei muuta syötettä
  assert.equal(rules[0].state, undefined);
});

test('päivän vuorot: viikkopohja + kertavuorot, voimassaolo huomioidaan', () => {
  const rules = [rule(), rule({ id: 2, valid_to: '2026-12-13' })];
  const extras = [rule({ id: 50, kind: 'extra', weekdays: [1], valid_from: '2026-12-14', valid_to: '2026-12-14', start_time: '19:30' })];
  assert.deepEqual(L.sessionsOnDate(rules, extras, '2026-12-07').map((r) => r.id), [1, 2]);
  assert.deepEqual(L.sessionsOnDate(rules, extras, '2026-12-14').map((r) => r.id), [1, 50]);
  assert.deepEqual(L.sessionsOnDate(rules, extras, '2026-12-08'), []);
});

test('poikkeus: sulku ja paikkamäärä, virheet, yksityisvuorolle ei paikkamäärää', () => {
  const day = [rule(), rule({ id: 19, mode: 'exclusive' })];
  let r = L.overrideArgs({ date: '2026-12-07', ruleIds: ['1', '19', '1'], action: 'close', note: '  Huolto ' }, day);
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.args, { p_rule_ids: [1, 19], p_date: '2026-12-07', p_closed: true, p_capacity: null, p_note: 'Huolto' });
  r = L.overrideArgs({ date: '2026-12-07', ruleIds: ['1'], action: 'capacity', capacity: '8' }, day);
  assert.deepEqual(r.args, { p_rule_ids: [1], p_date: '2026-12-07', p_closed: false, p_capacity: 8, p_note: null });
  assert.equal(L.overrideArgs({ date: '2026-12-07', ruleIds: [], action: 'close' }, day).errors.rules, 'err_select');
  assert.equal(L.overrideArgs({ date: '2026-12-07', ruleIds: ['1'], action: 'capacity', capacity: '1001' }, day).errors.capacity, 'err_capacity');
  assert.equal(L.overrideArgs({ date: '2026-12-07', ruleIds: ['1'], action: 'capacity', capacity: '2.5' }, day).errors.capacity, 'err_capacity');
  assert.equal(L.overrideArgs({ date: '2026-12-07', ruleIds: ['19'], action: 'capacity', capacity: '3' }, day).errors.rules, 'err_cap_shared');
  assert.deepEqual(L.clearOverrideArgs({ rule_id: 1, session_date: '2026-12-07' }), { p_rule_ids: [1], p_date: '2026-12-07', p_closed: false, p_capacity: null, p_note: null, p_preview: false });
});

test('vuoron muutos: vain muuttuneet kentät, kausihinta variantilla, tarkistukset', () => {
  const r = rule();
  const f0 = L.splitFormOf(r, TODAY);
  assert.equal(f0.from, '2026-12-04');
  assert.equal(L.splitArgs(r, f0, TODAY).errors.form, 'err_no_change');
  let s = L.splitArgs(r, { ...f0, max_persons: '12' }, TODAY);
  assert.deepEqual(s.errors, {});
  assert.deepEqual(s.args, { p_id: 1, p_from: '2026-12-04', p_until: null, p_patch: { max_persons: 12 } });
  s = L.splitArgs(r, { ...f0, from: '2027-06-01', until: '2027-08-31', price_variant_id: '77' }, TODAY);
  assert.deepEqual(s.args, { p_id: 1, p_from: '2027-06-01', p_until: '2027-08-31', p_patch: { price_variant_id: 77 } });
  s = L.splitArgs(rule({ price: { variant_id: 77 } }), { ...L.splitFormOf(rule({ price: { variant_id: 77 } }), TODAY), price_variant_id: '' }, TODAY);
  assert.deepEqual(s.args.p_patch, { price_variant_id: null }, 'paluu perushintaan');
  s = L.splitArgs(r, { ...f0, start_time: '17:00', duration_minutes: '120', weekdays: [3, 1, 1] }, TODAY);
  assert.deepEqual(s.args.p_patch, { start_time: '17:00', duration_minutes: 120, weekdays: [1, 3] });
  assert.equal(L.splitArgs(r, { ...f0, from: TODAY }, TODAY).errors.from, 'err_from');
  assert.equal(L.splitArgs(r, { ...f0, until: '2026-12-01', max_persons: '3' }, TODAY).errors.until, 'err_until');
  assert.equal(L.splitArgs(r, { ...f0, start_time: '25:00' }, TODAY).errors.start_time, 'err_time');
  assert.equal(L.splitArgs(r, { ...f0, start_time: '23:00', duration_minutes: '120' }, TODAY).errors.duration_minutes, 'err_duration', 'ei yli keskiyön');
  assert.equal(L.splitArgs(r, { ...f0, weekdays: [] }, TODAY).errors.weekdays, 'err_weekdays');
  assert.equal(L.splitArgs(r, { ...f0, min_persons: '5', max_persons: '4' }, TODAY).errors.persons, 'err_persons');
  assert.equal(L.splitArgs(r, { ...f0, deadline_minutes: '-1' }, TODAY).errors.deadline_minutes, 'err_deadline');
  assert.equal(L.splitArgs(r, { ...f0, label: '  ' }, TODAY).errors.label, 'err_label');
  assert.deepEqual(L.splitArgs(r, { ...f0, max_persons: '' }, TODAY).args.p_patch, { max_persons: null });
  for (const k of Object.keys(L.splitArgs(r, { ...f0, start_time: '17:00', max_persons: '9', label: 'X', deadline_minutes: '30', min_persons: '2', price_variant_id: '5' }, TODAY).args.p_patch)) assert.ok(L.SPLIT_FIELDS.includes(k), k);
});

test('kertavuoro: pohjan arvot jäävät, vain muutokset lähetetään', () => {
  const t = rule();
  let e = L.extraArgs(t, { date: '2026-12-09', start_time: '16:00', duration_minutes: '180', max_persons: '16', label: t.label }, TODAY);
  assert.deepEqual(e.errors, {});
  assert.deepEqual(e.args, { p_template_rule_id: 1, p_date: '2026-12-09', p_patch: {} });
  e = L.extraArgs(t, { date: '2026-12-09', start_time: '18:00', duration_minutes: '120', max_persons: '10', label: 'Kertavuoro' }, TODAY);
  assert.deepEqual(e.args.p_patch, { start_time: '18:00', duration_minutes: 120, max_persons: 10, label: 'Kertavuoro' });
  assert.equal(L.extraArgs(t, { date: '2026-12-01', start_time: '18:00', duration_minutes: '60' }, TODAY).errors.date, 'err_from');
  assert.equal(L.extraArgs(t, { date: '2026-12-09', start_time: '23:30', duration_minutes: '60' }, TODAY).errors.duration_minutes, 'err_duration');
});

test('esikatselun yhteenveto ja hinnan näyttö', () => {
  const p = { reservations: [{ id: 1, action: 'move' }, { id: 2, action: 'keep', order_no: 9 }, { id: 3, action: 'move' }], dates_affected: 13, waitlist_count: 2,
    price_before: { price: 29, variant_id: null }, price_after: { price: 35, variant_id: 7 }, segments: [{ kind: 'old' }, { kind: 'new' }, { kind: 'tail' }], changes: { price_variant_id: {} } };
  const s = L.splitPreviewSummary(p);
  assert.deepEqual([s.move, s.keep, s.dates, s.waitlist, s.priceChanged, s.segments.length, s.changes], [2, 1, 13, 2, true, 3, ['price_variant_id']]);
  assert.equal(L.splitPreviewSummary({ price_before: { price: 29 }, price_after: { price: 29 } }).priceChanged, false);
  assert.deepEqual(L.overridePreviewSummary({ sessions: [{ reserved_persons: 2 }, { reserved_persons: 0 }] }), { sessions: 2, withReservations: 1, persons: 2 });
  assert.deepEqual(L.priceKey({ variant_id: 7, variant_label: 'Kesä' }), { key: 'price_variant', vars: { name: 'Kesä' } });
  assert.deepEqual(L.priceKey({ variant_id: null }), { key: 'price_base', vars: null });
  assert.deepEqual(L.variantsForRule([{ id: 1, product_id: 2 }, { id: 2, product_id: 3 }], rule()).map((v) => v.id), [1]);
});

test('mock: yhteenveto, poikkeus, kertavuoro ja vuoron muutos kuten palvelimella', () => {
  const err = (code, msg) => Object.assign(new Error(msg), { code });
  const st = { perms: ['rules.edit'], products: [{ id: 2, name: 'Miesten sauna', active: true }, { id: 3, name: 'Oma', active: true }], reservations: [] };
  const need = (p) => { if (!st.perms.includes(p)) throw err('forbidden', 'Ei oikeutta'); };
  const H = viewsMockHandlers({ st, need, err, now: new Date('2026-12-03T10:00:00Z'), resources: [] });
  let o = H.admin_opening_hours_overview({});
  assert.equal(o.can_edit, true);
  const rid = o.rules[0].id;
  let r = H.admin_session_override_set({ p_rule_ids: [rid], p_date: '2026-12-10', p_closed: true, p_capacity: null, p_preview: true });
  assert.equal(r.preview, true); assert.equal(H.admin_opening_hours_overview({}).overrides.length, 0);
  H.admin_session_override_set({ p_rule_ids: [rid], p_date: '2026-12-10', p_closed: true, p_capacity: null, p_preview: false });
  assert.equal(H.admin_opening_hours_overview({}).overrides.length, 1);
  H.admin_session_override_set({ p_rule_ids: [rid], p_date: '2026-12-10', p_closed: false, p_capacity: null, p_preview: false });
  assert.equal(H.admin_opening_hours_overview({}).overrides.length, 0);
  const ex = H.admin_extra_session_create({ p_template_rule_id: rid, p_date: '2026-12-09', p_patch: {}, p_preview: false });
  assert.equal(H.admin_opening_hours_overview({}).extras.length, 1);
  H.admin_extra_session_cancel({ p_id: ex.id });
  assert.equal(H.admin_opening_hours_overview({}).extras.length, 0);
  assert.throws(() => H.admin_schedule_rule_split({ p_id: rid, p_from: '2026-12-10', p_patch: {} }), /Muutoksia ei ole/);
  const sp = H.admin_schedule_rule_split({ p_id: rid, p_from: '2026-12-10', p_patch: { max_persons: 3 }, p_preview: true });
  assert.equal(sp.preview, true);
  st.perms = [];
  assert.equal(H.admin_opening_hours_overview({}).can_edit, false);
  assert.throws(() => H.admin_session_override_set({ p_rule_ids: [rid], p_date: '2026-12-10', p_closed: true }), /Ei oikeutta/);
});

test('tekstit: koodi = tuonti 207, vain FI, paikkamerkit täsmäävät, ei hintoja, kaikki käytetyt avaimet olemassa', () => {
  const imp = JSON.parse(readRoot('content/site-texts.pending-import-207.json'));
  assert.equal(imp.length, Object.keys(TX.HOURS_TEXTS_FI).length + 1, '+ navigaation Aukiolot');
  assert.ok(imp.some((r) => r.key === 'ui.admin.nav.opening_hours' && r.text === 'Aukiolot'));
  assert.ok(imp.every((r) => r.lang === 'fi' && r.class === 'normal' && r.kind === 'plain' && r.max_len >= r.text.length && /^ui\.admin\.(hours|nav)\./.test(r.key)));
  assert.equal(new Set(imp.map((r) => r.key)).size, imp.length);
  for (const r of imp) {
    if (r.key.startsWith('ui.admin.hours.')) assert.equal(TX.HOURS_TEXTS_FI[r.key], r.text, `${r.key}: koodin ja tuonnin teksti samat`);
    assert.deepEqual([...new Set(r.text.match(/\{\{var:[a-z_]+\}\}/g) || [])].sort(), [...r.placeholders].sort(), `${r.key}: paikkamerkit`);
    assert.ok(!/€|https?:|%/.test(r.text), `${r.key}: ei hintoja eikä osoitteita`);
  }
  assert.equal(TX.hoursText('title'), 'Aukiolot');
  assert.equal(TX.hoursText('ov_reserved', { n: 3 }), 'varattuna 3 hlö');
  assert.equal(TX.hoursText('title', null, 'en'), 'Aukiolot', 'puuttuva EN → FI');
  const src = ['../admin/views/opening-hours.js', '../admin/views/resources.js'].map(read).join('\n');
  for (const m of src.matchAll(/\bT\('([a-z_0-9]+)'/g)) assert.ok(`ui.admin.hours.${m[1]}` in TX.HOURS_TEXTS_FI, `puuttuva avain: ${m[1]}`);
  for (const k of [...L.WEEKDAY_NUMBERS.map((d) => `wd_${d}`), ...L.SPLIT_FIELDS.map((f) => `field_${f}`), 'err_select', 'err_capacity', 'err_cap_shared', 'err_from', 'err_until', 'err_time', 'err_duration', 'err_weekdays', 'err_persons', 'err_deadline', 'err_label', 'err_no_change', 'mode_shared', 'mode_exclusive', 'price_base', 'price_variant', 'sp_seg_old', 'sp_seg_new', 'sp_seg_tail'])
    assert.ok(`ui.admin.hours.${k}` in TX.HOURS_TEXTS_FI, k);
});

test('navigaatio: Tarjonta › Aukiolot hallinnan valikossa, päävalikko (sivusto) ennallaan', () => {
  const off = NAV.NAV_GROUPS.find((g) => g.id === 'offering');
  const t = off.tabs.find((x) => x.id === 'aukiolot');
  assert.deepEqual(t, { id: 'aukiolot', path: 'aukiolot', labelKey: 'ui.admin.nav.opening_hours', view: 'opening-hours' });
  assert.ok(existsSync(href('../admin/views/opening-hours.js')));
  assert.match(read('../admin/nav-texts.js'), /'ui\.admin\.nav\.opening_hours': 'Aukiolot'/);
  assert.match(readRoot('scripts/build-pages.mjs'), /'views\/opening-hours\.js', 'opening-hours-logic\.js', 'opening-hours-texts\.js'/);
  assert.match(readRoot('.github/workflows/pages.yml'), /aukiolot-367\.test\.mjs/);
});

test('migraatio 367: rakenne, oikeudet, rollback ja koskemattomat funktiot', () => {
  const dir = 'booking/supabase/migrations';
  const f = readdirSync(new URL(`../../${dir}`, import.meta.url)).find((n) => /_booking_367_opening_hours_overrides_split\.sql$/.test(n));
  assert.ok(f, 'migraatio 367 on olemassa');
  const ver = f.split('_')[0];
  const mig = readRoot(`${dir}/${f}`);
  assert.match(mig, /create table booking\.session_overrides/);
  assert.match(mig, /alter function booking\._sessions\(date, date, bigint, boolean\) rename to _sessions_base_367/);
  assert.match(mig, /revoke all on function booking\._sessions_base_367\(date, date, bigint, boolean\) from public, anon, authenticated/);
  assert.match(mig, /create trigger reservations_session_override before insert or update of rule_id, starts_at, persons, status on booking\.reservations/);
  assert.match(mig, /'regular'::text, 'event'::text, 'extra'::text/);
  for (const fn of ['admin_session_override_set', 'admin_extra_session_create', 'admin_extra_session_cancel', 'admin_schedule_rule_split']) {
    assert.match(mig, new RegExp(`create function booking\\.${fn}\\(`));
  }
  assert.equal((mig.match(/_require_permission\('rules\.edit'\)/g) || []).length, 4);
  assert.match(mig, /create function booking\.admin_opening_hours_overview\([^)]*\)[\s\S]*?_require_staff\(\)/);
  // ei kosketa varaus-, hinnanlasku- ja julkisiin funktioihin, eikä muuta dataa (vain uudet funktiot tekevät muutoksia kutsuttaessa)
  assert.doesNotMatch(mig, /(create|alter|drop)( or replace)? function booking\.(_resolve_session|_rule_price|_pools_remaining|_check_claim|reservations_validate|_treatment_availability_core|public_[a-z_]+)\b/);
  assert.doesNotMatch(mig, /create or replace function/i, 'ei olemassa olevien funktioiden ylikirjoitusta');
  const top = mig.split(/\ncreate function/)[0] + mig.split('\n').filter((l) => /^(update|insert|delete)\b/i.test(l)).join('\n');
  assert.doesNotMatch(top, /^\s*(update|insert into|delete from)\s/im, 'migraatio ei muuta rivejä');
  assert.doesNotMatch(mig, /annual_card_sale_enabled|receipt_auto_send|call_button_enabled|'procountor'/i);
  assert.doesNotMatch(mig, /\bpublic\./, 'ei public-skeemaa');
  const rb = readRoot(`booking/supabase/rollbacks/${ver}_booking_367_ROLLBACK.sql`);
  assert.match(rb, /alter function booking\._sessions_base_367\(date, date, bigint, boolean\) rename to _sessions/);
  assert.match(rb, /drop table booking\.session_overrides/);
  assert.match(rb, /drop trigger reservations_session_override on booking\.reservations/);
  assert.match(rb, /check \(kind = any \(array\['regular'::text, 'event'::text\]\)\)/);
  assert.ok(existsSync(new URL('../supabase/tests/t367_opening_hours_overrides_split.sql', import.meta.url)), 'SQL-testi t367 on paikallaan');
});

test('lähde: näkymä esikatselee ennen tallennusta, ei innerHTML:ää, logiikka ei tuo mitään', () => {
  const v = read('../admin/views/opening-hours.js');
  for (const fn of ['admin_opening_hours_overview', 'admin_session_override_set', 'admin_extra_session_create', 'admin_extra_session_cancel', 'admin_schedule_rule_split']) assert.ok(v.includes(`'${fn}'`), fn);
  assert.equal((v.match(/p_preview: true/g) || []).length, 3, 'kolme esikatselua');
  assert.equal((v.match(/p_preview: false/g) || []).length, 3, 'kolme tallennusta esikatselun jälkeen');
  assert.ok(!v.includes('innerHTML'));
  assert.match(v, /loadHoursTexts\(rpc\)/);
  assert.ok(!/^import/m.test(read('../admin/opening-hours-logic.js')), 'puhdas logiikka ei tuo mitään');
  const res = read('../admin/views/resources.js');
  assert.ok(!res.includes('SQL-migraatiolla'), 'Resurssit-sivu ei enää ohjaa SQL-migraatioon');
  assert.match(res, /href: '#\/aukiolot'/);
});
