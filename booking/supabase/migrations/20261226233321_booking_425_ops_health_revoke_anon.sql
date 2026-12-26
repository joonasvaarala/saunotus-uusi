-- booking_427 (DEV) / booking_425 (tuotanto): ops_health_revoke_anon
-- SEC-01 jatko: public.ops_health() pois anon-roolilta. Varmistaja-valvonta käyttää nyt
-- public.ops_health_monitor()-funktiota ja omaa valvontatunnistetta (otsake x-ops-monitor-token).
-- service_role säilyttää oikeuden.
revoke all on function public.ops_health() from public, anon, authenticated;
grant execute on function public.ops_health() to service_role;
