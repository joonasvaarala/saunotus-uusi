-- ROLLBACK booking_369_day_quick_actions
-- Poistaa vain booking_369:n funktiot. Ei datamuutoksia: jo tehdyt tuotteenvaihdot ovat tavallisia varauksia ja jäävät voimaan.
set local lock_timeout = '5s';
drop function booking.admin_change_product(bigint, bigint, date, text, boolean, boolean, text, boolean);
drop function booking.admin_change_product_preview(bigint, bigint, date);
drop function booking.admin_day_row_actions(date);
notify pgrst, 'reload schema';
