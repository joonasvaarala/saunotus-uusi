-- booking_377 rollback: poistaa vain svc_create_partner_gift_card_batch-funktion.
-- Funktion luomia tilauksia, kortteja ja laskuja EI poisteta (kortit/lasku vain hyvityslaskulla ja korttien deaktivoinnilla).
-- Kiitoskauppa Oy -laskutusasiakasrivi jätetään (voi poistaa käsin, jos ei viittauksia): delete from booking.invoice_customers where business_id = '2933183-1' and not exists (select 1 from booking.invoices i where i.customer_id = invoice_customers.id);
drop function if exists booking.svc_create_partner_gift_card_batch(text, text, integer, text, text, text, text, text, text, text, numeric, numeric, numeric, text, integer, text, text);
