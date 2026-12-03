-- Palauttaa booking_364_site_texts_since-muutoksen: poistaa deltahaun ja indeksin. Muuta ei kosketa.
-- Selaimen live-texts-koodi sietää puuttuvan funktion (haku epäonnistuu -> sivu näyttää buildin tekstit).
drop function if exists booking.public_site_texts_since(timestamptz, text[], text);
drop index if exists booking.site_texts_published_at_idx;
