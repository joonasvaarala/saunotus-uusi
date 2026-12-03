begin;
-- t368: Kalenteri ja sulut: täyttöaste (admin_capacity_range), sulun esikatselu (admin_preview_block), käsin tehdyn sulun muokkaus (admin_update_block), booking_368, 3.12.2026.
-- Vaatii migraatiot + booking_368 + fixtures/10_test_helpers.sql. Yksi transaktio; lopuksi rollback. Ei lähetä mitään, ei muuta pysyvästi mitään.
-- Ajo: psql -X -A -t -d <testikanta> -f booking/supabase/tests/t368_calendar_capacity_block_edit.sql
set local lock_timeout = '3s';
create temp table t368_r(ok boolean, label text) on commit drop;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t368_r values (coalesce(p_ok, false), p_label) $$;
create function pg_temp.as_user(p_uid uuid, p_sql text) returns jsonb language plpgsql as $$
declare v jsonb; v_det text;
begin
  if p_uid is null then perform test.anon(); else perform test.login(p_uid); end if;
  begin execute 'select (' || p_sql || ')::jsonb' into v;
  exception when others then
    get stacked diagnostics v_det = pg_exception_detail;
    v := jsonb_build_object('err', sqlstate, 'code', v_det, 'msg', sqlerrm);
  end;
  perform test.logout();
  return v;
end $$;
create function pg_temp.book(p_rule bigint, p_date date, p_persons int) returns jsonb language plpgsql as $$
declare v jsonb; v_det text;
begin
  perform test.anon(); perform test.reset_rl();
  begin v := test.pub_book(p_rule, p_date, p_persons);
  exception when others then get stacked diagnostics v_det = pg_exception_detail; v := jsonb_build_object('err', sqlstate, 'code', v_det, 'msg', sqlerrm); end;
  perform test.logout();
  return v;
end $$;
create function pg_temp.day(p_arr jsonb, p_date date) returns jsonb language sql as $$ select e from jsonb_array_elements(p_arr) e where (e ->> 'date')::date = p_date $$;
create function pg_temp.ts(p_date date, p_hm text) returns timestamptz language sql as $$ select (p_date::text || ' ' || p_hm)::timestamp at time zone 'Europe/Helsinki' $$;

do $t$
declare
  u_adm uuid := test.mk_staff('t368-admin@example.test', 'admin');
  u_mgr uuid := test.mk_staff('t368-manager@example.test', 'manager');
  u_stf uuid := test.mk_staff('t368-staff@example.test', 'staff');
  u_cus uuid := test.mk_user('t368-customer@example.test');
  r_men bigint := 1;     -- Miesten sauna ma 16–19, yleinen (shared), tila 1
  r_exc bigint := 19;    -- Oma savusaunavuoro ma–pe 16–19, yksityinen (exclusive), tila 1
  d1 date := test.next_dow(1, 7); dB date; dE date;
  v jsonb; v2 jsonb; x int; x2 int; t0 text; t1 text; t2 text; b1 bigint; b2 bigint; b3 bigint; ev bigint; evb bigint; n0 int; n1 int;
  sess jsonb; e jsonb; vd jsonb; ok boolean; s0 text; s1 text; fn text;
  d date;
