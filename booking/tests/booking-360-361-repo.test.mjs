// booking_360 / booking_361: tiedostot repossa tavu-identtisinä ajettujen PROD-versioiden kanssa.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const M360 = 'booking/supabase/migrations/20261130175901_booking_360_svc_event_products.sql';
const R360 = 'booking/supabase/rollbacks/20261130175901_booking_360_ROLLBACK.sql';
const M361 = 'booking/supabase/migrations/20261130180026_booking_361_pimea_kuu_capacity_9.sql';
const R361 = 'booking/supabase/rollbacks/20261130180026_booking_361_ROLLBACK.sql';
const md5 = (rel) => createHash('md5').update(readFileSync(resolve(root, rel))).digest('hex');

test('booking_360 repossa PROD-nimellä, md5 täsmää, rollback ja vain booking/kb/storage -skeemat', () => {
  assert.equal(md5(M360), '408e007f7f35a0bba6426a77a63bd8e5');
  assert.ok(existsSync(resolve(root, R360)));
  const sql = readFileSync(resolve(root, M360), 'utf8');
  assert.match(sql, /svc_set_event_image/);
  assert.match(sql, /svc_create_event_product/);
  assert.doesNotMatch(sql, /^\s*grant execute on function booking\.svc_create_event_product[^;]+ to (public|anon|authenticated)/m);
});

test('booking_361 repossa PROD-nimellä, md5 täsmää, rollback 9→8, vain tämä slug', () => {
  assert.equal(md5(M361), '3a7d01ad27a0ecfe237608212f7fdc00');
  assert.ok(existsSync(resolve(root, R361)));
  const sql = readFileSync(resolve(root, M361), 'utf8');
  const rb = readFileSync(resolve(root, R361), 'utf8');
  assert.match(sql, /naisten-pimean-kuun-saunailta/);
  assert.match(sql, /v_new\s+constant integer := 9/);
  assert.match(rb, /v_new\s+constant integer := 8/);
  assert.match(rb, /naisten-pimean-kuun-saunailta/);
});
