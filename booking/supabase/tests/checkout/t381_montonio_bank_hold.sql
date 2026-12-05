-- t381: booking_381 Montonio-verkkomaksu kesken → kassapito ei vanhene; epäonnistuminen vapauttaa; myöhästynyt maksu palauttaa tilauksen.
-- LOCAL ONLY – EI DEV/PROD. Ajetaan migraation JÄLKEEN. Yksi DO-lohko; lopun tahallinen poikkeus kumoaa kaiken. Tulos: TESTRESULT pass=… fail=…
-- Aika simuloidaan siirtämällä tilauksen, maksun ja pidon aikaleimoja taaksepäin (now() ei muutu transaktiossa).
set local lock_timeout = '3s';
set local statement_timeout = '120s';
create temp table t381_r(ok boolean, label text) on commit drop;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t381_r values (coalesce(p_ok, false), p_label) $$;
create function pg_temp.mk(p_start timestamptz, p_email text) returns jsonb language sql as $$
  select booking.public_create_treatment_booking(11, p_start, 2, 'Testi Asiakas', p_email, '+358401234567', false, 'fi', null, 'private', null, null) $$;
create function pg_temp.oid(p_tok uuid) returns bigint language sql as $$ select id from booking.orders where public_token = p_tok $$;
-- siirtää tilauksen ja sen maksujen / pidon aikaleimat p_min minuuttia taaksepäin (kuin aikaa olisi kulunut)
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
create function pg_temp.mails(p_o bigint, p_kind text) returns int language sql as $$
  select count(*)::int from booking.email_outbox where order_id = p_o and kind = p_kind and status in ('pending', 'sending', 'sent', 'dry_run') $$;

do $t$
declare
  r jsonb; tok uuid; o bigint; ono bigint; pid bigint; gpid bigint; a1 text; amt numeric; g1 bigint; g2 bigint; v_bal numeric; v_hold timestamptz;
  v_slots timestamptz[]; r_s record; v_cr timestamptz; o2 bigint;
