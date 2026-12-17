-- t409: tapahtumaviestin vastaanottajat sisältävät Johku-tuodut osallistujat (booking_409, KOO-43).
-- Ajo (psql, paikallinen PG17, migraatiot + booking_409 ja fixtures/10_test_helpers.sql ajettu):
--   cd booking/supabase/tests && psql -X -v ON_ERROR_STOP=0 -f t409_event_message_johku.sql
-- Kaikki yhdessä transaktiossa; lopussa rollback. Vain paikalliseen testikantaan, ei DEV/PROD.
-- Lähetysosa (p_confirm=true) kirjoittaa vain transaktion sisälle jonoon jääviä rivejä, jotka perutaan rollbackissa.
begin;
set local lock_timeout = '3s';
create temp table t409_r(ok boolean, label text);
grant all on t409_r to public;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t409_r values (coalesce(p_ok, false), p_label) $$;
create function pg_temp.nos(p jsonb) returns text language sql as $$
  select coalesce(string_agg(e ->> 'order_no', ',' order by (e ->> 'order_no')::bigint), '') from jsonb_array_elements(p -> 'recipients') e $$;

-- Apufunktio: Johku-tapahtumavaraus ilman rule_id:tä (kuten tuotannossa), alku +1 min
create function pg_temp.mk_johku(p_rule bigint, p_date date, p_persons int, p_email text, p_name text, p_shift interval default interval '1 minute')
returns bigint language plpgsql as $$
declare res jsonb; v_res bigint; v_ord bigint;
begin
  perform test.anon('10.409.0.' || (floor(random()*200)+1)::int);
  res := test.pub_book(p_rule, p_date, p_persons, p_email, p_name);
  perform test.logout();
  select r.id, r.order_id into v_res, v_ord from booking.reservations r join booking.orders o on o.id = r.order_id
    join booking.customers c on c.id = o.customer_id where r.rule_id = p_rule and c.email = p_email order by r.id desc limit 1;
  update booking.orders set external_source = 'johku', external_id = 't409-o' || v_ord, status = 'confirmed' where id = v_ord;
  update booking.reservations
     set rule_id = null, pool_ids = '{}', external_source = 'johku', external_id = 't409-r' || v_res, status = 'confirmed', hold_expires_at = null,
         starts_at = starts_at + p_shift, ends_at = ends_at + p_shift
   where id = v_res;
  return v_res;
end $$;

update booking.settings set value = '400'::jsonb where key = 'booking_horizon_days';
update booking.settings set value = '"pay_later"'::jsonb where key = 'public_payment_mode';
update booking.settings set value = 'true'::jsonb where key = 'events.sale_enabled';

do $t$
declare
  u_mgr uuid := test.mk_staff('t409-mgr@example.test', 'manager');
  d date := date '2027-05-06';
  res jsonb; v_rule bigint; v_rule2 bigint; v_rule3 bigint;
  r_shop1 bigint; r_shop2 bigint; r_j1 bigint; r_j2 bigint; r_j2b bigint; r_j3 bigint; r_jc bigint; r_jbad bigint; r_jhid bigint; r_jfar bigint; r_tr bigint;
  o_shop1 text; o_shop2 text; o_j1 text; o_j2 text; o_j3 text; o_tr text;
  v_exp text; v_before int; v_after int; v_queued text;
