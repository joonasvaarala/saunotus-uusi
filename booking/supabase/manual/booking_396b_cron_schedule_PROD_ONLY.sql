-- booking_396b (VAIN TUOTANTO, ei DEViin: DEV ei saa cron-ajoja). Joonas 9.12.2026 t2076u.
-- booking_expire_counter_orders: * * * * * -> */5 * * * *  (kassan/kylmälaitteen maksamaton tilaus vanhenee 30 min jälkeen; enintään +5 min viive, ei paikkalukkoja: pidot vapauttaa expire_holds joka minuutti)
-- booking_waitlist_sweep:        * * * * * -> */3 * * * *  (vapautuvat paikat käsitellään heti triggereillä; sweep on varmistus ja pidon vanhenemisen jälkeinen seuraavalle tarjoaminen, pidot tunteja -> enintään +3 min viive)
select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'booking_expire_counter_orders'), schedule := '*/5 * * * *');
select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'booking_waitlist_sweep'), schedule := '*/3 * * * *');
-- Palautus:
-- select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'booking_expire_counter_orders'), schedule := '* * * * *');
-- select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'booking_waitlist_sweep'), schedule := '* * * * *');
