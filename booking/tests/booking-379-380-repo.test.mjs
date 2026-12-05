// booking_379 / booking_380: Bottiavustuksen DEV+PROD-ajamat svc-migraatiot repossa PROD-nimellä.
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
    n: 379,
    mig: 'booking/supabase/migrations/20261204225512_booking_379_svc_customer_service_actions.sql',
    rb: 'booking/supabase/rollbacks/20261204225512_booking_379_ROLLBACK.sql',
    migMd5: '364c038d0d69cd5d3db1399ba90926fe',
    rbMd5: '2e8b37ff7becac470d8b432cec4fdedf',
    fns: [
      /create or replace function booking\.svc_resend_order_email\(/,
      /create or replace function booking\.svc_update_order_contact\(/,
      /create or replace function booking\.svc_resend_gift_card\(/,
      /create or replace function booking\.svc_move_to_pricier_slot\(/,
    ],
    drops: [
      /drop function if exists booking\.svc_resend_order_email\(bigint, text, text, text, boolean, text, bigint\)/,
      /drop function if exists booking\.svc_update_order_contact\(bigint, text, text, text, text, text, boolean, text, boolean\)/,
      /drop function if exists booking\.svc_resend_gift_card\(text, text, bigint, text, boolean, text\)/,
      /drop function if exists booking\.svc_move_to_pricier_slot\(bigint, bigint, bigint, date, text, text, boolean, text, integer\)/,
    ],
    grants: [
      /grant execute on function booking\.svc_resend_order_email\([^)]+\) to service_role;/,
      /grant execute on function booking\.svc_update_order_contact\([^)]+\) to service_role;/,
      /grant execute on function booking\.svc_resend_gift_card\([^)]+\) to service_role;/,
      /grant execute on function booking\.svc_move_to_pricier_slot\([^)]+\) to service_role;/,
    ],
    revokes: [
      /revoke all on function booking\.svc_resend_order_email\([^)]+\) from public, anon, authenticated;/,
      /revoke all on function booking\.svc_update_order_contact\([^)]+\) from public, anon, authenticated;/,
      /revoke all on function booking\.svc_resend_gift_card\([^)]+\) from public, anon, authenticated;/,
      /revoke all on function booking\.svc_move_to_pricier_slot\([^)]+\) from public, anon, authenticated;/,
    ],
  },
  {
    n: 380,
    mig: 'booking/supabase/migrations/20261205115241_booking_380_svc_reopen_voucher_claim.sql',
    rb: 'booking/supabase/rollbacks/20261205115241_booking_380_ROLLBACK.sql',
    migMd5: '37a3c5d161fb760b2a96b3a86e22bc67',
    rbMd5: '8fc779ee49336b837a52d0ad090a4cef',
    fns: [/create or replace function booking\.svc_reopen_voucher_claim\(/],
    drops: [/drop function if exists booking\.svc_reopen_voucher_claim\(bigint, text, text, text, boolean, text\)/],
    grants: [/grant execute on function booking\.svc_reopen_voucher_claim\([^)]+\) to service_role;/],
    revokes: [/revoke all on function booking\.svc_reopen_voucher_claim\([^)]+\) from public, anon, authenticated;/],
  },
];

for (const f of FILES) {
  test(`booking_${f.n} repossa PROD-nimellä, md5 täsmää, rollback ja vain service_role`, () => {
    assert.ok(existsSync(resolve(root, f.mig)), f.mig);
    assert.ok(existsSync(resolve(root, f.rb)), f.rb);
    assert.equal(md5(f.mig), f.migMd5);
    assert.equal(md5(f.rb), f.rbMd5);
    const sql = read(f.mig);
    const rb = read(f.rb);
    for (const re of f.fns) assert.match(sql, re);
    for (const re of f.grants) assert.match(sql, re);
    for (const re of f.revokes) assert.match(sql, re);
    assert.match(sql, new RegExp(`Rollback: rollbacks/${f.rb.split('/').pop().replace('.', '\\.')}`));
    for (const re of f.drops) assert.match(rb, re);
    assert.doesNotMatch(sql, /^\s*grant execute on function booking\.svc_[^;]+ to (public|anon|authenticated)/m);
    const code = sql.replace(/--[^\n]*/g, '');
    assert.doesNotMatch(code, /\bpublic\./);
  });
}

test('379–380 lajittuvat 378:n jälkeen ja numerot ovat uniikkeja', () => {
  const all = readdirSync(join(root, 'booking/supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(all.includes('20261204225512_booking_379_svc_customer_service_actions.sql'));
  assert.ok(all.includes('20261205115241_booking_380_svc_reopen_voucher_claim.sql'));
  assert.ok(all.indexOf('20261204212204_booking_378_svc_add_person_to_booking.sql') < all.indexOf('20261204225512_booking_379_svc_customer_service_actions.sql'));
  assert.ok(all.indexOf('20261204225512_booking_379_svc_customer_service_actions.sql') < all.indexOf('20261205115241_booking_380_svc_reopen_voucher_claim.sql'));
  for (const n of [379, 380]) assert.equal(all.filter((f) => f.includes(`_booking_${n}_`)).length, 1, String(n));
});
