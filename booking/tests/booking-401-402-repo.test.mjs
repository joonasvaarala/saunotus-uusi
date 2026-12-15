// booking_401, booking_402 ja booking_405: Bottiavustuksen DEV+PROD-ajamat migraatiot repossa PROD-nimellä (KOO-41).
// Tiedostot ovat tavu-identtisiä ajetun lähteen kanssa (otsikkoa ei muutettu).
// 401: booking.svc_add_order_charge — lisärivi jo menneelle/maksetulle tilaukselle + erotuksen maksulinkki.
// 402: booking.svc_add_gift_card_value_with_payment — olemassa olevan lahjakortin arvonkorotus maksulinkillä.
// 405: public.shift_offer_is_bot_staff — bottihenkilöstön suojaus vain Otolla (Joonaksen id ja nimi 'joonas' poistettu).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const buf = (rel) => readFileSync(resolve(root, rel));
const md5 = (b) => createHash('md5').update(b).digest('hex');
const MIG = 'booking/supabase/migrations';
const F400 = '20261211185111_booking_400_invoice_pdf_autosend_credit_overdue.sql';
const F401 = '20261215151157_booking_401_svc_add_order_charge.sql';
const F402 = '20261215153436_booking_402_svc_add_gift_card_value_with_payment.sql';
const F405 = '20261215155623_booking_405_shift_offer_bot_staff_otto_only.sql';
const all = () => readdirSync(join(root, MIG)).filter((f) => f.endsWith('.sql')).sort();

test('booking_401: tiedosto on olemassa PROD-nimellä, md5 täsmää; svc_add_order_charge, vain service_role', () => {
  const b = buf(`${MIG}/${F401}`);
  assert.equal(md5(b), '24f5c899b4e6ec952600cab40bb5f5b3');
  const sql = b.toString('utf8');
  assert.match(sql, /CREATE OR REPLACE FUNCTION booking\.svc_add_order_charge\(/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION booking\.svc_add_order_charge\([^)]*\) TO service_role;/);
});

test('booking_402: tiedosto on olemassa PROD-nimellä, md5 täsmää; svc_add_gift_card_value_with_payment, vain service_role', () => {
  const b = buf(`${MIG}/${F402}`);
  assert.equal(md5(b), '730459344fa3ba2c9434594fcf1d0db4');
  const sql = b.toString('utf8');
  assert.match(sql, /CREATE OR REPLACE FUNCTION booking\.svc_add_gift_card_value_with_payment\(/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION booking\.svc_add_gift_card_value_with_payment\([^)]*\) TO service_role;/);
});

test('booking_405: tiedosto on olemassa PROD-nimellä, md5 täsmää; shift_offer_is_bot_staff vain Otolla', () => {
  const b = buf(`${MIG}/${F405}`);
  assert.equal(md5(b), 'b9db92524dd8596be714366695ccef89');
  const sql = b.toString('utf8');
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.shift_offer_is_bot_staff\(p_staff uuid\)/);
  assert.match(sql, /lower\(btrim\(s\.name\)\) = 'otto'/);
  assert.doesNotMatch(sql, /'joonas'/);
});

test('401, 402 ja 405 lajittuvat 400:n jälkeen ja numerot ovat uniikkeja', () => {
  const names = all();
  for (const n of [F400, F401, F402, F405]) assert.ok(names.includes(n), n);
  assert.ok(names.indexOf(F402) < names.indexOf(F405));
  assert.ok(names.indexOf(F400) < names.indexOf(F401));
  assert.ok(names.indexOf(F401) < names.indexOf(F402));
  for (const n of [401, 402, 405]) assert.equal(names.filter((f) => f.includes(`_booking_${n}_`)).length, 1, String(n));
});
