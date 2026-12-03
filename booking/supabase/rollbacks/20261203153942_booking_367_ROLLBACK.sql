-- ROLLBACK booking_367_opening_hours_overrides_split
-- Palauttaa _sessions-funktion (runko _sessions_base_367 sellaisenaan) ja poistaa booking_367:n funktiot, triggerin, taulun ja rajoitteet.
-- HUOM: ajetaan vain, jos session_overrides-taulussa ei ole rivejä eikä kind = 'extra' -vuoroja (muuten tarkistus keskeyttää).
-- admin_schedule_rule_split-toiminnolla jo tehdyt jaot (uudet säännöt ja siirretyt varaukset) ovat tavallisia sääntöjä ja jäävät voimaan.
set local lock_timeout = '5s';
do $$
begin
  if exists (select 1 from booking.session_overrides) then raise exception 'session_overrides ei ole tyhjä: poista poikkeukset ensin'; end if;
  if exists (select 1 from booking.schedule_rules where kind = 'extra') then raise exception 'kind = extra -vuoroja on: poista ne ensin'; end if;
end $$;

drop function booking.admin_opening_hours_overview(date, integer);
drop function booking.admin_schedule_rule_split(bigint, date, date, jsonb, boolean);
drop function booking.admin_extra_session_cancel(bigint);
drop function booking.admin_extra_session_create(bigint, date, jsonb, boolean);
drop function booking.admin_session_override_set(bigint[], date, boolean, integer, text, boolean);
drop function booking._oh_session_reservations(bigint, date);
drop function booking._oh_rule_json(booking.schedule_rules);
drop function booking._oh_rule_price_json(booking.schedule_rules);
drop function booking._oh_variant_covers(bigint, date, date);
drop function booking._oh_apply_patch(booking.schedule_rules, jsonb, text[]);
drop function booking._oh_rule_session_on(booking.schedule_rules, date);
drop function booking._oh_today();

alter table booking.schedule_rules drop constraint schedule_rules_extra_shape;
alter table booking.schedule_rules drop constraint schedule_rules_kind_check;
alter table booking.schedule_rules add constraint schedule_rules_kind_check check (kind = any (array['regular'::text, 'event'::text]));

drop trigger reservations_session_override on booking.reservations;
drop function booking._session_override_guard();

drop function booking._sessions(date, date, bigint, boolean);
alter function booking._sessions_base_367(date, date, bigint, boolean) rename to _sessions;
revoke all on function booking._sessions(date, date, bigint, boolean) from public, anon, authenticated;
grant execute on function booking._sessions(date, date, bigint, boolean) to service_role;

drop function booking._session_override_booked(bigint, timestamptz, bigint);
drop table booking.session_overrides;
