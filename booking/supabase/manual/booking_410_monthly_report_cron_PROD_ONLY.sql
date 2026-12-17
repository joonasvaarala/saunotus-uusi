-- booking_410b (VAIN TUOTANTO, ei DEViin: DEV ei saa cron-ajoja). KOO-44.
-- Ajetaan vasta kun booking_410 on ajettu (DEV ja PROD) ja edge monthly-report-dispatch on julkaistu tuotantoon.
-- Ajaa booking.monthly_report_dispatch()-funktion tunnin välein klo 04.05–10.05 UTC (06.05–12.05 Helsinki) kuukauden 1.–3. päivä.
-- Funktio ohittaa kutsun, jos edellisen kuukauden raportti on jo lähetetty. Edge-funktio lähettää vain, kun
-- reports.monthly_email_enabled = true (nyt false), joten cron ei lähetä mitään ennen kuin Joonas kytkee sen päälle.
-- Ensimmäinen oikea lähetys: joulukuun 2026 raportti 1.1.2027 (jos kytkin on silloin päällä).
select cron.schedule('booking_monthly_report', '5 4-10 1-3 * *', 'select booking.monthly_report_dispatch()');
-- tarkistus
select jobname, schedule, command, active from cron.job where jobname = 'booking_monthly_report';
-- Palautus:
-- select cron.unschedule('booking_monthly_report');