begin
  dB := d1 + 14; dE := d1 + 28;
  select md5(string_agg(s::text, '|' order by s::text)) into s0 from booking._sessions(d1, d1 + 120, null, false) s;
  select md5(coalesce(string_agg(to_jsonb(b)::text, '|' order by b.id), '-')) into t0 from booking.space_blocks b;

  -- ===== A: nykyiset funktiot muuttumattomia (md5 = booking_367-tila) =====
  for fn, t1 in select * from (values
      ('admin_create_block', 'f830b27c9ddb5549f94170ff120ea9e6'), ('admin_delete_block', '6e556f049d6f4da0c25a7b4ec1ded8cc'),
      ('admin_calendar_space_blocks', 'c528362a9c5863ba897479f4eb51d353'), ('admin_day_view', '4a691b38457df692fe1903f301769d0a'),
      ('space_blocks_managed_guard', '9de6ec775af3d255868d9a0afae83726'), ('closure_blocks_outbox_trg', 'b39ba36873f52424dba3c52e0d060d7f'),
      ('_space_blocks_waitlist_trg', '00e14ac9fa0458f067e45e9584a793eb'), ('_sessions', '5f93616c60bbdc566baf00ff38e1de6a'),
      ('_sessions_base_367', '54a56575e1baad0b8bbd0ff0d8f48cae'), ('apply_closure_events', 'dd5c66ebb51e25517d75be31f1e3dfb9'),
      ('admin_closure_overview', '143402ff0d4d2ffb461c1f4f63a5cc28'), ('admin_set_closure_override', '08ce0170c745b6220cdefb65ff7e6332'),
      ('shift_offer_ensure_closure', '584e250c6df5a3ff4b8c2121d508bf0f')) f(a, b)
  loop
    perform pg_temp.ck((select md5(pg_get_functiondef(p.oid)) from pg_proc p where p.proname = fn and p.pronamespace in ('booking'::regnamespace, 'public'::regnamespace)) = t1, 'A1: ' || fn || ' ennallaan');
  end loop;
  perform pg_temp.ck((select count(*) from pg_trigger where tgrelid = 'booking.space_blocks'::regclass and not tgisinternal) = 4, 'A2: space_blocks-triggerit ennallaan (4)');
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.admin_capacity_range(date, date)', 'execute')
                 and not has_function_privilege('anon', 'booking.admin_preview_block(bigint, timestamptz, timestamptz, bigint)', 'execute')
                 and not has_function_privilege('anon', 'booking.admin_update_block(bigint, timestamptz, timestamptz, text)', 'execute')
                 and not has_function_privilege('anon', 'booking._capacity_range_core(date, date)', 'execute')
                 and not has_function_privilege('authenticated', 'booking._capacity_range_core(date, date)', 'execute'), 'A3: uudet funktiot eivät ole anonin; sisäinen laskenta ei ole authenticated-kutsuttava');

  -- ===== B: oikeudet =====
  for fn in select unnest(array[
      format('booking.admin_capacity_range(%L::date, %L::date)', d1, d1 + 6),
      format('booking.admin_preview_block(1, %L::timestamptz, %L::timestamptz, null)', pg_temp.ts(d1, '15:00'), pg_temp.ts(d1, '20:00')),
      format('booking.admin_update_block(1, %L::timestamptz, %L::timestamptz, null)', pg_temp.ts(d1, '15:00'), pg_temp.ts(d1, '20:00'))])
  loop
    v := pg_temp.as_user(null, fn);
    perform pg_temp.ck(v ->> 'err' = '42501', 'B1: anon ei voi: ' || left(fn, 40));
    v := pg_temp.as_user(u_cus, fn);
    perform pg_temp.ck(v ->> 'code' = 'forbidden', 'B2: ei-henkilökunta ei voi: ' || left(fn, 40));
  end loop;
  foreach fn in array array['booking.admin_capacity_range(null, null)'] loop null; end loop;
  v := pg_temp.as_user(u_stf, format('booking.admin_capacity_range(%L::date, %L::date)', d1, d1 + 6));
  perform pg_temp.ck(v ? 'days' and (v ->> 'can_edit')::boolean and jsonb_array_length(v -> 'days') = 7, 'B3: staff näkee täyttöasteet ja saa muokata sulkuja (blocks.manage)');
  v := pg_temp.as_user(u_stf, format('booking.admin_capacity_range(%L::date, %L::date)', d1 + 6, d1));
  perform pg_temp.ck(v ->> 'code' = 'bad_range', 'B4: käänteinen väli hylätään');
  v := pg_temp.as_user(u_stf, format('booking.admin_capacity_range(%L::date, %L::date)', d1, d1 + 100));
  perform pg_temp.ck(v ->> 'code' = 'bad_range', 'B5: yli 100 päivän väli hylätään');
  v := pg_temp.as_user(u_stf, format('booking.admin_capacity_range(%L::date, %L::date)', d1, d1 + 99));
  perform pg_temp.ck(jsonb_array_length(v -> 'days') = 100, 'B6: 100 päivän väli sallitaan');

  -- ===== C: täyttöaste = admin_day_view'n luvut =====
  perform pg_temp.book(r_men, d1, 2);
  perform pg_temp.book(r_exc, d1 + 1, 3);
  perform pg_temp.book(r_men, d1 + 7, 4);
  v := pg_temp.as_user(u_stf, format('booking.admin_capacity_range(%L::date, %L::date)', d1 - 3, d1 + 9));
  ok := true;
  for d in select generate_series(d1 - 3, d1 + 9, interval '1 day')::date loop
    vd := pg_temp.as_user(u_stf, format('booking.admin_day_view(%L::date)', d));
    e := pg_temp.day(v -> 'days', d);
    if (e ->> 'sessions')::int <> jsonb_array_length(vd -> 'sessions')
       or (e ->> 'available')::int <> (select count(*) from jsonb_array_elements(vd -> 'sessions') s where s ->> 'status' = 'available')
       or (e ->> 'full')::int <> (select count(*) from jsonb_array_elements(vd -> 'sessions') s where s ->> 'status' = 'full')
       or (e ->> 'closed')::int <> (select count(*) from jsonb_array_elements(vd -> 'sessions') s where s ->> 'status' = 'closed')
       or (e ->> 'unavailable')::int <> (select count(*) from jsonb_array_elements(vd -> 'sessions') s where s ->> 'status' = 'unavailable')
       or (e ->> 'persons')::int <> (select coalesce(sum((r ->> 'persons')::int), 0) from jsonb_array_elements(vd -> 'reservations') r where r ->> 'rule_id' is not null
                                      and exists (select 1 from jsonb_array_elements(vd -> 'sessions') s where s ->> 'rule_id' = r ->> 'rule_id' and (s ->> 'starts_at')::timestamptz = (r ->> 'starts_at')::timestamptz))
       or (e ->> 'capacity')::int < 0 or (e ->> 'booked')::int > (e ->> 'capacity')::int + (e ->> 'persons')::int
    then ok := false; raise notice 'ero päivänä %: % vs %', d, e, left(vd::text, 200); end if;
  end loop;
  perform pg_temp.ck(ok, 'C1: 13 päivää: vuorojen lukumäärät, tilat ja varatut henkilöt = admin_day_view');
  e := pg_temp.day(v -> 'days', d1);
  perform pg_temp.ck((e ->> 'persons')::int = 2 and (e ->> 'booked')::int = 2 and (e ->> 'capacity')::int > 2 and (e ->> 'fill_pct')::int = least(100, round(100.0 * 2 / (e ->> 'capacity')::int)::int), 'C2: yleinen vuoro: 2 hlö → booked 2, fill_pct laskettu kapasiteetista: ' || e::text);
  e := pg_temp.day(v -> 'days', d1 + 1);
  perform pg_temp.ck((e ->> 'persons')::int = 3 and (e ->> 'booked')::int >= (select max_persons from booking.schedule_rules where id = r_exc), 'C3: yksityinen vuoro lasketaan täyteen (booked >= max_persons): ' || e::text);
  perform pg_temp.ck((pg_temp.day(v -> 'days', d1 - 1) ->> 'booked')::int = 0 and (pg_temp.day(v -> 'days', d1 - 1) ->> 'fill_pct')::int = 0 or pg_temp.day(v -> 'days', d1 - 1) -> 'fill_pct' = 'null'::jsonb, 'C4: päivä ilman varauksia: 0 % (tai tyhjä, jos vuoroja ei ole)');
  -- laskenta ei riipu kyselyn laajuudesta
  ok := true;
  for d in select generate_series(d1 - 1, d1 + 2, interval '1 day')::date loop
    if pg_temp.day(v -> 'days', d) is distinct from (booking._capacity_range_core(d, d) -> 0) then ok := false; end if;
  end loop;
  perform pg_temp.ck(ok, 'C5: päivä yhden päivän kyselyssä = sama päivä viikon kyselyssä');
  perform pg_temp.ck(jsonb_array_length(pg_temp.as_user(u_stf, format('booking.admin_capacity_range(%L::date, %L::date)', d1, d1)) -> 'days') = 1, 'C6: yhden päivän väli toimii');

  -- ===== D: esikatselu ja uusi sulku =====
  v := pg_temp.as_user(u_stf, format('booking.admin_preview_block(1, %L::timestamptz, %L::timestamptz, null)', pg_temp.ts(dB, '15:00'), pg_temp.ts(dB, '20:00')));
  perform pg_temp.ck((v ->> 'can_save')::boolean and jsonb_array_length(v -> 'reservations') = 0 and v -> 'space' ->> 'code' = 'savusauna', 'D1: ei varauksia → can_save: ' || left(v::text, 160));
  perform pg_temp.ck(exists (select 1 from jsonb_array_elements(v -> 'sessions') s where (s ->> 'rule_id')::bigint = r_men and s ->> 'status_after' = 'full')
                 and exists (select 1 from jsonb_array_elements(v -> 'sessions') s where (s ->> 'rule_id')::bigint = r_exc and s ->> 'status_after' = 'unavailable'), 'D2: esikatselu: yleinen vuoro → full, yksityinen → unavailable');
  perform pg_temp.ck(not exists (select 1 from booking.space_blocks where starts_at = pg_temp.ts(dB, '15:00')), 'D3: esikatselu ei tallenna mitään');
  -- sulun jälkeinen todellinen tila = esikatselun ennuste
  v2 := pg_temp.as_user(u_stf, format('booking.admin_create_block(1, %L::timestamptz, %L::timestamptz, %L)', pg_temp.ts(dB, '15:00'), pg_temp.ts(dB, '20:00'), 't368 huolto'));
  b1 := (v2 ->> 'id')::bigint;
  perform pg_temp.ck(b1 is not null, 'D4: admin_create_block toimii ennallaan');
  ok := true;
  for e in select * from jsonb_array_elements(v -> 'sessions') loop
    select s.status into t1 from booking._sessions(dB, dB, null, false) s where s.rule_id = (e ->> 'rule_id')::bigint and s.starts_at = (e ->> 'starts_at')::timestamptz;
    if t1 is distinct from e ->> 'status_after' then ok := false; raise notice 'ennuste % vs %', e, t1; end if;
  end loop;
  perform pg_temp.ck(ok and jsonb_array_length(v -> 'sessions') > 0, 'D5: jokaisen osuvan vuoron todellinen tila sulun jälkeen = esikatselun status_after');
  -- päällekkäinen sulku näkyy
  v := pg_temp.as_user(u_stf, format('booking.admin_preview_block(1, %L::timestamptz, %L::timestamptz, null)', pg_temp.ts(dB, '18:00'), pg_temp.ts(dB, '21:00')));
  perform pg_temp.ck(jsonb_array_length(v -> 'overlapping_blocks') = 1 and v -> 'overlapping_blocks' -> 0 ->> 'kind' = 'manual', 'D6: päällekkäinen sulku listataan');
  -- estävä varaus: lista ja can_save = false, ja admin_create_block hylkää samalla ehdolla
  v := pg_temp.as_user(u_stf, format('booking.admin_preview_block(1, %L::timestamptz, %L::timestamptz, null)', pg_temp.ts(d1 + 7, '15:00'), pg_temp.ts(d1 + 7, '20:00')));
  perform pg_temp.ck(not (v ->> 'can_save')::boolean and jsonb_array_length(v -> 'reservations') >= 1 and (v -> 'reservations' -> 0 ->> 'persons')::int = 4
                     and v -> 'reservations' -> 0 ->> 'order_no' is not null and v -> 'reservations' -> 0 ->> 'customer_name' = 'Testi Asiakas', 'D7: estävä varaus listataan (order_no, asiakas, henkilöt): ' || left(v::text, 200));
  v2 := pg_temp.as_user(u_stf, format('booking.admin_create_block(1, %L::timestamptz, %L::timestamptz, null)', pg_temp.ts(d1 + 7, '15:00'), pg_temp.ts(d1 + 7, '20:00')));
  perform pg_temp.ck(v2 ->> 'code' = 'has_reservations', 'D8: admin_create_block hylkää saman ajan (has_reservations)');
  v := pg_temp.as_user(u_stf, format('booking.admin_preview_block(1, %L::timestamptz, %L::timestamptz, null)', pg_temp.ts(d1 + 7, '07:00'), pg_temp.ts(d1 + 7, '12:00')));
  perform pg_temp.ck((v ->> 'can_save')::boolean and jsonb_array_length(v -> 'reservations') = 0, 'D9: aamupäivä samana päivänä ei ole konflikti');
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_preview_block(999999, %L::timestamptz, %L::timestamptz, null)', pg_temp.ts(dB, '15:00'), pg_temp.ts(dB, '20:00'))) ->> 'code' = 'not_found', 'D10: tuntematon kohde');
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_preview_block(1, %L::timestamptz, %L::timestamptz, null)', pg_temp.ts(dB, '20:00'), pg_temp.ts(dB, '15:00'))) ->> 'code' = 'bad_range', 'D11: käänteinen aika hylätään');

  -- ===== E: sulun muokkaus =====
  v := pg_temp.as_user(u_stf, format('booking.admin_preview_block(1, %L::timestamptz, %L::timestamptz, %s)', pg_temp.ts(dB, '12:00'), pg_temp.ts(dB, '13:00'), b1));
  perform pg_temp.ck((v ->> 'can_save')::boolean and jsonb_array_length(v -> 'sessions') = 0 and jsonb_array_length(v -> 'sessions_released') > 0, 'E1: muokkauksen esikatselu: kutistaminen vapauttaa vuoroja (sessions_released): ' || left(v::text, 160));
  v := pg_temp.as_user(u_stf, format('booking.admin_update_block(%s, %L::timestamptz, %L::timestamptz, %L)', b1, pg_temp.ts(dB, '15:30'), pg_temp.ts(dB, '19:30'), '  t368 huolto 2  '));
  perform pg_temp.ck((v ->> 'ok')::boolean and (select starts_at = pg_temp.ts(dB, '15:30') and ends_at = pg_temp.ts(dB, '19:30') and reason = 't368 huolto 2' and active and closure_event_id is null from booking.space_blocks where id = b1), 'E2: aika ja syy päivittyvät (syy trimmataan)');
  perform pg_temp.ck(exists (select 1 from booking.audit_log where table_name = 'space_blocks' and row_pk = b1::text and action = 'UPDATE'), 'E3: muutos kirjautuu audit-lokiin') ;
  v := pg_temp.as_user(u_stf, format('booking.admin_update_block(%s, %L::timestamptz, %L::timestamptz, %L)', b1, pg_temp.ts(dB, '15:30'), pg_temp.ts(dB, '19:30'), 't368 huolto 2'));
  perform pg_temp.ck((v ->> 'unchanged')::boolean, 'E4: muuttumaton tallennus ei kirjoita mitään');
  v := pg_temp.as_user(u_stf, format('booking.admin_update_block(%s, %L::timestamptz, %L::timestamptz, null)', b1, pg_temp.ts(dB, '15:30'), pg_temp.ts(dB, '19:30')));
  perform pg_temp.ck((select reason is null from booking.space_blocks where id = b1), 'E5: tyhjä syy tallentuu null:ina (kuten admin_create_block)');
  -- laajennus varauksen päälle estyy
  b2 := (pg_temp.as_user(u_stf, format('booking.admin_create_block(1, %L::timestamptz, %L::timestamptz, %L)', pg_temp.ts(d1 + 7, '08:00'), pg_temp.ts(d1 + 7, '10:00'), 't368 b2')) ->> 'id')::bigint;
  v := pg_temp.as_user(u_stf, format('booking.admin_update_block(%s, %L::timestamptz, %L::timestamptz, %L)', b2, pg_temp.ts(d1 + 7, '08:00'), pg_temp.ts(d1 + 7, '17:00'), 't368 b2'));
  perform pg_temp.ck(v ->> 'code' = 'has_reservations', 'E6: laajennus varauksen päälle estyy (has_reservations)');
  perform pg_temp.ck((select ends_at = pg_temp.ts(d1 + 7, '10:00') from booking.space_blocks where id = b2), 'E7: estynyt muokkaus ei muuta sulkua');
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_update_block(%s, %L::timestamptz, %L::timestamptz, null)', b2, pg_temp.ts(d1 + 7, '10:00'), pg_temp.ts(d1 + 7, '08:00'))) ->> 'code' = 'bad_range', 'E8: käänteinen aika hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_update_block(%s, %L::timestamptz, %L::timestamptz, %L)', b2, pg_temp.ts(d1 + 7, '08:00'), pg_temp.ts(d1 + 7, '10:00'), repeat('x', 301))) ->> 'code' = 'invalid_value', 'E9: liian pitkä syy hylätään');
  -- poistettu sulku ei ole muokattavissa
  perform pg_temp.as_user(u_stf, format('booking.admin_delete_block(%s)', b2));
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_update_block(%s, %L::timestamptz, %L::timestamptz, null)', b2, pg_temp.ts(d1 + 7, '08:00'), pg_temp.ts(d1 + 7, '09:00'))) ->> 'code' = 'not_found', 'E10: poistettu sulku → not_found');
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_preview_block(1, %L::timestamptz, %L::timestamptz, %s)', pg_temp.ts(dB, '12:00'), pg_temp.ts(dB, '13:00'), b2)) ->> 'code' = 'not_found', 'E11: esikatselu poistetulle sulle → not_found');
  -- kalenterista tuleva sulku: ei muokattavissa
  insert into booking.closure_events(calendar_code, external_id, class, reason, all_day, starts_at, ends_at, content_hash) values ('hoidot', 't368-ev', 'closure', 't368 kalenteri', false, pg_temp.ts(dE, '10:00'), pg_temp.ts(dE, '12:00'), 'h368') returning id into ev;
  insert into booking.space_blocks(space_id, starts_at, ends_at, reason, closure_event_id) values (14, pg_temp.ts(dE, '10:00'), pg_temp.ts(dE, '12:00'), 't368 kalenteri', ev) returning id into b3;
  v := pg_temp.as_user(u_stf, format('booking.admin_update_block(%s, %L::timestamptz, %L::timestamptz, %L)', b3, pg_temp.ts(dE, '10:00'), pg_temp.ts(dE, '11:00'), 'x'));
  perform pg_temp.ck(v ->> 'code' = 'closure_managed', 'E12: kalenterisulku ei muokattavissa (closure_managed)');
  v := pg_temp.as_user(u_stf, format('booking.admin_preview_block(14, %L::timestamptz, %L::timestamptz, %s)', pg_temp.ts(dE, '10:00'), pg_temp.ts(dE, '11:00'), b3));
  perform pg_temp.ck(v ->> 'code' = 'closure_managed', 'E13: kalenterisulun muokkauksen esikatselu → closure_managed');
  perform pg_temp.ck((select ends_at = pg_temp.ts(dE, '12:00') from booking.space_blocks where id = b3), 'E14: kalenterisulku ennallaan');
  v := pg_temp.as_user(u_stf, format('booking.admin_capacity_range(%L::date, %L::date)', dE, dE));
  perform pg_temp.ck(exists (select 1 from jsonb_array_elements(v -> 'blocks') b where (b ->> 'id')::bigint = b3 and b ->> 'kind' = 'calendar' and (b ->> 'space_id')::bigint = 14 and b ->> 'resource_code' is not null), 'E15: admin_capacity_range merkitsee kalenterisulun lajiksi calendar');
  -- tapahtumasulku
  insert into booking.event_resource_blocks(rule_id, resource_id, mode, offset_min, minutes) values (r_men, 1, 'shared', 0, 60) returning id into evb;
  begin
    insert into booking.space_blocks(space_id, starts_at, ends_at, reason, event_block_id) values (1, pg_temp.ts(dE + 1, '10:00'), pg_temp.ts(dE + 1, '11:00'), 't368 tapahtuma', evb) returning id into b3;
    v := pg_temp.as_user(u_stf, format('booking.admin_update_block(%s, %L::timestamptz, %L::timestamptz, %L)', b3, pg_temp.ts(dE + 1, '10:00'), pg_temp.ts(dE + 1, '10:30'), 'x'));
    perform pg_temp.ck(v ->> 'code' = 'event_managed', 'E16: tapahtumasulku ei muokattavissa (event_managed): ' || left(v::text, 100));
  exception when others then perform pg_temp.ck(false, 'E16: tapahtumasulun asetus epäonnistui: ' || sqlerrm);
  end;

  -- ===== F: kalenterin kirjoitusjono toimii muokkauksessa kuten ennen =====
  update booking.closure_calendars set google_calendar_id = 't368-cal', active = true where code = 'savusauna';
  b2 := (pg_temp.as_user(u_stf, format('booking.admin_create_block(1, %L::timestamptz, %L::timestamptz, %L)', pg_temp.ts(dE + 2, '08:00'), pg_temp.ts(dE + 2, '10:00'), 't368 jono')) ->> 'id')::bigint;
  select count(*) into n0 from booking.closure_outbox where block_id = b2 and op = 'upsert';
  perform pg_temp.as_user(u_stf, format('booking.admin_update_block(%s, %L::timestamptz, %L::timestamptz, %L)', b2, pg_temp.ts(dE + 2, '08:00'), pg_temp.ts(dE + 2, '11:00'), 't368 jono'));
  select count(*) into n1 from booking.closure_outbox where block_id = b2 and op = 'upsert';
  perform pg_temp.ck(n0 = 1 and n1 = 2, 'F1: luonti ja muokkaus kirjoittavat upsert-rivin sulkujonoon (' || n0 || ' → ' || n1 || ')');
  perform pg_temp.ck(not exists (select 1 from booking.closure_outbox where block_id = b3 or block_id in (select id from booking.space_blocks where closure_event_id is not null)), 'F2: kalenteri- ja tapahtumasulut eivät mene kirjoitusjonoon');
  update booking.closure_calendars set google_calendar_id = null, active = false where code = 'savusauna';

  -- ===== G: Työvuoro-Tapion polku ennallaan =====
  v := public.shift_offer_ensure_closure('hoidot', dE + 3, 'Tarjousmoottori', false);
  perform pg_temp.ck(v ->> 'action' = 'closed' and (v ->> 'block_id') is not null, 'G1: shift_offer_ensure_closure sulkee päivän kuten ennen: ' || v::text);
  perform pg_temp.ck(public.shift_offer_ensure_closure('hoidot', dE + 3, 'Tarjousmoottori', false) ->> 'action' = 'already_closed', 'G2: toinen kutsu → already_closed');
  perform pg_temp.ck(public.shift_offer_ensure_closure('hoidot', dE + 4, 'Tarjousmoottori', true) ->> 'action' = 'would_close', 'G3: kuiva-ajo → would_close, ei kirjoita');
  perform pg_temp.ck(not exists (select 1 from booking.space_blocks where space_id = 14 and starts_at = (select starts_at from booking.space_blocks where id = (v ->> 'block_id')::bigint) + interval '1 day' and reason = 'Tarjousmoottori'), 'G4: kuiva-ajo ei luonut sulkua');
  v2 := pg_temp.as_user(u_stf, format('booking.admin_capacity_range(%L::date, %L::date)', dE + 3, dE + 3));
  perform pg_temp.ck(exists (select 1 from jsonb_array_elements(v2 -> 'blocks') b where (b ->> 'id')::bigint = (v ->> 'block_id')::bigint and b ->> 'kind' = 'manual' and b ->> 'reason' = 'Tarjousmoottori'), 'G5: Tapion sulku näkyy kalenterin sululistassa (manual)');
  -- henkilökunta voi poistaa ja muokata kuten mitä tahansa käsin tehtyä sulkua; Tapion tarkistus näkee muutoksen
  v2 := pg_temp.as_user(u_stf, format('booking.admin_delete_block(%s)', (v ->> 'block_id')::bigint));
  perform pg_temp.ck(public.shift_offer_ensure_closure('hoidot', dE + 3, 'Tarjousmoottori', true) ->> 'action' = 'would_close', 'G6: admin_delete_block + Tapion kuiva-ajo toimivat ennallaan');

  -- ===== H: lukufunktiot eivät kirjoita; saatavuus ja säännöt ennallaan =====
  select md5(coalesce(string_agg(to_jsonb(b)::text, '|' order by b.id), '-')) into t1 from booking.space_blocks b;
  perform pg_temp.as_user(u_stf, format('booking.admin_capacity_range(%L::date, %L::date)', d1, d1 + 90));
  perform pg_temp.as_user(u_stf, format('booking.admin_preview_block(1, %L::timestamptz, %L::timestamptz, null)', pg_temp.ts(dB, '10:00'), pg_temp.ts(dB + 60, '10:00')));
  select md5(coalesce(string_agg(to_jsonb(b)::text, '|' order by b.id), '-')) into t2 from booking.space_blocks b;
  perform pg_temp.ck(t1 = t2, 'H1: admin_capacity_range ja admin_preview_block eivät muuta space_blocks-taulua');
  perform pg_temp.ck((select count(*) from booking.space_blocks where active) > 0, 'H2: testisulkuja olemassa');
  perform pg_temp.ck(not exists (select 1 from booking.session_overrides), 'H3: session_overrides ennallaan (tyhjä)');
end $t$;

select case when ok then 'ok' else 'NOT OK' end || ' - ' || label from t368_r;
select 'SUMMARY|' || count(*) filter (where ok) || ' ok / ' || count(*) filter (where not ok) || ' errors' from t368_r;
rollback;
