// UX-vaihe 3 / osa 7 (HALL-PAIVA-03): Päivänäkymän pikatoiminnot (⋯-valikko) ja tuotteen vaihto.
// Ei verkkoa eikä tietokantaa; mikään ei lähetä viestiä tai liikuta rahaa. SQL-testi t369 ajetaan paikallisessa PG17:ssä.
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import test from 'node:test';

const href = (rel) => new URL(rel, import.meta.url);
const read = (rel) => readFileSync(href(rel), 'utf8');
const readRoot = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const L = await import(href('../admin/day-actions-logic.js'));
const TX = await import(href('../admin/day-actions-texts.js'));

const MIG = '../supabase/migrations/20261203180922_booking_369_day_quick_actions.sql';
const ROLL = '../supabase/rollbacks/20261203180922_booking_369_ROLLBACK.sql';
const can = (...perms) => (p) => perms.includes(p);
const NOW = new Date('2026-12-05T10:00:00Z');
const row = (o = {}) => ({ reservation_id: 5, order_id: 50, order_no: 1005, status: 'confirmed', starts_at: '2026-12-06T12:00:00Z', ends_at: '2026-12-06T14:00:00Z', persons: 2, customer_phone: '040 123 4567', product_id: 6, ...o });
const info = (rows, o = {}) => L.rowInfoMap({ can_manage: true, can_refund: false, can_link: true, partial_refunds_enabled: false, rows, ...o });

test('rowInfoMap: virheellinen vastaus → tyhjä, ei oikeuksia', () => {
  for (const bad of [null, undefined, {}, { rows: 'x' }, 5]) {
    const i = L.rowInfoMap(bad);
    assert.equal(i.map.size, 0); assert.equal(i.can_manage, false); assert.equal(i.can_link, false);
  }
  const i = info([{ reservation_id: 5, change_product: true }, null, { reservation_id: 6, change_product: false, change_product_block: 'unsupported' }]);
  assert.equal(i.map.size, 2); assert.equal(i.map.get('5').change_product, true);
});

test('rowActionKeys: valikon rivit ja järjestys oikeuksien, tilan ja kelpoisuuden mukaan', () => {
  const i = info([{ reservation_id: 5, change_product: true }]);
  assert.deepEqual(L.rowActionKeys(row(), { info: i, can: can('bookings.manage'), now: NOW }), ['openOrder', 'move', 'changeProduct', 'call', 'cancel']);
  // ei kelpoinen tuotteen vaihtoon → ei riviä (ei disabled-riviä)
  assert.deepEqual(L.rowActionKeys(row(), { info: info([{ reservation_id: 5, change_product: false, change_product_block: 'unsupported' }]), can: can('bookings.manage'), now: NOW }), ['openOrder', 'move', 'call', 'cancel']);
  // ei tietoa palvelimelta (vanha kanta) → ei tuotteen vaihtoa
  assert.deepEqual(L.rowActionKeys(row(), { info: L.rowInfoMap(null), can: can('bookings.manage'), now: NOW }), ['openOrder', 'move', 'call', 'cancel']);
  // ilman bookings.manage vain avaus ja soitto
  assert.deepEqual(L.rowActionKeys(row(), { info: i, can: can(), now: NOW }), ['openOrder', 'call']);
  // palvelin kertoo ettei voi hallita
  assert.ok(!L.rowActionKeys(row(), { info: info([{ reservation_id: 5, change_product: true }], { can_manage: false }), can: can('bookings.manage'), now: NOW }).includes('changeProduct'));
  // saapunut / peruttu / mennyt
  assert.deepEqual(L.rowActionKeys(row({ status: 'completed' }), { info: i, can: can('bookings.manage'), now: NOW }), ['openOrder', 'call']);
  assert.ok(!L.rowActionKeys(row({ status: 'pending' }), { info: i, can: can('bookings.manage'), now: NOW }).includes('changeProduct'), 'vain vahvistetulle');
  assert.ok(L.rowActionKeys(row({ status: 'pending' }), { info: i, can: can('bookings.manage'), now: NOW }).includes('cancel'));
  assert.ok(!L.rowActionKeys(row({ starts_at: '2026-12-05T08:00:00Z' }), { info: i, can: can('bookings.manage'), now: NOW }).includes('changeProduct'), 'mennyt vuoro ei vaihdeta');
  // puhelin puuttuu tai epäkelpo → ei Soita-riviä
  assert.ok(!L.rowActionKeys(row({ customer_phone: null }), { info: i, can: can('bookings.manage'), now: NOW }).includes('call'));
  assert.ok(!L.rowActionKeys(row({ customer_phone: 'ei numero' }), { info: i, can: can('bookings.manage'), now: NOW }).includes('call'));
  assert.deepEqual(L.rowActionKeys(null, {}), []);
  assert.ok(L.ROW_ACTIONS.every((k) => typeof TX.dayActText(`act_${k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`) === 'string'));
});

