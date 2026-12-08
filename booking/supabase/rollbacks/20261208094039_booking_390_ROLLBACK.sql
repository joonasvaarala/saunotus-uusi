-- booking_390 rollback (vain funktio; svc-ajon tekemiä tilausmuutoksia ei peruta tällä)
DROP FUNCTION IF EXISTS booking.svc_switch_order_to_online_payment(bigint, text, text, text, boolean);
