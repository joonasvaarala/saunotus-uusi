// booking_375 / booking_376 / booking_377: Bottiavustuksen DEV+PROD-ajamat svc-migraatiot repossa PROD-nimellä.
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
    n: 375,
    mig: 'booking/supabase/migrations/20261204115209_booking_375_svc_johku_move_booking.sql',
    rb: 'booking/supabase/rollbacks/20261204115209_booking_375_ROLLBACK.sql',
    migMd5: '2f10ce8dc40ae0251133c36e28c4c98e',
    rbMd5: 'bd30e4bccf900448d2950450d8a2e433',
    fn: /create or replace function booking\.svc_johku_move_booking\(/,
    drop: /drop function if exists booking\.svc_johku_move_booking\(bigint, bigint, bigint, date, text, text, numeric, integer\)/,
    grant: /grant execute on function booking\.svc_johku_move_booking\([^)]+\) to service_role;/,
    revoke: /revoke all on function booking\.svc_johku_move_booking\([^)]+\) from public, anon, authenticated;/,
  },
  {
    n: 376,
    mig: 'booking/supabase/migrations/20261204114858_booking_376_svc_add_partner_claims.sql',
    rb: 'booking/supabase/rollbacks/20261204114858_booking_376_ROLLBACK.sql',
    migMd5: 'c4f5fa163199ecb8dc1f8f4703e5901a',
    rbMd5: 'e2b9a48ac0b6d9218d2d654ec7e0bd5c',
    fn: /create or replace function booking\.svc_add_partner_claims\(/,
    drop: /drop function if exists booking\.svc_add_partner_claims\(bigint, jsonb, numeric, text, text, bigint, bigint, text\)/,
    grant: /grant execute on function booking\.svc_add_partner_claims\([^)]+\) to service_role;/,
    revoke: /revoke all on function booking\.svc_add_partner_claims\([^)]+\) from public, anon, authenticated;/,
  },
  {
    n: 377,
    mig: 'booking/supabase/migrations/20261204175206_booking_377_svc_create_partner_gift_card_batch.sql',
    rb: 'booking/supabase/rollbacks/20261204175206_booking_377_ROLLBACK.sql',
    migMd5: '0ccf30b89c889cad6a7d56a1ab8cc8cc',
    rbMd5: '332ae64aba0bfcf672409fa2b67586de',
    fn: /create or replace function booking\.svc_create_partner_gift_card_batch\(/,
    drop: /drop function if exists booking\.svc_create_partner_gift_card_batch\(text, text, integer, text, text, text, text, text, text, text, numeric, numeric, numeric, text, integer, text, text\)/,
    grant: /grant execute on function booking\.svc_create_partner_gift_card_batch\([^)]+\) to service_role;/,
    revoke: /revoke all on function booking\.svc_create_partner_gift_card_batch\([^)]+\) from public, anon, authenticated;/,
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
    assert.match(sql, f.fn);
    assert.match(sql, f.grant);
    assert.match(sql, f.revoke);
    assert.match(sql, new RegExp(`Rollback: rollbacks/${f.rb.split('/').pop().replace('.', '\\.')}`));
    assert.match(rb, f.drop);
    assert.doesNotMatch(sql, /^\s*grant execute on function booking\.svc_[^;]+ to (public|anon|authenticated)/m);
    const code = sql.replace(/--[^\n]*/g, '');
    assert.doesNotMatch(code, /\bpublic\./);
  });
}

test('375–377 lajittuvat 374:n jälkeen ja numerot ovat uniikkeja', () => {
  const all = readdirSync(join(root, 'booking/supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
  const want = FILES.map((f) => f.mig.split('/').pop()).sort();
  for (const name of want) assert.ok(all.includes(name), name);
  assert.ok(all.indexOf('20261204013312_booking_374_customer_tags_flags_emails.sql') < all.indexOf('20261204114858_booking_376_svc_add_partner_claims.sql'));
  for (const n of [375, 376, 377]) {
    assert.equal(all.filter((f) => f.includes(`_booking_${n}_`)).length, 1, String(n));
  }
});