test('productSlots: vain toisen tuotteen, vapaat, tulevat ja mahtuvat vuorot', () => {
  const s = (o) => ({ rule_id: 1, product_id: 3, status: 'available', mode: 'shared', remaining: 5, starts_at: '2026-12-06T16:00:00Z', ends_at: '2026-12-06T18:00:00Z', ...o });
  const slots = L.productSlots([
    s({ rule_id: 10 }), s({ rule_id: 11, product_id: 6 }), s({ rule_id: 12, status: 'full' }), s({ rule_id: 13, status: 'closed' }), s({ rule_id: 14, remaining: 1 }),
    s({ rule_id: 15, mode: 'exclusive', remaining: null, starts_at: '2026-12-06T14:00:00Z' }), s({ rule_id: 16, starts_at: '2026-12-05T08:00:00Z' }), s({ rule_id: null }), null,
  ], row({ persons: 2 }), NOW);
  assert.deepEqual(slots.map((x) => x.rule_id), [15, 10]);
  assert.deepEqual(L.productSlots(null, row()), []);
});

const QUOTE = (o = {}) => ({ ok: true, quote: { order_no: 1005, old: { product_id: 6, product_name: 'Tunnin sauna', item_total: 54, vat_rate: 25.5 }, new: { product_id: 1, product_name: 'Yleinen vuoro', item_total: 58, vat_rate: 25.5, starts_at: '2026-12-12T12:30:00Z', ends_at: '2026-12-12T14:30:00Z', rule_id: 7 },
  old_total: 54, new_total: 58, diff: 4, net_paid: 0, to_pay_after: 58, overpaid_after: 0, refundable_after: 0, vat_changes: false, paid_any: false, open_payment_link: false, quiet_discount_reset: false, ...o } });

test('quoteView ja optionChoices: kaikki rahaliike ja viestit vain nimetyillä valinnoilla', () => {
  const v = L.quoteView(QUOTE());
  assert.equal(v.diff, 4); assert.equal(v.newTotal, 58); assert.equal(v.toPay, 58); assert.equal(v.ruleId, 7);
  assert.equal(L.quoteView({ ok: false, error_code: 'same_product' }), null);
  assert.equal(L.quoteView(null), null);
  // lisämaksu: linkki valittavissa vain payments.manage; ei pakotettu
  assert.deepEqual(L.optionChoices(v, { can_link: true }), { link: true, linkForced: false, refund: false, refundOff: false, notify: true });
  assert.equal(L.optionChoices(v, { can_link: false }).link, false);
  // ylimaksu: hyvitys vain lippu + oikeus + hyvitettävää
  const over = L.quoteView(QUOTE({ diff: -10, new_total: 44, net_paid: 54, to_pay_after: 0, overpaid_after: 10, refundable_after: 10 }));
  assert.equal(L.optionChoices(over, { can_refund: true, partial_refunds_enabled: true }).refund, true);
  assert.deepEqual([L.optionChoices(over, { can_refund: false, partial_refunds_enabled: true }).refund, L.optionChoices(over, { can_refund: false, partial_refunds_enabled: true }).refundOff], [false, true]);
  assert.equal(L.optionChoices(over, { can_refund: true, partial_refunds_enabled: false }).refund, false, 'lippu pois → ei hyvitystä');
  assert.equal(L.optionChoices(L.quoteView(QUOTE({ overpaid_after: 5, refundable_after: 0 })), { can_refund: true, partial_refunds_enabled: true }).refund, false);
  // avoin maksulinkki pakottaa linkin luonnin (vain kun oikeus on)
  const open = L.quoteView(QUOTE({ open_payment_link: true, to_pay_after: 0 }));
  assert.deepEqual([L.optionChoices(open, { can_link: true }).link, L.optionChoices(open, { can_link: true }).linkForced], [true, true]);
  assert.equal(L.optionChoices(open, { can_link: false }).linkForced, false);
  assert.equal(L.optionChoices(null, {}).notify, false);
});

