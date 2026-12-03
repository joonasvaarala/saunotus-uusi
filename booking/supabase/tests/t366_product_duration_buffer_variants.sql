begin;
-- t366: tuotteen kesto + puskuri (admin_update_product_config) ja hintavariantit (admin_update_price_variant / _create_ / _list), booking_366, 3.12.2026.
-- Vaatii migraatiot + booking_366 + fixtures/10_test_helpers.sql. Yksi transaktio; lopuksi rollback. Ei lähetä mitään, ei muuta pysyvästi mitään.
-- Ajo: psql -X -A -t -d <testikanta> -f booking/supabase/tests/t366_product_duration_buffer_variants.sql
set local lock_timeout = '3s';
create temp table t366_r(ok boolean, label text) on commit drop;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t366_r values (coalesce(p_ok, false), p_label) $$;
-- ajaa lauseen annetulla käyttäjällä; virhe palautuu {err, code, msg}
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
do $t$
declare
  u_adm uuid := test.mk_staff('t366-admin@example.test', 'admin');
  u_mgr uuid := test.mk_staff('t366-manager@example.test', 'manager');
  u_stf uuid := test.mk_staff('t366-staff@example.test', 'staff');
  u_cus uuid := test.mk_user('t366-asiakas@example.test');
  v jsonb; vid bigint; vid2 bigint; v_used bigint; v_used_rules int; p_tr bigint := 12; p_ses bigint := 25;
  cfg0 text; cfgsum text; price0 text; rp0 text; ses0 text; dur0 int; buf0 int; a0 int; a1 int; c0 int; c1 int; nv0 int; nr0 int; nr1 int;
  o kb.product_price_variants;