begin
  update booking.product_config set bookable = true, shop_visible = true, lifecycle = 'current', max_persons = 30, min_persons = 1 where product_id = 33;
  perform test.login(u_mgr);
  v_rule := (booking.admin_event_rule_upsert(null, 33, jsonb_build_object('date', d, 'start_time', '16:00', 'duration_minutes', 120, 'max_persons', 30)) ->> 'id')::bigint;
  -- toinen kerta samana päivänä klo 20 (ei saa Johku-varauksia klo 16 kerralta)
  v_rule2 := (booking.admin_event_rule_upsert(null, 33, jsonb_build_object('date', d, 'start_time', '20:00', 'duration_minutes', 60, 'max_persons', 10)) ->> 'id')::bigint;
  perform test.logout();

  -- Kaksi kauppatilausta
  perform test.anon('10.409.1.1'); res := test.pub_book(v_rule, d, 1, 't409-shop1@example.com', 'Kauppa Yksi'); perform test.logout();
  perform test.anon('10.409.1.2'); res := test.pub_book(v_rule, d, 1, 't409-shop2@example.com', 'Kauppa Kaksi'); perform test.logout();
  -- Johku: 2 hlö, 1+1 hlö samalla tilauksella (kaksi varausta), 1 hlö
  r_j1 := pg_temp.mk_johku(v_rule, d, 2, 't409-j1@example.com', 'Johku Yksi');
  r_j2 := pg_temp.mk_johku(v_rule, d, 1, 't409-j2@example.com', 'Johku Kaksi');
  -- toinen Johku-varaus samalle tilaukselle (kuten tuotannon 13746)
  insert into booking.reservations(order_id, order_item_id, product_id, rule_id, space_id, mode, starts_at, ends_at, persons, pool_ids, status, external_source, external_id)
  select x.order_id, x.order_item_id, x.product_id, null, x.space_id, x.mode, x.starts_at, x.ends_at, 1, '{}', 'confirmed', 'johku', 't409-r' || x.id || 'b'
    from booking.reservations x where x.id = r_j2 returning id into r_j2b;
  r_j3 := pg_temp.mk_johku(v_rule, d, 1, 't409-j3@example.com', 'Johku Kolme');
  -- Johku: peruttu, virheellinen sähköposti, piilotettu, liian kaukana (±30 min ulkopuolella)
  r_jc := pg_temp.mk_johku(v_rule, d, 1, 't409-jc@example.com', 'Johku Peruttu');
  update booking.reservations set status = 'cancelled', cancelled_at = now() where id = r_jc;
  r_jbad := pg_temp.mk_johku(v_rule, d, 1, 't409-jbad@example.com', 'Johku Huono');
  update booking.customers set email = 'ei-osoite' where id = (select o.customer_id from booking.reservations x join booking.orders o on o.id = x.order_id where x.id = r_jbad);
  r_jhid := pg_temp.mk_johku(v_rule, d, 1, 't409-jhid@example.com', 'Johku Piilotettu');
  update booking.reservations set hidden_at = now() where id = r_jhid;
  r_jfar := pg_temp.mk_johku(v_rule, d, 1, 't409-jfar@example.com', 'Johku Kaukana', interval '45 minutes');
  -- Johku-tilaus, jonka varauksella on rule_id (koulutustyyppi: order.external_source='johku', reservation.external_source null)
  perform test.anon('10.409.1.3'); res := test.pub_book(v_rule, d, 1, 't409-tr@example.com', 'Johku Koulutus'); perform test.logout();
  select r.id into r_tr from booking.reservations r join booking.orders o on o.id = r.order_id join booking.customers c on c.id = o.customer_id
   where r.rule_id = v_rule and c.email = 't409-tr@example.com';
  update booking.orders set external_source = 'johku', external_id = 't409-tr' || id, status = 'completed' where id = (select order_id from booking.reservations where id = r_tr);

  select o.order_no::text into o_shop1 from booking.orders o join booking.customers c on c.id = o.customer_id where c.email = 't409-shop1@example.com';
  select o.order_no::text into o_shop2 from booking.orders o join booking.customers c on c.id = o.customer_id where c.email = 't409-shop2@example.com';
  select o.order_no::text into o_j1 from booking.reservations x join booking.orders o on o.id = x.order_id where x.id = r_j1;
  select o.order_no::text into o_j2 from booking.reservations x join booking.orders o on o.id = x.order_id where x.id = r_j2;
  select o.order_no::text into o_j3 from booking.reservations x join booking.orders o on o.id = x.order_id where x.id = r_j3;
  select o.order_no::text into o_tr from booking.reservations x join booking.orders o on o.id = x.order_id where x.id = r_tr;
  perform pg_temp.ck((select rule_id is null and external_source = 'johku' from booking.reservations where id = r_j1), 'A1: Johku-varaus ilman rule_id:tä luotu');

  select string_agg(n, ',' order by n::bigint) into v_exp from unnest(array[o_shop1, o_shop2, o_j1, o_j2, o_j3, o_tr]) n;

  perform test.login(u_mgr);
  res := booking.admin_event_message_send(33, v_rule, 'Tervetuloa', 'Nähdään huomenna.', false);
  perform pg_temp.ck(pg_temp.nos(res) = v_exp, 'B1: esikatselu, kerta: kauppa + Johku (rule_id null) + Johku (rule_id asetettu): ' || pg_temp.nos(res) || ' odotettu ' || v_exp);
  perform pg_temp.ck((res ->> 'recipient_count')::int = 6 and (res ->> 'sent')::boolean = false, 'B2: recipient_count 6, ei lähetystä');
  perform pg_temp.ck((res ->> 'skipped_count')::int = 1, 'B3: virheellinen sähköposti ohitetaan (skipped 1): ' || (res ->> 'skipped_count'));
  perform pg_temp.ck((select (e ->> 'persons')::int from jsonb_array_elements(res -> 'recipients') e where e ->> 'order_no' = o_j1) = 2, 'B4: Johku-tilauksen henkilömäärä 2');
  perform pg_temp.ck((select count(*) from jsonb_array_elements(res -> 'recipients') e where e ->> 'order_no' = o_j2) = 1
    and (select (e ->> 'persons')::int from jsonb_array_elements(res -> 'recipients') e where e ->> 'order_no' = o_j2) = 2, 'B5: saman Johku-tilauksen kaksi varausta: kerran listassa, henkilöt 1 + 1 = 2');
  perform pg_temp.ck(not exists (select 1 from jsonb_array_elements(res -> 'recipients') e
     join booking.orders o on o.order_no::text = e ->> 'order_no' join booking.customers c on c.id = o.customer_id
     where c.name in ('Johku Peruttu', 'Johku Huono', 'Johku Piilotettu', 'Johku Kaukana')), 'B6: peruttu, virheellinen osoite, piilotettu ja ±30 min ulkopuolinen Johku-varaus eivät ole vastaanottajissa');

  res := booking.admin_event_message_send(33, null, 'Tervetuloa', 'Nähdään huomenna.', false);
  perform pg_temp.ck(pg_temp.nos(res) = v_exp, 'C1: esikatselu, kaikki kerrat (rule_id null kuten 17.12. lähetys): ' || pg_temp.nos(res));

  res := booking.admin_event_message_send(33, v_rule2, 'Tervetuloa', 'Nähdään.', false);
  perform pg_temp.ck((res ->> 'recipient_count')::int = 0 and (res ->> 'skipped_count')::int = 0, 'D1: toinen kerta klo 20 ei saa klo 16 Johku-varauksia');

  -- Lähetys (transaktion sisällä): jonoon samat 6 tilausta
  select count(*) into v_before from booking.email_outbox where kind = 'event_message';
  res := booking.admin_event_message_send(33, v_rule, 'Tervetuloa', 'Nähdään huomenna.', true);
  select count(*) into v_after from booking.email_outbox where kind = 'event_message';
  select string_agg(o.order_no::text, ',' order by o.order_no) into v_queued from booking.email_outbox e join booking.orders o on o.id = e.order_id
   where e.kind = 'event_message' and e.dedupe_key like 'event_message:' || (res ->> 'id') || ':%';
  perform pg_temp.ck((res ->> 'sent')::boolean and v_after = v_before + 6 and v_queued = v_exp, 'E1: lähetys jonottaa samat 6 tilausta: ' || coalesce(v_queued, ''));
  perform test.logout();

  -- Johku-peruutus poistaa vastaanottajista
  update booking.reservations set status = 'cancelled', cancelled_at = now() where id = r_j3;
  perform test.login(u_mgr);
  res := booking.admin_event_message_send(33, v_rule, 'Tervetuloa', 'Nähdään huomenna.', false);
  perform test.logout();
  perform pg_temp.ck(not (o_j3 = any (string_to_array(pg_temp.nos(res), ','))), 'F1: peruttu Johku-tilaus ei ole vastaanottajissa: ' || pg_temp.nos(res));
  perform pg_temp.ck((res ->> 'recipient_count')::int = 5, 'F2: recipient_count 5 peruutuksen jälkeen');
