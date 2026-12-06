// booking_383: Bottiavustuksen DEV+PROD-ajama svc_cancel_payment + tuotteen vaihto legeillä, repossa PROD-nimellä.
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

const MIG = 'booking/supabase/migrations/20261206101901_booking_383_svc_cancel_payment_change_product_legs.sql';
const RB = 'booking/supabase/rollbacks/20261206101901_booking_383_ROLLBACK.sql';
const MIG_MD5 = '038d13e56c68c98d1728856e132b65ad';
const RB_MD5 = '3f1382c56792fc0c8d0df86d387707c0';

test('booking_383 repossa PROD-nimellä, md5 täsmää, rollback ja vain service_role', () => {
  assert.ok(existsSync(resolve(root, MIG)), MIG);
  assert.ok(existsSync(resolve(root, RB)), RB);
  assert.equal(md5(MIG), MIG_MD5);
  assert.equal(md5(RB), RB_MD5);
  const sql = read(MIG);
  const rb = read(RB);
  assert.match(sql, /create function booking\._payment_cancel_block\(/);
  assert.match(sql, /create function booking\._cancel_open_payment\(/);
  assert.match(sql, /create (?:or replace )?function booking\.svc_cancel_payment\(/i);
  assert.match(sql, /CREATE OR REPLACE FUNCTION booking\._change_product_quote\(/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION booking\._change_product_apply\(/);
  assert.match(sql, /grant execute on function booking\.svc_cancel_payment\([^)]+\) to service_role;/);
  assert.match(sql, /revoke all on function booking\.svc_cancel_payment\([^)]+\) from public, anon, authenticated;/);
  assert.match(sql, /revoke all on function booking\._payment_cancel_block\([^)]+\) from public, anon, authenticated;/);
  assert.match(sql, /revoke all on function booking\._cancel_open_payment\([^)]+\) from public, anon, authenticated;/);
  assert.match(sql, /Rollback: rollbacks\/20261206101901_booking_383_ROLLBACK\.sql/);
  assert.match(sql, /Numero 383 varattu PR:ää tehdessä; ajettu: DEV 20261205201901, PROD 20261206101901\./);
  assert.match(rb, /drop function if exists booking\.svc_cancel_payment\(bigint, text, text, boolean, text\)/);
  assert.match(rb, /drop function if exists booking\._cancel_open_payment\(bigint, text, text, text\)/);
  assert.match(rb, /drop function if exists booking\._payment_cancel_block\(booking\.payments\)/);
  assert.match(rb, /CREATE OR REPLACE FUNCTION booking\._change_product_quote\(/);
  assert.match(rb, /CREATE OR REPLACE FUNCTION booking\._change_product_apply\(/);
  assert.doesNotMatch(sql, /^\s*grant execute on function booking\.svc_[^;]+ to (public|anon|authenticated)/m);
  const code = sql.replace(/--[^\n]*/g, '');
  assert.doesNotMatch(code, /\bpublic\./);
});

test('383 lajittuu 382:n jälkeen ja numero on uniikki', () => {
  const all = readdirSync(join(root, 'booking/supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(all.includes('20261205200933_booking_382_montonio_initiating_inflight.sql'));
  assert.ok(all.includes('20261206101901_booking_383_svc_cancel_payment_change_product_legs.sql'));
  assert.ok(all.indexOf('20261205200933_booking_382_montonio_initiating_inflight.sql') < all.indexOf('20261206101901_booking_383_svc_cancel_payment_change_product_legs.sql'));
  assert.equal(all.filter((f) => f.includes('_booking_383_')).length, 1);
});

test('kokeilutila: admin_day_row_actions ei enää estä tuotteen vaihtoa legeillä', () => {
  const mock = read('booking/admin/views-mock.js');
  assert.match(mock, /admin_day_row_actions/);
  assert.doesNotMatch(mock, /\(r\.legs \|\| \[\]\)\.length <= 1/);
  assert.match(mock, /booking_383: hoito-\/rituaalilegit eivät enää estä tuotteen vaihtoa/);
});
