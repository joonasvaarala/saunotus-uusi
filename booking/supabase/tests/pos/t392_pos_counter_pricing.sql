begin;
-- t392: pikakassan hinnoittelu kaikille tuotteille (booking_392): _counter_price / _counter_lines / _counter_checkout / admin_list_products, 8.12.2026.
-- Vaatii migraatiot + booking_392 + fixtures/kb_mock.sql. Yksi transaktio, lopuksi rollback. Ei luo tilauksia, ei ulkoisia kutsuja.
-- EI ajeta DEV- eikä PROD-kannassa (sääntö: testitiedostoja ei ajeta niissä); ajo paikallisessa Postgresissa:
--   psql -X -A -t -d <testikanta> -f booking/supabase/tests/pos/t392_pos_counter_pricing.sql
set local lock_timeout = '3s';
set local statement_timeout = '120s';
create temp table t392_r(ok boolean, label text) on commit drop;
grant all on t392_r to public;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t392_r values (coalesce(p_ok, false), p_label) $$;
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare d text; begin execute p_sql; return 'no error'; exception when others then get stacked diagnostics d = pg_exception_detail; return coalesce(nullif(d, ''), sqlstate); end $$;
create function pg_temp.line(p_items jsonb, p_channel text default 'pos') returns record language sql as $$ select l.*  from booking._counter_lines(p_items, p_channel) l limit 1 $$;
create function pg_temp.as_user(p_uid uuid, p_sql text) returns jsonb language plpgsql as $$
declare v jsonb; v_det text;
begin
  perform test.login(p_uid);
  begin execute 'select (' || p_sql || ')::jsonb' into v;
  exception when others then
    get stacked diagnostics v_det = pg_exception_detail;
    v := jsonb_build_object('err', sqlstate, 'code', v_det, 'msg', sqlerrm);
  end;
  perform test.logout();
  return v;
end $$;
grant execute on function pg_temp.ck(boolean, text), pg_temp.err(text), pg_temp.as_user(uuid, text) to public;

do $t$
declare
  u_stf uuid := test.mk_staff('t392-staff@example.test', 'staff');
  r record; v jsonb; e text; v25 bigint; v26 bigint; ob0 int;
