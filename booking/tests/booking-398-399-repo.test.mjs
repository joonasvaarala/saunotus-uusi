// booking_398 ja booking_399: Bottiavustuksen DEV+PROD-ajamat migraatiot repossa PROD-nimellä.
// Tiedostot ovat tavu-identtisiä ajetun lähteen kanssa (otsikkoa ei muutettu).
// 398: booking.waitlist_sweep() merkitsee menneiden vuorojen waiting/notified-jonorivit tilaan expired.
// Hallinnan tapahtumajono (booking/admin/event-waitlist.js) tuntee expired-tilan: "Vanhentunut" / "Expired".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVENT_QUEUE_TEXTS, eventQueueText } from '../admin/event-waitlist.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const buf = (rel) => readFileSync(resolve(root, rel));
const md5 = (b) => createHash('md5').update(b).digest('hex');
const MIG = 'booking/supabase/migrations';

test('booking_398: PROD-nimellä, md5 täsmää; sweep merkitsee menneet waiting/notified-rivit expired-tilaan', () => {
  const b = buf(`${MIG}/20261210084107_booking_398_waitlist_expire_past.sql`);
  assert.equal(md5(b), '6d205bec7991378b84d3f51e918f2186');
  const sql = b.toString('utf8');
  assert.match(sql, /CREATE OR REPLACE FUNCTION booking\.waitlist_sweep\(\)/);
  assert.match(sql, /set status='expired', updated_at=now\(\) where status in \('waiting','notified'\) and starts_at <= now\(\)/);
});

test('booking_399: PROD-nimellä, md5 täsmää; uusi svc_apply_discount_close_claim', () => {
  const b = buf(`${MIG}/20261211174902_booking_399_svc_apply_discount_close_claim.sql`);
  assert.equal(md5(b), 'f1767243319b9d9eca4e404c38ba3ec7');
  assert.match(b.toString('utf8'), /FUNCTION booking\.svc_apply_discount_close_claim\(/);
});

test('398 ja 399 lajittuvat 396:n jälkeen ja numerot ovat uniikkeja', () => {
  const all = readdirSync(join(root, MIG)).filter((f) => f.endsWith('.sql')).sort();
  const names = [
    '20261209134259_booking_396_perf_load_reduction.sql',
    '20261210084107_booking_398_waitlist_expire_past.sql',
    '20261211174902_booking_399_svc_apply_discount_close_claim.sql',
  ];
  for (const n of names) assert.ok(all.includes(n), n);
  for (let i = 1; i < names.length; i++) assert.ok(all.indexOf(names[i - 1]) < all.indexOf(names[i]), names[i]);
  for (const n of [398, 399]) assert.equal(all.filter((f) => f.includes(`_booking_${n}_`)).length, 1, String(n));
});

test('hallinnan tapahtumajono näyttää expired-tilan tekstinä Vanhentunut / Expired', () => {
  assert.equal(eventQueueText('fi', 'expired'), 'Vanhentunut');
  assert.equal(eventQueueText('en', 'expired'), 'Expired');
  for (const s of ['waiting', 'notified', 'booked', 'cancelled', 'expired']) {
    for (const lang of ['fi', 'en']) assert.notEqual(EVENT_QUEUE_TEXTS[lang][s], undefined, `${lang}:${s}`);
  }
});

test('booking_400: PROD-nimellä, md5 täsmää; hyvityslasku ei erääny, PDF-lasku lähtee automaattisesti', () => {
  const b = buf(`${MIG}/20261211185111_booking_400_invoice_pdf_autosend_credit_overdue.sql`);
  assert.equal(md5(b), 'c51b28470dc3cbfcd2c4562adc468d43');
  const sql = b.toString('utf8');
  for (const f of ['admin_list_invoices', 'admin_send_invoice', 'invoices_lock_trg', 'orders_invoice_draft_trg']) {
    assert.match(sql, new RegExp('function booking\\.' + f + '\\(', 'i'), f);
  }
  const all = readdirSync(join(root, MIG)).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(all.filter((f) => f.includes('_booking_400_')).length, 1);
  assert.ok(all.indexOf('20261211174902_booking_399_svc_apply_discount_close_claim.sql') < all.indexOf('20261211185111_booking_400_invoice_pdf_autosend_credit_overdue.sql'));
});

