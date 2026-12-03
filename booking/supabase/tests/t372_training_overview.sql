begin;
-- t372: Koulutukset-yhteenveto: admin_training_overview (booking_372), 3.12.2026.
-- Vaatii migraatiot + booking_372 + fixtures/10_test_helpers.sql. Yksi transaktio; lopuksi rollback.
-- Vain luku: tarkistaa, ettei email_outbox-, maksu-, tilaus- eikä asetusrivejä synny funktion kutsusta. Ei lähetä mitään.
-- Ajo: psql -X -A -t -d <testikanta> -f booking/supabase/tests/t372_training_overview.sql
set local lock_timeout = '3s';
create temp table t372_r(ok boolean, label text) on commit drop;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t372_r values (coalesce(p_ok, false), p_label) $$;
create function pg_temp.as_user(p_uid uuid, p_sql text) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  if p_uid is null then perform test.anon(); else perform test.login(p_uid); end if;
  begin execute 'select (' || p_sql || ')::jsonb' into v;
  exception when others then v := jsonb_build_object('err', sqlstate, 'msg', sqlerrm);
  end;
  perform test.logout();
  return v;
end $$;

do $t$
declare
  u_mgr uuid := test.mk_staff('t372-manager@example.test', 'manager');
  u_stf uuid := test.mk_staff('t372-staff@example.test', 'staff');
  u_non uuid := test.mk_user('t372-nonstaff@example.test');
  d date := (now() at time zone 'Europe/Helsinki')::date + 30;
  p bigint; p2 bigint; p3 bigint; r3 bigint; p4 bigint; p5 bigint; r_i bigint; r_f bigint; r_s bigint; oid4 bigint; row_i jsonb; row_f jsonb; r bigint; seg bigint; r2 bigint; r_past bigint; r_cancel bigint;
  x jsonb; o jsonb; row_r jsonb; row_r2 jsonb; row_past jsonb; oid1 bigint; oid2 bigint; oid3 bigint; ppl jsonb;
  ob0 int; pay0 int; ord0 int; fl0 text; fl1 text; hit boolean; n int;
