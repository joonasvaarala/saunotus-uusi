// booking_387–391: Bottiavustuksen DEV+PROD-ajamat migraatiot repossa PROD-nimellä.
// SQL-runko on tavu-identtinen lähteen kanssa; otsikkoon on lisätty vain versio- ja rollback-rivit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const md5 = (rel) => createHash('md5').update(readFileSync(resolve(root, rel))).digest('hex');
const read = (rel) => readFileSync(resolve(root, rel), 'utf8');

const FILES = [
  {
    n: '387',
    mig: 'booking/supabase/migrations/20261207103251_booking_387_svc_overbook.sql',
    rb: 'booking/supabase/rollbacks/20261207103251_booking_387_ROLLBACK.sql',
    migMd5: '2a9d467d8340820125f2053d5a1a28df',
    rbMd5: '86872cee19b516d6a2f570d0c5c84233',
    ajettu: 'Numero 387 varattu PR:ää tehdessä; ajettu: DEV 20261207103224, PROD 20261207103251.',
    rollback: 'Rollback: rollbacks/20261207103251_booking_387_ROLLBACK.sql',
    hints: [
      /DROP FUNCTION IF EXISTS booking\.svc_add_person_to_booking\(bigint, integer, text, text, text, bigint, boolean, integer\);/,
      /CREATE FUNCTION booking\.svc_add_person_to_booking\([^)]*p_allow_overbook boolean DEFAULT false\)/,
      /CREATE OR REPLACE FUNCTION booking\.svc_create_booking\([^)]*p_allow_overbook boolean DEFAULT false\)/,
      /session_closed/,
    ],
  },
  {
    n: '388',
    mig: 'booking/supabase/migrations/20261207132025_booking_388_svc_close_voucher_claim_paid_otherwise.sql',
    rb: 'booking/supabase/rollbacks/20261207132025_booking_388_ROLLBACK.sql',
    migMd5: '8a9bcf7f8d1a5fbe8432bb93fefbc766',
    rbMd5: '2aa4511dd0488456711da9dd405a7e05',
    ajettu: 'Numero 388 varattu PR:ää tehdessä; ajettu: DEV 20261207132009, PROD 20261207132025.',
    rollback: 'Rollback: rollbacks/20261207132025_booking_388_ROLLBACK.sql',
    hints: [/CREATE OR REPLACE FUNCTION booking\.svc_close_voucher_claim_paid_otherwise\(/],
  },
  {
    n: '389',
    mig: 'booking/supabase/migrations/20261207180546_booking_389_svc_add_partner_claim_paid_order.sql',
    rb: 'booking/supabase/rollbacks/20261207180546_booking_389_ROLLBACK.sql',
    migMd5: '78aaedf0b930757485aef5baee89382f',
    rbMd5: '6fb1a2e5d6bf9f521aeda657b804136d',
    ajettu: 'Numero 389 varattu PR:ää tehdessä; ajettu: DEV 20261207180522, PROD 20261207180546.',
    rollback: 'Rollback: rollbacks/20261207180546_booking_389_ROLLBACK.sql',
    hints: [/CREATE OR REPLACE FUNCTION booking\.svc_add_partner_claim_paid_order\(/],
  },
  {
    n: '390',
    mig: 'booking/supabase/migrations/20261208094039_booking_390_svc_switch_order_to_online_payment.sql',
    rb: 'booking/supabase/rollbacks/20261208094039_booking_390_ROLLBACK.sql',
    migMd5: '69f555983576b99d91fa3ad426fec341',
    rbMd5: '250bae9b51a1c4370ce8b6f34cca22d7',
    ajettu: 'Numero 390 varattu PR:ää tehdessä; ajettu: DEV 20261208093846, PROD 20261208094039.',
    rollback: 'Rollback: rollbacks/20261208094039_booking_390_ROLLBACK.sql',
    hints: [/CREATE OR REPLACE FUNCTION booking\.svc_switch_order_to_online_payment\(/],
  },
  {
    n: '391',
    mig: 'booking/supabase/migrations/20261208094759_booking_391_xmas26_gift_packages.sql',
    rb: 'booking/supabase/rollbacks/20261208094759_booking_391_ROLLBACK.sql',
    migMd5: '3b4df8927d604e684b24cb22232f6d30',
    rbMd5: '84034f055b51d1aca2cc1e2a16e45d0b',
    ajettu: 'Numero 391 varattu PR:ää tehdessä; ajettu: DEV 20261208094713, PROD 20261208094759.',
    rollback: 'Rollback: rollbacks/20261208094759_booking_391_ROLLBACK.sql',
    hints: [/xmas26_entry_2/, /xmas26_peat_mask_2/, /xmas26_saunarituaali_2/, /xmas26_arkivuoro_2/],
  },
];

test('booking_387–391 repossa PROD-nimellä, md5 täsmää ja otsikkorivit', () => {
  for (const f of FILES) {
    assert.ok(existsSync(resolve(root, f.mig)), f.mig);
    assert.ok(existsSync(resolve(root, f.rb)), f.rb);
    assert.equal(md5(f.mig), f.migMd5, f.mig);
    assert.equal(md5(f.rb), f.rbMd5, f.rb);
    const sql = read(f.mig);
    assert.match(sql, new RegExp(f.ajettu.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(sql, new RegExp(f.rollback.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    for (const re of f.hints) assert.match(sql, re, String(re));
  }
});

test('387–391 lajittuvat 384:n jälkeen ja numerot ovat uniikkeja', () => {
  const all = readdirSync(join(root, 'booking/supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
  const names = [
    '20261206160308_booking_384_day_row_change_product_legs.sql',
    '20261207103251_booking_387_svc_overbook.sql',
    '20261207132025_booking_388_svc_close_voucher_claim_paid_otherwise.sql',
    '20261207180546_booking_389_svc_add_partner_claim_paid_order.sql',
    '20261208094039_booking_390_svc_switch_order_to_online_payment.sql',
    '20261208094759_booking_391_xmas26_gift_packages.sql',
  ];
  for (const n of names) assert.ok(all.includes(n), n);
  for (let i = 1; i < names.length; i++) assert.ok(all.indexOf(names[i - 1]) < all.indexOf(names[i]), names[i]);
  for (const n of [387, 388, 389, 390, 391]) {
    assert.equal(all.filter((f) => f.includes(`_booking_${n}_`)).length, 1, String(n));
  }
});