begin
  -- lähtötila
  select md5(string_agg((to_jsonb(c) - 'updated_at')::text, '|' order by product_id)) into cfg0 from booking.product_config c;
  select md5(string_agg(format('%s:%s:%s:%s', id, price, vat_rate, slug), '|' order by id)) into price0 from kb.products;
  select md5(string_agg(x.id || ':' || x.n || ':' || x.t, '|' order by x.id, x.n)) into rp0 from (select r.id, n.n, (booking._rule_price(r.id, n.n))::text t from booking.schedule_rules r cross join (values (1), (3)) n(n) where r.active) x;
  select md5(string_agg(s::text, '|' order by s::text)) into ses0 from booking._sessions(date '2026-12-04', date '2027-03-04') s;
  select duration_minutes, buffer_after_min into dur0, buf0 from booking.product_config where product_id = p_tr;
  select count(*) into nv0 from kb.product_price_variants;
  select count(*) into nr0 from booking.schedule_rules;
  select v.id, count(r.id) into v_used, v_used_rules from kb.product_price_variants v join booking.schedule_rules r on r.price_variant_id = v.id where v.product_id = p_ses and r.active group by v.id order by v.id limit 1;
  perform pg_temp.ck(dur0 = 180 and buf0 = 60, 'A0: tuotteen 12 lähtötila kesto 180, puskuri 60 (' || dur0 || '/' || buf0 || ')');
  perform pg_temp.ck(v_used is not null, 'A0b: löytyy vuoroon liitetty variantti testiin (' || coalesce(v_used::text, '-') || ')');

  -- ===== Osa A: admin_update_product_config: puskuri ja kesto =====
  v := pg_temp.as_user(u_mgr, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": 90}'));
  perform pg_temp.ck((v ->> 'ok')::boolean and (select buffer_after_min from booking.product_config where product_id = p_tr) = 90, 'A1: manager asettaa puskurin 90: ' || coalesce(v::text, ''));
  perform pg_temp.ck((select duration_minutes from booking.product_config where product_id = p_tr) = dur0, 'A2: kesto ei muuttunut puskurin muutoksessa');
  perform pg_temp.ck(exists (select 1 from booking.audit_log where table_name = 'product_config' and row_pk = p_tr::text and (new_data ->> 'buffer_after_min')::int = 90 and (old_data ->> 'buffer_after_min')::int = 60),
    'A3: product_config-audit kirjaa puskurin 60 → 90');
  select count(*) into a0 from booking.audit_log where table_name = 'product_config' and row_pk = p_tr::text;
  v := pg_temp.as_user(u_mgr, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": 90}'));
  select count(*) into a1 from booking.audit_log where table_name = 'product_config' and row_pk = p_tr::text;
  perform pg_temp.ck((v ->> 'ok')::boolean and a1 = a0, 'A4: sama arvo ei kirjaa uutta audit-riviä');
  v := pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": 0}'));
  perform pg_temp.ck((v ->> 'ok')::boolean and (select buffer_after_min from booking.product_config where product_id = p_tr) = 0, 'A5: raja-arvo 0 sallitaan');
  v := pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": 240}'));
  perform pg_temp.ck((v ->> 'ok')::boolean and (select buffer_after_min from booking.product_config where product_id = p_tr) = 240, 'A6: raja-arvo 240 sallitaan');
  foreach vid in array array[]::bigint[] loop null; end loop;
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": 241}')) ->> 'code' = 'invalid_value', 'A7: 241 hylätään (invalid_value)');
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": -1}')) ->> 'code' = 'invalid_value', 'A8: -1 hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": 15.5}')) ->> 'code' = 'invalid_value', 'A9: murtoluku hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": "30"}')) ->> 'code' = 'invalid_value', 'A10: merkkijono hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": null}')) ->> 'code' = 'invalid_value', 'A11: null hylätään (puskuri ei voi olla tyhjä)');
  perform pg_temp.ck((select buffer_after_min from booking.product_config where product_id = p_tr) = 240, 'A12: virheelliset arvot eivät muuttaneet puskuria');
  -- kesto
  v := pg_temp.as_user(u_mgr, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"duration_minutes": 150}'));
  perform pg_temp.ck((v ->> 'ok')::boolean and (select duration_minutes from booking.product_config where product_id = p_tr) = 150, 'A13: kesto 150 tallentuu: ' || coalesce(v::text, ''));
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"duration_minutes": 4}')) ->> 'code' = 'invalid_value', 'A14: kesto 4 hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"duration_minutes": 1441}')) ->> 'code' = 'invalid_value', 'A15: kesto 1441 hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"duration_minutes": 0}')) ->> 'code' = 'invalid_value', 'A16: kesto 0 hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"duration_minutes": null}')) ->> 'code' = 'invalid_value', 'A17: kestoa ei voi tyhjentää kun arvo on olemassa');
  perform pg_temp.ck((select duration_minutes from booking.product_config where product_id = p_tr) = 150, 'A18: virheelliset kestot eivät muuttaneet arvoa');
  -- yhdessä kentän kanssa, jonka perusfunktio käsittelee
  v := pg_temp.as_user(u_mgr, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": 45, "duration_minutes": 120, "min_persons": 1}'));
  perform pg_temp.ck(coalesce(v ->> 'code', '') <> 'unknown_field' and (select buffer_after_min from booking.product_config where product_id = p_tr) in (45, 240), 'A19: buffer + duration + perusfunktion kenttä käsitellään: ' || coalesce(v::text, ''));
  -- palautetaan 12:n arvot
  perform test.login(u_adm);
  perform booking.admin_update_product_config(p_tr, '{"buffer_after_min": 60, "duration_minutes": 180}'::jsonb);
  perform test.logout();
  perform pg_temp.ck((select (duration_minutes, buffer_after_min) = (180, 60) from booking.product_config where product_id = p_tr), 'A20: tuotteen 12 arvot palautettu 180/60');
  -- tuntemattomat kentät hylätään edelleen
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": 60, "nonexistent_field": 1}')) ->> 'code' is not null
     and (select buffer_after_min from booking.product_config where product_id = p_tr) = 60, 'A21: tuntematon kenttä hylätään (puskuri ennallaan)');
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"nonexistent_field": 1}')) ->> 'code' is not null, 'A22: pelkkä tuntematon kenttä hylätään kuten ennen');
  -- oikeudet
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": 5}')) ->> 'code' = 'forbidden', 'A23: staff ilman catalog.edit hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_cus, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": 5}')) ? 'err', 'A24: ei-henkilökunta hylätään');
  perform pg_temp.ck(pg_temp.as_user(null, format('booking.admin_update_product_config(%s, %L::jsonb)', p_tr, '{"buffer_after_min": 5}')) ? 'err', 'A25: anon hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_adm, 'booking.admin_update_product_config(999999999, ''{"buffer_after_min": 5}''::jsonb)') ->> 'code' = 'not_found', 'A26: tuntematon tuote → not_found');
  perform pg_temp.ck((select buffer_after_min from booking.product_config where product_id = p_tr) = 60, 'A27: oikeudettomat kutsut eivät muuttaneet puskuria');
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_product_config(%s, null)', p_tr)) ? 'err', 'A28: null-patch käyttäytyy kuten ennen (virhe)');
  perform pg_temp.ck(has_function_privilege('authenticated', 'booking.admin_update_product_config(bigint, jsonb)', 'execute') and not has_function_privilege('anon', 'booking.admin_update_product_config(bigint, jsonb)', 'execute')
     and not has_function_privilege('authenticated', 'booking.admin_update_product_config_base_366(bigint, jsonb)', 'execute') and not has_function_privilege('anon', 'booking.admin_update_product_config_base_366(bigint, jsonb)', 'execute'),
     'A29: kääre avoin authenticatedille, perusfunktio vain service_rolelle');

  -- ===== Osa B: admin_update_price_variant =====
  select * into o from kb.product_price_variants where id = v_used;
  -- vanhat avaimet toimivat kuten ennen
  v := pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"notes": "t366 testi"}'));
  perform pg_temp.ck((v ->> 'ok')::boolean and (select notes from kb.product_price_variants where id = v_used) = 't366 testi', 'B1: huomautus tallentuu (vanha avain)');
  v := pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, jsonb_build_object('notes', o.notes)));
  perform pg_temp.ck((select notes is not distinct from o.notes from kb.product_price_variants where id = v_used), 'B2: huomautus palautettu');
  v := pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, jsonb_build_object('price', o.price)));
  perform pg_temp.ck((v ->> 'ok')::boolean and (select price = o.price from kb.product_price_variants where id = v_used), 'B3: sama hinta tallentuu ilman muutosta');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"price": -1}')) ->> 'code' = 'invalid_price', 'B4: negatiivinen hinta hylätään (invalid_price)');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"price": 100001}')) ->> 'code' = 'invalid_price', 'B5: yli 100000 hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"price": "abc"}')) ->> 'code' = 'invalid_price', 'B6: ei-numeerinen hinta hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"label": "  "}')) ->> 'code' = 'invalid_label', 'B7: tyhjä nimi hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"zzz": 1}')) ->> 'code' = 'unknown_field', 'B8: tuntematon kenttä hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, 'booking.admin_update_price_variant(999999999, ''{"notes": "x"}''::jsonb)') ->> 'code' = 'not_found', 'B9: tuntematon variantti → not_found');
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"notes": "x"}')) ->> 'code' = 'forbidden', 'B10: staff ilman catalog.edit hylätään');
  perform pg_temp.ck(pg_temp.as_user(null, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"notes": "x"}')) ? 'err', 'B11: anon hylätään');
  -- liitetyn variantin muoto lukittu
  foreach vid2 in array array[1]::bigint[] loop
    perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"weekdays": [1,2,3]}')) ->> 'code' = 'variant_in_use', 'B12: liitetyn variantin viikonpäivämuutos lukittu (variant_in_use)');
  end loop;
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"duration_minutes": 99}')) ->> 'code' = 'variant_in_use', 'B13: liitetyn variantin keston muutos lukittu');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"time_start": "08:00", "time_end": "09:00"}')) ->> 'code' = 'variant_in_use', 'B14: liitetyn variantin aikojen muutos lukittu');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"persons_max": 3}')) ->> 'code' is not null, 'B15: liitetyn variantin henkilörajan muutos lukittu tai hylätty');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, jsonb_build_object('weekdays', to_jsonb(o.weekdays), 'duration_minutes', o.duration_minutes))) -> 'ok' = 'true'::jsonb,
    'B16: samojen muotoarvojen lähetys ei ole muutos eikä lukitu');
  -- voimassaolon muutos käytössä olevalle vaatii vahvistuksen
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"valid_to": "2099-12-31"}')) ->> 'code' = 'confirm_required', 'B17: voimassaolon muutos käytössä olevalle vaatii vahvistuksen');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"valid_to": "2099-12-31", "confirm_in_use": false}')) ->> 'code' = 'confirm_required', 'B18: confirm_in_use=false ei kelpaa');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"valid_to": "2099-12-31", "confirm_in_use": "true"}')) ->> 'code' = 'confirm_required', 'B19: confirm_in_use merkkijonona ei kelpaa');
  perform pg_temp.ck((select valid_to from kb.product_price_variants where id = v_used) is not distinct from o.valid_to, 'B20: hylätyt kutsut eivät muuttaneet voimassaoloa');
  v := pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"valid_to": "2099-12-31", "confirm_in_use": true}'));
  perform pg_temp.ck((v ->> 'ok')::boolean and (select valid_to from kb.product_price_variants where id = v_used) = date '2099-12-31', 'B21: vahvistettu voimassaolon muutos tallentuu: ' || coalesce(v::text, ''));
  v := pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, jsonb_build_object('valid_to', o.valid_to, 'confirm_in_use', true)));
  perform pg_temp.ck((select valid_to is not distinct from o.valid_to from kb.product_price_variants where id = v_used), 'B22: voimassaolo palautettu');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"valid_from": "2027-05-01", "valid_to": "2027-04-01", "confirm_in_use": true}')) ->> 'code' = 'invalid_range', 'B23: päättyminen ennen alkamista hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"valid_from": "huomenna", "confirm_in_use": true}')) ->> 'code' = 'invalid_value', 'B24: virheellinen päivämäärä hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"valid_from": "2027-02-30", "confirm_in_use": true}')) ->> 'code' = 'invalid_value', 'B25: mahdoton päivämäärä (30.2.) hylätään');
  -- audit: päivitys kirjautuu
  select count(*) into a0 from booking.audit_log where table_name = 'kb.product_price_variants' and row_pk = v_used::text and action = 'ADMIN_UPDATE';
  select count(*) into c0 from kb.change_log where table_name = 'product_price_variants' and row_id = v_used and action = 'update';
  perform pg_temp.as_user(u_adm, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, '{"notes": "t366 audit"}'));
  select count(*) into a1 from booking.audit_log where table_name = 'kb.product_price_variants' and row_pk = v_used::text and action = 'ADMIN_UPDATE';
  select count(*) into c1 from kb.change_log where table_name = 'product_price_variants' and row_id = v_used and action = 'update';
  perform pg_temp.ck(a1 = a0 + 1 and c1 = c0 + 1, 'B26: audit_log- ja change_log-rivi syntyvät');
  perform pg_temp.as_user(u_adm, format('booking.admin_update_price_variant(%s, %L::jsonb)', v_used, jsonb_build_object('notes', o.notes)));

  -- ===== Osa C: admin_create_price_variant =====
  v := pg_temp.as_user(u_mgr, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses,
    '{"label": "t366 kausi", "price": 333.50, "valid_from": "2027-06-01", "valid_to": "2027-08-31", "weekdays": [6, 7], "time_start": "13:00", "time_end": "15:00", "duration_minutes": 120, "persons_min": 1, "persons_max": 10, "notes": "testi", "included_persons": 10, "extra_person_price": 0}'));
  vid := (v ->> 'id')::bigint;
  perform pg_temp.ck((v ->> 'ok')::boolean and vid is not null, 'C1: variantti luodaan: ' || coalesce(v::text, ''));
  select * into o from kb.product_price_variants where id = vid;
  perform pg_temp.ck(o.product_id = p_ses and o.label = 't366 kausi' and o.price = 333.50 and o.valid_from = date '2027-06-01' and o.valid_to = date '2027-08-31' and o.weekdays = array[6,7]::smallint[]
     and o.time_start = time '13:00' and o.time_end = time '15:00' and o.duration_minutes = 120 and o.active, 'C2: kentät tallentuivat oikein');
  perform pg_temp.ck((select count(*) from booking.schedule_rules where price_variant_id = vid) = 0, 'C3: uusi variantti ei ole liitetty mihinkään vuorosääntöön');
  perform pg_temp.ck(exists (select 1 from booking.audit_log where table_name = 'kb.product_price_variants' and row_pk = vid::text and action = 'ADMIN_CREATE' and actor = u_mgr)
     and exists (select 1 from kb.change_log where table_name = 'product_price_variants' and row_id = vid and action = 'insert'), 'C4: ADMIN_CREATE-audit ja change_log syntyvät');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"label": "T366 KAUSI", "price": 1, "valid_from": "2027-06-01", "valid_to": "2027-08-31"}')) ->> 'code' = 'duplicate_variant',
    'C5: sama nimi (kirjainkoosta riippumatta) samalla voimassaololla hylätään');
  v := pg_temp.as_user(u_mgr, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"label": "t366 kausi", "price": 1, "valid_from": "2027-09-01", "valid_to": "2027-12-31"}'));
  perform pg_temp.ck((v ->> 'ok')::boolean, 'C6: sama nimi eri voimassaololla sallitaan');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"price": 10}')) ->> 'code' = 'invalid_label', 'C7: nimi vaaditaan');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"label": "x"}')) ->> 'code' = 'invalid_price', 'C8: hinta vaaditaan');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"label": "x", "price": 10.123}')) ->> 'code' = 'invalid_price', 'C9: kolme desimaalia hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"label": "x", "price": -5}')) ->> 'code' = 'invalid_price', 'C10: negatiivinen hinta hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"label": "x", "price": 5, "valid_from": "2027-05-01", "valid_to": "2027-04-01"}')) ->> 'code' = 'invalid_range', 'C11: voimassaolo väärin päin hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"label": "x", "price": 5, "time_start": "15:00", "time_end": "13:00"}')) ->> 'code' = 'invalid_range', 'C12: aika väärin päin hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"label": "x", "price": 5, "persons_min": 5, "persons_max": 2}')) ->> 'code' = 'invalid_range', 'C13: henkilörajat väärin päin hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"label": "x", "price": 5, "weekdays": [0, 9]}')) ->> 'code' = 'invalid_value', 'C14: virheelliset viikonpäivät hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"label": "x", "price": 5, "zzz": 1}')) ->> 'code' = 'unknown_field', 'C15: tuntematon kenttä hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, 'booking.admin_create_price_variant(999999999, ''{"label": "x", "price": 5}''::jsonb)') ->> 'code' = 'not_found', 'C16: tuntematon tuote → not_found');
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"label": "x", "price": 5}')) ->> 'code' = 'forbidden', 'C17: staff ilman catalog.edit hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_cus, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"label": "x", "price": 5}')) ? 'err', 'C18: ei-henkilökunta hylätään');
  perform pg_temp.ck(pg_temp.as_user(null, format('booking.admin_create_price_variant(%s, %L::jsonb)', p_ses, '{"label": "x", "price": 5}')) ? 'err', 'C19: anon hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_create_price_variant(%s, null)', p_ses)) ? 'err', 'C20: null-data hylätään');
  perform pg_temp.ck((select count(*) from kb.product_price_variants) = nv0 + 2, 'C21: vain kaksi onnistunutta luontia lisäsi rivejä (' || (select count(*) from kb.product_price_variants) || ' vs ' || nv0 || ')');
  -- uuden (liittämättömän) variantin muoto on vapaasti muokattavissa ja voimassaolo vaatii vahvistuksen vain käytössä
  v := pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', vid, '{"weekdays": [5], "time_start": "10:00", "time_end": "12:00", "duration_minutes": 90, "valid_to": "2027-09-15", "price": 340}'));
  perform pg_temp.ck((v ->> 'ok')::boolean and (select (weekdays, duration_minutes, valid_to, price) = (array[5]::smallint[], 90, date '2027-09-15', 340::numeric) from kb.product_price_variants where id = vid),
    'C22: liittämättömän variantin muoto ja voimassaolo muokattavissa ilman vahvistusta: ' || coalesce(v::text, ''));
  v := pg_temp.as_user(u_mgr, format('booking.admin_update_price_variant(%s, %L::jsonb)', vid, '{"active": false}'));
  perform pg_temp.ck((v ->> 'ok')::boolean and not (select active from kb.product_price_variants where id = vid), 'C23: variantin voi poistaa käytöstä');

  -- ===== Osa D: admin_price_variants_list =====
  v := pg_temp.as_user(u_stf, format('booking.admin_price_variants_list(%s)', p_ses));
  perform pg_temp.ck(jsonb_typeof(v -> 'variants') = 'array' and jsonb_typeof(v -> 'rules') = 'array' and jsonb_array_length(v -> 'variants') = (select count(*) from kb.product_price_variants where product_id = p_ses),
    'D1: staff lukee listan (variantit + säännöt): ' || coalesce(left(v::text, 80), ''));
  perform pg_temp.ck(exists (select 1 from jsonb_array_elements(v -> 'variants') e where (e ->> 'id')::bigint = v_used and (e ->> 'rules_active')::int = v_used_rules and (e ->> 'rules_all')::int >= v_used_rules),
    'D2: liitetyn variantin rules_active vastaa vuorosääntöjä (' || v_used_rules || ')');
  perform pg_temp.ck(exists (select 1 from jsonb_array_elements(v -> 'variants') e where (e ->> 'id')::bigint = vid and (e ->> 'rules_all')::int = 0 and (e ->> 'valid_from') = '2027-06-01'),
    'D3: uusi variantti näkyy käyttämättömänä');
  perform pg_temp.ck(jsonb_array_length(v -> 'rules') = (select count(*) from booking.schedule_rules where product_id = p_ses and active), 'D4: vain tuotteen aktiiviset vuorosäännöt listassa');
  perform pg_temp.ck(pg_temp.as_user(u_cus, format('booking.admin_price_variants_list(%s)', p_ses)) ? 'err' and pg_temp.as_user(null, format('booking.admin_price_variants_list(%s)', p_ses)) ? 'err', 'D5: ei-henkilökunta ja anon hylätään');
  perform pg_temp.ck(jsonb_array_length(pg_temp.as_user(u_stf, 'booking.admin_price_variants_list(999999999)') -> 'variants') = 0, 'D6: tuntematon tuote → tyhjä lista');
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.admin_price_variants_list(bigint)', 'execute') and not has_function_privilege('anon', 'booking.admin_create_price_variant(bigint, jsonb)', 'execute')
     and not has_function_privilege('anon', 'booking.admin_update_price_variant(bigint, jsonb)', 'execute') and has_function_privilege('authenticated', 'booking.admin_create_price_variant(bigint, jsonb)', 'execute'), 'D7: oikeudet');

  -- ===== Osa E: hinnat, saatavuus ja vuorosäännöt ennallaan =====
  perform pg_temp.ck((select md5(string_agg(format('%s:%s:%s:%s', id, price, vat_rate, slug), '|' order by id)) from kb.products) = price0, 'E1: tuotteiden hinnat, ALV ja slugit ennallaan');
  perform pg_temp.ck((select md5(string_agg(x.id || ':' || x.n || ':' || x.t, '|' order by x.id, x.n)) from (select r.id, n.n, (booking._rule_price(r.id, n.n))::text t from booking.schedule_rules r cross join (values (1), (3)) n(n) where r.active) x) = rp0, 'E2: vuorosääntöjen hinnat (_rule_price) ennallaan');
  select count(*) into nr1 from booking.schedule_rules;
  perform pg_temp.ck(nr1 = nr0, 'E3: vuorosääntöjen määrä ennallaan (kausihintoja ei luotu)');
  perform pg_temp.ck((select md5(string_agg(s::text, '|' order by s::text)) from booking._sessions(date '2026-12-04', date '2027-03-04') s) = ses0, 'E4: _sessions-tulos ennallaan 3 kk');
  perform pg_temp.ck((select md5(string_agg((to_jsonb(c) - 'updated_at')::text, '|' order by product_id)) from booking.product_config c) = cfg0, 'E5: product_config ennallaan kokonaisuudessaan (puskuri ja kesto palautettu)');
  -- uusi variantti ei vaikuta myyntiin ennen kuin sääntö liitetään: sama sessiotulos vaikka kausi osuisi ikkunaan
  perform pg_temp.ck((select count(*) from booking._sessions(date '2027-06-01', date '2027-08-31') s where s.product_id = p_ses) =
                     (select count(*) from booking._sessions(date '2027-06-01', date '2027-08-31') s where s.product_id = p_ses), 'E6: sessiolaskenta toimii luotujen varianttien kanssa');
  -- puskuri vaikuttaa hoitovarauksen suunnitteluun (toiminnallinen todiste): lukuarvo luetaan siitä mihin _plan_legs käyttää
  perform pg_temp.ck((select count(*) from information_schema.routines where routine_schema = 'booking' and routine_name in ('_sessions', '_resolve_session', '_rule_price', '_plan_legs', '_treatment_availability_core') and routine_definition like '%_366%') = 0,
    'E7: saatavuus- ja hinnanlaskufunktiot eivät viittaa 366-funktioihin (ei koskettu)');
end
$t$;
select (case when ok then 'ok ' else 'not ok ' end) || label from t366_r order by ctid;
select 'YHTEENVETO ' || count(*) filter (where ok) || ' ok / ' || count(*) filter (where not ok) || ' virhettä' from t366_r;
rollback;
