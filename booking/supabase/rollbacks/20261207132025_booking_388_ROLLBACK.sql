-- booking_388 rollback: poistaa vain uuden svc-funktion.
DROP FUNCTION IF EXISTS booking.svc_close_voucher_claim_paid_otherwise(bigint, text, text, boolean);
