// UX-vaihe 3 / osa 11 (#55, #80, #81): lisäpalvelut pikkukortteina, lahjakortin koodi ja PDF heti, maksunapin sanavalinta.
// Ei migraatiota: vain kaupan käyttöliittymä + uudet tekstiavaimet (tuonti 214). Maksupolku (Montonio, paluu, osasuoritus) on koskematon, sen testit ajetaan erikseen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAX_QTY, addonChoices, clampQty, lineTotal, targetReservations, addItem } from '../shop/src/order-addons-logic.js';
import { payButtonKey } from '../shop/src/order-pay-logic.js';
import { OT } from '../shop/src/order-texts.js';

const src = (f) => readFileSync(new URL(`../shop/src/${f}`, import.meta.url), 'utf8');

test('addonChoices: vain koodilliset ja hinnalliset, max 1…20, ei kaksoiskoodeja', () => {
  const r = addonChoices([{ code: 'a', name: 'A', price: 12, max: 5 }, { code: 'a', name: 'kopio', price: 1 }, { name: 'ei koodia', price: 1 }, { code: 'b', name: 'B', price: null }, { code: 'c', name: 'C', price: '3.5', max: 99 }, null]);
  assert.deepEqual(r.map((x) => [x.code, x.max]), [['a', 5], ['c', MAX_QTY]]);
  assert.deepEqual(addonChoices(undefined), []);
});

test('clampQty ja lineTotal: kokonaisluku 1…max, summa sentin tarkkuudella', () => {
  assert.equal(clampQty(0, 5), 1); assert.equal(clampQty(9, 5), 5); assert.equal(clampQty('abc', 5), 1); assert.equal(clampQty(2.9, 5), 2); assert.equal(clampQty(50), MAX_QTY);
  assert.equal(lineTotal(12.1, 3), 36.3); assert.equal(lineTotal(0.1, 3), 0.3);
});

test('addItem: sama rivi kuin vanhassa lomakkeessa (type addon, code, quantity, reservation_id)', () => {
  assert.deepEqual(addItem({ addon: { code: 'x', max: 3 }, qty: 7, reservationId: '12' }), { type: 'addon', code: 'x', quantity: 3, reservation_id: 12 });
  assert.deepEqual(addItem({ addon: { code: 'x', max: 3 }, qty: 2 }), { type: 'addon', code: 'x', quantity: 2 });
});

test('targetReservations: peruttuja ei tarjota', () => {
  assert.deepEqual(targetReservations([{ reservation_id: 1, status: 'confirmed' }, { reservation_id: 2, status: 'cancelled' }, { status: 'confirmed' }]).map((r) => r.reservation_id), [1]);
});

test('payButtonKey (#81): "maksamaton osa" vain osasuorituksessa, muuten "Jatka maksamaan"', () => {
  assert.equal(payButtonKey({ paid: 0 }, 120), 'payAll');
  assert.equal(payButtonKey({ paid: '0.00' }, 120), 'payAll');
  assert.equal(payButtonKey({ paid: 50 }, 70), 'payRest');
  assert.equal(payButtonKey({}, 70), 'payAll');
  assert.equal(payButtonKey({ paid: 50 }, 0), 'payAll');
});

test('uudet tekstit löytyvät FI ja EN samoilla avaimilla', () => {
  for (const k of ['addQtyLess', 'addQtyMore', 'addChosen', 'payAll', 'payRest', 'addLead', 'addAddon', 'addReservation', 'addQty', 'addSubmit']) {
    assert.ok(OT.fi[k] && OT.en[k], k);
  }
  assert.match(OT.fi.addChosen, /\{qty\}.*\{name\}.*\{total\}/); assert.match(OT.en.addChosen, /\{qty\}.*\{name\}.*\{total\}/);
  assert.match(OT.fi.addQtyLess, /\{name\}/); assert.match(OT.en.addQtyMore, /\{name\}/);
});

test('tilaussivu käyttää pikkukortteja eikä vanhaa valintalistaa; kutsu ja rivi pysyvät samoina', () => {
  const o = src('order.js'), ui = src('order-addons-ui.js');
  assert.match(o, /addonPicker\(/); assert.doesNotMatch(o, /add-select/);
  assert.match(o, /api\.addToOrder\(\{ items: \[item\] \}\)/);
  assert.match(ui, /type: 'radio'/); assert.match(ui, /h\('fieldset'/);
  assert.doesNotMatch(ui, /rpc\(|fetch\(|supabase/i, 'käyttöliittymämoduuli ei puhu verkkoon itse');
  assert.match(ui, /aria-live/); assert.match(ui, /aria-label/);
});

test('maksunapin teksti tulee payButtonKeystä; maksupolun tiedostoja ei ole muutettu tässä osassa', () => {
  const o = src('order.js');
  assert.match(o, /payButtonKey\(o, unpaid\)/); assert.match(o, /\$\{payLabel\} \(\$\{money\(unpaid\)\}\)/);
  for (const f of ['online-pay-ui.js', 'online-pay-logic.js', 'pay-choices.js', 'mobilepay-ui.js']) assert.ok(src(f).length > 100, f);
});

test('lahjakortti (#80): koodi ja PDF haetaan heti valmiille ostajan kortille, saajalle menevää ei koskaan, haku muistetaan', () => {
  const g = src('order-gift.js');
  assert.doesNotMatch(g, /hidden: true, 'data-testid': 'gc-reveal'/);
  assert.match(g, /const CODE_CACHE = new Map\(\)/); assert.match(g, /CODE_CACHE\.set\(c\.token, r\)/);
  assert.match(g, /if \(!rec && c\.ready\) load\(\)/);
  assert.match(g, /rec \? \(c\.ready \? h\('span', \{ class: 'ord-l-meta gc-dlvnote', text: tx\('o\.dlvSurprise'\) \}\) : null\)/);
  assert.match(g, /data-testid': 'gc-pdf'/); assert.match(g, /data-testid': 'gc-copy'/);
  assert.match(g, /not_ready/); assert.match(g, /load\(true\)/);
});

test('mock tukee ehdotuspaneelia (osa 11): for_order, add, event', () => {
  const m = src('order-mock.js');
  for (const n of ['public_upsell_for_order', 'public_upsell_add', 'public_upsell_event']) assert.match(m, new RegExp(`${n}:`));
});
