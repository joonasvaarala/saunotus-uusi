begin;
-- t367: Aukiolot: poikkeuspäivät (session_overrides), kertavuorot (kind extra), vuoron muutos voimassa alkaen ja hintavariantin liitos
-- (admin_schedule_rule_split), booking_367, 3.12.2026. Vaatii migraatiot + booking_367 + fixtures/10_test_helpers.sql.
-- Yksi transaktio; lopuksi rollback. Ei lähetä mitään, ei muuta pysyvästi mitään.
-- Ajo: psql -X -A -t -d <testikanta> -f booking/supabase/tests/t367_opening_hours_overrides_split.sql
set local lock_timeout = '3s';
create temp table t367_r(ok boolean, label text) on commit drop;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t367_r values (coalesce(p_ok, false), p_label) $$;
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
create function pg_temp.ses(p_rule bigint, p_date date) returns record language sql as $$
  select (s.status, s.remaining)::record from booking._sessions(p_date, p_date, null, true) s where s.rule_id = p_rule $$;
create function pg_temp.st(p_rule bigint, p_date date) returns text language sql as $$
  select s.status || '/' || coalesce(s.remaining::text, '-') from booking._sessions(p_date, p_date, null, true) s where s.rule_id = p_rule $$;
create function pg_temp.st_all(p_date date) returns text language sql as $$
  select string_agg(s.rule_id || ':' || s.status || '/' || coalesce(s.remaining::text, '-'), ',' order by s.starts_at, s.rule_id) from booking._sessions(p_date, p_date, null, false) s $$;

do $t$
declare
  u_adm uuid := test.mk_staff('t367-admin@example.test', 'admin');
  u_mgr uuid := test.mk_staff('t367-manager@example.test', 'manager');
  u_stf uuid := test.mk_staff('t367-staff@example.test', 'staff');
  r_men bigint := 1;     -- Miesten sauna ma 16–19, yleinen, pooli
  r_exc bigint := 19;    -- Oma savusaunavuoro ma–pe 16–19, yksityinen
  d1 date := test.next_dow(1, 7); d2 date; d3 date; d_wed date := test.next_dow(3, 7); d_split date; d_until date;
  v jsonb; v2 jsonb; x bigint; x2 bigint; n_mid bigint; n_tail bigint; vid bigint; res1 bigint; res2 bigint; res_keep bigint;
  ses0 text; ses1 text; rules0 text; rules1 text; rp0 text; cnt0 int; cnt1 int; s0 text; s1 text; price_base numeric; price_var numeric;
  rr booking.schedule_rules;
