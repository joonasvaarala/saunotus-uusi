import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  ORDER_BLING_STORAGE_KEY,
  ORDER_BLING_SOUND_KEY,
  ORDER_BLING_CHANGE_EVENT,
  ORDER_BLING_LIMIT,
  isOrderBlingEnabled,
  setOrderBlingEnabled,
  isOrderBlingSoundEnabled,
  setOrderBlingSoundEnabled,
  isPaidWebOrder,
  createOrderBlingTracker,
  formatBlingToast,
  startOrderBlingWatch,
} from '../admin/order-bling.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function makeEmitter() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
    },
  };
}

test('isPaidWebOrder hyväksyy vain maksetut natiivit verkkokauppatilaukset', () => {
  const base = { order_id: 'o-1', order_no: 1001, source_channel: 'web', payment_status: 'paid', status: 'confirmed', is_native: true, total: 68 };
  assert.equal(isPaidWebOrder(base), true);
  assert.equal(isPaidWebOrder({ ...base, id: 'o-1', order_id: undefined }), true);

  // Muut kanavat hylätään
  for (const ch of ['admin', 'pikakassa', 'johku_import', 'phone', 'email', 'walk_in', 'kylmalaite', '', null]) {
    assert.equal(isPaidWebOrder({ ...base, source_channel: ch }), false, `channel ${ch}`);
  }
  // Maksamattomat / hyvitetty / laskutettu hylätään
  for (const ps of ['unpaid', 'pending', 'failed', 'refunded', 'partially_paid', 'invoiced', '', null]) {
    assert.equal(isPaidWebOrder({ ...base, payment_status: ps }), false, `payment_status ${ps}`);
  }
  // Perutut / vanhentuneet / luonnokset hylätään
  for (const st of ['cancelled', 'expired', 'draft', 'refunded']) {
    assert.equal(isPaidWebOrder({ ...base, status: st }), false, `status ${st}`);
  }
  // Ulkoinen tuonti tai puuttuva id hylätään
  assert.equal(isPaidWebOrder({ ...base, is_native: false }), false);
  assert.equal(isPaidWebOrder({ ...base, order_id: '' }), false);
  assert.equal(isPaidWebOrder(null), false);
});

test('createOrderBlingTracker: baseline ei laukaise vanhoja, uusi tilaus laukaisee vain kerran', () => {
  const tracker = createOrderBlingTracker();
  const o1 = { order_id: 'a1', order_no: 101, source_channel: 'web', payment_status: 'paid', status: 'confirmed', total: 44 };
  const o2 = { order_id: 'a2', order_no: 102, source_channel: 'web', payment_status: 'paid', status: 'confirmed', total: 68 };
  const oAdmin = { order_id: 'a3', order_no: 103, source_channel: 'admin', payment_status: 'paid', status: 'confirmed', total: 50 };
  const oUnpaid = { order_id: 'a4', order_no: 104, source_channel: 'web', payment_status: 'unpaid', status: 'pending', total: 50 };

  assert.equal(tracker.initialized, false);
  // Ensimmäinen kysely tallentaa vain baseline-tilanteen
  assert.deepEqual(tracker.ingest([o1]), []);
  assert.equal(tracker.initialized, true);
  assert.equal(tracker.size, 1);

  // Sama lista uudestaan -> ei uusia
  assert.deepEqual(tracker.ingest([o1, oAdmin, oUnpaid]), []);

  // Uusi maksettu verkkokauppatilaus -> palautetaan kerran
  const fresh = tracker.ingest([o2, o1, oAdmin, oUnpaid]);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].order_id, 'a2');

  // Duplikaatti ei laukea toista kertaa
  assert.deepEqual(tracker.ingest([o2, o1]), []);

  // reset() tyhjentää baseline-tilanteen
  tracker.reset();
  assert.equal(tracker.initialized, false);
  assert.deepEqual(tracker.ingest([o2, o1]), []);
});

test('localStorage-asetukset: oletus pois, tallennus, ääni ja virhesieto', () => {
  const storage = makeStorage();
  const win = makeEmitter();
  let lastEvent = null;
  win.addEventListener(ORDER_BLING_CHANGE_EVENT, (e) => { lastEvent = e.detail; });

  assert.equal(isOrderBlingEnabled(storage), false);
  assert.equal(isOrderBlingSoundEnabled(storage), true);

  setOrderBlingEnabled(true, storage, win);
  assert.equal(storage.getItem(ORDER_BLING_STORAGE_KEY), '1');
  assert.equal(isOrderBlingEnabled(storage), true);
  assert.deepEqual(lastEvent, { enabled: true });

  setOrderBlingEnabled(false, storage, win);
  assert.equal(storage.getItem(ORDER_BLING_STORAGE_KEY), '0');
  assert.equal(isOrderBlingEnabled(storage), false);
  assert.deepEqual(lastEvent, { enabled: false });

  setOrderBlingSoundEnabled(false, storage);
  assert.equal(storage.getItem(ORDER_BLING_SOUND_KEY), '0');
  assert.equal(isOrderBlingSoundEnabled(storage), false);

  // Virheitä heittävä storage ei kaada
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(isOrderBlingEnabled(broken), false);
  assert.equal(isOrderBlingSoundEnabled(broken), true);
  assert.equal(setOrderBlingEnabled(true, broken, win), true);
});