test('changeArgs: oletuksilla ei linkkiä, hyvitystä eikä viestiä; valinta tulee vain käyttäjältä ja vain sallittuna', () => {
  const v = L.quoteView(QUOTE());
  const base = { reservationId: 5, ruleId: 7, date: '2026-12-12', note: '  Asiakas halusi  ', view: v, info: { can_link: true, can_refund: true, partial_refunds_enabled: true } };
  const a0 = L.changeArgs(base);
  assert.deepEqual(a0, { p_reservation_id: 5, p_rule_id: 7, p_date: '2026-12-12', p_note: 'Asiakas halusi', p_create_link: false, p_refund_overpaid: false, p_refund_reason: null, p_notify: false });
  assert.equal(L.changeArgs({ ...base, picks: { link: true } }).p_create_link, true);
  assert.equal(L.changeArgs({ ...base, picks: { notify: true } }).p_notify, true);
  // hyvitys ei lähde vaikka valittu, jos ei ylimaksua / oikeutta
  assert.equal(L.changeArgs({ ...base, picks: { refund: true } }).p_refund_overpaid, false);
  assert.equal(L.changeArgs({ ...base, info: { can_link: false }, picks: { link: true } }).p_create_link, false);
  const over = L.quoteView(QUOTE({ diff: -10, net_paid: 54, to_pay_after: 0, overpaid_after: 10, refundable_after: 10 }));
  assert.equal(L.changeArgs({ ...base, view: over, picks: { refund: true } }).p_refund_overpaid, true);
  assert.equal(L.changeArgs({ ...base, view: over, info: { can_refund: false, partial_refunds_enabled: true }, picks: { refund: true } }).p_refund_overpaid, false);
  const open = L.quoteView(QUOTE({ open_payment_link: true, to_pay_after: 0 }));
  assert.equal(L.changeArgs({ ...base, view: open }).p_create_link, true, 'avoin linkki: palvelin vaatii linkin luonnin');
});

test('confirmLines: vahvistus kertoo rahaliikkeen ja viestin; muuten "ei viestiä eikä hyvitystä"', () => {
  const v = L.quoteView(QUOTE());
  const none = L.confirmLines(v, { p_create_link: false, p_refund_overpaid: false, p_notify: false }).map((l) => l.key);
  assert.deepEqual(none, ['cp_confirm_change', 'cp_confirm_price', 'cp_confirm_none']);
  const all = L.confirmLines(v, { p_create_link: true, p_refund_overpaid: true, p_notify: true }).map((l) => l.key);
  assert.deepEqual(all, ['cp_confirm_change', 'cp_confirm_price', 'cp_confirm_link', 'cp_confirm_refund', 'cp_confirm_notify']);
  assert.ok(!L.confirmLines(L.quoteView(QUOTE({ diff: 0, new_total: 54 })), {}).some((l) => l.key === 'cp_confirm_price'));
});

test('noteError ja errorKey', () => {
  assert.equal(L.noteError('  '), 'note_required'); assert.equal(L.noteError(null), 'note_required');
  assert.equal(L.noteError('x'.repeat(301)), 'note_too_long'); assert.equal(L.noteError('x'.repeat(300)), null);
  assert.equal(L.errorKey({ code: 'slot_taken' }), 'err_slot_taken');
  assert.equal(L.errorKey({ details: { details: 'order_invoiced' } }), 'err_order_invoiced');
  assert.equal(L.errorKey({ message: 'Ei oikeutta tähän toimintoon (bookings.manage)' }), 'err_forbidden');
  assert.equal(L.errorKey({ code: 'outo' }), null);
  for (const c of L.BLOCK_CODES) assert.notEqual(TX.dayActText(`err_${c}`), `err_${c}`, c);
});

