-- ROLLBACK booking_368_calendar_capacity_block_edit
-- Poistaa vain booking_368:n funktiot. Ei datamuutoksia: jo muokatut sulut ovat tavallisia space_blocks-rivejä ja jäävät voimaan.
set local lock_timeout = '5s';
drop function booking.admin_update_block(bigint, timestamptz, timestamptz, text);
drop function booking.admin_preview_block(bigint, timestamptz, timestamptz, bigint);
drop function booking.admin_capacity_range(date, date);
drop function booking._capacity_range_core(date, date);
