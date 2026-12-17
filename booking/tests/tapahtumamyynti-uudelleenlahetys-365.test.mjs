// booking_365 (UX-vaihe 3 / osa 3): tapahtumamyynnin kytkin ja tilausvahvistuksen uudelleenlähetys. Ei verkkoa, ei tietokantaa.
// SQL: booking/supabase/tests/t365_events_sale_resend_confirmation.sql (paikallinen PG17). Ajo: node --test booking/tests/tapahtumamyynti-uudelleenlahetys-365.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(root, '..');
const read = (p) => readFileSync(join(repo, p), 'utf8');
const imp = (p) => import(pathToFileURL(join(root, p)));
const R = await imp('admin/order-resend-logic.js');
const L = await imp('admin/order-view-logic.js');
const S = await imp('admin/settings-logic.js');
const E = await imp('admin/events-sale-logic.js');
const { createMock } = await imp('admin/talous-mock.js');
const { ORDER_VIEW_TEXTS } = await imp('admin/order-view-texts.js');
const { SETTINGS_TEXTS } = await imp('admin/settings-texts.js');

const all = (...p) => (perm) => p.includes(perm);
const order = (o = {}) => ({
  raw: {}, order_id: 1, status: 'confirmed', is_native: true, customer: { id: 5, email: 'maija@example.com' }, voucher_claims: [], emails: [], ...o,
});

test('canResendConfirmation: oikeus, tila, natiivi, kumppanikoodi ja osoite', () => {
  const can = all('bookings.manage');
  assert.equal(R.canResendConfirmation(order(), can), true);
  assert.equal(R.canResendConfirmation(order({ status: 'completed' }), can), true);
  for (const status of ['pending', 'draft', 'cancelled', 'expired']) assert.equal(R.canResendConfirmation(order({ status }), can), false, status);
  assert.equal(R.canResendConfirmation(order(), all('payments.manage')), false, 'ilman bookings.manage-oikeutta ei näy');
  assert.equal(R.canResendConfirmation(order(), undefined), false);
  assert.equal(R.canResendConfirmation(order({ is_native: false }), can), true, 'Johku-tuotu tilaus (KOO-43)');
  assert.equal(R.canResendConfirmation(order({ voucher_claims: [{ status: 'open' }] }), can), false, 'kumppanikoodin tilaus');
  assert.equal(R.canResendConfirmation(order({ voucher_claims: [{ status: 'cancelled' }] }), can), true, 'peruttu koodi ei estä');
  for (const email of [null, '', 'ei-osoite', 'a@b']) assert.equal(R.canResendConfirmation(order({ customer: { email } }), can), false, String(email));
  assert.equal(R.canResendConfirmation(null, can), false);
});

test('moreMenu: vahvistuksen uudelleenlähetys kuitin ja asiakkaan avauksen välissä, vain oikeudella', () => {
  const raw = {
    order_id: 7001, order_no: 7001, status: 'confirmed', payment_status: 'paid', created_at: '2026-11-09T10:50:00Z', source_channel: 'web', is_native: true,
    customer: { id: 5, name: 'Maija', email: 'maija@example.com' }, staff_can_add: true, invoice_locked: false,
    balance: { total: 10, paid: 10, refunded: 0, pending_link: 0, unpaid: 0, net_paid: 10 }, reservations: [], items: [], payments: [], receipts: [], refunds: [], emails: [], requests: [],
  };
  const m = L.orderModel(raw);
  const keys = (can) => L.moreMenu(m, { can }).map((x) => x.key);
  assert.deepEqual(keys(all('bookings.manage')).filter((k) => k === 'resendConfirmation' || k === 'openCustomer'), ['resendConfirmation', 'openCustomer']);
  assert.ok(!keys(all('payments.manage')).includes('resendConfirmation'));
  assert.ok(!L.moreMenu(L.orderModel({ ...raw, status: 'cancelled' }), { can: all('bookings.manage') }).some((x) => x.key === 'resendConfirmation'));
});

