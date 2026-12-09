-- booking_397 LUONNOS (VAIN TUOTANTO, ei DEViin: DEV ei saa cron-ajoja). Koodari 9.12.2026, Joonaksen kuorman kevennys (Bottiavustus t2076u).
-- EI AJETTU MIHINKÄÄN. Bottiavustus ajaa, kun hyväksytty.
--
-- booking_calendar_export: */5 * * * * -> */15 * * * *
--   Ajo kutsuu booking.booking_calendar_dispatch() -> Edge booking-calendar-sync, joka tekee varauskalenterin viennin
--   (booking_calendar_export_plan / _finish) JA koulutusten tilavarausten viennin + Google-muutosten luennan
--   (booking_calendar_training_export_plan, apply_training_calendar_events) samalla ajolla. Edge-lokissa 8.–9.12. ~287 ajoa/vrk, ~1,3 s/ajo.
--   Tuotannossa fast_nudge = false (tarkistettu 9.12. SELECTillä), joten muutokset eivät käynnistä ajoa erikseen: cron on ainoa käynnistäjä.
--   "Vain muutosten yhteydessä" ei onnistu pelkällä cron-ehdolla: booking_calendar_nudge on FOR EACH STATEMENT -trigger varauksiin, joten
--   expire_holds (joka minuutti) päivittää nudge_at-kentän myös 0 rivin päivityksillä, ja koulutusten tilavaraukset / Google-puolen muutokset
--   eivät päivitä nudge_at:ia lainkaan. Siksi pelkkä harvennus.
-- Vaikutus: uusi/muuttunut varaus näkyy tilojen Google-kalentereissa enintään 15 min viiveellä (ennen 5 min); Googlessa siirretty/poistettu
--   koulutuksen tilavaraus päivittyy hallintaan enintään 15 min viiveellä. Täysi täsmäytys (last_reconcile_at 1 h) ja lukitus (4 min) ennallaan.
--   Hoitojen ja vuorojen varattavuus ei riipu tästä ajosta (vienti on yksisuuntainen kalenterinäkymä; sulkusynkka booking-closure-sync-15m on oma ajonsa).
-- Kuorma: ~288 -> ~96 ajoa/vrk (-67 %), noin 6,2 -> 2,1 min kantatyötä/vrk.
-- Ei kosketa public-skeeman ajoihin (calendar-sync-v2-*, työvuorot = Työvuoro-Tapio).

select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'booking_calendar_export'), schedule := '*/15 * * * *');

-- Tarkistus:
-- select jobname, schedule, active from cron.job where jobname = 'booking_calendar_export';
-- Palautus:
-- select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'booking_calendar_export'), schedule := '*/5 * * * *');
