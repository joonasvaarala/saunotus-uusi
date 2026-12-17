-- KOO-45 (booking_411): maksutilan synkronoinnin ajastus TUOTANNOSSA. EI AJETA ENNEN KUIN:
--   1) booking_411 on ajettu (DEV, PROD) ja invoice-dispatch on julkaistu tuotantoon KOO-45-versiona,
--   2) Procountor-laskutus on otettu käyttöön Joonaksen luvalla (procountor_einvoice_live_PROD_ONLY.sql:
--      invoice_dispatch_mode = 'live' ja integration_config.procountor.mode = 'live').
-- Ajastus kutsuu invoice-dispatchia rungolla {"action":"sync_payments"} 15 minuutin välein.
-- Funktio ei tee mitään (skipped: not_live), ellei molemmat tilat ole live. Procountorista vain luetaan (GET).
-- Kun Procountor kertoo laskun maksetuksi (PAID / MARKED_PAID), lasku ja tilauksen laskumaksu merkitään maksetuksi.
-- Ei asiakasviestejä eikä kuitteja.
select cron.schedule('booking_invoice_payment_sync', '*/15 * * * *', $cron$
  select case when coalesce(booking._setting('invoice_dispatch_mode', '"dry_run"'::jsonb) #>> '{}', 'dry_run') = 'live'
               and coalesce((select mode from booking.integration_config where key = 'procountor'), 'off') = 'live' then
    net.http_post(url := (booking._setting('functions_base_url', '""'::jsonb) #>> '{}') || '/invoice-dispatch',
      body := '{"action":"sync_payments"}'::jsonb,
      headers := jsonb_build_object('content-type', 'application/json', 'x-sync-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'calendar_sync_cron_secret')),
      timeout_milliseconds := 50000) end;
$cron$);

-- PALAUTUS:
-- select cron.unschedule('booking_invoice_payment_sync');
