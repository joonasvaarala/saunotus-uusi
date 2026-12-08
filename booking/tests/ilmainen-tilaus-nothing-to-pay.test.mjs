// Ilmainen tilaus (booking_395: 0 €:n tilaus vahvistuu heti, payment_status jää 'unpaid'): vahvistussivulla ja tilaussivulla ei maksuosiota
// eikä "Maksamatta"-tilaa, ja maksun aloituksen vastaus 'nothing_to_pay' käsitellään ilman virheilmoitusta (sivu hakee tilan uudelleen).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const rd = (p) => readFileSync(join(root, p), 'utf8');
const imp = (f) => import(pathToFileURL(join(root, 'booking/shop/src', f)).href);

class Text { constructor(t) { this.nodeType = 3; this.data = String(t); } get textContent() { return this.data; } }
class El {
  constructor(tag) { this.nodeType = 1; this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {}; this.className = ''; this.disabled = false; }
  append(...k) { for (const x of k) this.children.push(x && x.nodeType ? x : new Text(x)); }
  replaceChildren(...k) { this.children = []; this.append(...k); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  set textContent(v) { this.children = [new Text(v)]; }
  get textContent() { return this.children.map((c) => c.textContent).join(''); }
  all() { return this.children.flatMap((c) => (c.nodeType === 1 ? [c, ...c.all()] : [])); }
  q(id) { return this.all().find((e) => e.attrs['data-testid'] === id) || null; }
}
globalThis.document = { createElement: (t) => new El(t), createElementNS: (_n, t) => new El(t), createTextNode: (t) => new Text(t) };

const { amountDue, nothingToPay } = await imp('nothing-due.js');
const { onlinePayBlock } = await imp('online-pay-ui.js');

const free = (over = {}) => ({ status: 'confirmed', payment_status: 'unpaid', total: 0, paid: 0, unpaid: 0, ...over });

test('nothingToPay: vahvistettu 0 €:n tilaus, jonka payment_status on unpaid', () => {
  assert.equal(nothingToPay(free()), true);
  assert.equal(nothingToPay(free({ unpaid: undefined })), true, 'total − paid');
  assert.equal(nothingToPay(free({ unpaid: '0.00' })), true);
  assert.equal(nothingToPay(free({ unpaid: 0.004 })), true);
});

test('nothingToPay: maksettava summa tai muu tila → false (maksuosio ja tila säilyvät)', () => {
  assert.equal(nothingToPay(free({ total: 20, unpaid: 20 })), false);
  assert.equal(nothingToPay(free({ total: 20, unpaid: undefined })), false);
  assert.equal(nothingToPay(free({ unpaid: 0.01 })), false);
  assert.equal(nothingToPay(free({ payment_status: 'paid' })), false);
  assert.equal(nothingToPay(free({ payment_status: 'partially_paid' })), false);
  assert.equal(nothingToPay(free({ status: 'pending' })), false);
  assert.equal(nothingToPay(free({ status: 'cancelled' })), false);
  assert.equal(nothingToPay(free({ checkout_state: 'awaiting_payment' })), false);
  assert.equal(nothingToPay({ status: 'confirmed', payment_status: 'unpaid' }), false, 'summa tuntematon');
  for (const bad of [null, undefined, 'x', 5]) assert.equal(nothingToPay(bad), false);
});

test('ilmainen tilaus + maksullinen lisäpalvelu: unpaid > 0 → maksuosio ja tila palaavat', () => {
  assert.equal(nothingToPay(free({ total: 20, unpaid: 20 })), false);
  assert.equal(amountDue({ total: 20, paid: 0 }), 20);
  assert.equal(amountDue({ balance: { total: 5 }, total: 20, paid: 2 }), 3);
  assert.equal(amountDue({}), null);
});

test('onlinePayBlock: nothing_to_pay → ei virheilmoitusta, napit takaisin käyttöön, onFail("nothing_to_pay") kutsutaan', async () => {
  const fails = [];
  const block = onlinePayBlock({ L: 'fi', api: { start: async () => ({ ok: false, code: 'nothing_to_pay' }) }, method: null, onFail: (c) => fails.push(c) });
  const btn = block.all().find((e) => e.tagName === 'BUTTON');
  assert.ok(btn);
  for (const f of btn.listeners.click) await f({});
  assert.deepEqual(fails, ['nothing_to_pay']);
  assert.equal(block.q('op-error'), null, 'ei virheilmoitusta');
  assert.equal(block.q('op-msg').children.length, 0);
  assert.equal(btn.disabled, false);
});

test('onlinePayBlock: muut virheet näytetään edelleen', async () => {
  const block = onlinePayBlock({ L: 'fi', api: { start: async () => ({ ok: false, code: 'already_paid' }) }, method: null });
  const btn = block.all().find((e) => e.tagName === 'BUTTON');
  for (const f of btn.listeners.click) await f({});
  assert.equal(block.q('op-error')?.attrs['data-code'], 'already_paid');
});

test('lähdekoodi: vahvistussivu (shop.js) ja tilaussivu (order.js) piilottavat maksuosion ja Maksamatta-tilan nothingToPay:lla; nothing_to_pay hakee tilan uudelleen', () => {
  const shop = rd('booking/shop/src/shop.js'), order = rd('booking/shop/src/order.js'), pc = rd('booking/shop/src/pay-choices.js');
  assert.match(shop, /import \{ nothingToPay \} from '\.\/nothing-due\.js';/);
  assert.match(shop, /const free = nothingToPay\(b\);/);
  assert.match(shop, /const canPay = !free && /);
  assert.match(shop, /free \? null : \[h\('dt', \{ text: t\.payStatus \}\)/);
  assert.match(shop, /!free && b\.status === 'confirmed' && b\.payment_status !== 'paid'/);
  assert.match(shop, /code === 'nothing_to_pay' \? viewConfirmation\(/);
  assert.match(order, /const free = nothingToPay\(o\);/);
  assert.match(order, /free \? null : badge\(`pay-\$\{o\.payment_status\}`/);
  assert.match(order, /free \? null : h\('div', \{ class: unpaid > 0 \? 'due' : '' \}/);
  assert.match(order, /code === 'nothing_to_pay'/);
  assert.match(pc, /'payment_in_progress', 'nothing_to_pay'\]\.includes\(code\)\) onHoldError\(code\)/);
});
