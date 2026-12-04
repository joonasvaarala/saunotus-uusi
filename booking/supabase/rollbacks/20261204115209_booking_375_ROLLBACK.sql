-- booking_375 rollback: poistaa vain uuden funktion. Funktiolla luodut rivit (Johku-maksurivi, erotustilaus, linkki) jäävät; ne poistetaan tarvittaessa käsin.
drop function if exists booking.svc_johku_move_booking(bigint, bigint, bigint, date, text, text, numeric, integer);