end $t$;


-- ===== KOO-43 laajennus: koulutusviesti, asiakasviesti ja vahvistuksen uudelleenlähetys =====
create function pg_temp.ornos(p jsonb) returns text language sql as $$
  select coalesce(string_agg(e ->> 'order_no', ',' order by (e ->> 'order_no')::bigint), '') from jsonb_array_elements(p -> 'recipients') e $$;

do $t$
declare
  u_mgr uuid := test.mk_staff('t409b-mgr@example.test', 'manager');
  d date := date '2027-05-13';
  p bigint; v_rule bigint; res jsonb; o jsonb;
  r_j bigint; r_jc bigint; o_shop text; o_j text; o_jc text; v_ids text; n0 int; n1 int; v_ord bigint;
begin
  update booking.settings set value = '400'::jsonb where key = 'booking_horizon_days';
  update booking.settings set value = '"pay_later"'::jsonb where key = 'public_payment_mode';
  update booking.settings set value = 'true'::jsonb where key = 'events.sale_enabled';
  update booking.integration_config set mode = 'dry_run' where key = 'resend';

  perform test.login(u_mgr); reset role;
  p := (booking.admin_product_create('{"name":"t409 Koulutus","name_en":"t409 Training","price":200,"vat_rate":25.5,"category":"training","active":true}'::jsonb)->>'id')::bigint;
  perform booking.admin_update_product_config(p, '{"bookable":true,"shop_visible":true,"course_price":1950,"deposit_amount":570}');
  v_rule := (booking.admin_event_rule_upsert(null, p, jsonb_build_object('date', d, 'start_time', '10:00', 'duration_minutes', 480, 'max_persons', 6))->>'id')::bigint;
  perform test.logout();
  perform pg_temp.ck(v_rule is not null, 'G0: koulutusjakso luotu');

  perform test.login(u_mgr); res := booking.admin_training_person_add(v_rule, '{"name":"Koulutus Kauppa","email":"t409b-shop@example.com","language":"fi"}'); perform test.logout();
  -- Johku-koulutustilaus, jonka varauksella on rule_id (kuten tuotannon 13819 / 12534)
  perform test.login(u_mgr); res := booking.admin_training_person_add(v_rule, '{"name":"Koulutus Johku","email":"t409b-j@example.com","language":"fi"}'); perform test.logout();
  v_ord := (res ->> 'order_id')::bigint;
  select r.id into r_j from booking.reservations r where r.order_id = v_ord and r.rule_id = v_rule limit 1;
  update booking.orders set external_source = 'johku', external_id = 't409b-j', status = 'completed' where id = v_ord;
  -- Johku-koulutus, peruttu varaus
  perform test.login(u_mgr); res := booking.admin_training_person_add(v_rule, '{"name":"Koulutus Johku Peruttu","email":"t409b-jc@example.com","language":"fi"}'); perform test.logout();
  select r.id into r_jc from booking.reservations r where r.order_id = (res ->> 'order_id')::bigint and r.rule_id = v_rule limit 1;
  update booking.orders set external_source = 'johku', external_id = 't409b-jc' where id = (select order_id from booking.reservations where id = r_jc);
  update booking.reservations set status = 'cancelled', cancelled_at = now() where id = r_jc;

  select o.order_no::text into o_shop from booking.orders o join booking.customers c on c.id = o.customer_id where c.email = 't409b-shop@example.com';
  select o.order_no::text into o_j from booking.reservations x join booking.orders o on o.id = x.order_id where x.id = r_j;
  select o.order_no::text into o_jc from booking.reservations x join booking.orders o on o.id = x.order_id where x.id = r_jc;

  -- G: koulutusviestin vastaanottajat (esikatselu ja lähetys käyttävät tätä)
  select string_agg(e ->> 'order_id', ',') into v_ids from jsonb_array_elements(booking._training_message_recipients(v_rule)) e;
  perform pg_temp.ck((select count(*) from jsonb_array_elements(booking._training_message_recipients(v_rule)) e) = 2
    and exists (select 1 from jsonb_array_elements(booking._training_message_recipients(v_rule)) e join booking.orders o on o.id = (e ->> 'order_id')::bigint where o.order_no::text = o_j)
    and exists (select 1 from jsonb_array_elements(booking._training_message_recipients(v_rule)) e join booking.orders o on o.id = (e ->> 'order_id')::bigint where o.order_no::text = o_shop)
    and not exists (select 1 from jsonb_array_elements(booking._training_message_recipients(v_rule)) e join booking.orders o on o.id = (e ->> 'order_id')::bigint where o.order_no::text = o_jc),
    'G1: koulutusviestin vastaanottajissa kauppa + Johku, ei peruttu Johku');
  perform test.login(u_mgr);
  res := booking.admin_training_message_preview(v_rule, '{"fi":{"subject":"Hei","body":"Tervetuloa koulutukseen"},"en":{"subject":"Hi","body":"Welcome to the course"}}'::jsonb);
  perform pg_temp.ck(jsonb_array_length(res -> 'recipients') = 2
    and exists (select 1 from jsonb_array_elements(res -> 'recipients') e join booking.orders o on o.id = (e ->> 'order_id')::bigint where o.order_no::text = o_j),
    'G2: koulutusviestin esikatselu sisältää Johku-tilauksen');
  o := booking.admin_training_overview(true, v_rule, null);
  perform pg_temp.ck((o -> 'rows' -> 0 ->> 'email_recipients')::int = 2, 'G3: yhteenveto email_recipients 2: ' || coalesce(o -> 'rows' -> 0 ->> 'email_recipients', ''));
  perform test.logout();

  -- H: asiakasviesti päivän ja tuotteen perusteella (esikatselu)
  perform test.login(u_mgr);
  res := booking.admin_customer_message_send(d, d, array[p], 'Hei', 'Teksti FI', 'Hi', 'Text EN', false);
  perform test.logout();
  perform pg_temp.ck(position(o_j in pg_temp.ornos(res)) > 0 and position(o_shop in pg_temp.ornos(res)) > 0 and position(o_jc in pg_temp.ornos(res)) = 0,
    'H1: asiakasviestin esikatselu: kauppa + Johku, ei peruttu Johku: ' || pg_temp.ornos(res));
  perform pg_temp.ck((res ->> 'sent')::boolean = false, 'H2: esikatselu ei lähetä');

  -- I: yksittäisen tilauksen vahvistuksen uudelleenlähetys
  select count(*) into n0 from booking.email_outbox where order_id = (select order_id from booking.reservations where id = r_j) and kind = 'order_confirmation';
  perform test.login(u_mgr);
  begin
    res := booking.admin_resend_confirmation((select order_id from booking.reservations where id = r_j));
  exception when others then res := jsonb_build_object('err', sqlerrm);
  end;
  perform test.logout();
  select count(*) into n1 from booking.email_outbox where order_id = (select order_id from booking.reservations where id = r_j) and kind = 'order_confirmation';
  perform pg_temp.ck((res ->> 'ok')::boolean and n1 = n0 + 1, 'I1: Johku-tilauksen vahvistus jonottuu uudelleen: ' || coalesce(res::text, ''));
end $t$;

select count(*) filter (where ok) as pass, count(*) filter (where not ok) as fail from t409_r;
select case when ok then 'PASS ' else 'FAIL ' end || label from t409_r;
rollback;
