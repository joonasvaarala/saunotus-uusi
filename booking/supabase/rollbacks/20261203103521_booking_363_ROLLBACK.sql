-- booking_363 ROLLBACK: poistaa vain uuden funktion (ei dataa). Funktiolla jo tehdyt hinnanmuutokset jäävät (audit_log SVC_ADJUST_REDEEMED_VOUCHER_ORDER_PRICE).
set local lock_timeout = '5s';
drop function if exists booking.svc_adjust_redeemed_voucher_order_price(bigint, numeric, text, text, bigint, bigint, text);
