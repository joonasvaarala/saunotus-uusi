-- KOO-50 (booking_417): Bókun-saatavuussynkan ja varaus-fallbackin ajastus TUOTANNOSSA (VAIN TUOTANTO, ei DEViin).
-- Ajetaan vasta kun booking_417 on ajettu PROD:iin, bokun-sync on julkaistu PROD:iin
-- ja BOKUN_ACCESS_KEY + BOKUN_SECRET_KEY on asetettu PROD Edge Function -salaisuuksiin.
-- Kutsuu bokun-sync-funktiota 15 minuutin välein (pg_net + x-sync-secret).

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'booking_bokun_sync') THEN
    PERFORM cron.unschedule('booking_bokun_sync');
  END IF;
END $$;

SELECT cron.schedule('booking_bokun_sync', '*/15 * * * *', $cron$
  SELECT net.http_post(
    url := (booking._setting('functions_base_url', '""'::jsonb) #>> '{}') || '/bokun-sync',
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-sync-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'calendar_sync_cron_secret')
    ),
    timeout_milliseconds := 55000
  );
$cron$);

-- Tarkistus:
-- SELECT jobname, schedule, active FROM cron.job WHERE jobname = 'booking_bokun_sync';
-- Palautus:
-- SELECT cron.unschedule('booking_bokun_sync');
