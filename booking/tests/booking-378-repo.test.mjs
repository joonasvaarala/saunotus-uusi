// booking_378: Bottiavustuksen DEV+PROD-ajama svc_add_person_to_booking repossa PROD-nimellä.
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
const MIG = 'booking/supabase/migrations/20261204212204_booking_378_svc_add_person_to_booking.sql';
const RB = 'booking/supabase/rollbacks/20261204212204_booking_378_ROLLBACK.sql';

test('booking_378 repossa PROD-nimellä, md5 täsmää, rollback ja vain service_role', () => {
  assert.ok(existsSync(resolve(root, MIG)));
  assert.ok(existsSync(resolve(root, RB)));
  assert.equal(md5(MIG), 'e71f9c2f4dc4ba337e02f281e65b50a9');
  assert.equal(md5(RB), '0af432826da8c91dfce9bb8bdba30df0');
  const sql = read(MIG);
  const rb = read(RB);
  assert.match(sql, /create or replace function booking\.svc_add_person_to_booking\(/);
  assert.match(sql, /grant execute on function booking\.svc_add_person_to_booking\([^)]+\) to service_role;/);
  assert.match(sql, /revoke all on function booking\.svc_add_person_to_booking\([^)]+\) from public, anon, authenticated;/);
  assert.match(sql, /Rollback: rollbacks\/20261204212204_booking_378_ROLLBACK\.sql/);
  assert.match(rb, /drop function if exists booking\.svc_add_person_to_booking\(bigint, integer, text, text, text, bigint, boolean, integer\)/);
  assert.doesNotMatch(sql, /^\s*grant execute on function booking\.svc_add_person_to_booking[^;]+ to (public|anon|authenticated)/m);
  const code = sql.replace(/--[^\n]*/g, '');
  assert.doesNotMatch(code, /\bpublic\./);
});

test('378 lajittuu 377:n jälkeen ja numero on uniikki', () => {
  const all = readdirSync(join(root, 'booking/supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(all.includes('20261204212204_booking_378_svc_add_person_to_booking.sql'));
  assert.ok(all.indexOf('20261204175206_booking_377_svc_create_partner_gift_card_batch.sql') < all.indexOf('20261204212204_booking_378_svc_add_person_to_booking.sql'));
  assert.equal(all.filter((f) => f.includes('_booking_378_')).length, 1);
});