test('buildTimeline: uudelleenlähetys näkyy historiassa tekijän nimellä; jonossa oleva viesti aikajanalla', () => {
  const m = L.orderModel({ order_id: 1, order_no: 1, status: 'confirmed', is_native: true, created_at: '2026-12-01T10:00:00Z', customer: {}, reservations: [], items: [], payments: [], receipts: [], refunds: [],
    emails: [{ kind: 'order_confirmation', status: 'pending', sent_at: null, created_at: '2026-12-03T12:00:00Z' }] });
  const ev = L.buildTimeline(m, { events: [{ at: '2026-12-03T12:00:01Z', action: 'RESEND_CONFIRMATION', table: 'orders', actor_name: 'Pekka' }] });
  assert.ok(ev.some((e) => e.key === 'email_queued' && e.vars.kind === 'order_confirmation'));
  const h = ev.find((e) => e.key === 'h_resend_confirmation');
  assert.ok(h && h.vars.who === 'Pekka' && h.source === 'history');
  assert.ok(!ev.some((e) => e.key === 'h_action'), 'ei geneeristä action-riviä');
});

test('resendResultKey / resendErrorKey / resendModeKey', () => {
  assert.equal(R.resendResultKey({ ok: true, email_queued: true, status: 'pending' }), 'queued');
  assert.equal(R.resendResultKey({ ok: true, email_queued: false, reason: 'no_email' }), 'no_email');
  assert.equal(R.resendResultKey({ ok: true, email_queued: false, status: 'skipped', mode: 'off' }), 'skipped');
  assert.equal(R.resendResultKey({ ok: true, email_queued: false }), 'not_queued');
  assert.equal(R.resendResultKey(null), 'not_queued');
  assert.equal(R.resendErrorKey({ code: 'resend_too_soon' }), 'too_soon');
  assert.equal(R.resendErrorKey({ message: 'Vahvistus lähetettiin juuri. Odota pari minuuttia.' }), 'too_soon');
  assert.equal(R.resendErrorKey({ message: 'muu' }), null);
  assert.equal(R.resendModeKey('live'), 'mode_live');
  assert.equal(R.resendModeKey('dry_run'), 'mode_dry_run');
  assert.equal(R.resendModeKey('off'), 'mode_off');
  assert.equal(R.resendModeKey(null), 'mode_unknown');
});

test('talous-mock: admin_resend_confirmation jonottaa yhden rivin, estää liian tiheän lähetyksen eikä lähetä mitään', async () => {
  const mock = createMock({ n: 400, delay: 0 });
  const o = mock.orders.find((x) => x.is_native && x.email && ['confirmed', 'completed'].includes(x.status || 'confirmed') && x.payment_status === 'paid');
  assert.ok(o, 'mock-tilaus löytyy');
  const before = (await mock.rpc('admin_get_order', { p_order_id: o.order_id })).emails.length;
  const res = await mock.rpc('admin_resend_confirmation', { p_order_id: o.order_id });
  assert.equal(res.ok, true); assert.equal(res.email_queued, true); assert.equal(res.status, 'pending');
  const after = (await mock.rpc('admin_get_order', { p_order_id: o.order_id })).emails;
  assert.equal(after.length, before + 1);
  assert.equal(after.at(-1).kind, 'order_confirmation');
  assert.equal(after.at(-1).sent_at, null, 'ei lähetetty');
  await assert.rejects(() => mock.rpc('admin_resend_confirmation', { p_order_id: o.order_id }), (e) => R.resendErrorKey(e) === 'too_soon');
  await assert.rejects(() => mock.rpc('admin_resend_confirmation', { p_order_id: 999999999 }), (e) => e.code === 'not_found');
});

