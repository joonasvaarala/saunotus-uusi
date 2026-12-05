-- booking_380 rollback: poistaa vain svc_reopen_voucher_claim. Ei muita objektimuutoksia.
drop function if exists booking.svc_reopen_voucher_claim(bigint, text, text, text, boolean, text);
