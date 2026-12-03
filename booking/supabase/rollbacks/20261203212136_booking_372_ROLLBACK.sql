-- Rollback booking_372: poistaa Koulutukset-yhteenvedon lukufunktion. Ei dataa, ei muita muutoksia.
drop function if exists booking.admin_training_overview(boolean, bigint, text);
notify pgrst, 'reload schema';