test('settings-logic: osio events_sale validoidaan ja sovelletaan; confirm lisätään tallennusarvoon', () => {
  assert.deepEqual(S.validateSection('events_sale', { sale_enabled: false }), { ok: true, value: { sale_enabled: false, confirm: true } });
  assert.deepEqual(S.validateSection('events_sale', { sale_enabled: true }).value, { sale_enabled: true, confirm: true });
  for (const bad of [{}, { sale_enabled: 'true' }, { sale_enabled: 1 }, { sale_enabled: null }, { sale_enabled: true, extra: 1 }, null]) assert.equal(S.validateSection('events_sale', bad).ok, false, JSON.stringify(bad));
  const b = S.exampleBundle();
  assert.equal(b.settings['events.sale_enabled'], true, 'esimerkkidata vastaa tuotantoa (päällä)');
  S.applySection(b, 'events_sale', { sale_enabled: false });
  assert.equal(b.settings['events.sale_enabled'], false);
});

test('events-sale: salePlan ja saleRequest', () => {
  assert.deepEqual(E.salePlan(true), { next: false, button: 'events_sale_close', confirm: 'events_sale_confirm_off', yes: 'events_sale_yes_close', saved: 'events_sale_saved_off' });
  assert.equal(E.salePlan(false).next, true);
  assert.equal(E.salePlan(null).next, true);
  assert.deepEqual(E.saleRequest(false), { p_section: 'events_sale', p: { sale_enabled: false, confirm: true } });
  assert.throws(() => E.saleRequest('false'), (e) => e.code === 'invalid_value');
});

test('options-mock (?mock=1): events_sale vaatii confirm-kentän, ja tapahtumalista seuraa kytkintä', async () => {
  const { createAdminMock } = await imp('admin/options-mock.js');
  const m = createAdminMock({ role: 'manager' });
  const sale = async () => (await m.rpc('admin_event_list', {}))[0].sale_enabled;
  assert.equal(await sale(), false);
  assert.equal((await m.rpc('admin_settings_bundle', {})).settings['events.sale_enabled'], false, 'asetusmock ja tapahtumamock samassa tilassa');
  await assert.rejects(() => m.rpc('admin_save_settings', { p_section: 'events_sale', p: { sale_enabled: true } }), (e) => e.code === 'confirm_required');
  assert.equal(await sale(), false);
  assert.equal((await m.rpc('admin_save_settings', { p_section: 'events_sale', p: { sale_enabled: true, confirm: true } })).changed, true);
  assert.equal(await sale(), true);
  assert.equal((await m.rpc('admin_settings_bundle', {})).settings['events.sale_enabled'], true);
  assert.equal((await m.rpc('admin_save_settings', { p_section: 'events_sale', p: { sale_enabled: true } })).changed, false, 'sama arvo: ei muutosta');
  // muut osiot toimivat ennallaan
  assert.equal((await m.rpc('admin_save_settings', { p_section: 'pause', p: { public_booking_enabled: false } })).ok, true);
  const staff = createAdminMock({ role: 'staff', perms: ['bookings.manage'] });
  await assert.rejects(() => staff.rpc('admin_save_settings', { p_section: 'events_sale', p: { sale_enabled: true, confirm: true } }));
});

