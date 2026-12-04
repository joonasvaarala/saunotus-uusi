begin;
-- t374: asiakkaan tagit, asiakasliput, lähetettyjen viestien lista, yhdistäminen/anonymisointi tageilla ja triggerifunktioiden ACL (booking_374), 4.12.2026.
-- Vaatii migraatiot + booking_374 + fixtures/10_test_helpers.sql. Yksi transaktio; lopuksi rollback (myös hetkellisesti päälle kytketyt kytkimet). Ei ulkoisia kutsuja, ei lähetä mitään.
-- Ajo: psql -X -A -t -d <testikanta> -f booking/supabase/tests/t374_customer_tags_flags_emails.sql
set local lock_timeout = '3s';
set local statement_timeout = '120s';
create temp table t374_r(ok boolean, label text) on commit drop;
grant all on t374_r to public;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t374_r values (coalesce(p_ok, false), p_label) $$;
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare d text; begin execute p_sql; return 'no error'; exception when others then get stacked diagnostics d = pg_exception_detail; return coalesce(nullif(d, ''), sqlstate) || ' :: ' || sqlerrm; end $$;
grant execute on function pg_temp.ck(boolean, text), pg_temp.err(text) to public;

do $t$
declare
  u_adm uuid := test.mk_staff('t374-admin@example.test', 'admin');
  u_stf uuid := test.mk_staff('t374-staff@example.test', 'staff');
  u_non uuid := test.mk_user('t374-nonstaff@example.test');
  v_space bigint := (select id from booking.resources order by id limit 1);
  c1 bigint; c6 bigint; c2 bigint; c3 bigint; c4 bigint; c5 bigint; o1 bigint; o2 bigint; o3 bigint; r1 bigint;
  v jsonb; e text; n int; tg text[]; ob0 int; pay0 int; rc0 int; ord0 int; aud0 int; set0 text; set1 text; plan jsonb;
  d_old text;
