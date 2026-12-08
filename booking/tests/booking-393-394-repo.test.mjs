// booking_393, booking_394 ja booking_395: Bottiavustuksen DEV+PROD-ajamat migraatiot repossa PROD-nimellä.
// Tiedostot ovat tavu-identtisiä ajetun lähteen kanssa (otsikkoa ei muutettu).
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

test('booking_393: PROD-nimellä, md5 täsmää ja funktion määrittelyn md5 (8dd391ec…) täsmää', () => {
  const file = `${MIG}/20261208114650_booking_393_staff_bot_guard_otto_only.sql`;
  const b = buf(file);
  assert.equal(md5(b), '5f2121a3fa49ef89ba8c59e95fcfcf1d');
  const sql = b.toString('utf8');
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.shift_offer_staff_bot_guard\(\)/);
  assert.match(sql, /2975633f-c53f-48d6-8a38-41cae0be5a83/);
  assert.match(sql, /new\.whatsapp_enabled := false/);
  // pg_get_functiondef-muoto ilman päättävää ';'
  assert.equal(md5(Buffer.from(sql.replace(/;\n$/, '\n'))).startsWith('8dd391ec'), true);
});

test('booking_394: PROD-nimellä, md5 täsmää ja tuote on opiskelijan vetämä saunotusrituaali pe 11.12.', () => {
  const file = `${MIG}/20261208170842_booking_394_student_ritual_1112.sql`;
  const b = buf(file);
  assert.equal(md5(b), 'a60339fe02ffb2103681a5a7695d4438');
  const sql = b.toString('utf8');
  assert.match(sql, /saunotusrituaali-opiskelijan-vetamana/);
  assert.match(sql, /svc_create_event_product/);
  assert.match(sql, /svc_set_event_published/);
});

test('booking_395: PROD-nimellä, md5 täsmää; 0 €:n tilaus vahvistetaan heti, payment_status jää unpaid', () => {
  const file = `${MIG}/20261208172710_booking_395_student_ritual_free.sql`;
  const b = buf(file);
  assert.equal(md5(b), '8f23ce795993c24d31af399a1d154388');
  const sql = b.toString('utf8');
  assert.match(sql, /_public_create_booking_impl/);
  assert.match(sql, /coalesce\(v_total, 0\) <= 0\.004/);
  assert.match(sql, /payment_status jätetään unpaid/);
});

test('393, 394 ja 395 lajittuvat 392:n jälkeen ja numerot ovat uniikkeja', () => {
  const all = readdirSync(join(root, MIG)).filter((f) => f.endsWith('.sql')).sort();
  const names = [
    '20261208110446_booking_392_counter_pricing_all_products.sql',
    '20261208114650_booking_393_staff_bot_guard_otto_only.sql',
    '20261208170842_booking_394_student_ritual_1112.sql',
    '20261208172710_booking_395_student_ritual_free.sql',
  ];
  for (const n of names) assert.ok(all.includes(n), n);
  for (let i = 1; i < names.length; i++) assert.ok(all.indexOf(names[i - 1]) < all.indexOf(names[i]), names[i]);
  for (const n of [393, 394, 395]) assert.equal(all.filter((f) => f.includes(`_booking_${n}_`)).length, 1, String(n));
});