begin
  d2 := d1 + 7; d3 := d1 + 14; d_split := d1 + 21; d_until := d1 + 34;
  select md5(string_agg(s::text, '|' order by s::text)), count(*) into ses0, cnt0 from booking._sessions(d1, d1 + 120, null, false) s;
  select md5(string_agg((to_jsonb(r) - 'updated_at')::text, '|' order by r.id)) into rules0 from booking.schedule_rules r where r.id not in (r_men);
  select md5(string_agg(x.id || ':' || x.n || ':' || x.t, '|' order by x.id, x.n)) into rp0 from (select r.id, n.n, (booking._rule_price(r.id, n.n))::text t from booking.schedule_rules r cross join (values (1), (3)) n(n) where r.active) x;

  -- ===== A: kääre = perusrunko ilman poikkeuksia =====
  select md5(string_agg(s::text, '|' order by s::text)) into s1 from booking._sessions_base_367(d1, d1 + 120, null, false) s;
  perform pg_temp.ck(s1 = ses0, 'A1: _sessions = _sessions_base_367 ilman poikkeusrivejä (120 pv, myös ei-varattavat)');
  select md5(string_agg(s::text, '|' order by s::text)) into s0 from booking._sessions(d1, d1 + 120, null, true) s;
  select md5(string_agg(s::text, '|' order by s::text)) into s1 from booking._sessions_base_367(d1, d1 + 120, null, true) s;
  perform pg_temp.ck(s0 = s1, 'A2: sama julkisella suodattimella');
  perform pg_temp.ck(not exists (select 1 from booking.session_overrides), 'A3: session_overrides on tyhjä');
  perform pg_temp.ck(not has_function_privilege('anon', 'booking._sessions_base_367(date, date, bigint, boolean)', 'execute')
                 and not has_function_privilege('authenticated', 'booking._sessions_base_367(date, date, bigint, boolean)', 'execute')
                 and not has_function_privilege('anon', 'booking._sessions(date, date, bigint, boolean)', 'execute'), 'A4: perusrunko ja kääre eivät ole anon/authenticated-kutsuttavia');
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.admin_session_override_set(bigint[], date, boolean, integer, text, boolean)', 'execute')
                 and not has_function_privilege('anon', 'booking.admin_schedule_rule_split(bigint, date, date, jsonb, boolean)', 'execute')
                 and not has_function_privilege('anon', 'booking.admin_extra_session_create(bigint, date, jsonb, boolean)', 'execute'), 'A5: admin-funktiot eivät ole anonin');

  -- ===== B: oikeudet =====
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, true, null, null, true)', r_men, d1)) ->> 'code' = 'forbidden', 'B1: staff (ei rules.edit) ei voi lisätä poikkeusta');
  v := pg_temp.as_user(null, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, true, null, null, true)', r_men, d1));
  perform pg_temp.ck(v ->> 'code' = 'forbidden' or v ->> 'err' = '42501', 'B2: anon ei voi: ' || left(v::text, 120));
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_schedule_rule_split(%s, %L::date, null, %L::jsonb, true)', r_men, d_split, '{"max_persons": 12}')) ->> 'code' = 'forbidden', 'B3: staff ei voi jakaa vuoroa');
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_extra_session_create(%s, %L::date, %L::jsonb, true)', r_men, d_wed, '{}')) ->> 'code' = 'forbidden', 'B4: staff ei voi luoda kertavuoroa');
  v := pg_temp.as_user(u_stf, 'booking.admin_opening_hours_overview(null, 30)');
  perform pg_temp.ck(v ? 'rules' and (v ->> 'can_edit')::boolean = false, 'B5: staff näkee Aukiolot-yhteenvedon, can_edit = false');
  v := pg_temp.as_user(u_mgr, 'booking.admin_opening_hours_overview(null, 30)');
  perform pg_temp.ck((v ->> 'can_edit')::boolean and jsonb_array_length(v -> 'rules') = (select count(*) from booking.schedule_rules r where r.kind = 'regular' and r.active and (r.valid_to is null or r.valid_to >= booking._oh_today())),
    'B6: manager: can_edit, viikkopohja = aktiiviset tavalliset säännöt sellaisenaan (' || jsonb_array_length(v -> 'rules') || ')');
  v := pg_temp.as_user(null, 'booking.admin_opening_hours_overview(null, 30)');
  perform pg_temp.ck(v ->> 'code' = 'forbidden' or v ->> 'err' = '42501', 'B7: anon ei näe yhteenvetoa: ' || left(v::text, 120));

  -- ===== C: päivän sulku =====
  s0 := pg_temp.st_all(d1);
  v := pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, true, null, %L, true)', r_men, d1, 'Huolto'));
  perform pg_temp.ck((v ->> 'preview')::boolean and jsonb_array_length(v -> 'sessions') = 1 and not exists (select 1 from booking.session_overrides), 'C1: esikatselu ei tallenna: ' || left(v::text, 200));
  v := pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, true, null, %L, false)', r_men, d1, 'Huolto'));
  perform pg_temp.ck((v ->> 'saved')::int = 1 and exists (select 1 from booking.session_overrides where rule_id = r_men and session_date = d1 and closed and note = 'Huolto'), 'C2: sulku tallentuu');
  perform pg_temp.ck(pg_temp.st(r_men, d1) = 'unavailable/0', 'C3: suljettu vuoro näkyy unavailable/0: ' || coalesce(pg_temp.st(r_men, d1), '-'));
  s1 := pg_temp.st_all(d1);
  perform pg_temp.ck(replace(s1, r_men || ':unavailable/0', '') = replace(s0, r_men || ':' || split_part(split_part(s0, r_men || ':', 2), ',', 1), ''), 'C4: muut saman päivän vuorot ennallaan');
  perform pg_temp.ck(pg_temp.st(r_men, d2) is not null and pg_temp.st(r_men, d2) <> 'unavailable/0', 'C5: seuraavan viikon vuoro ennallaan');
  v := pg_temp.book(r_men, d1, 1);
  perform pg_temp.ck(v ->> 'code' = 'session_closed', 'C6: asiakas ei voi varata suljettua vuoroa: ' || left(v::text, 160));
  perform pg_temp.ck(exists (select 1 from booking.audit_log where table_name = 'session_overrides'), 'C7: poikkeus kirjautuu audit-lokiin');
  v := pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, false, null, null, false)', r_men, d1));
  perform pg_temp.ck(v ->> 'action' = 'clear' and not exists (select 1 from booking.session_overrides), 'C8: poikkeuksen poisto');
  perform pg_temp.ck(pg_temp.st_all(d1) = s0, 'C9: päivä palautuu täsmälleen ennalleen');
  v := pg_temp.book(r_men, d1, 1);
  perform pg_temp.ck((v ->> 'ok')::boolean, 'C10: varaus onnistuu taas: ' || left(v::text, 160));
  -- olemassa oleva varaus säilyy, kun vuoro suljetaan; esikatselu näyttää sen
  v := pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, true, null, null, true)', r_men, d1));
  perform pg_temp.ck((v -> 'sessions' -> 0 ->> 'reserved_persons')::int = 1 and jsonb_array_length(v -> 'sessions' -> 0 -> 'reservations') = 1, 'C11: esikatselu näyttää vuoron varauksen');
  select count(*) into cnt1 from booking.reservations where rule_id = r_men and status in ('pending', 'confirmed');
  v := pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, true, null, null, false)', r_men, d1));
  perform pg_temp.ck(cnt1 = (select count(*) from booking.reservations where rule_id = r_men and status in ('pending', 'confirmed')), 'C12: varaus säilyy sulkiessa');
  -- maksun vahvistus (pending → confirmed samalla vuorolla) ei esty sulusta
  select id into res1 from booking.reservations where rule_id = r_men and (starts_at at time zone 'Europe/Helsinki')::date = d1 and status in ('pending', 'confirmed') order by id desc limit 1;
  begin
    update booking.reservations set status = 'pending', hold_expires_at = now() + interval '10 minutes' where id = res1;
    update booking.reservations set status = 'confirmed', hold_expires_at = null where id = res1;
    update booking.reservations set notes = 't367' where id = res1;
    perform pg_temp.ck(res1 is not null, 'C13: maksun vahvistus suljettuun vuoroon onnistuu (olemassa oleva varaus)');
  exception when others then perform pg_temp.ck(false, 'C13: vahvistus estyi: ' || sqlerrm);
  end;
  -- henkilömäärän kasvu suljetussa vuorossa estyy, pieneneminen ei
  begin
    update booking.reservations set persons = persons + 1 where id = res1;
    s1 := 'ok';
  exception when others then get stacked diagnostics s1 = pg_exception_detail; s1 := coalesce(nullif(s1, ''), sqlerrm);
  end;
  perform pg_temp.ck(s1 = 'session_closed', 'C14: henkilömäärän kasvu suljettuun vuoroon estyy: ' || coalesce(s1, '-'));
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, false, null, null, false)', r_men, d1)) ->> 'action' = 'clear', 'C15: sulun poisto');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, true, null, null, true)', r_men, booking._oh_today() - 1)) ->> 'code' = 'invalid_date', 'C16: mennyt päivä hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, true, null, null, true)', r_men, d1 + 1)) ->> 'code' = 'no_session', 'C17: päivä jolla vuoroa ei ole hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, true, 5, null, true)', r_men, d1)) ->> 'code' = 'invalid_param', 'C18: sulku ja kapasiteetti yhtä aikaa hylätään');

  -- ===== D: yhden päivän kapasiteetti =====
  v := pg_temp.book(r_men, d2, 2);
  perform pg_temp.ck((v ->> 'ok')::boolean, 'D0: 2 hlö varattu ' || d2);
  v := pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, false, 3, null, false)', r_men, d2));
  perform pg_temp.ck(v ->> 'action' = 'capacity' and (v -> 'sessions' -> 0 ->> 'reserved_persons')::int = 2, 'D1: kapasiteetti 3 tallentuu, varattuna 2: ' || left(v::text, 200));
  perform pg_temp.ck(pg_temp.st(r_men, d2) = 'available/1', 'D2: jäljellä 1: ' || coalesce(pg_temp.st(r_men, d2), '-'));
  perform pg_temp.ck(pg_temp.book(r_men, d2, 2) ->> 'code' = 'capacity_full', 'D3: 2 hlö ei mahdu (capacity_full)');
  perform pg_temp.ck((pg_temp.book(r_men, d2, 1) ->> 'ok')::boolean, 'D4: 1 hlö mahtuu');
  perform pg_temp.ck(pg_temp.st(r_men, d2) = 'full/0', 'D5: vuoro täynnä: ' || coalesce(pg_temp.st(r_men, d2), '-'));
  perform pg_temp.ck(pg_temp.st(r_men, d3) = (select s.status || '/' || coalesce(s.remaining::text, '-') from booking._sessions_base_367(d3, d3, null, true) s where s.rule_id = r_men), 'D6: muu päivä ennallaan');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, false, 3, null, true)', r_exc, d1)) ->> 'code' = 'capacity_shared_only', 'D7: kapasiteetti yksityisvuorolle hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, false, 1001, null, true)', r_men, d2)) ->> 'code' = 'invalid_value', 'D8: kapasiteetti > 1000 hylätään');
  -- ylivaraus (henkilökunta, bookings.override + allow_overbook) ohittaa
  perform pg_temp.ck(test.code(format($q$update booking.reservations set persons = persons + 1, override_reason = 't367 ylivaraus' where id = (select id from booking.reservations where rule_id = %s and (starts_at at time zone 'Europe/Helsinki')::date = %L order by id limit 1)$q$, r_men, d2)) = 'ok',
    'D9: henkilökunnan ohitus (override_reason) ohittaa poikkeuskapasiteetin');
  -- isompi kapasiteetti: tila palaa ja remaining ei ylitä perusarvoa
  perform pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, false, 999, null, false)', r_men, d2));
  perform pg_temp.ck(pg_temp.st(r_men, d2) = (select s.status || '/' || coalesce(s.remaining::text, '-') from booking._sessions_base_367(d2, d2, null, true) s where s.rule_id = r_men), 'D10: suuri kapasiteetti ei kasvata paikkoja yli normaalin: ' || coalesce(pg_temp.st(r_men, d2), '-'));
  perform pg_temp.as_user(u_mgr, format('booking.admin_session_override_set(array[%s]::bigint[], %L::date, false, null, null, false)', r_men, d2));
  perform pg_temp.ck(not exists (select 1 from booking.session_overrides), 'D11: poikkeukset poistettu');

  -- ===== E: kertavuoro =====
  v := pg_temp.as_user(u_mgr, format('booking.admin_extra_session_create(%s, %L::date, %L::jsonb, true)', r_men, d_wed, '{"start_time": "18:00", "duration_minutes": 120, "label": "Kertavuoro testi"}'));
  perform pg_temp.ck((v ->> 'preview')::boolean and not exists (select 1 from booking.schedule_rules where kind = 'extra'), 'E1: esikatselu ei tallenna: ' || left(v::text, 200));
  v := pg_temp.as_user(u_mgr, format('booking.admin_extra_session_create(%s, %L::date, %L::jsonb, false)', r_men, d_wed, '{"start_time": "18:00", "duration_minutes": 120, "label": "Kertavuoro testi"}'));
  x := (v ->> 'id')::bigint;
  select * into rr from booking.schedule_rules where id = x;
  perform pg_temp.ck(rr.kind = 'extra' and rr.valid_from = d_wed and rr.valid_to = d_wed and rr.weekdays = array[3]::smallint[] and rr.start_time = '18:00' and rr.product_id = 2 and rr.price_mode = (select price_mode from booking.schedule_rules where id = r_men),
    'E2: kertavuoro luotu pohjan kopiona yhdelle päivälle: ' || left(v::text, 160));
  perform pg_temp.ck((select array_agg(pool_id order by pool_id) from booking.schedule_rule_pools where rule_id = x) = (select array_agg(pool_id order by pool_id) from booking.schedule_rule_pools where rule_id = r_men), 'E3: poolit kopioitu');
  perform pg_temp.ck(pg_temp.st(x, d_wed) = 'available/16' or pg_temp.st(x, d_wed) like 'available/%', 'E4: kertavuoro näkyy julkisesti: ' || coalesce(pg_temp.st(x, d_wed), '-'));
  perform pg_temp.ck((select count(*) from booking._sessions(d_wed - 30, d_wed + 60, null, false) s where s.rule_id = x) = 1, 'E5: vain yksi päivä');
  perform pg_temp.ck(booking._rule_price(x, 2)::text = booking._rule_price(r_men, 2)::text, 'E6: hinta kuten pohjavuorossa');
  v := pg_temp.book(x, d_wed, 2);
  perform pg_temp.ck((v ->> 'ok')::boolean, 'E7: kertavuoron voi varata: ' || left(v::text, 160));
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_extra_session_cancel(%s)', x)) ->> 'code' = 'has_reservations', 'E8: varauksellista kertavuoroa ei voi perua');
  v := pg_temp.as_user(u_mgr, format('booking.admin_extra_session_create(%s, %L::date, %L::jsonb, false)', r_men, d_wed + 7, '{"start_time": "19:30", "duration_minutes": 90}'));
  x2 := (v ->> 'id')::bigint;
  perform pg_temp.ck((pg_temp.as_user(u_mgr, format('booking.admin_extra_session_cancel(%s)', x2)) ->> 'ok')::boolean and pg_temp.st(x2, d_wed + 7) is null, 'E9: varaukseton kertavuoro perutaan ja katoaa');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_extra_session_create(%s, %L::date, %L::jsonb, true)', x, d_wed + 14, '{}')) ->> 'code' = 'template_not_supported', 'E10: kertavuoro ei käy pohjaksi');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_extra_session_create(%s, %L::date, %L::jsonb, true)', r_men, d_wed, '{"start_time": "23:00", "duration_minutes": 120}')) ->> 'code' = 'invalid_value', 'E11: yli keskiyön hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_extra_session_create(%s, %L::date, %L::jsonb, true)', r_men, d_wed, '{"price_mode": "fixed"}')) ->> 'code' = 'unknown_field', 'E12: hinnoittelutavan muutos ei sallittu');
  s1 := test.code(format($q$insert into booking.schedule_rules(product_id, label, mode, space_id, weekdays, start_time, duration_minutes, valid_from, valid_to, kind) values (2, 'x', 'shared', (select space_id from booking.schedule_rules where id = 1), array[1]::smallint[], '10:00', 60, %L, %L, 'extra')$q$, d_wed, d_wed));
  perform pg_temp.ck(s1 like 'Failing row contains%', 'E13: väärän muotoinen kertavuoro estyy (check): ' || coalesce(s1, '-'));

  -- ===== F: vuoron muutos voimassa alkaen (sama aika) =====
  v := pg_temp.book(r_men, d_split + 7, 1);  res2 := (select r.id from booking.reservations r join booking.orders o on o.id = r.order_id where o.public_token = (v ->> 'token')::uuid);
  if res2 is null then select id into res2 from booking.reservations where rule_id = r_men and starts_at > ((d_split + 6) at time zone 'Europe/Helsinki') order by id desc limit 1; end if;
  perform pg_temp.ck(res2 is not null, 'F0: varaus jakson jälkeiselle päivälle (' || coalesce(res2::text, '-') || ')');
  select md5(string_agg(s.session_date::text || s.starts_at::text || s.status || coalesce(s.unit_price::text, '') || coalesce(s.base_price::text, ''), '|' order by s.starts_at)), count(*)
    into s0, cnt0 from booking._sessions(d1, d1 + 120, 2, false) s;
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_schedule_rule_split(%s, %L::date, null, %L::jsonb, true)', r_men, booking._oh_today(), '{"max_persons": 12}')) ->> 'code' = 'invalid_date', 'F1: tänään alkava muutos hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_schedule_rule_split(%s, %L::date, null, %L::jsonb, true)', r_men, d_split, '{"max_persons": 16}')) ->> 'code' = 'no_change', 'F2: ei muutosta hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_schedule_rule_split(%s, %L::date, null, %L::jsonb, true)', r_men, d_split, '{"price_mode": "fixed"}')) ->> 'code' = 'unknown_field', 'F3: hinnoittelutapaa ei voi muuttaa');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_schedule_rule_split(%s, %L::date, null, %L::jsonb, true)', x, d_wed, '{"max_persons": 12}')) ->> 'code' = 'split_not_supported', 'F4: kertavuoroa ei jaeta');
  v := pg_temp.as_user(u_mgr, format('booking.admin_schedule_rule_split(%s, %L::date, null, %L::jsonb, true)', r_men, d_split, '{"max_persons": 12}'));
  perform pg_temp.ck((v ->> 'preview')::boolean and (v ->> 'move_count')::int >= 1 and (v ->> 'keep_count')::int = 0 and (v -> 'changes') ? 'max_persons'
    and (select count(*) from booking.schedule_rules) = (select count(*) from booking.schedule_rules where true) and (select valid_to from booking.schedule_rules where id = r_men) is null,
    'F5: esikatselu: siirtyvät varaukset, ei tallennusta: ' || left(v::text, 220));
  v := pg_temp.as_user(u_mgr, format('booking.admin_schedule_rule_split(%s, %L::date, null, %L::jsonb, false)', r_men, d_split, '{"max_persons": 12}'));
  n_mid := (v ->> 'new_rule_id')::bigint;
  perform pg_temp.ck(n_mid is not null and (select valid_to from booking.schedule_rules where id = r_men) = d_split - 1 and (select valid_from from booking.schedule_rules where id = n_mid) = d_split
    and (select max_persons from booking.schedule_rules where id = n_mid) = 12 and (v ->> 'tail_rule_id') is null, 'F6: vanha päättyy, uusi alkaa: ' || left(v::text, 200));
  perform pg_temp.ck((select rule_id from booking.reservations where id = res2) = n_mid, 'F7: saman aikainen varaus siirtyi uuteen sääntöön');
  perform pg_temp.ck((select array_agg(pool_id order by pool_id) from booking.schedule_rule_pools where rule_id = n_mid) = (select array_agg(pool_id order by pool_id) from booking.schedule_rule_pools where rule_id = r_men), 'F8: poolit kopioitu');
  select md5(string_agg(s.session_date::text || s.starts_at::text || s.status || coalesce(s.unit_price::text, '') || coalesce(s.base_price::text, ''), '|' order by s.starts_at)), count(*)
    into s1, cnt1 from booking._sessions(d1, d1 + 120, 2, false) s;
  perform pg_temp.ck(cnt1 = cnt0 and s1 = s0, 'F9: tuotteen vuorot (päivät, ajat, tila, hinta) ennallaan, vain sääntötunnus vaihtuu (' || cnt0 || '/' || cnt1 || ')');
  perform pg_temp.ck(booking._rule_price(n_mid, 2)::text = booking._rule_price(r_men, 2)::text, 'F10: hinta ennallaan');
  perform pg_temp.ck((select count(*) from booking._sessions(d_split - 7, d_split + 7, null, false) s where s.rule_id in (r_men, n_mid)) = 3
    and exists (select 1 from booking._sessions(d_split - 7, d_split - 7, null, false) s where s.rule_id = r_men)
    and exists (select 1 from booking._sessions(d_split, d_split, null, false) s where s.rule_id = n_mid), 'F11: ennen jakoa vanha, jaosta alkaen uusi sääntö');

  -- ===== G: muutos eri aikaan: varaus jää varattuun aikaansa =====
  v := pg_temp.book(n_mid, d_split + 14, 1);
  select id into res_keep from booking.reservations where rule_id = n_mid and (starts_at at time zone 'Europe/Helsinki')::date = d_split + 14 order by id desc limit 1;
  v := pg_temp.as_user(u_mgr, format('booking.admin_schedule_rule_split(%s, %L::date, null, %L::jsonb, true)', n_mid, d_split + 14, '{"start_time": "17:00", "duration_minutes": 120}'));
  perform pg_temp.ck((v ->> 'keep_count')::int >= 1 and exists (select 1 from jsonb_array_elements(v -> 'reservations') e where (e ->> 'id')::bigint = res_keep and e ->> 'action' = 'keep'), 'G1: esikatselu: eri aikaan jäävä varaus listataan (keep)');
  v := pg_temp.as_user(u_mgr, format('booking.admin_schedule_rule_split(%s, %L::date, null, %L::jsonb, false)', n_mid, d_split + 14, '{"start_time": "17:00", "duration_minutes": 120}'));
  perform pg_temp.ck((select rule_id from booking.reservations where id = res_keep) = n_mid and (select test.hel_hm(starts_at) from booking.reservations where id = res_keep) = '16:00', 'G2: varaus jäi vanhaan sääntöön ja aikaansa 16:00');
  perform pg_temp.ck(exists (select 1 from booking._sessions(d_split + 14, d_split + 14, null, false) s where s.rule_id = (v ->> 'new_rule_id')::bigint and test.hel_hm(s.starts_at) = '17:00'), 'G3: uusi vuoro alkaa 17:00');
  x := (v ->> 'new_rule_id')::bigint;
  perform pg_temp.ck((select max_persons from booking.schedule_rules where id = n_mid) = 12 and (select remaining from booking._sessions(d_split, d_split, null, false) s where s.rule_id = n_mid) <= 12, 'G4: uuden jakson max 12 näkyy paikoissa');

  -- ===== H: kausihinta: hintavariantti jaksolle ja paluu perushintaan =====
  insert into kb.product_price_variants(product_id, label, price, valid_from, valid_to, active) values (2, 't367 kausi', 99.5, d1, d1 + 200, true) returning id into vid;
  insert into kb.product_price_variants(product_id, label, price, valid_from, valid_to, active) values (2, 't367 lyhyt', 77, d1, d1 + 3, true) returning id into x2;
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_schedule_rule_split(%s, %L::date, null, %L::jsonb, true)', r_exc, d_split, format('{"price_variant_id": %s}', vid))) ->> 'code' = 'variant_not_found', 'H1: toisen tuotteen variantti hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_schedule_rule_split(%s, %L::date, %L::date, %L::jsonb, true)', r_men, d1 + 7, d1 + 13, format('{"price_variant_id": %s}', x2))) ->> 'code' = 'variant_not_valid', 'H2: variantti joka ei kata jaksoa hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_schedule_rule_split(%s, %L::date, null, %L::jsonb, true)', x, d_split + 21, format('{"price_variant_id": %s}', vid))) ->> 'code' = 'variant_not_valid', 'H3: toistaiseksi-jakso rajatulla variantilla hylätään');
  select (booking._rule_price(r_men, 1)).total into price_base;
  select md5(string_agg((to_jsonb(i) - 'updated_at')::text, '|' order by i.id)) into ses1 from booking.order_items i;
  v := pg_temp.as_user(u_mgr, format('booking.admin_schedule_rule_split(%s, %L::date, %L::date, %L::jsonb, true)', r_men, d1 + 7, d1 + 13, format('{"price_variant_id": %s}', vid)));
  perform pg_temp.ck((v -> 'price_after' ->> 'price')::numeric = 99.5 and jsonb_array_length(v -> 'segments') = 3, 'H4: esikatselu näyttää uuden hinnan ja kolme jaksoa: ' || left(v::text, 240));
  v := pg_temp.as_user(u_mgr, format('booking.admin_schedule_rule_split(%s, %L::date, %L::date, %L::jsonb, false)', r_men, d1 + 7, d1 + 13, format('{"price_variant_id": %s}', vid)));
  n_mid := (v ->> 'new_rule_id')::bigint; n_tail := (v ->> 'tail_rule_id')::bigint;
  perform pg_temp.ck(n_mid is not null and n_tail is not null and (select price_variant_id from booking.schedule_rules where id = n_mid) = vid
    and (select price_variant_id from booking.schedule_rules where id = n_tail) is null and (select valid_to from booking.schedule_rules where id = n_tail) = d_split - 1,
    'H5: kausijakso liitetty varianttiin, loppuosa vanhan kopio: ' || left(v::text, 200));
  perform pg_temp.ck((select s.unit_price from booking._sessions(d1 + 7, d1 + 7, null, false) s where s.rule_id = n_mid) = 99.5, 'H6: kausijakson vuoron hinta = variantti');
  perform pg_temp.ck((select coalesce(s.unit_price, s.base_price) from booking._sessions(d1 + 14, d1 + 14, null, false) s where s.rule_id = n_tail) = (select coalesce(s.unit_price, s.base_price) from booking._sessions(d1, d1, null, false) s where s.rule_id = r_men),
    'H7: kauden jälkeen perushinta');
  perform pg_temp.ck((booking._rule_price(n_tail, 1)).total = price_base, 'H8: loppuosan _rule_price = alkuperäinen');
  perform pg_temp.ck((select rule_id from booking.reservations where id = (select id from booking.reservations where rule_id in (n_mid, n_tail, r_men) and (starts_at at time zone 'Europe/Helsinki')::date = d2 order by id limit 1)) = n_mid, 'H9: kausijakson varaus siirtyi uuteen sääntöön (hinta tilauksella ennallaan)');
  perform pg_temp.ck((select md5(string_agg((to_jsonb(i) - 'updated_at')::text, '|' order by i.id)) from booking.order_items i) = ses1, 'H9b: tilausrivit (hinnat, alennukset) täsmälleen ennallaan siirrossa');
  perform pg_temp.ck((select count(*) from booking.reservations where rule_id = r_men and (starts_at at time zone 'Europe/Helsinki')::date >= d1 + 7 and status in ('pending', 'confirmed')) = 0, 'H10: vanhaan sääntöön ei jäänyt jakson jälkeisiä saman aikaisia varauksia');

  -- ===== I: muut säännöt ja hinnat koskematta =====
  select md5(string_agg((to_jsonb(r) - 'updated_at')::text, '|' order by r.id)) into rules1 from booking.schedule_rules r where r.id not in (r_men) and r.created_at < now();
  perform pg_temp.ck(rules1 = rules0, 'I1: muut alkuperäiset vuorosäännöt täsmälleen ennallaan (vain vuoro 1 jaettiin)');
  select md5(string_agg(x.id || ':' || x.n || ':' || x.t, '|' order by x.id, x.n)) into s1 from (select r.id, n.n, (booking._rule_price(r.id, n.n))::text t from booking.schedule_rules r cross join (values (1), (3)) n(n) where r.active and r.created_at < now()) x;
  perform pg_temp.ck(s1 = rp0, 'I2: alkuperäisten sääntöjen hinnat (_rule_price) ennallaan');
end $t$;

select case when ok then 'ok' else 'NOT OK' end || ' - ' || label from t367_r;
select 'SUMMARY|' || count(*) filter (where ok) || ' ok / ' || count(*) filter (where not ok) || ' errors' from t367_r;
rollback;
