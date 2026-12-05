-- booking_382: _order_mp_inflight tunnistaa myös Montonion last_state = initiating (sama kuin _montonio_wait_until).
-- booking_381: wait_until hyväksyi initiating, mutta inflight ei. Jos last_state on initiating ja pito on jo vanhentunut,
--   _checkout_extend_hold voi pidentää pitoa, mutta expire_holds voi silti perua tilauksen.
-- initiating on oikea tila: montonio_payment_prepare asettaa sen, edge (montonio-start) kutsuu sitten Montonion APIa
--   ja montonio_payment_event vaihtaa tilan CREATED tai create_failed. Tuotannossa 90 pv: 384 initiating-tapahtumaa,
--   kaikki vaihtuivat CREATED-tilaan 0,17–4,9 s:ssa; yhtään ei jäänyt pysyvästi initiating-tilaan. Tila voi silti jäädä,
--   jos edge kaatuu prepare-kutsun jälkeen (prepare itse estää uuden yrityksen 2 minuutiksi, kun tila on initiating).
-- Muutos: vain _order_mp_inflight (lisätään 'initiating' tilalistaan). Muut booking_381-funktiot ennallaan.
-- Ei tauluja, asetuksia, hintoja, ALV:ta, URL-osoitteita, kytkimiä eikä olemassa olevien tilausten dataa.
-- Numero 382 varattu PR:ää tehdessä; ajettu: DEV 20261205195305, PROD 20261205200933.
-- Rollback: rollbacks/20261205200933_booking_382_ROLLBACK.sql

do $pre$
declare v_got text := md5(pg_get_functiondef('booking._order_mp_inflight(bigint)'::regprocedure));
begin
  if v_got is distinct from 'c40fd1e726559b0f2ce033490ae8b423' then
    raise exception 'booking_382: _order_mp_inflight ei ole booking_381-versio (md5 %). Ei muutoksia.', v_got;
  end if;
end $pre$;

CREATE OR REPLACE FUNCTION booking._order_mp_inflight(p_order bigint)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from booking.payments p
     where p.order_id = p_order and p.status = 'pending' and p.provider_ref is not null
       and (
         (p.provider = 'mobilepay'
           and coalesce(p.raw #>> '{mobilepay,last_state}', 'CREATED') in ('CREATED', 'AUTHORIZED')
           and coalesce(nullif(p.raw #>> '{mobilepay,attempt_started_at}', '')::timestamptz, p.created_at)
               > now() - make_interval(mins => booking._checkout_cfg_int('checkout_mobilepay_grace_minutes', 15, 0, 60)))
         or
         -- booking_382: myös initiating (prepare-vaihe ennen CREATED-ilmoitusta), sama ikkuna kuin _montonio_wait_until
         (p.provider = 'montonio'
           and coalesce(p.raw ->> 'last_state', 'CREATED') in ('initiating', 'CREATED', 'PENDING', 'AUTHORIZED')
           and now() < least(coalesce(p.link_expires_at, 'infinity'::timestamptz),
                             coalesce(nullif(p.raw ->> 'attempt_started_at', '')::timestamptz, p.created_at) + interval '60 minutes'))
       ))
$function$;