test('tekstit: uudet avaimet ovat koodissa ja tuonnissa 205 (vain FI, paikkamerkit täsmäävät)', () => {
  const imp205 = JSON.parse(read('content/site-texts.pending-import-205.json'));
  assert.ok(imp205.length >= 30);
  assert.ok(imp205.every((r) => r.lang === 'fi' && r.class === 'normal' && r.kind === 'plain' && r.max_len >= r.text.length));
  assert.equal(new Set(imp205.map((r) => r.key)).size, imp205.length, 'ei kaksoisavaimia');
  for (const r of imp205) {
    const code = r.key.startsWith('ui.admin.settings.') ? SETTINGS_TEXTS.fi[r.key] : ORDER_VIEW_TEXTS.fi[r.key];
    assert.equal(code, r.text, `${r.key}: koodin ja tuonnin teksti samat`);
    assert.deepEqual([...new Set(r.text.match(/\{\{var:[a-z_]+\}\}/g) || [])].sort(), [...r.placeholders].sort(), `${r.key}: paikkamerkit`);
    assert.ok(!(r.key in (SETTINGS_TEXTS.en || {})) && !(r.key in (ORDER_VIEW_TEXTS.en || {})), `${r.key}: EN jää Kääntäjälle`);
  }
  for (const k of ['events_sale_title', 'events_sale_confirm_off', 'events_sale_confirm_on']) assert.ok(imp205.some((r) => r.key === `ui.admin.settings.${k}`), k);
  assert.ok(imp205.some((r) => r.key === 'ui.admin.order_view.tl.h_resend_confirmation'));
  // ei hintoja, ALV-lukuja eikä osoitteita teksteissä
  assert.ok(imp205.every((r) => !/€|https?:|%/.test(r.text)));
});

test('migraatio 365: rakenne, oikeudet ja rollback', () => {
  const dir = 'booking/supabase/migrations';
  const mig = read(`${dir}/20261203130550_booking_365_events_sale_resend_confirmation.sql`);
  assert.match(mig, /alter function booking\.admin_save_settings\(text, jsonb\) rename to admin_save_settings_base_365/);
  assert.match(mig, /revoke all on function booking\.admin_save_settings_base_365\(text, jsonb\) from public, anon, authenticated/);
  assert.match(mig, /create function booking\.admin_resend_confirmation\(p_order_id bigint\)/);
  assert.match(mig, /_require_permission\('bookings\.manage'\)/);
  assert.match(mig, /_require_permission\('settings\.edit'\)/);
  assert.match(mig, /revoke all on function booking\.admin_resend_confirmation\(bigint\) from public, anon/);
  assert.match(mig, /_enqueue_email\('order_confirmation'/);
  assert.match(mig, /'order_confirmation:' \|\| o\.id \|\| ':resend:'/);
  assert.doesNotMatch(mig, /insert into booking\.email_outbox/i, 'jonotus vain _enqueue_email:n kautta (noudattaa resend.mode)');
  assert.doesNotMatch(mig, /update booking\.settings|annual_card_sale_enabled|receipt_auto_send|call_button_enabled|'procountor'/i, 'ei kosketa kytkimiin');
  assert.doesNotMatch(mig, /\bpublic\./, 'ei public-skeemaa');
  const rb = read('booking/supabase/rollbacks/20261203130550_booking_365_ROLLBACK.sql');
  assert.match(rb, /rename to admin_save_settings;/);
  assert.match(rb, /drop function if exists booking\.admin_resend_confirmation\(bigint\)/);
  assert.ok(existsSync(join(repo, 'booking/supabase/tests/t365_events_sale_resend_confirmation.sql')));
});

test('käyttöliittymä: ei suoraa lähetystä, vahvistus vaaditaan, kytkimen oletus ei muutu', () => {
  const dlg = read('booking/admin/views/order-resend-confirmation.js');
  assert.match(dlg, /admin_resend_confirmation/);
  assert.doesNotMatch(dlg, /innerHTML/);
  assert.match(dlg, /submit\.addEventListener\('click'/);
  const sale = read('booking/admin/events-sale.js');
  assert.match(sale, /confirmAsk\(/);
  assert.doesNotMatch(sale, /innerHTML/);
  const set = read('booking/admin/views/settings.js');
  assert.match(set, /confirmOff: tx\('events_sale_confirm_off'\)/);
  assert.match(set, /confirmOn: tx\('events_sale_confirm_on'\)/);
  // vahvistus ei lähde mistään automaattisesti: vain nämä kutsujat
  const callers = ['booking/admin/views/order-view.js', 'booking/admin/views/order-resend-confirmation.js'];
  for (const f of callers) assert.ok(read(f).includes('resendConfirmation') || read(f).includes('admin_resend_confirmation'));
});
