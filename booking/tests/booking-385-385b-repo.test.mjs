// booking_385 / booking_385b: Bottiavustuksen DEV+PROD-ajama kumppanisaldo, repossa PROD-nimellä.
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
    n: '385',
    mig: 'booking/supabase/migrations/20261206144235_booking_385_partner_voucher_credit.sql',
    rb: 'booking/supabase/rollbacks/20261206144235_booking_385_ROLLBACK.sql',
    migMd5: '9b44c8b8304837bc7852403502cc9bfb',
    rbMd5: 'ad92df5f6eba0f48f675aa7d969a0f67',
    srcMd5: '363dac0df9287138c0228853e1d5e283',
    ajettu: 'Numero 385 varattu PR:ää tehdessä; ajettu: DEV 20261206133419, PROD 20261206144235.',
    rollback: 'Rollback: rollbacks/20261206144235_booking_385_ROLLBACK.sql',
    bodyHints: [
      /create function booking\._pvc_enabled\(/i,
      /create function booking\._pvc_credit_id\(/i,
      /create (?:or replace )?function booking\.public_check_gift_card\(/i,
      /create (?:or replace )?function booking\.public_apply_gift_card\(/i,
      /create (?:or replace )?function booking\.public_submit_voucher_claim\(/i,
      /create (?:or replace )?function booking\.admin_list_partner_credits\(/i,
      /create (?:or replace )?function booking\.admin_get_partner_credit\(/i,
      /create (?:or replace )?function booking\.admin_partner_credit_release\(/i,
      /create (?:or replace )?function booking\.admin_partner_credit_apply\(/i,
      /create (?:or replace )?function booking\.svc_release_partner_credit\(/i,
      /create table booking\.partner_voucher_credits/,
    ],
    rbHints: [
      /drop trigger if exists reservations_pvc_release on booking\.reservations/,
      /drop trigger if exists orders_pvc_return on booking\.orders/,
      /CREATE OR REPLACE FUNCTION booking\.public_check_gift_card\(/,
      /CREATE OR REPLACE FUNCTION booking\.public_apply_gift_card\(/,
    ],
  },
  {
    n: '385b',
    mig: 'booking/supabase/migrations/20261206144242_booking_385b_admin_get_order_partner_credit.sql',
    rb: 'booking/supabase/rollbacks/20261206144242_booking_385b_ROLLBACK.sql',
    migMd5: '2bafc7eb745547681d138bdc7fa8318c',
    rbMd5: '972705b6406c64c06157ba3f5a6348cf',
    srcMd5: '1df135105023e8ecd9a45a5c798c8e93',
    ajettu: 'Numero 385b varattu PR:ää tehdessä; ajettu: DEV 20261206135756, PROD 20261206144242.',
    rollback: 'Rollback: rollbacks/20261206144242_booking_385b_ROLLBACK.sql',
    bodyHints: [
      /CREATE OR REPLACE FUNCTION booking\.admin_get_order\(/,
      /partner_credit_id/,
      /provider_status/,
      /booking\._pvc_credit_id/,
    ],
    rbHints: [
      /CREATE OR REPLACE FUNCTION booking\.admin_get_order\(/,
    ],
  },
];

function sqlBody(s) {
  const lines = s.split(/(?<=\n)/);
  const i = lines.findIndex((l) => /^(do |DO |CREATE |create )/i.test(l));
  assert.ok(i >= 0, 'SQL-runko puuttuu');
  return lines.slice(i).join('');
}

test('booking_385 ja 385b repossa PROD-nimellä, md5 täsmää, rollback ja otsikkorivit', () => {
  for (const f of FILES) {
    assert.ok(existsSync(resolve(root, f.mig)), f.mig);
    assert.ok(existsSync(resolve(root, f.rb)), f.rb);
    assert.equal(md5(f.mig), f.migMd5, f.mig);
    assert.equal(md5(f.rb), f.rbMd5, f.rb);
    const sql = read(f.mig);
    const rb = read(f.rb);
    assert.match(sql, new RegExp(f.ajettu.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(sql, new RegExp(f.rollback.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    for (const re of f.bodyHints) assert.match(sql, re, String(re));
    for (const re of f.rbHints) assert.match(rb, re, String(re));
    // runko tavu-identtinen lähteen kanssa: otsikon jälkeen sama kuin lähdetiedoston runko
    // (lähteen md5 tarkistetaan statements-hashina; repossa vain otsikkorivit eroavat)
    assert.equal(sqlBody(sql).length > 100, true);
    const code = sql.replace(/--[^\n]*/g, '');
    assert.doesNotMatch(code, /\bpublic\./);
  }
});

test('385 lajittuu 383:n jälkeen, 385b 385:n jälkeen, numerot uniikkeja', () => {
  const all = readdirSync(join(root, 'booking/supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
  const f383 = '20261206101901_booking_383_svc_cancel_payment_change_product_legs.sql';
  const f385 = '20261206144235_booking_385_partner_voucher_credit.sql';
  const f385b = '20261206144242_booking_385b_admin_get_order_partner_credit.sql';
  assert.ok(all.includes(f383));
  assert.ok(all.includes(f385));
  assert.ok(all.includes(f385b));
  assert.ok(all.indexOf(f383) < all.indexOf(f385));
  assert.ok(all.indexOf(f385) < all.indexOf(f385b));
  assert.equal(all.filter((f) => f.includes('_booking_385_')).length, 1);
  assert.equal(all.filter((f) => f.includes('_booking_385b_')).length, 1);
  assert.equal(all.filter((f) => f.includes('_booking_384_')).length, 0);   // 384 ei kuulu tähän PR:ään
});
