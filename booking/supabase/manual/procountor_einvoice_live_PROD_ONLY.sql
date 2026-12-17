-- Procountor-verkkolaskutus päälle TUOTANNOSSA (KOO-42). EI AJETA ENNEN KUIN:
--   1) booking_406 on ajettu (DEV, PROD) ja invoice-dispatch + procountor-sync on julkaistu tuotantoon KOO-42-versiona,
--   2) edge-salaisuudet PROCOUNTOR_CLIENT_ID, PROCOUNTOR_CLIENT_SECRET, PROCOUNTOR_API_KEY ja
--      PROCOUNTOR_REDIRECT_URI (= https://saunotus.fi/hallinta/) on asetettu tuotantoon,
--   3) lukutesti (booking/scripts/procountor-probe.mjs) on mennyt läpi ja ALV-tilan numero on luettu (GET /vats/default),
--   4) Joonas on hyväksynyt käyttöönoton ja testilaskun.
-- Vain tuotanto (DEV:ssä ei ole Procountor-tunnuksia). Bottiavustus ajaa. Korvaa :VAT_STATUS ennen ajoa.
-- Ei kytke päivän myyntikirjausta (daily_enabled pysyy false), ei automaattista verkkolaskulähetystä
-- (invoice_einvoice_auto_send pysyy ennallaan), ei kassan, kuittien tai muiden lippujen muutoksia.
-- Pankkitili: laskun IBAN (booking.settings.invoice_bank.iban). Tilin pitää olla Procountorissa yrityksen pankkitilinä.
begin;
update booking.integration_config
   set mode = 'live',
       settings = settings || jsonb_build_object(
         'environment', 'prod',
         'api_prefix', '/supported/api',
         'daily_enabled', false,
         'vat_status', ':VAT_STATUS',
         'approved_by', 'Joonas 17.12.2026 (KOO-42)',
         'bank_account', (select upper(regexp_replace(s.value ->> 'iban', '\s', '', 'g')) from booking.settings s where s.key = 'invoice_bank')),
       updated_at = now()
 where key = 'procountor'
   and ':VAT_STATUS' ~ '^[0-9]{1,4}$';
update booking.settings set value = to_jsonb('live'::text) where key = 'invoice_dispatch_mode';
-- tarkistus: molemmat rivit päivittyivät ja daily_enabled on false
select (select mode from booking.integration_config where key = 'procountor') as procountor_mode,
       (select settings ->> 'environment' from booking.integration_config where key = 'procountor') as environment,
       (select settings ->> 'daily_enabled' from booking.integration_config where key = 'procountor') as daily_enabled,
       (select coalesce(settings ->> 'bank_account', '') <> '' from booking.integration_config where key = 'procountor') as has_bank,
       (select value #>> '{}' from booking.settings where key = 'invoice_dispatch_mode') as invoice_dispatch_mode;
commit;

-- PALAUTUS (verkkolaskut takaisin PDF-sähköpostiin, booking_400):
-- update booking.settings set value = to_jsonb('dry_run'::text) where key = 'invoice_dispatch_mode';
-- update booking.integration_config set mode = 'off' where key = 'procountor';

-- KOO-45 (booking_411): tämä sama käyttöönotto ohjaa Procountoriin myös sähköpostilaskut (EMAIL-kanava).
-- Sähköpostilasku lähtee Procountorin kautta vain, kun MOLEMMAT ovat live: invoice_dispatch_mode ja procountor.mode.
-- Jos vain toinen on live, sähköpostilaskut lähtevät kuten ennen omana PDF-sähköpostina (ei tuplalähetystä).
-- Ennen käyttöönottoa PDF-sähköpostina lähteneitä veloituslaskuja ei lähetetä Procountoriin (already_sent_pdf).
-- Hyvityslaskut pysyvät PDF-sähköpostina. Maksusynkronoinnin ajastus: procountor_invoice_payment_sync_cron_PROD_ONLY.sql
-- (ajetaan vasta, kun KOO-45:n invoice-dispatch on julkaistu ja tämä käyttöönotto on tehty).