test('formatBlingToast muotoilee tilausilmoituksen ilman henkilötietoja (FI ja EN)', () => {
  const o = { order_id: 'x1', order_no: 2048, total: 68, customer_name: 'Matti Meikäläinen', customer_email: 'matti@example.com' };
  const fi = formatBlingToast([o], { lang: 'fi' });
  assert.match(fi, /Uusi verkkokauppatilaus #2048 · 68,00 €/);
  assert.doesNotMatch(fi, /Matti|example.com/);

  const en = formatBlingToast([o], { lang: 'en' });
  assert.match(en, /New web shop order #2048 · 68,00 €/);

  const multi = formatBlingToast([o, { order_id: 'x2', order_no: 2049, total: 32 }], { lang: 'fi' });
  assert.match(multi, /2 uutta verkkokauppatilausta · 100,00 €/);

  const demo = formatBlingToast([], { demo: true, lang: 'fi' });
  assert.match(demo, /Kokeilu: uusi verkkokauppatilaus #1234 · 68,00 €/);
});

test('startOrderBlingWatch: ei pollaa pois päältä, pollaa päällä, pysähtyy piilossa ja oikeusvirheessä', async () => {
  const storage = makeStorage();
  const doc = Object.assign(makeEmitter(), { visibilityState: 'visible' });
  const win = makeEmitter();

  let rpcCalls = 0;
  let currentRows = [
    { order_id: 'w1', order_no: 501, source_channel: 'web', payment_status: 'paid', status: 'confirmed', total: 45 },
  ];
  const fired = [];
  const rpc = async (fn, args) => {
    rpcCalls += 1;
    assert.equal(fn, 'admin_list_orders');
    assert.equal(args.p_source, 'web');
    assert.equal(args.p_payment_filter, 'paid');
    assert.equal(args.p_limit, ORDER_BLING_LIMIT);
    return { total: currentRows.length, rows: currentRows };
  };

  const watch = startOrderBlingWatch({
    rpc,
    isActive: () => true,
    onBling: (orders) => fired.push(orders),
    storage,
    doc,
    win,
    pollMs: 60000,
  });

  // Oletuksena pois päältä -> ei kutsuja
  await watch.poll();
  assert.equal(rpcCalls, 0);
  assert.equal(fired.length, 0);

  // Kytketään päälle -> baseline-kysely, ei laukaise vanhoista
  setOrderBlingEnabled(true, storage, win);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(rpcCalls, 1);
  assert.equal(fired.length, 0);

  // Uusi maksettu verkkokauppatilaus saapuu -> laukaisee kerran
  currentRows = [
    { order_id: 'w2', order_no: 502, source_channel: 'web', payment_status: 'paid', status: 'confirmed', total: 88 },
    ...currentRows,
  ];
  await watch.poll();
  assert.equal(rpcCalls, 2);
  assert.equal(fired.length, 1);
  assert.equal(fired[0][0].order_id, 'w2');

  // Välilehti piilotetaan -> ei pollaa
  doc.visibilityState = 'hidden';
  doc.dispatchEvent({ type: 'visibilitychange' });
  await watch.poll();
  assert.equal(rpcCalls, 2);

  // Välilehti näkyviin -> pollaa taas
  doc.visibilityState = 'visible';
  doc.dispatchEvent({ type: 'visibilitychange' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(rpcCalls, 3);
  assert.equal(fired.length, 1);

  watch.stop();
});

test('startOrderBlingWatch: oikeusvirhe (403) sammuttaa pollaamisen siististi ilman poikkeusta', async () => {
  const storage = makeStorage({ [ORDER_BLING_STORAGE_KEY]: '1' });
  const doc = Object.assign(makeEmitter(), { visibilityState: 'visible' });
  const win = makeEmitter();
  let calls = 0;

  const watch = startOrderBlingWatch({
    rpc: async () => {
      calls += 1;
      throw Object.assign(new Error('Forbidden'), { status: 403, code: 'forbidden' });
    },
    isActive: () => true,
    onBling: () => { throw new Error('ei saa laueta'); },
    storage,
    doc,
    win,
    pollMs: 60000,
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls, 1);
  // Seuraava poll ei enää tee pyyntöä
  await watch.poll();
  assert.equal(calls, 1);
  watch.stop();
});

test('integraatio: admin.js, views/settings.js, order-bling.js ja pages.yml sisältävät kolikkosade-kytkennät', () => {
  const adminJs = readFileSync(join(ROOT, 'booking/admin/admin.js'), 'utf8');
  assert.ok(adminJs.includes("import { startOrderBlingWatch } from './order-bling.js'"));
  assert.match(adminJs, /orderBlingWatch.sync()/);
  assert.match(adminJs, /orderBlingWatch.reset()/);

  const settingsJs = readFileSync(join(ROOT, 'booking/admin/views/settings.js'), 'utf8');
  assert.match(settingsJs, /order-bling-toggle/);
  assert.match(settingsJs, /order-bling-test/);
  assert.match(settingsJs, /orderBlingCard()/);

  const blingSrc = readFileSync(join(ROOT, 'booking/admin/order-bling.js'), 'utf8');
  assert.ok(blingSrc.includes('.bling-layer{'));
  assert.ok(blingSrc.includes('pointer-events:none'));
  assert.ok(blingSrc.includes('prefers-reduced-motion:reduce'));
  const wf = readFileSync(join(ROOT, '.github/workflows/pages.yml'), 'utf8');
  assert.ok(wf.includes('booking/tests/order-bling.test.mjs'));
});
