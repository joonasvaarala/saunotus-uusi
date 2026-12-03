-- booking_360 ROLLBACK: poistaa vain booking_360:n uudet funktiot (ei korvattuja funktioita, ei dataa).
-- Funktioilla luodut tuotteet ja kerrat jäävät; niitä hallitaan hallinnasta.
set local lock_timeout = '5s';
drop function if exists booking.svc_list_event_products(bigint, boolean, boolean);
drop function if exists booking.svc_set_event_image(bigint, text, text, text, text);
drop function if exists booking.svc_set_event_published(bigint, boolean, text, text);
drop function if exists booking.svc_remove_event_occurrence(bigint, text, text);
drop function if exists booking.svc_add_event_occurrence(bigint, timestamptz, timestamptz, text, integer, integer, integer, text, text, text);
drop function if exists booking.svc_update_event_product(bigint, text, text, text, text, numeric, numeric, integer, integer, integer, text, text, text, boolean, text);
drop function if exists booking.svc_create_event_product(text, numeric, integer, text, text, text, text, numeric, integer, integer, text, bigint, boolean, text, boolean, text);
drop function if exists booking._svc_event_json(bigint, boolean);
drop function if exists booking._svc_event_price_text(numeric);
drop function if exists booking._svc_event_duration_text(integer, text);
drop function if exists booking._svc_event_product(bigint, boolean);
