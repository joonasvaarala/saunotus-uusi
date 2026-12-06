// booking_384: Bottiavustuksen DEV+PROD-ajama admin_day_row_actions (hoito-/rituaalilegit), repossa PROD-nimellä.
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

const MIG = 'booking/supabase/migrations/20261206160308_booking_384_day_row_change_product_legs.sql';
const RB = 'booking/supabase/rollbacks/20261206160308_booking_384_ROLLBACK.sql';
const MIG_MD5 = 'bde0e406bd455a6e8ff1c27ffcc0bc6e';
const RB_MD5 = '7cf055730675692ccaae4f92df0dc007';

test('booking_384 repossa PROD-nimellä, md5 täsmää, rollback ja otsikkorivit', () => {
  assert.ok(existsSync(resolve(root, MIG)), MIG);
  assert.ok(existsSync(resolve(root, RB)), RB);
  assert.equal(md5(MIG), MIG_MD5);
  assert.equal(md5(RB), RB_MD5);
  const sql = read(MIG);
  const rb = read(RB);
  assert.match(sql, /Numero 384 varattu PR:ää tehdessä; ajettu: DEV 20261206105724, PROD 20261206160308\./);
  assert.match(sql, /Rollback: rollbacks\/20261206160308_booking_384_ROLLBACK\.sql/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION booking\.admin_day_row_actions\(/);
  assert.match(sql, /booking_384: resurssilegit \(hoito\/rituaali\) eivät enää estä tuotteenvaihtoa/);
  assert.doesNotMatch(sql, /when exists \(select 1 from booking\.reservation_legs l where l\.reservation_id = r\.id\) then 'unsupported'/);
  assert.match(sql, /grant execute on function booking\.admin_day_row_actions\(date\) to authenticated, service_role;/);
  assert.match(sql, /revoke all on function booking\.admin_day_row_actions\(date\) from public, anon;/);
  assert.match(rb, /when exists \(select 1 from booking\.reservation_legs l where l\.reservation_id = r\.id\) then 'unsupported'/);
  assert.match(rb, /CREATE OR REPLACE FUNCTION booking\.admin_day_row_actions\(/);
  const code = sql.replace(/--[^\n]*/g, '');
  assert.doesNotMatch(code, /\bpublic\./);
});

test('384-tiedostonimi lajittuu 383:n jälkeen ja numero on uniikki', () => {
  const all = readdirSync(join(root, 'booking/supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(all.includes('20261206101901_booking_383_svc_cancel_payment_change_product_legs.sql'));
  assert.ok(all.includes('20261206160308_booking_384_day_row_change_product_legs.sql'));
  assert.ok(
    all.indexOf('20261206101901_booking_383_svc_cancel_payment_change_product_legs.sql')
    < all.indexOf('20261206160308_booking_384_day_row_change_product_legs.sql'),
  );
  assert.equal(all.filter((f) => f.includes('_booking_384_')).length, 1);
});

test('päivänäkymän client näyttää Vaihda tuote kun palvelin antaa change_product=true (ei erillistä legs-estoa)', () => {
  const logic = read('booking/admin/day-actions-logic.js');
  assert.match(logic, /row\.change_product === true\) out\.push\('changeProduct'\)/);
  assert.doesNotMatch(logic, /r\.legs/);
  const mock = read('booking/admin/views-mock.js');
  assert.doesNotMatch(mock, /\(r\.legs \|\| \[\]\)\.length <= 1/);
});
