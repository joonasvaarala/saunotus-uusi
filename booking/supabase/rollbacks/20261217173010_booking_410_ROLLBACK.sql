-- booking_410 ROLLBACK (KOO-44). Poistaa kuukausiraportin automaation objektit ja asetukset.
-- Jos cron booking_monthly_report on ajastettu tuotannossa: select cron.unschedule('booking_monthly_report');
drop function if exists booking.monthly_report_dispatch();
drop function if exists booking.svc_monthly_report_mark(bigint, text, text, text, jsonb);
drop function if exists booking.svc_monthly_report_claim(text, text, jsonb);
drop function if exists booking.svc_monthly_report_data(text);
drop function if exists booking._monthly_report_csv(date, date, text);
drop function if exists booking._monthly_report_gift_cards_csv(text, date, date);
drop function if exists booking._monthly_report_fees_csv(date, date);
drop table if exists booking.report_deliveries;
delete from booking.settings where key in ('reports.monthly_email_enabled', 'reports.monthly_email_recipients', 'reports.monthly_email_formats');
