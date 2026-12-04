-- booking_376 rollback: poistaa vain svc_add_partner_claims-funktion (data pysyy; funktion luomia claimeja/maksuja ei poisteta)
drop function if exists booking.svc_add_partner_claims(bigint, jsonb, numeric, text, text, bigint, bigint, text);
