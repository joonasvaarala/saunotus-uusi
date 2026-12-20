// KOO-52: SumUp Solo kaikissa hallinnan maksuikkunoissa — apurit, erottelu käsin kirjauksesta ja kytkennät.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SUMUP_METHOD,
  sumupMethodLabel,
  manualTerminalLabel,
  formatCardMethodLabel,
  sumupAvailability,
  sumupErrorText,
} from '../admin/sumup-pos.js';
import { GC_MODE_SUMUP, isSumupMode, saleMode } from '../admin/giftcards-sale-logic.js';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('formatCardMethodLabel erottaa SumUp-korttipäätteen ja käsin kirjattavan muun maksupäätteen', () => {
  assert.equal(formatCardMethodLabel(SUMUP_METHOD, 'fallback', 'fi'), 'SumUp-korttipääte');
  assert.equal(formatCardMethodLabel('card_terminal', 'Korttipääte', 'fi'), 'Muu maksupääte (kirjaa maksetuksi käsin)');
  assert.equal(formatCardMethodLabel('mobilepay', 'MobilePay', 'fi'), 'MobilePay');
  assert.equal(formatCardMethodLabel(SUMUP_METHOD, 'fallback', 'en'), 'SumUp card terminal');
  assert.equal(formatCardMethodLabel('card_terminal', 'Card terminal', 'en'), 'Other card terminal (record manually)');
  assert.equal(sumupMethodLabel('fi'), 'SumUp-korttipääte');
  assert.equal(manualTerminalLabel('fi'), 'Muu maksupääte (kirjaa maksetuksi käsin)');
});

test('sumupAvailability: off, no_reader ja ready', () => {
  assert.deepEqual(sumupAvailability(null), { enabled: false, mode: 'off', readers: [], reader: null, ready: false, reason: 'off' });
  assert.deepEqual(sumupAvailability({ mode: 'off', readers: [{ reader_id: 'rdr_1', name: 'A', is_default: true }] }),
    { enabled: false, mode: 'off', readers: [{ reader_id: 'rdr_1', name: 'A', is_default: true }], reader: null, ready: false, reason: 'off' });
  const noDef = sumupAvailability({ mode: 'live', readers: [{ reader_id: 'rdr_1', name: 'A', is_default: false }] });
  assert.equal(noDef.enabled, true);
  assert.equal(noDef.ready, false);
  assert.equal(noDef.reason, 'no_reader');
  const ready = sumupAvailability({ mode: 'live', readers: [{ reader_id: 'rdr_1', name: 'Kassalukija', is_default: true }] });
  assert.equal(ready.enabled, true);
  assert.equal(ready.ready, true);
  assert.equal(ready.reason, null);
  assert.deepEqual(ready.reader, { reader_id: 'rdr_1', name: 'Kassalukija' });
});

test('sumupErrorText palauttaa selkeät suomen- ja englanninkieliset virheet', () => {
  assert.match(sumupErrorText('reader_offline', '', 'fi'), /yhteydessä/i);
  assert.match(sumupErrorText('order_invoiced', '', 'fi'), /laskutettu/i);
  assert.match(sumupErrorText('amount_exceeds_unpaid', '', 'fi'), /ylittää/i);
  assert.match(sumupErrorText('reader_offline', '', 'en'), /offline/i);
  assert.equal(sumupErrorText('unknown_code', 'Oma viesti', 'fi'), 'Oma viesti');
});

test('lahjakorttimyynti: GC_MODE_SUMUP kulkee saleMode:n läpi sumup-maksutapana ilman maksulinkkiä', () => {
  assert.equal(isSumupMode(GC_MODE_SUMUP), true);
  assert.equal(isSumupMode('card_terminal'), false);
  assert.deepEqual(saleMode(GC_MODE_SUMUP), { paymentMethod: 'sumup', sendLink: false });
});

test('kaikki 5 hallinnan maksuikkunaa käyttävät jaettua SumUp Solo -dialogia', () => {
  for (const rel of [
    '../admin/views/talous-giftcards.js',
    '../admin/views/talous-orders.js',
    '../admin/views/order-add.js',
    '../admin/views/newbooking.js',
    '../admin/views/resbooking.js',
  ]) {
    const s = read(rel);
    assert.match(s, /openSumupChargeDialog/, rel);
    assert.match(s, /fetchSumupAvailability/, rel);
    assert.match(s, /formatCardMethodLabel/, rel);
  }
});
