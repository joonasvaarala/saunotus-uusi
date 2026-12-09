// booking_396 (kuorman kevennys 9.12.2026): Bottiavustuksen DEV (20261209134222) + PROD (20261209134259) -ajama migraatio repossa PROD-nimellä,
// tavu-identtisenä ajetun lähteen kanssa. booking_396b (cron-ajastukset) on vain tuotantoon ajettu tiedosto manual-kansiossa (DEV:ssä ei cron-ajoja),
// joten se ei kuulu migraatioketjuun.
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
const FILE = `${MIG}/20261209134259_booking_396_perf_load_reduction.sql`;

test('booking_396: PROD-nimellä, md5 täsmää (88df9cfb…), sisältö: pending-indeksi, ops_health-välimuisti, expire_holds-harvennus', () => {
  const b = buf(FILE);
  assert.equal(md5(b), '88df9cfb62f65252753b179d95d31e7f');
  const sql = b.toString('utf8');
  assert.match(sql, /orders_pending_created_396_idx on booking\.orders \(created_at\) where status = 'pending'/);
  assert.match(sql, /create table if not exists booking\.ops_cron_last_run/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.ops_health\(\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION booking\.expire_holds\(\)/);
  assert.match(sql, /extract\(minute from now\(\)\)::int % 5 = 0/);
  // ei cron-muutoksia migraatiossa (ne ovat 396b:ssä, vain tuotanto)
  assert.ok(!/cron\.(alter_job|schedule|unschedule)/.test(sql));
});

test('booking_396 lajittuu 395:n jälkeen ja numero on uniikki', () => {
  const all = readdirSync(join(root, MIG)).filter((f) => f.endsWith('.sql')).sort();
  const a = all.indexOf('20261208172710_booking_395_student_ritual_free.sql'), b = all.indexOf('20261209134259_booking_396_perf_load_reduction.sql');
  assert.ok(a >= 0 && b > a);
  assert.equal(all.filter((f) => f.includes('_booking_396_')).length, 1);
  assert.equal(all.filter((f) => /_booking_396b?_/.test(f) && f.includes('cron')).length, 0, '396b ei ole migraatioketjussa');
});

test('booking_396b: vain tuotanto, manual-kansiossa tavu-identtisenä (911c5531…), sisältää palautuksen', () => {
  const b = buf('booking/supabase/manual/booking_396b_cron_schedule_PROD_ONLY.sql');
  assert.equal(md5(b), '911c5531fdc7874ccfc96c313f3732d3');
  const sql = b.toString('utf8');
  assert.match(sql, /VAIN TUOTANTO, ei DEViin/);
  assert.match(sql, /jobname = 'booking_expire_counter_orders'\), schedule := '\*\/5 \* \* \* \*'\)/);
  assert.match(sql, /jobname = 'booking_waitlist_sweep'\), schedule := '\*\/3 \* \* \* \*'\)/);
  assert.match(sql, /-- Palautus:/);
});

test('booking_397: vain tuotanto, manual-kansiossa tavu-identtisenä (b1e201ac…), calendar_export */5 -> */15, sisältää palautuksen', () => {
  const b = buf('booking/supabase/manual/booking_397_calendar_export_15m.sql');
  assert.equal(md5(b), 'b1e201ace69284fceb0f220032a13723');
  const sql = b.toString('utf8');
  assert.match(sql, /VAIN TUOTANTO, ei DEViin/);
  assert.match(sql, /jobname = 'booking_calendar_export'\), schedule := '\*\/15 \* \* \* \*'\)/);
  assert.match(sql, /-- Palautus:/);
  assert.match(sql, /jobname = 'booking_calendar_export'\), schedule := '\*\/5 \* \* \* \*'\)/);
  const all = readdirSync(join(root, MIG)).filter((f) => f.endsWith('.sql'));
  assert.equal(all.filter((f) => /_booking_397/.test(f)).length, 0, '397 ei ole migraatioketjussa');
});