begin
  update booking.settings set value = '"hold_until_paid"'::jsonb where key = 'public_payment_mode';
  update booking.settings set value = 'true'::jsonb where key = 'gift_cards.redeem_enabled';
  insert into booking.integration_config(key, mode, settings) values ('montonio', 'test', '{"approved_by":"t381"}'::jsonb)
    on conflict (key) do update set mode = 'test', settings = coalesce(booking.integration_config.settings, '{}'::jsonb) || '{"approved_by":"t381"}'::jsonb;
  insert into booking.gift_cards(code, issuer, kind, initial_amount, balance, status, source, vat_treatment, accounting_origin, balance_verified, valid_to)
  values ('HH381TEST001', 'own', 'value', 1000, 1000, 'active', 'native', 'at_redemption', 'native', true, current_date + 100) returning id into g1;
  insert into booking.gift_cards(code, issuer, kind, initial_amount, balance, status, source, vat_treatment, accounting_origin, balance_verified, valid_to)
  values ('HH381TEST002', 'own', 'value', 10, 10, 'active', 'native', 'at_redemption', 'native', true, current_date + 100) returning id into g2;
  for r_s in select q.starts_at from (
      select * from booking.public_treatment_availability(11, current_date + 3, current_date + 16, 2)
      union all select * from booking.public_treatment_availability(11, current_date + 17, current_date + 30, 2)) q
     where q.status = 'available' order by q.starts_at loop
    if v_slots is null or r_s.starts_at >= v_slots[cardinality(v_slots)] + interval '5 hours' then v_slots := array_append(v_slots, r_s.starts_at); end if;
  end loop;
  if v_slots is null or cardinality(v_slots) < 8 then raise exception 'TESTRESULT_ABORT vapaita hoitoaikoja %', coalesce(cardinality(v_slots), 0); end if;

  -- S) rakenne
  perform pg_temp.ck(to_regprocedure('booking._montonio_wait_until(bigint)') is not null and to_regprocedure('booking._checkout_late_paid_restore(bigint)') is not null, 'S1 uudet funktiot olemassa');
  perform pg_temp.ck(case when to_regprocedure('booking._checkout_late_paid_restore(bigint)') is null or to_regprocedure('booking._montonio_wait_until(bigint)') is null then false
                 else not has_function_privilege('anon', 'booking._checkout_late_paid_restore(bigint)', 'execute')
                 and not has_function_privilege('authenticated', 'booking._checkout_late_paid_restore(bigint)', 'execute')
                 and not has_function_privilege('anon', 'booking._montonio_wait_until(bigint)', 'execute') end, 'S2 uudet funktiot eivät ole anon/authenticated-ajettavissa');
  perform pg_temp.ck((select count(*) = 4 and bool_and(prosecdef and proconfig = array['search_path=""']) from pg_proc where oid in (to_regprocedure('booking._montonio_wait_until(bigint)'), to_regprocedure('booking._checkout_late_paid_restore(bigint)'), 'booking.payment_mark_failed(text,text,text,jsonb)'::regprocedure, 'booking.payment_mark_paid(text,text,numeric,jsonb)'::regprocedure)), 'S3 SECURITY DEFINER + tyhjä search_path');
  perform pg_temp.ck(has_function_privilege('service_role', 'booking.payment_mark_paid(text,text,numeric,jsonb)', 'execute') and not has_function_privilege('anon', 'booking.payment_mark_paid(text,text,numeric,jsonb)', 'execute')
                 and has_function_privilege('service_role', 'booking.payment_mark_failed(text,text,text,jsonb)', 'execute') and not has_function_privilege('anon', 'booking.payment_mark_failed(text,text,text,jsonb)', 'execute'), 'S4 ACL ennallaan');

  -- A) 15573-tapaus: lahjakortti + verkkopankki, maksu PENDING 17 min → ei peruta
  r := pg_temp.mk(v_slots[1], 'a@t381.example'); tok := (r ->> 'token')::uuid; o := pg_temp.oid(tok);
  r := booking.public_apply_gift_card(tok, 'HH381TEST001', 58);
  perform pg_temp.ck((r ->> 'ok')::boolean, 'A0 lahjakortti 58 € (' || coalesce(r ->> 'code', '') || ')');
  r := booking.montonio_payment_prepare(tok, null, 'paymentInitiation');
  a1 := r ->> 'order_number'; amt := (r ->> 'amount')::numeric; pid := (r ->> 'payment_id')::bigint;
  perform pg_temp.ck((r ->> 'ok')::boolean and amt > 0, 'A1 verkkopankki aloitettu ' || coalesce(r ->> 'code', '') || ' ' || amt);
  perform booking.montonio_payment_event(a1, 'CREATED', 'https://pay.montonio.com/t381a', '00000000-0000-4000-8000-000000000381', '{"method":"paymentInitiation"}'::jsonb);
  select hold_expires_at into v_hold from booking.reservations where order_id = o;
  perform pg_temp.ck(v_hold >= now() + interval '59 minutes' and v_hold <= (select least(link_expires_at, now() + interval '60 minutes') from booking.payments where id = pid) + interval '1 second',
                 'A2 CREATED: pito jatkuu maksun voimassaolon loppuun (~60 min) ' || v_hold::text);
  perform booking.montonio_payment_apply(a1, 'pending', null, '{"paymentStatus":"PENDING"}'::jsonb);
  -- 17 min kulunut ja pito vanhalla tavalla (aloitus + 15 min) jo ohi → ei peruta, koska maksu on kesken
  perform pg_temp.age(o, 17);
  update booking.reservations set hold_expires_at = now() - interval '1 minute' where order_id = o;
  perform pg_temp.ck(booking._order_mp_inflight(o), 'A3 PENDING-maksu 17 min jälkeen on yhä kesken');
  perform booking.expire_holds();
  perform pg_temp.ck((select status from booking.orders where id = o) = 'pending' and (select status from booking.reservations where order_id = o) = 'pending', 'A4 tilausta ja varausta ei peruttu kesken maksun');
  perform pg_temp.ck((select status from booking.payments where order_id = o and method = 'gift_card') = 'paid' and pg_temp.mails(o, 'unpaid_booking_cancelled') = 0, 'A5 lahjakortti yhä tilauksella, ei peruutusviestiä');
  -- maksu onnistuu 20 min kohdalla → vahvistuu
  r := booking.montonio_payment_apply(a1, 'paid', amt, '{"paymentStatus":"PAID"}'::jsonb);
  perform pg_temp.ck((select status = 'confirmed' and payment_status = 'paid' from booking.orders where id = o) and (select status from booking.reservations where order_id = o) = 'confirmed', 'A6 maksu perille → confirmed + paid ' || left(r::text, 80));

  -- B) maksu ei valmistu: voimassaolo (60 min) loppuu → peruutus ja lahjakortti palautuu
  select balance into v_bal from booking.gift_cards where id = g1;
  r := pg_temp.mk(v_slots[2], 'b@t381.example'); tok := (r ->> 'token')::uuid; o := pg_temp.oid(tok);
  select order_no into ono from booking.orders where id = o;
  r := booking.public_apply_gift_card(tok, 'HH381TEST001', 58);
  r := booking.montonio_payment_prepare(tok, null, 'paymentInitiation');
  a1 := r ->> 'order_number'; amt := (r ->> 'amount')::numeric; pid := (r ->> 'payment_id')::bigint;
  perform booking.montonio_payment_event(a1, 'CREATED', 'https://pay.montonio.com/t381b', '00000000-0000-4000-8000-000000000382', '{"method":"paymentInitiation"}'::jsonb);
  perform pg_temp.age(o, 61);
  perform pg_temp.ck(not booking._order_mp_inflight(o), 'B1 61 min jälkeen maksu ei ole enää kesken');
  perform booking.expire_holds();
  perform pg_temp.ck((select status from booking.orders where id = o) = 'cancelled' and (select cancel_reason from booking.reservations where order_id = o) = 'hold_expired', 'B2 voimassaolon jälkeen peruttu (hold_expired)');
  perform pg_temp.ck((select balance from booking.gift_cards where id = g1) = v_bal and (select status from booking.payments where order_id = o and method = 'gift_card') = 'cancelled', 'B3 lahjakortin osuus palautettu');
  perform pg_temp.ck(pg_temp.mails(o, 'unpaid_booking_cancelled') = 1, 'B4 peruutusviesti jonossa kerran');
  -- fixture: automaattinen arkistointi (auto:expired_unpaid) samoin kentin kuin expired_web_orders_archive_sweep tuotannossa ~2 min myöhemmin
  update booking.reservations set hidden_at = now(), hidden_reason = 'expired_unpaid_auto' where order_id = o;
  update booking.orders set archived_at = now(), archived_by = null, archive_reason = 'auto:expired_unpaid' where id = o;
  perform pg_temp.ck((select archived_at is not null and archive_reason = 'auto:expired_unpaid' from booking.orders where id = o), 'B5 tilaus arkistoitu auto:expired_unpaid');

  -- D) myöhästynyt PAID samalle tilaukselle → tilaus palautuu ja vahvistuu, lahjakortti veloitetaan uudelleen
  update booking.email_outbox set status = 'pending' where order_id = o and kind = 'unpaid_booking_cancelled';
  r := booking.montonio_payment_apply(a1, 'paid', amt, '{"paymentStatus":"PAID"}'::jsonb);
  perform pg_temp.ck(coalesce((r ->> 'ok')::boolean, false) and r -> 'order_cancelled' is null and r -> 'needs_manual_review' is null, 'D1 myöhästynyt maksu: normaali tulos ' || left(r::text, 120));
  perform pg_temp.ck((select status = 'confirmed' and payment_status = 'paid' and cancelled_at is null and archived_at is null and archive_reason is null from booking.orders where id = o), 'D2 tilaus confirmed + paid, ei arkistoitu');
  perform pg_temp.ck((select bool_and(status = 'confirmed' and cancel_reason is null and hidden_at is null and hold_expires_at is null) from booking.reservations where order_id = o), 'D3 varaus confirmed, piilotus purettu');
  perform pg_temp.ck((select balance from booking.gift_cards where id = g1) = v_bal - 58 and (select status from booking.payments where order_id = o and method = 'gift_card') = 'paid', 'D4 lahjakortti veloitettu uudelleen (58 €)');
  perform pg_temp.ck((select status from booking.payments where id = pid) = 'paid', 'D5 verkkomaksu paid');
  perform pg_temp.ck(exists (select 1 from booking.audit_log where action = 'LATE_PAID_ORDER_RESTORED' and row_pk = o::text)
                 and not exists (select 1 from booking.audit_log where action = 'LATE_PAID_CANCELLED_ORDER' and row_pk = pid::text)
                 and (select internal_note from booking.orders where id = o) like '%MYÖHÄSTYNYT VERKKOMAKSU%'
                 and (select internal_note from booking.orders where id = o) not like '%PERUTULLE%', 'D6 audit LATE_PAID_ORDER_RESTORED + sisäinen merkintä, ei booking_263-merkintää');
  perform pg_temp.ck(pg_temp.mails(o, 'order_confirmation') = 1 and (select status from booking.email_outbox where order_id = o and kind = 'unpaid_booking_cancelled') = 'skipped', 'D7 vahvistus jonossa, lähettämätön peruutusviesti skipped');
  perform booking.expired_web_orders_archive_sweep(200);
  perform pg_temp.ck(not exists (select 1 from booking.notifications_outbox where topic = 'late_paid_archived' and ref_id = pid) and (select archived_at from booking.orders where id = o) is null, 'D8 sweep ei arkistoi uudelleen eikä hälytä');
  r := booking.montonio_payment_apply(a1, 'paid', amt, '{"paymentStatus":"PAID"}'::jsonb);
  perform pg_temp.ck((r ->> 'already')::boolean and (select balance from booking.gift_cards where id = g1) = v_bal - 58, 'D9 toistettu ilmoitus ei kirjaa uudelleen');

  -- E) myöhästynyt maksu, mutta aika on jo varattu toiselle → ei palautusta, booking_263 kuten ennen, kortti ennallaan
  select balance into v_bal from booking.gift_cards where id = g1;
  r := pg_temp.mk(v_slots[3], 'e@t381.example'); tok := (r ->> 'token')::uuid; o := pg_temp.oid(tok);
  r := booking.public_apply_gift_card(tok, 'HH381TEST001', 58);
  r := booking.montonio_payment_prepare(tok, null, 'paymentInitiation');
  a1 := r ->> 'order_number'; amt := (r ->> 'amount')::numeric; pid := (r ->> 'payment_id')::bigint;
  perform booking.montonio_payment_event(a1, 'CREATED', 'https://pay.montonio.com/t381e', '00000000-0000-4000-8000-000000000383', null);
  perform pg_temp.age(o, 61);
  perform booking.expire_holds();
  r := pg_temp.mk(v_slots[3], 'e2@t381.example'); o2 := pg_temp.oid((r ->> 'token')::uuid);
  perform pg_temp.ck((r ->> 'ok')::boolean, 'E0 toinen asiakas varasi vapautuneen ajan');
  r := booking.montonio_payment_apply(a1, 'paid', amt, '{"paymentStatus":"PAID"}'::jsonb);
  perform pg_temp.ck((r ->> 'order_cancelled')::boolean and (r ->> 'needs_manual_review')::boolean and (select status from booking.orders where id = o) = 'cancelled', 'E1 aika varattu: tilaus pysyy peruttuna ' || left(r::text, 100));
  perform pg_temp.ck((select balance from booking.gift_cards where id = g1) = v_bal and (select status from booking.payments where order_id = o and method = 'gift_card') = 'cancelled'
                 and (select status from booking.reservations where order_id = o) = 'cancelled', 'E2 palautus peruttu kokonaan: kortti, korttimaksu ja varaus ennallaan');
  perform pg_temp.ck((select internal_note from booking.orders where id = o) like '%MAKSU PERUTULLE TILAUKSELLE%'
                 and exists (select 1 from booking.audit_log where action = 'LATE_PAID_RESTORE_SKIPPED' and row_pk = o::text)
                 and (select status from booking.payments where id = pid) = 'paid', 'E3 maksu kirjattu, booking_263-merkintä + LATE_PAID_RESTORE_SKIPPED');
  perform pg_temp.ck((select status from booking.reservations where order_id = o2) = 'pending', 'E4 toisen asiakkaan varaus ennallaan');

  -- F) myöhästynyt maksu, mutta lahjakortin saldo käytetty muualla → ei palautusta
  r := pg_temp.mk(v_slots[4], 'f@t381.example'); tok := (r ->> 'token')::uuid; o := pg_temp.oid(tok);
  r := booking.public_apply_gift_card(tok, 'HH381TEST002', 10);
  perform pg_temp.ck((r ->> 'ok')::boolean, 'F0 pieni kortti 10 € ' || coalesce(r ->> 'code', ''));
  r := booking.montonio_payment_prepare(tok, null, 'paymentInitiation');
  a1 := r ->> 'order_number'; amt := (r ->> 'amount')::numeric;
  perform booking.montonio_payment_event(a1, 'CREATED', 'https://pay.montonio.com/t381f', '00000000-0000-4000-8000-000000000384', null);
  perform pg_temp.age(o, 61);
  perform booking.expire_holds();
  perform pg_temp.ck((select balance from booking.gift_cards where id = g2) = 10, 'F1 kortin saldo palautui');
  perform booking._gc_apply(g2, -5, 'redemption', null, null, 't381 muu käyttö');
  r := booking.montonio_payment_apply(a1, 'paid', amt, '{"paymentStatus":"PAID"}'::jsonb);
  perform pg_temp.ck((r ->> 'order_cancelled')::boolean and (select status from booking.orders where id = o) = 'cancelled' and (select balance from booking.gift_cards where id = g2) = 5,
                 'F2 saldo ei riitä: tilaus pysyy peruttuna, kortti ennallaan ' || left(r::text, 80));

  -- G) asiakkaan / henkilökunnan peruma tilaus ei palaudu (vain hold_expired)
  r := pg_temp.mk(v_slots[5], 'g@t381.example'); tok := (r ->> 'token')::uuid; o := pg_temp.oid(tok);
  select order_no into ono from booking.orders where id = o;
  r := booking.montonio_payment_prepare(tok, null, 'paymentInitiation');
  a1 := r ->> 'order_number'; amt := (r ->> 'amount')::numeric;
  perform booking.montonio_payment_event(a1, 'CREATED', 'https://pay.montonio.com/t381g', '00000000-0000-4000-8000-000000000385', null);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform booking.svc_cancel_reservation(ono, 't381 g peruttu');
  perform set_config('request.jwt.claims', '', true);
  r := booking.montonio_payment_apply(a1, 'paid', amt, '{"paymentStatus":"PAID"}'::jsonb);
  perform pg_temp.ck((r ->> 'order_cancelled')::boolean and (select status from booking.orders where id = o) = 'cancelled', 'G1 käsin peruttu pysyy peruttuna ' || left(r::text, 80));

  -- H) maksu oikeasti epäonnistuu (ABANDONED/VOIDED) → pidennetty pito lyhenee, lahjakortti vapautuu
  select balance into v_bal from booking.gift_cards where id = g1;
  r := pg_temp.mk(v_slots[6], 'h@t381.example'); tok := (r ->> 'token')::uuid; o := pg_temp.oid(tok);
  r := booking.public_apply_gift_card(tok, 'HH381TEST001', 58);
  r := booking.montonio_payment_prepare(tok, null, 'paymentInitiation');
  a1 := r ->> 'order_number'; pid := (r ->> 'payment_id')::bigint;
  perform booking.montonio_payment_event(a1, 'CREATED', 'https://pay.montonio.com/t381h', '00000000-0000-4000-8000-000000000386', null);
  perform pg_temp.age(o, 20);
  select hold_expires_at into v_hold from booking.reservations where order_id = o;
  perform pg_temp.ck(v_hold > now() + interval '30 minutes', 'H0 pito pidennetty ennen epäonnistumista ' || v_hold::text);
  r := booking.montonio_payment_apply(a1, 'cancelled', null, '{"paymentStatus":"ABANDONED"}'::jsonb);
  select hold_expires_at into v_hold from booking.reservations where order_id = o;
  perform pg_temp.ck((select status from booking.payments where id = pid) = 'cancelled' and not booking._order_mp_inflight(o), 'H1 maksu cancelled, ei enää kesken ' || left(r::text, 80));
  perform pg_temp.ck(v_hold <= now() + interval '5 minutes' + interval '1 second' and v_hold > now(), 'H2 pito lyhentyi (nyt + 5 min uutta yritystä varten) ' || v_hold::text);
  update booking.reservations set hold_expires_at = now() - interval '1 minute' where order_id = o;
  perform booking.expire_holds();
  perform pg_temp.ck((select status from booking.orders where id = o) = 'cancelled' and (select balance from booking.gift_cards where id = g1) = v_bal, 'H3 pidon päättyessä peruttu ja lahjakortti vapautunut');
  -- H4: tuore tilaus (alle 15 min), epäonnistuminen ei lyhennä alle normaalin 15 min pidon
  r := pg_temp.mk(v_slots[7], 'h4@t381.example'); tok := (r ->> 'token')::uuid; o := pg_temp.oid(tok);
  select created_at into v_cr from booking.orders where id = o;
  r := booking.montonio_payment_prepare(tok, null, 'paymentInitiation');
  a1 := r ->> 'order_number';
  perform booking.montonio_payment_event(a1, 'CREATED', 'https://pay.montonio.com/t381h4', '00000000-0000-4000-8000-000000000387', null);
  perform booking.montonio_payment_apply(a1, 'failed', null, '{"paymentStatus":"VOIDED"}'::jsonb);
  perform pg_temp.ck((select hold_expires_at from booking.reservations where order_id = o) >= v_cr + make_interval(mins => booking._checkout_hold_minutes()) - interval '1 second', 'H4 normaali 15 min pito säilyy');

  -- M) MobilePay-ikkuna ennallaan (15 min)
  r := pg_temp.mk(v_slots[8], 'm@t381.example'); o := pg_temp.oid((r ->> 'token')::uuid);
  insert into booking.payments(order_id, method, provider, provider_ref, status, amount, raw)
  values (o, 'mobilepay', 'mobilepay', 't381-mp', 'pending', 1, jsonb_build_object('mobilepay', jsonb_build_object('last_state', 'CREATED', 'attempt_started_at', (now() - interval '16 minutes')::text)));
  perform pg_temp.ck(not booking._order_mp_inflight(o), 'M1 MobilePay 16 min: ei kesken (ennallaan)');
  update booking.payments set raw = jsonb_build_object('mobilepay', jsonb_build_object('last_state', 'CREATED', 'attempt_started_at', (now() - interval '10 minutes')::text)) where provider_ref = 't381-mp';
  perform pg_temp.ck(booking._order_mp_inflight(o), 'M2 MobilePay 10 min: kesken (ennallaan)');

  raise exception 'TESTRESULT pass=% fail=% :: %',
    (select count(*) from t381_r where ok), (select count(*) from t381_r where not ok),
    coalesce((select string_agg(label, ' | ') from t381_r where not ok), 'ALL OK');
end $t$;
