// HALL-TILAUS-09 (UX3 osa 17): vanhan koodin siivous. Vanha tilauskortti, orderDetail, booking_182-silta ja vanha peruutusdialogi on poistettu,
// hyvityskäsittely on yhdessä moduulissa (views/refunds.js) eikä yksikään RPC tai parametri ole muuttunut.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const rd = (p) => readFileSync(join(root, p), 'utf8');
const adminFiles = (dir = 'booking/admin') => readdirSync(join(root, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? adminFiles(`${dir}/${e.name}`) : e.name.endsWith('.js') ? [`${dir}/${e.name}`] : []));

const REMOVED = ['views/order-card.js', 'views/shared.js', 'views/order-contents.js', 'views/order-reservation-bridge.js', 'views/refund-cancel.js',
  'views/partial-refund-flow.js', 'views/order-cancel-flow.js', 'order-actions-logic.js', 'order-lines-logic.js'];

test('poistetut moduulit ovat poissa eikä mikään tiedosto tuo niitä', () => {
  for (const f of REMOVED) assert.ok(!existsSync(join(root, 'booking/admin', f)), f);
  const names = REMOVED.map((f) => f.split('/').pop().replace('.js', '').replace(/[-.]/g, '\\$&'));
  const re = new RegExp(`from '[^']*/(${names.join('|')})\\.js`);
  for (const f of adminFiles()) assert.doesNotMatch(rd(f), re, f);
  assert.doesNotMatch(rd('scripts/build-pages.mjs'), /views\/(order-card|shared|order-contents|order-reservation-bridge|refund-cancel|partial-refund-flow|order-cancel-flow)\.js|order-actions-logic|order-lines-logic/);
});

test('build-lista sisältää uudet moduulit', () => {
  const b = rd('scripts/build-pages.mjs');
  assert.match(b, /'views\/refunds\.js'/); assert.match(b, /'views\/change-dialog\.js'/);
});

test('refunds.js: sama RPC-joukko kuin vanhoissa moduuleissa, ei suoria taulukirjoituksia, ei innerHTML', () => {
  const s = rd('booking/admin/views/refunds.js');
  const rpcs = new Set([...s.matchAll(/\b(admin_[a-z_]+)\b/g)].map((m) => m[1]));
  const allowed = ['admin_refund', 'admin_refund_order', 'admin_cancel_order', 'admin_cancel_reservation', 'admin_refund_overpayment', 'admin_reservation_cancel_options', 'admin_reservation_refund_preview', 'admin_order_refund_info', 'admin_change_booking_preview', 'admin_change_booking'];
  for (const r of rpcs) assert.ok(allowed.includes(r), `odottamaton RPC ${r}`);
  assert.doesNotMatch(s, /dbSelect\(|\.from\(|insert\(|upsert\(|innerHTML|style:|#[0-9a-f]{6}\b/);
  assert.match(s, /RPC\.refund\b/); assert.match(s, /RPC\.refundOrder\b/);
  for (const e of ['openRefundDialog', 'openCancelFlow', 'processOnlineRefunds', 'openOverpaymentFlow', 'changeRefundStep']) assert.match(s, new RegExp(`export (async )?function ${e}\\(`), e);
  assert.ok(s.split('\n').length < 1100, 'hyvityskäsittely pysyy yhdessä, noin tuhannen rivin moduulissa');
});

test('change-dialog.js: vain muutoksen RPC:t', () => {
  const s = rd('booking/admin/views/change-dialog.js');
  const rpcs = new Set([...s.matchAll(/\b(admin_[a-z_]+)\b/g)].map((m) => m[1]));
  for (const r of rpcs) assert.ok(['admin_change_booking', 'admin_change_booking_preview', 'admin_day_view', 'admin_preview_booking_limits'].includes(r), `odottamaton RPC ${r}`);
  assert.match(s, /export function changeDialog\(r, onChange, order = null, can = \(\) => false\)/);
  assert.doesNotMatch(s, /dbSelect\(|\.from\(|innerHTML/);
});

test('Talous-tilauslista: ei orderDetail-laajennusta, hyvitys avautuu refunds.js:stä, tilausnäkymä on ainoa polku', () => {
  const to = rd('booking/admin/views/talous-orders.js');
  assert.doesNotMatch(to, /function orderDetail|legacyCard|function refundDialog|processMobilepayRefund|processVismaRefund/);
  assert.match(to, /openRefundDialog\(\{ api, ctx, o, refundable, suggest: opts\?\.suggest \?\? null, afterChange \}\)/);
  const open = rd('booking/admin/order-open.js');
  assert.match(open, /openOrderView/);
  assert.doesNotMatch(open, /booking_182|MutationObserver|order-open-reservation/);
  for (const f of ['orders.js', 'reservations.js', 'calendar.js', 'day.js', 'day-actions.js', 'newbooking.js']) {
    assert.doesNotMatch(rd(`booking/admin/views/${f}`), /order-card|reservationDialog|order-reservation-bridge|admin_order_reservation_flow_enabled/, f);
  }
  assert.doesNotMatch(rd('booking/admin/order-reservation-logic.js'), /admin_order_reservation_flow_enabled/);
});

test('order-card-logic.js: vain käytössä olevat apurit jäljellä', async () => {
  const L = await import('../admin/order-card-logic.js');
  assert.deepEqual(Object.keys(L).sort(), ['orderBreakdown', 'vatRateLabel']);
});

test('CI ajaa siivoustestin eikä viittaa poistettuun order-detail-layout-testiin', () => {
  const y = rd('.github/workflows/pages.yml');
  assert.match(y, /node --test booking\/tests\/siivous-09\.test\.mjs/);
  assert.doesNotMatch(y, /order-detail-layout|tilaus-ostokset/);
});
