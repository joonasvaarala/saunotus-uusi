-- Rollback booking_365_events_sale_resend_confirmation. Palauttaa admin_save_settings-funktion entiseen nimeensä ja poistaa uuden RPC:n.
-- Jo lähetetyt tai jonossa olevat vahvistusrivit (email_outbox) ja audit-rivit jäävät ennalleen. events.sale_enabled-arvoon ei kosketa.
set local lock_timeout = '5s';
drop function if exists booking.admin_resend_confirmation(bigint);
drop function if exists booking.admin_save_settings(text, jsonb);
alter function booking.admin_save_settings_base_365(text, jsonb) rename to admin_save_settings;
comment on function booking.admin_save_settings(text, jsonb) is 'Asetussivu: yksi kortti kerrallaan. Ei kirjoita maksun, Procountorin, kalenterin tai sähköpostin live-tilaa eikä vastaanottajarajausta. Tekninen osio vain roolille admin.';
revoke all on function booking.admin_save_settings(text, jsonb) from public, anon;
grant execute on function booking.admin_save_settings(text, jsonb) to authenticated, service_role;