begin
  -- ===== A: rakenne ja oikeudet =====
  perform pg_temp.ck(has_function_privilege('service_role', 'booking._counter_price(bigint,bigint,integer,numeric,date)', 'execute')
     and not has_function_privilege('authenticated', 'booking._counter_price(bigint,bigint,integer,numeric,date)', 'execute')
     and not has_function_privilege('anon', 'booking._counter_price(bigint,bigint,integer,numeric,date)', 'execute'), 'A1 _counter_price vain service_role');
  perform pg_temp.ck((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""']) from pg_proc p where p.pronamespace = 'booking'::regnamespace
     and p.proname in ('_counter_price', '_counter_lines', '_counter_checkout', 'admin_list_products')), 'A2 SECURITY DEFINER + search_path tyhjä');
  perform pg_temp.ck(not has_function_privilege('authenticated', 'booking._counter_lines(jsonb,text)', 'execute')
     and has_function_privilege('authenticated', 'booking.admin_list_products()', 'execute'), 'A3 _counter_lines ei authenticatedille, admin_list_products kyllä');

  -- ===== B: hintatyypit =====
  update booking.product_config set pos_enabled = true where product_id = 44;   -- synkkatrigger lisää pos-kanavan (booking_316); rollback palauttaa
  insert into booking.product_sales_channels (product_id, channel_code) select 44, 'pos' where not exists (select 1 from booking.product_sales_channels where product_id = 44 and channel_code = 'pos');
  -- per_unit (pos-kanava, ennallaan)
  select * into r from booking._counter_lines('[{"product_id":44,"quantity":2}]'::jsonb, 'pos');
  perform pg_temp.ck(r.unit_price = 13 and r.quantity = 2 and r.line_total = 26 and r.pricing is null, 'B1 per_unit pos-tuote ennallaan 2 x 13 €, ei pricing-kenttää');
  -- base_plus_extra_person: Saunahoito 99 + 35 / lisähenkilö
  select * into r from booking._counter_lines('[{"product_id":10,"quantity":1,"unbooked":true,"persons":1}]'::jsonb, 'pos');
  perform pg_temp.ck(r.line_total = 99, 'B2 tuote 10, 1 hlö = 99 €');
  select * into r from booking._counter_lines('[{"product_id":10,"quantity":1,"unbooked":true,"persons":2}]'::jsonb, 'pos');
  perform pg_temp.ck(r.line_total = 134 and r.unit_price = 134 and r.quantity = 1 and r.unbooked and (r.pricing ->> 'extra_persons')::int = 1 and (r.pricing ->> 'package_price')::numeric = 134, 'B3 tuote 10, 2 hlö = 134 €');
  select * into r from booking._counter_lines('[{"product_id":10,"quantity":1,"unbooked":true,"persons":4}]'::jsonb, 'pos');
  perform pg_temp.ck(r.line_total = 204, 'B4 tuote 10, 4 hlö = 204 €');
  select * into r from booking._counter_lines('[{"product_id":11,"quantity":1,"unbooked":true,"persons":3},{"product_id":12,"quantity":1,"unbooked":true,"persons":3}]'::jsonb, 'pos');
  perform pg_temp.ck(r.line_total = 330, 'B5 tuote 11, 3 hlö = 330 €');
  perform pg_temp.ck((select line_total from booking._counter_lines('[{"product_id":12,"quantity":1,"unbooked":true,"persons":3}]'::jsonb, 'pos')) = 430, 'B6 tuote 12, 3 hlö = 430 €');
  perform pg_temp.ck((select line_total from booking._counter_lines('[{"product_id":10,"quantity":2,"unbooked":true,"persons":2}]'::jsonb, 'pos')) = 268, 'B7 tuote 10, 2 hlö x 2 pakettia = 268 €');
  -- per_person: 29 € / hlö, päivämääräsidonnainen joulun hinta valitaan myyntipäivälle
  select * into r from booking._counter_lines('[{"product_id":1,"quantity":1,"unbooked":true,"persons":3}]'::jsonb, 'pos');
  perform pg_temp.ck(r.line_total = 87 and r.quantity = 3 and r.unit_price = 29, 'B8 per_person tuote 1, 3 hlö = 3 x 29 €');
  insert into kb.product_price_variants (product_id, label, price, valid_from, valid_to, active) values (1, 'T392 joulu', 35, '2026-12-24', '2026-12-30', true);
  perform pg_temp.ck((booking._counter_price(1, null, 2, null, date '2026-12-25') ->> 'package_price')::numeric = 70
     and (booking._counter_price(1, null, 2, null, date '2026-12-25') ->> 'variant_auto')::boolean
     and (booking._counter_price(1, null, 2, null, date '2026-12-31') ->> 'package_price')::numeric = 58, 'B9 päivämääräsidonnainen hinta: 24.-30.12. 35 €, muulloin 29 €');
  -- per_hour
  perform pg_temp.ck((booking._counter_price(27, null, null, 1.5, current_date) ->> 'package_price')::numeric = 225
     and (booking._counter_price(27, null, null, null, current_date) ->> 'package_price')::numeric = 150, 'B10 per_hour tuote 27: 1,5 h = 225 €, oletus 1 h = 150 €');
  -- fixed
  perform pg_temp.ck((select line_total from booking._counter_lines('[{"product_id":13,"quantity":1,"unbooked":true}]'::jsonb, 'pos')) = 499, 'B11 fixed tuote 13 = 499 €');
  -- deposit
  perform pg_temp.ck((select line_total from booking._counter_lines('[{"product_id":35,"quantity":1,"unbooked":true}]'::jsonb, 'pos')) = 200, 'B12 deposit tuote 35 = 200 €');
  -- from: vaihtoehto pakollinen, lisähenkilöt sisältyvien yli
  perform pg_temp.ck(pg_temp.err($q$select * from booking._counter_lines('[{"product_id":25,"quantity":1,"unbooked":true}]'::jsonb, 'pos')$q$) = 'variant_required', 'B13 from-tuote 25 ilman vaihtoehtoa: variant_required');
  select id into v25 from kb.product_price_variants where product_id = 25 and active and included_persons = 8 order by id limit 1;
  select * into r from booking._counter_lines(jsonb_build_array(jsonb_build_object('product_id', 25, 'quantity', 1, 'unbooked', true, 'price_variant_id', v25, 'persons', 10)), 'pos');
  perform pg_temp.ck(r.line_total = (select price from kb.product_price_variants where id = v25) + 20 and (r.pricing ->> 'extra_persons')::int = 2 and (r.pricing ->> 'price_variant_id')::bigint = v25, 'B14 from-tuote 25, 10 hlö = vaihtoehdon hinta + 2 x 10 €');
  select * into r from booking._counter_lines(jsonb_build_array(jsonb_build_object('product_id', 25, 'quantity', 1, 'unbooked', true, 'price_variant_id', v25)), 'pos');
  perform pg_temp.ck(r.line_total = (select price from kb.product_price_variants where id = v25) and (r.pricing ->> 'variant_auto')::boolean is false, 'B15 from-tuote ilman henkilömäärää = vaihtoehdon hinta');
  -- muuttuva hinta ja kortit eivät kelpaa tuotteena
  perform pg_temp.ck(pg_temp.err($q$select * from booking._counter_lines('[{"product_id":50,"quantity":1,"unbooked":true}]'::jsonb, 'pos')$q$) = 'not_counter_product', 'B16 muuttuva hinta (50): not_counter_product');
  perform pg_temp.ck(pg_temp.err($q$select * from booking._counter_lines('[{"product_id":38,"quantity":1,"unbooked":true}]'::jsonb, 'pos')$q$) = 'not_counter_product', 'B17 lahjakortti (38): not_counter_product');

  -- ===== C: virheet ja lukitut kentät =====
  perform pg_temp.ck(pg_temp.err($q$select * from booking._counter_lines('[{"product_id":10,"quantity":1,"unbooked":true,"unit_price":1}]'::jsonb, 'pos')$q$) = 'price_locked', 'C1 unit_price -> price_locked');
  perform pg_temp.ck(pg_temp.err($q$select * from booking._counter_lines('[{"product_id":10,"quantity":1,"unbooked":true,"persons":0}]'::jsonb, 'pos')$q$) = 'invalid_items', 'C2 persons 0 -> invalid_items');
  perform pg_temp.ck(pg_temp.err($q$select * from booking._counter_lines('[{"product_id":10,"quantity":1,"unbooked":true,"persons":201}]'::jsonb, 'pos')$q$) = 'invalid_items', 'C3 persons 201 -> invalid_items');
  perform pg_temp.ck(pg_temp.err($q$select * from booking._counter_lines('[{"product_id":27,"quantity":1,"unbooked":true,"hours":24.5}]'::jsonb, 'pos')$q$) = 'invalid_items', 'C4 hours 24,5 -> invalid_items');
  perform pg_temp.ck(pg_temp.err($q$select * from booking._counter_lines('[{"product_id":27,"quantity":1,"unbooked":true,"hours":1.234}]'::jsonb, 'pos')$q$) = 'invalid_items', 'C5 hours 3 desimaalia -> invalid_items');
  perform pg_temp.ck(pg_temp.err($q$select * from booking._counter_lines('[{"product_id":10,"quantity":1,"unbooked":true,"price_variant_id":999999}]'::jsonb, 'pos')$q$) = 'invalid_variant', 'C6 vieras price_variant_id -> invalid_variant');
  perform pg_temp.ck(pg_temp.err($q$select * from booking._counter_lines('[{"product_id":10,"quantity":1,"persons":2}]'::jsonb, 'pos')$q$) = 'not_counter_product', 'C7 tuoteriviä ei myydä ilman pos-kanavaa (10 ei pos)');
  perform pg_temp.ck(pg_temp.err($q$select * from booking._counter_lines('[{"product_id":44,"quantity":1,"persons":2}]'::jsonb, 'fridge')$q$) = 'price_locked', 'C8 kylmälaitteen rivi ei ota persons-kenttää');
  -- toisen tuotteen hintavaihtoehto ei kelpaa
  select id into v26 from kb.product_price_variants where product_id = 26 and active order by id limit 1;
  perform pg_temp.ck(pg_temp.err(format($q$select * from booking._counter_lines('[{"product_id":25,"quantity":1,"unbooked":true,"price_variant_id":%s}]'::jsonb, 'pos')$q$, v26)) = 'invalid_variant', 'C9 toisen tuotteen hintavaihtoehto -> invalid_variant');

  -- ===== E: koko ketju admin_pos_checkout -> tilausrivi (pricing talteen price_breakdown-kenttään, palautuu lines[].pricing) =====
  select count(*) into ob0 from booking.email_outbox;
  v := pg_temp.as_user(u_stf, format('booking.admin_pos_checkout(%L::jsonb, %L, null)',
        '[{"product_id":10,"quantity":1,"unbooked":true,"persons":2,"note":"2 hlö"},{"product_id":44,"quantity":1}]', 'fi'));
  perform pg_temp.ck(v ->> 'err' is null and (v ->> 'total')::numeric = 147, 'E1 admin_pos_checkout: 134 + 13 = 147 € (' || coalesce(v ->> 'total', v::text) || ')');
  perform pg_temp.ck((select count(*) from jsonb_array_elements(v -> 'lines') l where l ? 'pricing' and (l -> 'pricing' ->> 'package_price')::numeric = 134) = 1, 'E2 lines[].pricing palautuu hintalaskennan rivillä');
  perform pg_temp.ck(exists (select 1 from booking.order_items oi where oi.order_id = (v ->> 'order_id')::bigint and (oi.price_breakdown -> 'pricing' ->> 'package_price')::numeric = 134), 'E3 price_breakdown.pricing talletettu tilausriville');
  v := pg_temp.as_user(u_stf, format('booking.admin_pos_checkout(%L::jsonb, %L, null)', '[{"product_id":25,"quantity":1,"unbooked":true}]', 'fi'));
  perform pg_temp.ck(v ->> 'code' = 'variant_required', 'E4 admin_pos_checkout: from-tuote ilman vaihtoehtoa -> variant_required');
  perform pg_temp.ck((select count(*) from booking.email_outbox) = ob0, 'E5 ei viestejä');

  -- ===== D: admin_list_products palauttaa uudet kentät =====
  perform pg_temp.ck((select count(*) from pg_proc where pronamespace = 'booking'::regnamespace and proname = 'admin_list_products' and pg_get_functiondef(oid) like '%deposit_amount%' and pg_get_functiondef(oid) like '%extra_person_price%' and pg_get_functiondef(oid) like '%persons_max%') = 1, 'D1 admin_list_products: included_persons, extra_person_price, deposit_amount, persons_min/max');
end $t$;

select (case when ok then 'ok ' else 'ERR ' end) || label from t392_r order by ok, label;
select 'summary: ' || count(*) filter (where ok) || ' ok / ' || count(*) filter (where not ok) || ' errors' from t392_r;
rollback;
