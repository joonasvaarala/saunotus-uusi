-- t382: booking_382 — last_state initiating on kesken (_order_mp_inflight = _montonio_wait_until).
-- LOCAL ONLY – EI DEV/PROD. Ajetaan booking_381 + booking_382 jälkeen. Yksi DO-lohko; lopun poikkeus kumoaa kaiken.
set local lock_timeout = '3s';
set local statement_timeout = '90s';
create temp table t382_r(ok boolean, label text) on commit drop;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t382_r values (coalesce(p_ok, false), p_label) $$;
create function pg_temp.mk(p_start timestamptz, p_email text) returns jsonb language sql as $$
  select booking.public_create_treatment_booking(11, p_start, 2, 'Testi Asiakas', p_email, '+358401234567', false, 'fi', null, 'private', null, null) $$;
create function pg_temp.oid(p_tok uuid) returns bigint language sql as $$ select id from booking.orders where public_token = p_tok $$;
create function pg_temp.age(p_order bigint, p_min int) returns void language plpgsql as $$
declare d interval := make_interval(mins => p_min);
begin
  perform set_config('session_replication_role', 'replica', true);
  update booking.orders set created_at = created_at - d where id = p_order;
  update booking.payments set created_at = created_at - d, link_expires_at = link_expires_at - d,
         raw = case when raw ? 'attempt_started_at' then raw || jsonb_build_object('attempt_started_at', ((raw ->> 'attempt_started_at')::timestamptz - d)::text) else raw end
   where order_id = p_order;
  update booking.reservations set hold_expires_at = hold_expires_at - d where order_id = p_order and hold_expires_at is not null;
  perform set_config('session_replication_role', 'origin', true);
end $$;

do $t$
declare
  r jsonb; tok uuid; o bigint; a1 text; amt numeric; v_slots timestamptz[]; r_s record; v_wait timestamptz;