begin
  -- ===== A: olemassa olevat funktiot ennallaan (paikalliset md5:t = PROD 3.12.2026) =====
  perform pg_temp.ck(md5(pg_get_functiondef('booking.admin_training_people(bigint)'::regprocedure)) = '8dd1e68b0384b1aa3be365738ea68e57', 'A1 admin_training_people ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking.admin_training_work_list()'::regprocedure)) = '21da7e9055f3e94c6a8c3925cb47f8f3', 'A2 admin_training_work_list ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking.admin_training_work_get(bigint)'::regprocedure)) = '6a241c252991ad93b015d275d40f9f37', 'A3 admin_training_work_get ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking._training_message_recipients(bigint)'::regprocedure)) = '811153a13a5064a7b8c4777edbc73cca', 'A4 _training_message_recipients ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking._event_rule_json(bigint)'::regprocedure)) = '76bf01e7e2f1641613f0bc0c30ed0bc9', 'A5 _event_rule_json ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking._training_option_seats_left(bigint)'::regprocedure)) = 'd671a38a757294d90085e5489e1b54f6', 'A6 _training_option_seats_left ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking.admin_training_message_preview(bigint,jsonb)'::regprocedure)) = '3c2c3590eb57441dd8f75813965d548d', 'A7 admin_training_message_preview ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking.admin_training_message_send(uuid,boolean)'::regprocedure)) = 'a60a4a74afd0cc87457f3a06431fa6d4', 'A8 admin_training_message_send ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking.admin_event_participants(bigint,bigint)'::regprocedure)) = '614fdb85f40e78bea122a99027245605', 'A9 admin_event_participants ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking._require_staff()'::regprocedure)) = '47c50966fd6f1a47af629926e491397b', 'A10 _require_staff ennallaan');
  perform pg_temp.ck((select count(*) from pg_proc where pronamespace = 'booking'::regnamespace and proname = 'admin_training_overview') = 1, 'A11 uusi funktio on (yksi kappale)');

  -- ===== B: oikeudet =====
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.admin_training_overview(boolean,bigint,text)', 'execute'), 'B1 anon ei voi kutsua');
  perform pg_temp.ck(has_function_privilege('authenticated', 'booking.admin_training_overview(boolean,bigint,text)', 'execute'), 'B2 authenticated voi kutsua');
  perform pg_temp.ck(has_function_privilege('service_role', 'booking.admin_training_overview(boolean,bigint,text)', 'execute'), 'B3 service_role voi kutsua');
  perform pg_temp.ck((select provolatile = 's' and prosecdef from pg_proc where proname = 'admin_training_overview' and pronamespace = 'booking'::regnamespace), 'B4 stable + security definer');
  perform pg_temp.ck(pg_temp.as_user(null, 'booking.admin_training_overview()') ? 'err', 'B5 anon: virhe');
  perform pg_temp.ck(pg_temp.as_user(u_non, 'booking.admin_training_overview()') ? 'err', 'B6 kirjautunut ei-henkilökunta: virhe');
  perform pg_temp.ck(not (pg_temp.as_user(u_stf, 'booking.admin_training_overview()') ? 'err'), 'B7 henkilökunta (staff) saa lukea');
  perform pg_temp.ck(not (pg_temp.as_user(u_mgr, 'booking.admin_training_overview()') ? 'err'), 'B8 manager saa lukea');

  -- ===== Aineisto =====
  select md5(string_agg(s.key || '=' || s.value::text, '|' order by s.key)) into fl0 from booking.settings s;
  perform test.login(u_mgr); reset role;
  o := booking.admin_training_overview();
  perform pg_temp.ck((o->>'ok')::boolean and jsonb_typeof(o->'rows') = 'array' and (o->'totals'->>'rules')::int = jsonb_array_length(o->'rows'), 'C0 tyhjä/lähtötila: rakenne kunnossa');
  n := jsonb_array_length(o->'rows');

  p := (booking.admin_product_create('{"name":"t372 Training","name_en":"t372 Training","price":200,"vat_rate":25.5,"category":"training","active":true}'::jsonb)->>'id')::bigint;
  perform booking.admin_update_product_config(p, '{"bookable":true,"shop_visible":false,"course_price":1950,"deposit_amount":570}');
  r := (booking.admin_event_rule_upsert(null, p, jsonb_build_object('date', d, 'start_time', '10:00', 'duration_minutes', 4320, 'max_persons', 6))->>'id')::bigint;
  seg := (booking.admin_event_rule_upsert(null, p, jsonb_build_object('date', d + 7, 'start_time', '10:00', 'duration_minutes', 1440, 'max_persons', 6))->>'id')::bigint;
  perform booking.admin_training_segments_set(r, array[seg]);
  p2 := (booking.admin_product_create('{"name":"t372 Other","price":50,"vat_rate":25.5,"category":"training","active":true}'::jsonb)->>'id')::bigint;
  perform booking.admin_update_product_config(p2, '{"bookable":true,"shop_visible":false}');
  r2 := (booking.admin_event_rule_upsert(null, p2, jsonb_build_object('date', d + 3, 'start_time', '12:00', 'duration_minutes', 120, 'max_persons', 4))->>'id')::bigint;
  r_cancel := (booking.admin_event_rule_upsert(null, p2, jsonb_build_object('date', d + 4, 'start_time', '12:00', 'duration_minutes', 120, 'max_persons', 4))->>'id')::bigint;
  update booking.schedule_rules set cancelled_at = now() where id = r_cancel;
  -- mennyt jakso (ei voi luoda admin-funktiolla menneeseen päivään: päivä siirretään suoraan)
  r_past := (booking.admin_event_rule_upsert(null, p2, jsonb_build_object('date', d + 5, 'start_time', '12:00', 'duration_minutes', 120, 'max_persons', 4))->>'id')::bigint;
  update booking.schedule_rules set valid_from = (now() at time zone 'Europe/Helsinki')::date - 10, valid_to = (now() at time zone 'Europe/Helsinki')::date - 10,
    weekdays = array[extract(isodow from (now() at time zone 'Europe/Helsinki')::date - 10)::smallint] where id = r_past;

  -- Full-koulutus: 2 osallistujaa (yksi englanniksi), toisella virheellinen sähköposti kannassa -> ei vastaanottaja
  x := booking.admin_training_person_add(r, '{"name":"Eng Person","email":"eng372@example.test","language":"en"}'); oid1 := (x->>'order_id')::bigint;
  x := booking.admin_training_person_add(r, '{"name":"Fin Person","email":"fin372@example.test","language":"fi"}'); oid2 := (x->>'order_id')::bigint;
  update booking.customers set email = 'ei-sahkoposti' where id = (select customer_id from booking.orders where id = oid2);
  x := booking.admin_training_person_add(r2, '{"name":"Other Person","email":"other372@example.test"}'); oid3 := (x->>'order_id')::bigint;
  insert into booking.payments(order_id, method, provider, status, amount, paid_at, note, created_by)
  values (oid1, 'cash', 'manual', 'paid', 570, now(), 't372 talletus', null);
  insert into booking.payments(order_id, method, provider, status, amount, paid_at, note, created_by)
  values (oid3, 'cash', 'manual', 'paid', 50, now(), 't372 maksettu', null);

  ppl := booking.admin_training_people(r);
  perform pg_temp.ck(jsonb_array_length(ppl) >= 2, 'D0 aineisto: osallistujalista on olemassa');

  -- Lähtötila kutsuhetkeen: fixtuurien luomat rivit (tilaukset, maksut, vahvistusviestit) lasketaan mukaan; funktion kutsut eivät saa lisätä mitään
  select count(*) into ob0 from booking.email_outbox; select count(*) into pay0 from booking.payments; select count(*) into ord0 from booking.orders;
  o := booking.admin_training_overview();
  select j into row_r from jsonb_array_elements(o->'rows') j where (j->>'rule_id')::bigint = r;
  select j into row_r2 from jsonb_array_elements(o->'rows') j where (j->>'rule_id')::bigint = r2;
  perform pg_temp.ck(row_r is not null and row_r2 is not null, 'D1 tulevat jaksot mukana');
  perform pg_temp.ck(not exists(select 1 from jsonb_array_elements(o->'rows') j where (j->>'rule_id')::bigint in (seg, r_cancel, r_past)), 'D2 osakerta, peruttu ja mennyt jakso eivät ole oletuslistassa');
  perform pg_temp.ck((row_r->>'participants')::int = 2, 'D3 Full-koulutus: 2 osallistujaa (tilaus lasketaan kerran)');
  perform pg_temp.ck((row_r->>'participants')::int = (select count(distinct (j->>'order_id')) from jsonb_array_elements(ppl) j), 'D4 osallistujat = eri tilaukset Osallistujat-välilehden datasta');
  perform pg_temp.ck((row_r->>'paid_total')::numeric = 570 and (row_r->>'due_total')::numeric = 1950 * 2 - 570, 'D5 maksettu 570, avoin 3330 (2 x 1950 - 570)');
  perform pg_temp.ck((row_r->>'due_total')::numeric = (select sum((j->>'due_actual')::numeric) from (select distinct on (j->>'order_id') j from jsonb_array_elements(ppl) j order by j->>'order_id') q(j)), 'D6 avoin saatava = Maksut-välilehden due_actual-summa per tilaus');
  perform pg_temp.ck((row_r->>'open_orders')::int = 2, 'D7 avoimia tilauksia 2');
  perform pg_temp.ck((row_r->>'email_recipients')::int = 1 and (row_r->>'no_email_orders')::int = 1, 'D8 sähköpostivastaanottajia 1, ilman kelvollista sähköpostia 1');
  perform pg_temp.ck((row_r->>'email_recipients')::int = jsonb_array_length(booking._training_message_recipients(r)), 'D9 vastaanottajamäärä = viestin vastaanottajafunktio');
  perform pg_temp.ck((row_r->>'max_persons')::int = 6 and (row_r->>'seats_remaining')::int = booking._training_option_seats_left(r), 'D10 vapaat paikat = kapasiteettifunktio');
  perform pg_temp.ck((row_r->>'sold_persons')::int = (booking._event_rule_json(r)->>'sold_persons')::int and (row_r->>'sold_persons')::int = 2, 'D11 myydyt = _event_rule_json (2)');
  perform pg_temp.ck((row_r->>'fill_percent')::int = 33, 'D12 täyttöaste 2/6 = 33 %');
  perform pg_temp.ck((row_r2->>'participants')::int = 1 and (row_r2->>'paid_total')::numeric = 50 and (row_r2->>'open_orders')::int = 0 and (row_r2->>'due_total')::numeric = 0, 'D13 toinen jakso: 1 osallistuja, maksettu 50, ei avoimia');
  perform pg_temp.ck((row_r2->>'fill_percent')::int = 25, 'D14 täyttöaste 1/4 = 25 %');
  perform pg_temp.ck((row_r->>'group_kind') = 'training', 'D15 ryhmä oletuksena training');
  perform pg_temp.ck(row_r->>'starts_at' is not null and row_r->>'session_ends_at' is not null and (row_r->>'session_ends_at')::timestamptz > (row_r->>'starts_at')::timestamptz, 'D16 jakson alku ja loppu (Full-koulutuksen loppu = viimeinen osakerta)');
  perform pg_temp.ck((row_r->>'session_ends_at')::timestamptz >= ((d + 7)::timestamp + interval '1 day') at time zone 'Europe/Helsinki' - interval '1 minute', 'D17 session_ends_at ulottuu osakerran loppuun');

  -- Yhteenveto = rivien summa
  perform pg_temp.ck((o->'totals'->>'rules')::int = jsonb_array_length(o->'rows'), 'E1 totals.rules = rivit');
  perform pg_temp.ck((o->'totals'->>'participants')::int = (select sum((j->>'participants')::int) from jsonb_array_elements(o->'rows') j), 'E2 totals.participants = summa');
  perform pg_temp.ck((o->'totals'->>'due_total')::numeric = (select sum((j->>'due_total')::numeric) from jsonb_array_elements(o->'rows') j) and (o->'totals'->>'paid_total')::numeric = (select sum((j->>'paid_total')::numeric) from jsonb_array_elements(o->'rows') j), 'E3 totals.due/paid = summat');
  perform pg_temp.ck((o->'totals'->>'fill_percent')::int = round(100.0 * (o->'totals'->>'capped_sold')::int / (o->'totals'->>'capped_max')::int)::int, 'E4 totals.fill_percent johdettu rajatuista paikoista');
  perform pg_temp.ck((o->'totals'->>'open_orders')::int = (select sum((j->>'open_orders')::int) from jsonb_array_elements(o->'rows') j) and (o->'totals'->>'no_email_orders')::int = (select sum((j->>'no_email_orders')::int) from jsonb_array_elements(o->'rows') j), 'E5 totals.open_orders / no_email_orders = summat');
  perform pg_temp.ck(jsonb_array_length(o->'rows') = n + 2, 'E6 rivejä kaksi enemmän kuin lähtötilassa (Full-koulutus + toinen jakso)');
  perform pg_temp.ck(not (o->>'include_past')::boolean and (o->>'today')::date = (now() at time zone 'Europe/Helsinki')::date, 'E7 include_past=false, today Helsingin aikaa');

  -- Ryhmäsuodatus (Koulutukset / Matkat)
  o := booking.admin_training_overview(false, null, 'trip');
  perform pg_temp.ck(jsonb_array_length(o->'rows') = 0 and (o->'totals'->>'rules')::int = 0 and (o->'totals'->>'participants')::int = 0, 'J1 p_group=trip: ei testikoulutuksia (ne ovat ryhmässä training)');
  o := booking.admin_training_overview(false, null, 'training');
  perform pg_temp.ck(exists(select 1 from jsonb_array_elements(o->'rows') j where (j->>'rule_id')::bigint = r), 'J2 p_group=training: testikoulutus mukana');
  perform pg_temp.ck(booking.admin_training_overview(false, null, null)->'totals' = booking.admin_training_overview()->'totals', 'J3 p_group=null = oletus');
  hit := false; begin perform booking.admin_training_overview(false, null, 'muu'); exception when sqlstate 'BK001' then hit := true; end;
  perform pg_temp.ck(hit, 'J4 tuntematon ryhmä hylätään');
  insert into booking.training_product_groups(product_id, group_kind) values (p2, 'trip') on conflict (product_id) do update set group_kind = 'trip';
  o := booking.admin_training_overview(false, null, 'trip');
  perform pg_temp.ck(exists(select 1 from jsonb_array_elements(o->'rows') j where (j->>'rule_id')::bigint = r2 and j->>'group_kind' = 'trip') and not exists(select 1 from jsonb_array_elements(o->'rows') j where (j->>'rule_id')::bigint = r), 'J5 matkaryhmään siirretty tuote näkyy vain trip-listassa');
  perform pg_temp.ck(not exists(select 1 from jsonb_array_elements(booking.admin_training_overview(false, null, 'training')->'rows') j where (j->>'rule_id')::bigint = r2), 'J6 ... eikä training-listassa');
  delete from booking.training_product_groups where product_id = p2;

  -- Menneet mukaan / yksittäinen jakso
  o := booking.admin_training_overview(true);
  perform pg_temp.ck(exists(select 1 from jsonb_array_elements(o->'rows') j where (j->>'rule_id')::bigint = r_past) and not exists(select 1 from jsonb_array_elements(o->'rows') j where (j->>'rule_id')::bigint in (seg, r_cancel)), 'F1 p_include_past: mennyt jakso mukaan, osakerta ja peruttu edelleen pois');
  o := booking.admin_training_overview(false, r_past);
  perform pg_temp.ck(jsonb_array_length(o->'rows') = 1 and (o->'rows'->0->>'rule_id')::bigint = r_past, 'F2 p_rule_id: yksi jakso (myös mennyt)');
  row_past := o->'rows'->0;
  perform pg_temp.ck((row_past->>'participants')::int = 0 and (row_past->>'fill_percent')::int = 0 and (row_past->>'due_total')::numeric = 0, 'F3 tyhjä jakso: 0 osallistujaa, 0 %, 0 euroa');
  o := booking.admin_training_overview(false, seg);
  perform pg_temp.ck(jsonb_array_length(o->'rows') = 1, 'F4 p_rule_id sallii osakerran (sen lukeminen yksittäin)');
  hit := false; begin perform booking.admin_training_overview(false, 999999999); exception when others then hit := true; end;
  perform pg_temp.ck(hit, 'F5 tuntematon p_rule_id: virhe');
  p3 := (booking.admin_product_create('{"name":"t372 Event","price":10,"vat_rate":25.5,"category":"event","active":true}'::jsonb)->>'id')::bigint;
  perform booking.admin_update_product_config(p3, '{"bookable":true,"shop_visible":false}');
  r3 := (booking.admin_event_rule_upsert(null, p3, jsonb_build_object('date', d + 9, 'start_time', '12:00', 'duration_minutes', 60, 'max_persons', 4))->>'id')::bigint;
  hit := false; begin perform booking.admin_training_overview(false, r3); exception when sqlstate 'BK001' then hit := true; end;
  perform pg_temp.ck(hit, 'F6 ei-koulutuksen (tapahtuman) jakso hylätään (not_found)');
  perform pg_temp.ck(not exists(select 1 from jsonb_array_elements(booking.admin_training_overview(true)->'rows') j where (j->>'rule_id')::bigint = r3), 'F7 tapahtuman jakso ei ole koulutuslistassa');

  -- Sama tilaus usealla jaksolla (Full-koulutus näkyy myös sisältyvän Intro-jakson osallistujana): rivit näyttävät molemmat, yhteenveto laskee kerran
  p4 := (booking.admin_product_create('{"name":"t372 Intro","price":200,"vat_rate":25.5,"category":"training","active":true}'::jsonb)->>'id')::bigint;
  perform booking.admin_update_product_config(p4, '{"bookable":true,"shop_visible":false,"course_price":1500,"deposit_amount":200}');
  p5 := (booking.admin_product_create('{"name":"t372 Full","price":200,"vat_rate":25.5,"category":"training","active":true}'::jsonb)->>'id')::bigint;
  perform booking.admin_update_product_config(p5, '{"bookable":true,"shop_visible":false,"course_price":4200,"deposit_amount":200}');
  r_i := (booking.admin_event_rule_upsert(null, p4, jsonb_build_object('date', d + 20, 'start_time', '10:00', 'duration_minutes', 480, 'max_persons', 5))->>'id')::bigint;
  r_f := (booking.admin_event_rule_upsert(null, p5, jsonb_build_object('date', d + 20, 'start_time', '10:00', 'duration_minutes', 480, 'max_persons', 5))->>'id')::bigint;
  r_s := (booking.admin_event_rule_upsert(null, p5, jsonb_build_object('date', d + 27, 'start_time', '10:00', 'duration_minutes', 480, 'max_persons', 5))->>'id')::bigint;
  perform booking.admin_training_segments_set(r_f, array[r_i, r_s]);
  x := booking.admin_training_person_add(r_f, '{"name":"Full Cross","email":"cross372@example.test"}'); oid4 := (x->>'order_id')::bigint;
  select count(*) into ob0 from booking.email_outbox; select count(*) into pay0 from booking.payments; select count(*) into ord0 from booking.orders;
  o := booking.admin_training_overview();
  select j into row_i from jsonb_array_elements(o->'rows') j where (j->>'rule_id')::bigint = r_i;
  select j into row_f from jsonb_array_elements(o->'rows') j where (j->>'rule_id')::bigint = r_f;
  perform pg_temp.ck(row_i is not null and row_f is not null and (row_i->>'participants')::int = 1 and (row_f->>'participants')::int = 1, 'I1 sama tilaus näkyy sekä Intro- että Full-jaksolla (1 + 1)');
  perform pg_temp.ck(not exists(select 1 from jsonb_array_elements(o->'rows') j where (j->>'rule_id')::bigint = r_s), 'I2 piilotettu osakerta ei ole rivinä');
  perform pg_temp.ck((o->'totals'->>'participants')::int = (select count(distinct j->>'order_id') from jsonb_array_elements(o->'rows') rr, lateral jsonb_array_elements(booking.admin_training_people((rr->>'rule_id')::bigint)) j)
    and (o->'totals'->>'participants')::int < (select sum((j->>'participants')::int) from jsonb_array_elements(o->'rows') j), 'I3 totals.participants = eri tilaukset koko listalla (pienempi kuin rivien summa)');
  perform pg_temp.ck((o->'totals'->>'due_total')::numeric < (select sum((j->>'due_total')::numeric) from jsonb_array_elements(o->'rows') j), 'I4 totals.due_total ei laske ristiin näkyvää tilausta kahdesti');
  -- Johku-tuotu tilaus: ei vastaanottaja, ei no_email, näkyy external-luvuissa; summat pysyvät Maksut-välilehden mukaisina
  update booking.orders set external_source = 'johku', external_id = 't372-' || id where id = oid3;
  o := booking.admin_training_overview(false, r2); row_r2 := o->'rows'->0;
  perform pg_temp.ck((row_r2->>'external_orders')::int = 1 and (row_r2->>'email_recipients')::int = 0 and (row_r2->>'no_email_orders')::int = 0 and (row_r2->>'participants')::int = 1, 'G0a Johku-tilaus: external 1, ei vastaanottajaa, ei "ilman sähköpostia"');
  perform pg_temp.ck((row_r2->>'due_external')::numeric = (row_r2->>'due_total')::numeric and (row_r2->>'paid_total')::numeric = 50, 'G0b Johku-tilaus: summat ennallaan, due_external = due_total');
  perform pg_temp.ck((o->'totals'->>'external_orders')::int = 1 and (o->'totals'->>'due_external')::numeric = (row_r2->>'due_total')::numeric, 'G0c totals.external_orders / due_external');
  o := booking.admin_training_overview(false, r); row_r := o->'rows'->0;
  perform pg_temp.ck((row_r->>'external_orders')::int = 0 and (row_r->>'due_external')::numeric = 0, 'G0d kauppatilauksilla external 0');
  -- Peruttu varaus ei näy luvuissa (kaikki tilauksen varaukset perutaan: sekä Full-koulutus että osakerta)
  update booking.reservations set status = 'cancelled' where order_id = oid2;
  o := booking.admin_training_overview(false, r);
  row_r := o->'rows'->0;
  perform pg_temp.ck((row_r->>'participants')::int = 1 and (row_r->>'open_orders')::int = 1 and (row_r->>'due_total')::numeric = 1950 - 570 and (row_r->>'no_email_orders')::int = 0 and (row_r->>'email_recipients')::int = 1, 'G1 peruttu varaus pois: 1 osallistuja, avoin 1380, kaikilla sähköposti');
  perform pg_temp.ck((row_r->>'sold_persons')::int = 1 and (row_r->>'fill_percent')::int = 17, 'G2 myydyt 1, täyttöaste 17 %');
  perform test.logout();

  -- ===== H: ei sivuvaikutuksia (lukufunktio) =====
  perform pg_temp.ck((select count(*) from booking.email_outbox) = ob0, 'H1 email_outbox ennallaan');
  perform pg_temp.ck((select count(*) from booking.payments) = pay0, 'H2 maksut ennallaan funktion kutsujen jälkeen');
  select md5(string_agg(s.key || '=' || s.value::text, '|' order by s.key)) into fl1 from booking.settings s;
  perform pg_temp.ck(fl1 = fl0, 'H3 asetukset (kytkimet) ennallaan');
  perform pg_temp.ck((select count(*) from booking.orders) = ord0, 'H4 tilaukset ennallaan funktion kutsujen jälkeen');
  perform pg_temp.ck(not exists(select 1 from pg_depend d join pg_proc pr on pr.oid = d.refobjid where d.objid = 'booking.admin_training_overview(boolean,bigint,text)'::regprocedure and pr.proname in ('_enqueue_email')), 'H5 ei riippuvuutta _enqueue_email-funktioon');
  perform pg_temp.ck(pg_get_functiondef('booking.admin_training_overview(boolean,bigint,text)'::regprocedure) !~* '_enqueue_email|email_outbox|insert into|update booking|delete from|resend|receipt_auto_send', 'H6 funktion koodissa ei kirjoituksia eikä lähetystä');
  perform pg_temp.ck(true, 'DONE');
end $t$;
select case when ok then 'ok ' else 'ERROR ' end || label from t372_r order by ok, label;
select 'summary: ' || count(*) filter (where ok) || ' ok / ' || count(*) filter (where not ok) || ' errors' from t372_r;
rollback;
