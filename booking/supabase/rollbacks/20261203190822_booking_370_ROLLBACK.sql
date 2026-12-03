-- Rollback booking_370: poistaa kolme funktiota ja uuden kytkimen (oletus false). Kassatilauksiin ja maksuihin ei kosketa.
drop function if exists booking.admin_pos_mark_paid_terminal(bigint, numeric, text);
drop function if exists booking.admin_pos_link_qr(bigint);
drop function if exists booking.admin_pos_counter_options();
delete from booking.settings where key = 'pos_external_terminal_enabled' and value = 'false'::jsonb;
notify pgrst, 'reload schema';
