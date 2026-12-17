// KOO-42: Procountor-verkkolaskutuksen valmistelu (booking_406, invoice-dispatch live, käyttöönottotiedosto).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(root, '..');
const migDir = join(root, 'supabase/migrations');
const m406name = readdirSync(migDir).find((f) => /_booking_406_procountor_einvoice_prep\.sql$/.test(f));
const m406 = readFileSync(join(migDir, m406name), 'utf8');
const sql = m406.replace(/--[^\n]*/g, '');
const outside = sql.replace(/\$function\$[\s\S]*?\$function\$/g, '');
const golive = readFileSync(join(root, 'supabase/manual/procountor_einvoice_live_PROD_ONLY.sql'), 'utf8');
const dispatch = readFileSync(join(root, 'supabase/functions/invoice-dispatch/index.ts'), 'utf8');
const probe = readFileSync(join(root, 'scripts/procountor-probe.mjs'), 'utf8');
const ci = readFileSync(join(repo, '.github/workflows/pages.yml'), 'utf8');

test('booking_406_procountor_einvoice_prep ei muuta asetuksia, tiloja eikä lippuja', () => {
  assert.equal(m406name, '20261217152204_booking_406_procountor_einvoice_prep.sql');   // PROD-version aikaleima
  assert.doesNotMatch(outside, /\bupdate\s+booking\./i);   // ei datamuutoksia funktioiden ulkopuolella
  assert.doesNotMatch(outside, /\binsert\s+into\b/i);
  assert.equal((sql.match(/create or replace function/gi) || []).length, 2);
  assert.doesNotMatch(sql, /invoice_dispatch_mode|invoice_einvoice_auto_send|receipt_auto_send|annual_card_sale_enabled|call_button_enabled/);
  assert.doesNotMatch(sql, /\bpublic\./);
  assert.match(sql, /'street', nullif/);
  assert.match(sql, /'zip', nullif/);
  assert.match(sql, /'city', nullif/);
  assert.match(sql, /'kind', i\.kind/);
  assert.match(sql, /'address', c ->> 'address'/);   // vanha tekstikenttä säilyy
  assert.match(sql, /daily and \(sales = '\{\}'::jsonb or clearing = '\{\}'::jsonb\)/);
  assert.match(sql, /'daily_enabled', daily,/);
});

test('käyttöönottotiedosto on vain tuotannon käsiajo, ei migraatio, eikä kytke päiväkirjausta', () => {
  assert.equal(readdirSync(migDir).some((f) => f.includes('procountor_einvoice_live')), false);
  assert.match(golive, /'daily_enabled', false/);
  assert.match(golive, /:VAT_STATUS' ~ '\^\[0-9\]\{1,4\}\$'/);
  assert.doesNotMatch(golive.replace(/--[^\n]*/g, ''), /invoice_einvoice_auto_send|receipt_auto_send|annual_card_sale_enabled|call_button_enabled|daily_prepare|export_mark/);
  assert.match(golive, /PALAUTUS/);
});

test('invoice-dispatch: Procountor vain kun invoice_dispatch_mode = live', () => {
  assert.match(dispatch, /if \(mode === "live"\)/);
  assert.match(dispatch, /dispatchLive\(/);
  assert.doesNotMatch(dispatch, /dailyPrepare|procountor_daily/);
});

test('lukutesti: oletuksena vain GET, luonnos vaatii CONFIRM_DRAFT=1 eikä hyväksy tai lähetä', () => {
  assert.match(probe, /CONFIRM_DRAFT !== '1'/);
  assert.doesNotMatch(probe, /\/approve|\/send['`]/);
  assert.match(probe, /invoiceChannel: 'NO_SENDING'/);
  assert.doesNotMatch(probe, /console\.log\([^)]*process\.env\.PROCOUNTOR_(CLIENT_SECRET|API_KEY)/);
});

test('CI ajaa invoice-dispatchin Deno-testit', () => {
  assert.match(ci, /booking\/supabase\/functions\/invoice-dispatch\/core_test\.ts/);
});

test('hallinnan mock: live ilman tilejä käy, kun päiväkirjaus on pois; päiväkirjaus vaatii tilit', async () => {
  const { createAdminMock } = await import(pathToFileURL(join(root, 'admin/options-mock.js')));
  const mock = createAdminMock({ role: 'manager' });
  const live = await mock.rpc('admin_set_procountor_settings', { p: { mode: 'live', approved_by: 'Joonas 17.12.2026', vat_status: '12', daily_enabled: false, accounts: {} } });
  assert.equal(live.mode, 'live');
  assert.equal(live.daily_enabled, false);
  await assert.rejects(() => mock.rpc('admin_set_procountor_settings', { p: { mode: 'live', approved_by: 'Joonas 17.12.2026', vat_status: '12', daily_enabled: true, accounts: {} } }), (e) => e.code === 'live_incomplete');
  await assert.rejects(() => mock.rpc('admin_set_procountor_settings', { p: { mode: 'live', approved_by: 'Joonas 17.12.2026', vat_status: '', daily_enabled: false, accounts: {} } }), (e) => e.code === 'live_incomplete');
});