begin
  -- ===== A: rakenne, oikeudet, triggerifunktioiden ACL =====
  perform pg_temp.ck(exists (select 1 from information_schema.columns where table_schema = 'booking' and table_name = 'customers' and column_name = 'tags' and data_type = 'ARRAY' and is_nullable = 'NO' and column_default like '%{}%'), 'A1 tags text[] not null default {}');
  perform pg_temp.ck(exists (select 1 from pg_constraint where conname = 'customers_tags_allowed' and conrelid = 'booking.customers'::regclass), 'A2 rajoite customers_tags_allowed');
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.admin_customer_flags(bigint[])', 'execute') and has_function_privilege('authenticated', 'booking.admin_customer_flags(bigint[])', 'execute')
     and not has_function_privilege('anon', 'booking.admin_customer_emails(bigint,integer)', 'execute') and has_function_privilege('authenticated', 'booking.admin_customer_emails(bigint,integer)', 'execute')
     and not has_function_privilege('authenticated', 'booking._customer_tags_norm(jsonb)', 'execute') and not has_function_privilege('anon', 'booking._customer_tags_norm(jsonb)', 'execute'), 'A3 uusien funktioiden ACL');
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.admin_update_customer(bigint,jsonb)', 'execute') and has_function_privilege('authenticated', 'booking.admin_update_customer(bigint,jsonb)', 'execute'), 'A4 admin_update_customer: ACL ennallaan (anon ei, authenticated kyllä)');
  perform pg_temp.ck((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""']) from pg_proc p where p.pronamespace = 'booking'::regnamespace
     and p.proname in ('_customer_tags_norm', 'admin_customer_flags', 'admin_customer_emails', 'admin_update_customer')), 'A5 SECURITY DEFINER + search_path tyhjä');
  perform pg_temp.ck((select bool_and(not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute') and has_function_privilege('postgres', p.oid, 'execute'))
     from pg_proc p where p.pronamespace = 'booking'::regnamespace and p.proname in ('_day_closing_guard', '_gc_suspended_guard_trg', '_refunds_gc_guard_trg', '_refunds_gc_hold_trg', '_space_blocks_waitlist_trg', '_vc_partner_ref_guard_trg', 'payments_no_zero_paid_trg')
       and p.prorettype = 'pg_catalog.trigger'::regtype), 'A6 7 triggerifunktiota: ei PUBLIC/anon/authenticated EXECUTEa');
  perform pg_temp.ck((select count(*) from pg_proc p where p.pronamespace = 'booking'::regnamespace and p.prorettype = 'pg_catalog.trigger'::regtype and p.proacl is null) = 0, 'A7 booking-skeemassa ei triggerifunktiota oletus-ACL:llä');

  -- ===== testidata =====
  insert into booking.customers (name, email) values ('T374 Yksi', 't374-1@example.test') returning id into c1;
  insert into booking.customers (name, email) values ('T374 Kaksi', 't374-2@example.test') returning id into c2;
  insert into booking.customers (name, email) values ('T374 Kolme', 't374-3@example.test') returning id into c3;
  insert into booking.customers (name, email) values ('T374 Nelja', 't374-4@example.test') returning id into c4;
  insert into booking.customers (name, email) values ('T374 Viisi', 't374-5@example.test') returning id into c5;
  set local session_replication_role = replica;
  insert into booking.orders (order_no, customer_id, status, payment_status, total_gross, locale, source_channel, created_at) values (937401, c2, 'confirmed', 'paid', 50, 'fi', 'web', now() - interval '20 days') returning id into o1;
  insert into booking.orders (order_no, customer_id, status, payment_status, total_gross, locale, source_channel, created_at) values (937402, c3, 'confirmed', 'paid', 50, 'fi', 'web', now() - interval '10 days') returning id into o2;
  insert into booking.orders (order_no, customer_id, status, payment_status, total_gross, locale, source_channel, created_at) values (937403, c1, 'confirmed', 'paid', 50, 'fi', 'web', now() - interval '5 days') returning id into o3;
  insert into booking.reservations (order_id, space_id, mode, starts_at, ends_at, persons, status) values
    (o1, v_space, 'shared', now() - interval '19 days', now() - interval '19 days' + interval '2 hours', 2, 'no_show'),
    (o1, v_space, 'shared', now() - interval '12 days', now() - interval '12 days' + interval '2 hours', 2, 'no_show'),
    (o1, v_space, 'shared', now() - interval '8 days', now() - interval '8 days' + interval '2 hours', 2, 'completed');
  insert into booking.reservations (order_id, space_id, mode, starts_at, ends_at, persons, status, hidden_at) values
    (o2, v_space, 'shared', now() - interval '9 days', now() - interval '9 days' + interval '2 hours', 2, 'no_show', now());
  insert into booking.email_outbox (kind, status, dedupe_key, order_id, payload, created_at, sent_at, attempts) values
    ('order_confirmation', 'sent', 't374-a', o3, '{"secret":"sisalto-ei-ulos"}', now() - interval '4 days', now() - interval '4 days', 1),
    ('receipt', 'failed', 't374-b', o3, '{}', now() - interval '3 days', null, 3),
    ('newsletter', 'sent', 't374-c', null, '{"to_email":"T374-1@Example.test"}', now() - interval '2 days', now() - interval '2 days', 1),
    ('order_confirmation', 'sent', 't374-d', o2, '{}', now() - interval '1 days', now() - interval '1 days', 1);
  set local session_replication_role = origin;
  select count(*) into ob0 from booking.email_outbox; select count(*) into pay0 from booking.payments; select count(*) into rc0 from booking.receipts; select count(*) into ord0 from booking.orders;
  select count(*) into aud0 from booking.audit_log;
  select md5(string_agg(key || '=' || value::text, '|' order by key)) into set0 from booking.settings where key not like 'rl\_%' escape '\' and key not in ('customer_merge_enabled', 'customer_anonymize_enabled');

  -- ===== B: tagien asetus admin_update_customer-kutsulla =====
  perform test.login(u_stf);
  v := booking.admin_update_customer(c1, jsonb_build_object('tags', jsonb_build_array('vip', 'allergy', 'vip')));
  perform pg_temp.ck((v ->> 'ok')::boolean, 'B1 tagit asetettu (henkilökunta, customers.manage)');
  perform test.logout();
  select tags into tg from booking.customers where id = c1;
  perform pg_temp.ck(tg = array['allergy', 'vip'], 'B2 tagit järjestetty ja duplikaatit pois: ' || tg::text);
  perform test.login(u_stf);
  v := booking.admin_update_customer(c1, jsonb_build_object('tags', jsonb_build_array('vip', 'allergy', 'pays_on_site'), 'phone', '+358401234567'));
  perform test.logout();
  perform pg_temp.ck((select tags = array['allergy', 'pays_on_site', 'vip'] and phone = '+358401234567' from booking.customers where id = c1), 'B3 tagit + muu kenttä samassa kutsussa');
  perform test.login(u_stf);
  v := booking.admin_update_customer(c1, jsonb_build_object('phone', '+358407654321'));
  perform test.logout();
  perform pg_temp.ck((select tags = array['allergy', 'pays_on_site', 'vip'] and phone = '+358407654321' from booking.customers where id = c1), 'B4 ilman tags-avainta tagit säilyvät');
  perform test.login(u_stf);
  e := pg_temp.err(format('select booking.admin_update_customer(%s, %L::jsonb)', c1, '{"tags":["vip","hacker"]}'));
  perform pg_temp.ck(e like 'invalid_tags%', 'B5 tuntematon tagi -> invalid_tags ' || e);
  e := pg_temp.err(format('select booking.admin_update_customer(%s, %L::jsonb)', c1, '{"tags":"vip"}'));
  perform pg_temp.ck(e like 'invalid_tags%', 'B6 ei-taulukko -> invalid_tags ' || e);
  e := pg_temp.err(format('select booking.admin_update_customer(%s, %L::jsonb)', c1, '{"tags":[1]}'));
  perform pg_temp.ck(e like 'invalid_tags%', 'B7 ei-merkkijono -> invalid_tags ' || e);
  e := pg_temp.err(format('select booking.admin_update_customer(%s, %L::jsonb)', c1, '{"tags":null}'));
  perform pg_temp.ck(e like 'invalid_tags%', 'B8 null -> invalid_tags ' || e);
  e := pg_temp.err(format('select booking.admin_update_customer(%s, %L::jsonb)', c1, '{"nonsense":1}'));
  perform pg_temp.ck(e like 'unknown_field%', 'B9 tuntematon kenttä edelleen unknown_field ' || e);
  e := pg_temp.err(format('select booking.admin_update_customer(%s, %L::jsonb)', c1, '{"tags":["vip"],"email":"ei-sahkoposti"}'));
  perform pg_temp.ck(e like 'invalid_email%', 'B10 virheellinen muu kenttä estää myös tagit ' || e);
  perform test.logout();
  perform pg_temp.ck((select tags = array['allergy', 'pays_on_site', 'vip'] from booking.customers where id = c1), 'B11 virhekutsut eivät muuttaneet tageja');
  perform test.login(u_stf);
  e := pg_temp.err('select booking.admin_update_customer(999999999, ''{"tags":["vip"]}'')');
  perform pg_temp.ck(e like 'not_found%', 'B12 tuntematon asiakas -> not_found ' || e);
  v := booking.admin_update_customer(c1, '{"tags":[]}');
  perform test.logout();
  perform pg_temp.ck((select tags = '{}' from booking.customers where id = c1), 'B13 tyhjä taulukko tyhjentää tagit');
  perform test.login(u_non);
  e := pg_temp.err(format('select booking.admin_update_customer(%s, %L::jsonb)', c1, '{"tags":["vip"]}'));
  perform test.logout();
  perform pg_temp.ck(e like 'forbidden%', 'B14 ei-henkilökunta (ilman customers.manage) -> forbidden ' || e);
  perform test.anon();
  e := pg_temp.err(format('select booking.admin_update_customer(%s, %L::jsonb)', c1, '{"tags":["vip"]}'));
  perform test.logout();
  perform pg_temp.ck(e like '%permission denied%' or e like '%42501%', 'B15 anon ei voi kutsua ' || e);
  begin update booking.customers set tags = array['vip', 'ei-sallittu'] where id = c1; e := 'no error'; exception when check_violation then e := 'check_violation'; end;
  perform pg_temp.ck(e = 'check_violation', 'B16 rajoite estää suoran kirjoituksen');
  e := pg_temp.err(format('select booking._update_customer_core(%s, %L::jsonb)', c1, '{"tags":["vip"]}'));
  perform pg_temp.ck(e like 'unknown_field%', 'B17 _update_customer_core ei hyväksy tags (svc_update_customer ei voi asettaa) ' || e);
  perform pg_temp.ck((select count(*) from booking.audit_log where table_name = 'customers' and row_pk = c1::text and action = 'UPDATE') >= 2, 'B18 muutokset jättävät audit-jäljen');
  update booking.customers set anonymized_at = now() where id = c5;
  perform test.login(u_adm);
  e := pg_temp.err(format('select booking.admin_update_customer(%s, %L::jsonb)', c5, '{"tags":["vip"]}'));
  perform test.logout();
  perform pg_temp.ck(e like 'customer_inactive%', 'B19 anonymisoidun tagit eivät muutu ' || e);

  -- ===== C: asiakasliput =====
  update booking.customers set tags = array['allergy', 'vip'] where id = c1;
  update booking.customers set tags = array['no_show_risk'] where id = c3;
  perform test.login(u_stf);
  v := booking.admin_customer_flags(array[c1, c2, c3, c4, c5]);
  perform test.logout();
  perform pg_temp.ck((v ->> 'ok')::boolean and (select count(*) from jsonb_object_keys(v -> 'flags')) = 3, 'C1 vain asiakkaat joilla tageja tai no-show (c1, c2, c3): ' || v::text);
  perform pg_temp.ck(v #> array['flags', c1::text, 'tags'] = '["allergy","vip"]'::jsonb and (v #>> array['flags', c1::text, 'no_show'])::int = 0, 'C2 c1: tagit, ei no-showta');
  perform pg_temp.ck((v #>> array['flags', c2::text, 'no_show'])::int = 2 and v #> array['flags', c2::text, 'tags'] = '[]'::jsonb and v #>> array['flags', c2::text, 'last_no_show'] is not null, 'C3 c2: 2 no-showta ilman tageja, viimeisin aika');
  perform pg_temp.ck((v #>> array['flags', c3::text, 'no_show'])::int = 0 and v #> array['flags', c3::text, 'tags'] = '["no_show_risk"]'::jsonb, 'C4 c3: piilotettu no-show ei lasketa, tagi näkyy');
  perform pg_temp.ck(not (v -> 'flags' ? c4::text) and not (v -> 'flags' ? c5::text), 'C5 c4 (ei mitään) ja c5 (anonymisoitu) puuttuvat');
  perform test.login(u_stf);
  perform pg_temp.ck(booking.admin_customer_flags(null) = '{"ok":true,"flags":{}}'::jsonb and booking.admin_customer_flags('{}') = '{"ok":true,"flags":{}}'::jsonb, 'C6 tyhjä syöte -> tyhjä');
  e := pg_temp.err('select booking.admin_customer_flags((select array_agg(g) from generate_series(1, 501) g)::bigint[])');
  perform test.logout();
  perform pg_temp.ck(e like 'too_many%', 'C7 yli 500 -> too_many ' || e);
  perform test.login(u_non);
  e := pg_temp.err(format('select booking.admin_customer_flags(array[%s])', c1));
  perform pg_temp.ck(e like 'forbidden%', 'C8 ei-henkilökunta: forbidden ' || e);
  e := pg_temp.err(format('select booking.admin_customer_emails(%s, 10)', c1));
  perform test.logout();
  perform pg_temp.ck(e like 'forbidden%', 'C9 ei-henkilökunta: emails forbidden ' || e);

  -- ===== D: lähetetyt viestit =====
  perform test.login(u_stf);
  v := booking.admin_customer_emails(c1, 50);
  perform test.logout();
  perform pg_temp.ck((v ->> 'ok')::boolean and (v ->> 'total')::int = 3, 'D1 c1: 2 tilausviestiä + 1 osoitteen perusteella (newsletter) = 3: ' || v::text);
  perform pg_temp.ck((select array_agg(i ->> 'kind' order by (i ->> 'created_at')::timestamptz desc) from jsonb_array_elements(v -> 'items') i) = array['newsletter', 'receipt', 'order_confirmation'], 'D2 uusin ensin');
  perform pg_temp.ck((v #>> '{items,1,status}') = 'failed' and (v #>> '{items,1,attempts}')::int = 3 and (v #>> '{items,0,order_no}') is null and (v #>> '{items,2,order_no}')::bigint = 937403, 'D3 tila, yritykset ja tilausnumero');
  perform pg_temp.ck(not (v::text like '%sisalto-ei-ulos%') and not (v::text like '%t374-1@example.test%') and not (v::text ilike '%payload%') and not (v::text like '%last_error%'), 'D4 ei sisältöä, ei vastaanottajaa, ei virhetekstiä');
  perform test.login(u_stf);
  v := booking.admin_customer_emails(c1, 1);
  perform pg_temp.ck((v ->> 'total')::int = 3 and jsonb_array_length(v -> 'items') = 1 and (v ->> 'limit')::int = 1, 'D5 raja 1: kokonaismäärä 3, rivejä 1');
  v := booking.admin_customer_emails(c1, 100000);
  perform pg_temp.ck((v ->> 'limit')::int = 100, 'D6 raja leikataan 100:aan');
  v := booking.admin_customer_emails(c4, 50);
  perform pg_temp.ck((v ->> 'total')::int = 0 and v -> 'items' = '[]'::jsonb, 'D7 asiakas ilman viestejä: tyhjä lista');
  v := booking.admin_customer_emails(c3, 50);
  perform pg_temp.ck((v ->> 'total')::int = 1 and (v #>> '{items,0,order_no}')::bigint = 937402, 'D8 c3: vain oman tilauksen viesti (ei muiden)');
  e := pg_temp.err('select booking.admin_customer_emails(999999999, 10)');
  perform test.logout();
  perform pg_temp.ck(e like 'not_found%', 'D9 tuntematon asiakas -> not_found ' || e);

  -- ===== E: yhdistäminen ja anonymisointi tageilla (kytkimet vain tässä transaktiossa) =====
  update booking.settings set value = 'true'::jsonb where key in ('customer_merge_enabled', 'customer_anonymize_enabled');
  update booking.customers set tags = array['vip'] where id = c4;
  update booking.customers set tags = array['allergy', 'vip'] where id = c3;
  perform test.login(u_adm);
  plan := booking.admin_merge_customers(c4, c3, false, null);
  perform pg_temp.ck(plan -> 'tags_added' = '["allergy"]'::jsonb and not (plan ->> 'applied')::boolean, 'E1 esikatselu: tags_added = vain keep-asiakkaalta puuttuvat: ' || (plan -> 'tags_added')::text);
  perform pg_temp.ck(booking.admin_merge_customers_preview(c4, c3) -> 'tags_added' = '["allergy"]'::jsonb, 'E2 admin_merge_customers_preview palauttaa tags_added');
  v := booking.admin_merge_customers(c4, c3, true, 't374');
  perform test.logout();
  perform pg_temp.ck((v ->> 'applied')::boolean, 'E3 yhdistäminen toteutui');
  perform pg_temp.ck((select tags = array['allergy', 'vip'] from booking.customers where id = c4), 'E4 säilytettävällä asiakkaalla tagien unioni (allergia ei katoa)');
  perform pg_temp.ck((select tags = '{}' and merged_into = c4 from booking.customers where id = c3), 'E5 hautakiven tagit tyhjennetty');
  perform pg_temp.ck((select merge_snapshot -> 'tags' = '["allergy","vip"]'::jsonb from booking.customer_merge_log where merge_id = c3), 'E6 yhdistämisloki säilyttää yhdistetyn asiakkaan tagit (historia)');
  insert into booking.customers (name, email, tags) values ('T374 Kuusi', 't374-6@example.test', array['allergy']) returning id into c6;
  perform test.login(u_adm);
  v := booking.admin_anonymize_customer(c6, 't374', true);
  perform test.logout();
  perform pg_temp.ck((select anonymized_at is not null and tags = '{}' from booking.customers where id = c6), 'E7 anonymisointi tyhjentää tagit');
  perform pg_temp.ck(not exists (select 1 from booking.customers where tags <> '{}' and (anonymized_at is not null or merged_into is not null)), 'E8 yhtään anonymisoitua/yhdistettyä asiakasta ei jää tageilla');

  -- ===== F: triggerit laukeavat vaikka PUBLIC EXECUTE on poistettu =====
  e := pg_temp.err(format('insert into booking.payments (order_id, method, provider, status, amount, paid_at) values (%s, ''cash'', ''manual'', ''paid'', 0, now())', o3));
  perform pg_temp.ck(e <> 'no error', 'F1 payments_no_zero_paid_trg laukeaa edelleen: ' || e);
  insert into booking.day_closings (closing_date, net_total, card_system, snapshot, closed_by_name) values (date '2026-01-02', 0, 0, '{}'::jsonb, 't374');
  e := pg_temp.err('delete from booking.day_closings where closing_date = date ''2026-01-02''');
  perform pg_temp.ck(e like '%day_closing_immutable%' or e like '%BK001%', 'F2 _day_closing_guard laukeaa edelleen: ' || e);

  -- ===== G: ei sivuvaikutuksia =====
  perform pg_temp.ck((select count(*) from booking.email_outbox) = ob0 and (select count(*) from booking.payments) = pay0 and (select count(*) from booking.receipts) = rc0 and (select count(*) from booking.orders) = ord0, 'G1 ei uusia viestejä, maksuja, kuitteja eikä tilauksia');
  select md5(string_agg(key || '=' || value::text, '|' order by key)) into set1 from booking.settings where key not like 'rl\_%' escape '\' and key not in ('customer_merge_enabled', 'customer_anonymize_enabled');
  perform pg_temp.ck(set1 = set0, 'G2 asetukset ennallaan (ei uusia, ei muutoksia)');
  perform pg_temp.ck((select value from booking.settings where key = 'customer_merge_enabled') = 'true'::jsonb, 'G3 kytkin on päällä vain tässä transaktiossa (rollback palauttaa)');
end $t$;

select (case when ok then 'ok ' else 'ERR ' end) || label from t374_r order by ok, label;
select 'summary: ' || count(*) filter (where ok) || ' ok / ' || count(*) filter (where not ok) || ' errors' from t374_r;
rollback;
