-- booking_389 rollback: poistaa vain uuden svc-funktion.
DROP FUNCTION IF EXISTS booking.svc_add_partner_claim_paid_order(bigint, text, text, numeric, boolean, text, text, text, bigint, text, boolean);
