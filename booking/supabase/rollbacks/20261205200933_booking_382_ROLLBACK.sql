-- Rollback booking_382: palauttaa booking_381-version funktiosta _order_mp_inflight (def-md5 c40fd1e726559b0f2ce033490ae8b423).
set local lock_timeout = '5s';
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
         -- booking_381: Montonio-maksu (esim. verkkopankki PENDING) on kesken maksurivin voimassaolon loppuun, enintään aloitus + 60 min
         (p.provider = 'montonio'
           and coalesce(p.raw ->> 'last_state', 'CREATED') in ('CREATED', 'PENDING', 'AUTHORIZED')
           and now() < least(coalesce(p.link_expires_at, 'infinity'::timestamptz),
                             coalesce(nullif(p.raw ->> 'attempt_started_at', '')::timestamptz, p.created_at) + interval '60 minutes'))
       ))
$function$;