test('tekstit: FI-sanakirja, paikkamerkit ja tuonti 209 täsmäävät; ei päällekkäin muiden tuontien kanssa', () => {
  const imp = JSON.parse(readRoot('content/site-texts.pending-import-209.json'));
  const keys = Object.keys(TX.DAYACT_TEXTS_FI);
  assert.equal(imp.length, keys.length);
  assert.ok(keys.every((k) => k.startsWith('ui.admin.dayact.')));
  assert.deepEqual(imp.map((r) => r.key).sort(), keys.slice().sort());
  const ov = new Map(JSON.parse(readRoot('content/site-texts.pending-import-210.json')).map((x) => [x.key, x.text])); // tuonti 210 korvaa 209:n tekstin
  for (const r of imp) {
    assert.equal(r.lang, 'fi', r.key); assert.equal(ov.get(r.key) ?? r.text, TX.DAYACT_TEXTS_FI[r.key], r.key);
    assert.equal(r.class, 'normal'); assert.equal(r.kind, 'plain'); assert.ok(r.max_len >= r.text.length, r.key);
    assert.deepEqual(r.placeholders, [...new Set([...r.text.matchAll(/\{\{var:[a-z_]+\}\}/g)].map((m) => m[0]))], r.key);
    assert.doesNotMatch(r.text, /<|&[a-z]+;/, `${r.key}: ei HTML:ää`);
  }
  const taken = new Set();
  for (const f of readdirSync(new URL('../../content/', import.meta.url))) {
    if (!/^site-texts\.(pending-import-|imported)/.test(f) || f === 'site-texts.pending-import-209.json' || f === 'site-texts.pending-import-210.json' || !f.endsWith('.json')) continue;
    const j = JSON.parse(readRoot(`content/${f}`));
    for (const r of Array.isArray(j) ? j : j.texts || []) taken.add(`${r.key}|${r.lang}`);
  }
  for (const r of imp) assert.equal(taken.has(`${r.key}|fi`), false, `${r.key} on jo toisessa tuonnissa`);
  assert.equal(TX.dayActText('cp_title', { no: 12 }, 'fi'), 'Vaihda tuote: tilaus #12');
  assert.equal(TX.dayActText('act_move', null, 'en'), 'Siirrä…', 'puuttuva EN putoaa FI:hin');
  assert.equal(TX.dayActText('puuttuu', null, 'fi'), 'puuttuu');
  // hinnat/osoitteet eivät ole teksteissä: vain paikkamerkit
  assert.ok(!imp.some((r) => /\d+[,.]\d{2}\s*€|https?:\/\//.test(r.text)));
});

test('tuonti 210: err_unsupported ilman "legit"-sanaa, vain tämä yksi avain, muuttumaton muuten', () => {
  const imp = JSON.parse(readRoot('content/site-texts.pending-import-210.json'));
  const base = JSON.parse(readRoot('content/site-texts.pending-import-209.json')).find((r) => r.key === 'ui.admin.dayact.err_unsupported');
  assert.equal(imp.length, 1);
  assert.equal(imp[0].key, 'ui.admin.dayact.err_unsupported'); assert.equal(imp[0].lang, 'fi');
  assert.equal(imp[0].text, base.text.replace('legit', 'useampiosaiset varaukset'));
  assert.equal(imp[0].text, TX.DAYACT_TEXTS_FI['ui.admin.dayact.err_unsupported']);
  assert.deepEqual(imp[0].placeholders, []); assert.ok(imp[0].max_len >= imp[0].text.length);
  for (const t of Object.values(TX.DAYACT_TEXTS_FI)) assert.doesNotMatch(t, /\blegit\b/i);
});

test('migraatio 369: vain 3 uutta funktiota, ei datamuutoksia, ei nykyisten muutoksia', () => {
  const m = read(MIG);
  const code = m.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.deepEqual([...code.matchAll(/create function ([a-z_.0-9]+)/g)].map((x) => x[1]).sort(), ['booking.admin_change_product', 'booking.admin_change_product_preview', 'booking.admin_day_row_actions']);
  assert.doesNotMatch(code, /create or replace/i);
  assert.doesNotMatch(code, /\balter (table|function)\b|\bdrop\b|\btruncate\b|\bcreate (table|trigger|index)\b/i);
  assert.doesNotMatch(code, /\bupdate [a-z_.]+ set|delete from/i, 'ei suoria taulukirjoituksia');
  assert.deepEqual([...code.matchAll(/insert into ([a-z_.]+)/g)].map((x) => x[1]), ['booking.audit_log'], 'ainoa kirjoitus: audit-rivi');
  assert.doesNotMatch(code, /space_blocks|closure_|schedule_rules|product_price_variants|email_outbox|_enqueue_email|_do_refunds|_create_link_payment/i, 'ei sulku-, sääntö-, viesti- eikä rahaliikekoodia itse');
  assert.match(code, /booking\.svc_change_product\(/, 'tuotteen vaihto kulkee olemassa olevan svc-polun kautta');
  assert.match(code, /_require_permission\('bookings\.manage'\)/);
  assert.match(code, /refund_overpaid[^;]*\n?[^;]*_require_permission\('payments\.refund'\)/);
  assert.match(code, /create_link[^;]*\n?[^;]*_require_permission\('payments\.manage'\)/);
  // oletukset pois: p_create_link / p_refund_overpaid / p_notify default false
  assert.match(code, /p_create_link boolean default false, p_refund_overpaid boolean default false, p_refund_reason text default null, p_notify boolean default false/);
  assert.match(code, /false, coalesce\(p_notify, false\)\)/, 'svc_change_product ei koskaan koeajona; notify vain pyydettäessä');
  for (const sig of ['admin_day_row_actions(date)', 'admin_change_product_preview(bigint, bigint, date)', 'admin_change_product(bigint, bigint, date, text, boolean, boolean, text, boolean)']) {
    assert.ok(code.includes(`revoke all on function booking.${sig} from public, anon`), sig);
    assert.ok(code.includes(`grant execute on function booking.${sig} to authenticated, service_role`), sig);
  }
  const r = read(ROLL);
  assert.equal([...r.matchAll(/^drop function /gm)].length, 3);
  assert.doesNotMatch(r.split('\n').filter((l) => !l.startsWith('--')).join('\n'), /delete|\bupdate\b|truncate/i);
  assert.ok(existsSync(href('../supabase/tests/t369_day_quick_actions.sql')));
  assert.match(m, /Rollback: rollbacks\/20261203180922_booking_369_ROLLBACK\.sql/);
  const migs = readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.includes('booking_369'));
  assert.equal(migs.length, 1);
});

test('käyttöliittymä: pikatoiminnot käyttävät olemassa olevia polkuja eikä mikään lähetä tai hyvitä itsestään', () => {
  const v = read('../admin/views/day-actions.js');
  assert.match(v, /changeDialog\(/); assert.match(v, /openCancelFlow\(/);
  assert.match(v, /admin_change_product_preview/); assert.match(v, /admin_change_product'/);
  assert.match(v, /confirmDialog\(/, 'vahvistus ennen tuotteen vaihtoa');
  assert.doesNotMatch(v, /innerHTML/);
  assert.doesNotMatch(v, /resend|send_email|sendEmail|functions\/v1|admin_refund_order|admin_cancel_reservation|svc_/i, 'ei suoria lähetys- tai rahapolkuja');
  assert.match(v, /processOnlineRefunds\(/, 'hyvityksen jatkokäsittely vain jos palvelin palautti hyvitysrivit (valinnan jälkeen)');
  assert.match(v, /if \(res\?\.refunds\?\.length\)/);
  const d = read('../admin/views/day.js');
  assert.match(d, /admin_day_row_actions/); assert.match(d, /dayRowItems\(/);
  const p = read('../admin/views/dayparts.js');
  assert.match(p, /NO_SHOW_LABEL/, 'Ei saapunut -rivi säilyy');
  const mock = read('../admin/views-mock.js');
  for (const f of ['admin_day_row_actions', 'admin_change_product_preview', 'admin_change_product']) assert.match(mock, new RegExp(f));
});

test('build ja CI tuntevat uudet tiedostot', () => {
  const b = readRoot('scripts/build-pages.mjs');
  for (const f of ['day-actions-logic.js', 'day-actions-texts.js', 'views/day-actions.js']) assert.ok(b.includes(`'${f}'`), f);
  assert.match(readRoot('.github/workflows/pages.yml'), /paiva-369\.test\.mjs/);
});
