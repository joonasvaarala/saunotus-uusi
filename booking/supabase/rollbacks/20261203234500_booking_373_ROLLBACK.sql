-- Rollback booking_373: poistaa Päivän tilityksen ja johdon raportin funktiot, taulun day_closings (ja sen rivit) sekä kaksi asetusriviä.
-- HUOM: day_closings-taulun sulkemistiedot häviävät. Ota tarvittaessa varmuuskopio ennen: select * from booking.day_closings;
drop function if exists booking.svc_weekly_report_digest(date);
drop function if exists booking.admin_management_report(date, date);
drop function if exists booking._mgmt_report(date, date);
drop function if exists booking._mgmt_block(date, date);
drop function if exists booking.admin_day_closing_list(date, date);
drop function if exists booking.admin_day_closing_reopen(date, text);
drop function if exists booking.admin_day_closing_close(date, numeric, text);
drop function if exists booking.admin_day_closing_get(date);
drop function if exists booking._day_closing_row_json(booking.day_closings);
drop function if exists booking._day_closing_live(date);
drop table if exists booking.day_closings;
drop function if exists booking._day_closing_guard();
delete from booking.settings where key in ('reports.weekly_email_enabled', 'reports.weekly_email_recipients');
notify pgrst, 'reload schema';
