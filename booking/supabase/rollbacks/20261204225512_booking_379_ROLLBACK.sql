-- booking_379 rollback (vain jos migraatio perutaan): poistaa 4 svc-funktiota
drop function if exists booking.svc_resend_order_email(bigint, text, text, text, boolean, text, bigint);
drop function if exists booking.svc_update_order_contact(bigint, text, text, text, text, text, boolean, text, boolean);
drop function if exists booking.svc_resend_gift_card(text, text, bigint, text, boolean, text);
drop function if exists booking.svc_move_to_pricier_slot(bigint, bigint, bigint, date, text, text, boolean, text, integer);
-- supabase_migrations.schema_migrations: delete from supabase_migrations.schema_migrations where name='booking_379_svc_customer_service_actions';