begin
  update booking.settings set value = '"hold_until_paid"'::jsonb where key = 'public_payment_mode';
  insert into booking.integration_config(key, mode, settings) values ('montonio', 'test', '{"approved_by":"t382"}'::jsonb)
    on conflict (key) do update set mode = 'test', settings = coalesce(booking.integration_config.settings, '{}'::jsonb) || '{"approved_by":"t382"}'::jsonb;
  for r_s in select q.starts_at from (
      select * from booking.public_treatment_availability(11, current_date + 3, current_date + 16, 2)
      union all select * from booking.public_treatment_availability(11, current_date + 17, current_date + 30, 2)) q
     where q.status = 'available' order by q.starts_at loop
    if v_slots is null or r_s.starts_at >= v_slots[cardinality(v_slots)] + interval '5 hours' then v_slots := array_append(v_slots, r_s.starts_at); end if;
  end loop;
  if v_slots is null or cardinality(v_slots) < 3 then raise exception 'TESTRESULT_ABORT vapaita hoitoaikoja %', coalesce(cardinality(v_slots), 0); end if;

  perform pg_temp.ck(md5(pg_get_functiondef('booking._order_mp_inflight(bigint)'::regprocedure)) = '1814ee30bc2bef4366197d1e5ae21ef8'
                 and pg_get_functiondef('booking._order_mp_inflight(bigint)'::regprocedure) like '%initiating%'
                 and pg_get_functiondef('booking._montonio_wait_until(bigint)'::regprocedure) like '%initiating%'
                 and md5(pg_get_functiondef('booking._montonio_wait_until(bigint)'::regprocedure)) = '80a5e3591a480aa2af092e23e7c102fa',
                 'S1 inflight md5 booking_382, molemmissa initiating, wait_until ennallaan');
  perform pg_temp.ck((select prosecdef and proconfig = array['search_path=""'] and not has_function_privilege('anon', oid, 'execute')
                        and not has_function_privilege('authenticated', oid, 'execute')
                      from pg_proc where oid = 'booking._order_mp_inflight(bigint)'::regprocedure), 'S2 SECURITY DEFINER, tyhjä search_path, ei anon/authenticated');

  -- A) prepare jättää last_state = initiating (ei CREATED-ilmoitusta) → maksu on kesken, pitoa ei peruta vaikka hold olisi jo vanha
  r := pg_temp.mk(v_slots[1], 'a@t382.example'); tok := (r ->> 'token')::uuid; o := pg_temp.oid(tok);
  r := booking.montonio_payment_prepare(tok, null, 'paymentInitiation');
  a1 := r ->> 'order_number'; amt := (r ->> 'amount')::numeric;
  perform pg_temp.ck((r ->> 'ok')::boolean and (select raw ->> 'last_state' from booking.payments where provider_ref = a1) = 'initiating',
                 'A0 prepare: last_state initiating ' || coalesce(r ->> 'code', ''));
  perform pg_temp.ck(booking._order_mp_inflight(o) and booking._montonio_wait_until(o) is not null and booking._montonio_wait_until(o) > now(),
                 'A1 initiating on kesken sekä inflight- että wait_until-funktiossa');
  update booking.reservations set hold_expires_at = now() - interval '1 minute' where order_id = o;
  perform booking.expire_holds();
  perform pg_temp.ck((select status from booking.orders where id = o) = 'pending' and (select status from booking.reservations where order_id = o) = 'pending',
                 'A2 vanhentunut pito + initiating: expire_holds ei peri');

  -- B) 61 min initiating-tilassa (ei Montonio-ilmoitusta) → ikkuna umpeutuu, pito voidaan periä
  perform pg_temp.age(o, 61);
  perform pg_temp.ck(not booking._order_mp_inflight(o) and (booking._montonio_wait_until(o) is null or booking._montonio_wait_until(o) <= now()),
                 'B1 61 min initiating: ei enää kesken');
  perform booking.expire_holds();
  perform pg_temp.ck((select status from booking.orders where id = o) = 'cancelled' and (select cancel_reason from booking.reservations where order_id = o) = 'hold_expired',
                 'B2 voimassaolon jälkeen peruttu');

  -- C) CREATED ennallaan (booking_381)
  r := pg_temp.mk(v_slots[2], 'c@t382.example'); tok := (r ->> 'token')::uuid; o := pg_temp.oid(tok);
  r := booking.montonio_payment_prepare(tok, null, 'paymentInitiation');
  a1 := r ->> 'order_number';
  perform booking.montonio_payment_event(a1, 'CREATED', 'https://pay.montonio.com/t382c', '00000000-0000-4000-8000-000000000382', null);
  update booking.reservations set hold_expires_at = now() - interval '1 minute' where order_id = o;
  perform pg_temp.ck(booking._order_mp_inflight(o), 'C1 CREATED on yhä kesken');
  perform booking.expire_holds();
  perform pg_temp.ck((select status from booking.orders where id = o) = 'pending', 'C2 CREATED: tilausta ei peruta');

  -- M) MobilePay ennallaan
  r := pg_temp.mk(v_slots[3], 'm@t382.example'); o := pg_temp.oid((r ->> 'token')::uuid);
  insert into booking.payments(order_id, method, provider, provider_ref, status, amount, raw)
  values (o, 'mobilepay', 'mobilepay', 't382-mp', 'pending', 1, jsonb_build_object('mobilepay', jsonb_build_object('last_state', 'CREATED', 'attempt_started_at', (now() - interval '16 minutes')::text)));
  perform pg_temp.ck(not booking._order_mp_inflight(o), 'M1 MobilePay 16 min: ei kesken');
  update booking.payments set raw = jsonb_build_object('mobilepay', jsonb_build_object('last_state', 'CREATED', 'attempt_started_at', (now() - interval '10 minutes')::text)) where provider_ref = 't382-mp';
  perform pg_temp.ck(booking._order_mp_inflight(o), 'M2 MobilePay 10 min: kesken');

  raise exception 'TESTRESULT pass=% fail=% :: %',
    (select count(*) from t382_r where ok), (select count(*) from t382_r where not ok),
    coalesce((select string_agg(label, ' | ') from t382_r where not ok), 'ALL OK');
end $t$;
