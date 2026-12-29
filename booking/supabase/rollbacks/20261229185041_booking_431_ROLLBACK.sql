-- ROLLBACK booking_431
drop function if exists booking.svc_redeem_gift_card_on_order(bigint, text, text, text, boolean, boolean);
