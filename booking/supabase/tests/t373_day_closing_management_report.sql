begin;
-- t373: Päivän tilitys ja johdon raportit (booking_373), 4.12.2026.
-- Vaatii migraatiot + booking_373 + fixtures/10_test_helpers.sql. Yksi transaktio; lopuksi rollback. Ei ulkoisia kutsuja, ei lähetä mitään.
-- Aineisto tehdään suoraan tauluihin (maksut + kuitit kontrolloiduilla snapshot-riveillä); tilitysfunktioiden luvut verrataan _report_json-laskentaan.
-- Ajo: psql -X -A -t -d <testikanta> -f booking/supabase/tests/t373_day_closing_management_report.sql
set local lock_timeout = '3s';
set local statement_timeout = '120s';
create temp table t373_r(ok boolean, label text) on commit drop;
grant all on t373_r to public;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t373_r values (coalesce(p_ok, false), p_label) $$;
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare d text; begin execute p_sql; return 'no error'; exception when others then get stacked diagnostics d = pg_exception_detail; return coalesce(nullif(d, ''), sqlstate) || ' :: ' || sqlerrm; end $$;
-- maksu + kuitti kontrolloidulla snapshotilla: palauttaa maksun id:n
create function pg_temp.mk(p_date date, p_method text, p_provider text, p_amount numeric, p_lines jsonb, p_cust bigint default null) returns bigint language plpgsql as $$
declare o bigint; p bigint; ts timestamptz := (p_date + time '12:00') at time zone 'Europe/Helsinki'; v jsonb; sq int;
begin
  insert into booking.orders(status, payment_status, total_gross, source_channel, locale, confirmed_at, customer_id) values ('confirmed', 'paid', p_amount, 'admin', 'fi', ts, p_cust) returning id into o;
  insert into booking.payments(order_id, method, provider, status, amount, paid_at) values (o, p_method, p_provider, 'paid', p_amount, ts) returning id into p;
  select coalesce(jsonb_agg(jsonb_build_object('rate', rate, 'net', n, 'vat', gr - n, 'gross', gr)), '[]'::jsonb) into v
    from (select (l ->> 'vat_rate')::numeric rate, sum(booking._snap_line_net(l)) n, sum((l ->> 'line_gross')::numeric) gr from jsonb_array_elements(p_lines) l group by 1) x;
  sq := (select coalesce(max(r2.seq), 0) + 1 from booking.receipts r2 where r2.series = 'T' and r2.year = 2099);
  insert into booking.receipts(receipt_no, kind, series, year, seq, order_id, payment_id, issued_at, total_gross, snapshot, text_body)
  values ('T-2099-' || sq, 'receipt', 'T', 2099, sq, o, p, ts, p_amount,
          jsonb_build_object('payment', jsonb_build_object('method', p_method, 'method_label', p_method), 'lines', p_lines, 'vat', v,
            'total_net', (select sum((e ->> 'net')::numeric) from jsonb_array_elements(v) e), 'total_vat', (select sum((e ->> 'vat')::numeric) from jsonb_array_elements(v) e)), 'x');
  return p;
end $$;
create function pg_temp.line(p_desc text, p_cat text, p_qty int, p_gross numeric) returns jsonb language sql as $$
  select jsonb_build_object('description', p_desc, 'kind', case when p_cat = 'addon' then 'addon' else 'reservation' end, 'category', p_cat, 'quantity', p_qty, 'vat_rate', 25.5, 'line_gross', p_gross) $$;
-- hyvitys: refunds-rivi + hyvityskuitti (negatiiviset rivit)
create function pg_temp.mkrefund(p_payment bigint, p_date date, p_amount numeric, p_lines jsonb) returns bigint language plpgsql as $$
declare pay booking.payments; f bigint; ts timestamptz := (p_date + time '13:00') at time zone 'Europe/Helsinki'; v jsonb; sq int; neg jsonb;
begin
  select * into pay from booking.payments where id = p_payment;
  insert into booking.refunds(payment_id, order_id, amount, reason, status, provider, done_at) values (pay.id, pay.order_id, p_amount, 't373', 'done', pay.provider, ts) returning id into f;
  update booking.payments set refunded_amount = refunded_amount + p_amount, status = 'partially_refunded' where id = pay.id;
  select jsonb_agg(l || jsonb_build_object('line_gross', -(l ->> 'line_gross')::numeric, 'quantity', -(l ->> 'quantity')::int)) into neg from jsonb_array_elements(p_lines) l;
  select coalesce(jsonb_agg(jsonb_build_object('rate', rate, 'net', n, 'vat', gr - n, 'gross', gr)), '[]'::jsonb) into v
    from (select (l ->> 'vat_rate')::numeric rate, sum(booking._snap_line_net(jsonb_build_object('line_gross', (l ->> 'line_gross')::numeric, 'vat_rate', l -> 'vat_rate'))) n, sum((l ->> 'line_gross')::numeric) gr from jsonb_array_elements(neg) l group by 1) x;
  sq := (select coalesce(max(r2.seq), 0) + 1 from booking.receipts r2 where r2.series = 'T' and r2.year = 2099);
  insert into booking.receipts(receipt_no, kind, series, year, seq, order_id, payment_id, refund_id, issued_at, total_gross, snapshot, text_body)
  values ('T-2099-' || sq, 'refund_receipt', 'T', 2099, sq, pay.order_id, pay.id, f, ts, -p_amount,
          jsonb_build_object('payment', jsonb_build_object('method', pay.method, 'method_label', pay.method), 'lines', neg, 'vat', v,
            'total_net', (select sum((e ->> 'net')::numeric) from jsonb_array_elements(v) e), 'total_vat', (select sum((e ->> 'vat')::numeric) from jsonb_array_elements(v) e)), 'x');
  return f;
end $$;
do $t$
declare
  u_adm uuid := test.mk_staff('adm@t373.example', 'admin');
  u_mgr uuid := test.mk_staff('mgr@t373.example', 'manager');
  u_stf uuid := test.mk_staff('stf@t373.example', 'staff');
  u_non uuid := test.mk_user('non@t373.example');
  v_today date := (now() at time zone 'Europe/Helsinki')::date;
  d0 date := (now() at time zone 'Europe/Helsinki')::date - 3; d1 date := (now() at time zone 'Europe/Helsinki')::date - 2; d2 date := (now() at time zone 'Europe/Helsinki')::date - 5;
  pf date := (now() at time zone 'Europe/Helsinki')::date - 15; pt date := (now() at time zone 'Europe/Helsinki')::date - 1;
  cA bigint; cB bigint; cC bigint; cD bigint; cE bigint;
  p_cash bigint; p_sumup bigint; p_card bigint; p_mp bigint; p_old bigint; p_nocust bigint; p_prev bigint; p_extra bigint; f1 bigint; s_id bigint;
  v jsonb; w jsonb; rep jsonb; blk jsonb; core jsonb; r jsonb; e text; n int;
  ob0 int; pay0 int; rc0 int; ord0 int; fl0 text; fl1 text; cl0 int; cap1 int; cap2 int; bk1 int; bk2 int; mon date; rule bigint; dd date; d_prev date := (now() at time zone 'Europe/Helsinki')::date - 3 - 365;
begin
  -- ===== A: riippuvuudet ennallaan (paikalliset md5:t = PROD ja DEV 4.12.2026) =====
  perform pg_temp.ck(md5(pg_get_functiondef('booking._report_json(date,date,boolean,boolean)'::regprocedure)) = '3fd418e6b9ce0bbc375f11848b995aae', 'A1 _report_json ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking._report_check(boolean)'::regprocedure)) = '172f1de526b5b422c4b23359b1d89285', 'A2 _report_check ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking._capacity_range_core(date,date)'::regprocedure)) = '04cbfcea41b279fc718886cc04e6c05c', 'A3 _capacity_range_core ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking._acct_excluded(bigint,bigint)'::regprocedure)) = '900fd3038c9285a84d82c25f67216f87', 'A4 _acct_excluded ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking._require_permission(text)'::regprocedure)) = '5f9f91fad265439c6b49f546e4651c32', 'A5 _require_permission ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking.has_permission(text)'::regprocedure)) = '9697530576f456499fc286f633d63fda', 'A6 has_permission ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking._try_ts(text)'::regprocedure)) = 'a7bb7c88a6762abbcc76cac6294cd1c1', 'A7 _try_ts ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking._setting(text,jsonb)'::regprocedure)) = '70fcfa245e9e7d070dae7a6c1e90ce4d' and md5(pg_get_functiondef('booking._flag_on(text)'::regprocedure)) = '47c556f45b128049ea14e2b79839b40d', 'A8 _setting ja _flag_on ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking._jwt_role()'::regprocedure)) = '59fdbddd66a0c529f0a0530f6710f837' and md5(pg_get_functiondef('booking._err(text,text)'::regprocedure)) = '3d8a45461add7ac038e5df2379a54416', 'A9 _jwt_role ja _err ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking.admin_list_settlements(date,date)'::regprocedure)) = '6549abe420c56036ca4bd15868a41123' and md5(pg_get_functiondef('booking.admin_get_settlement(bigint)'::regprocedure)) = '2d0005364d681c325157cf21cc2f8aea', 'A10 tilitysfunktiot ennallaan');
  perform pg_temp.ck(md5(pg_get_functiondef('booking._require_staff()'::regprocedure)) = '47c50966fd6f1a47af629926e491397b', 'A11 _require_staff ennallaan');
  perform pg_temp.ck((select count(*) from pg_proc where pronamespace = 'booking'::regnamespace and proname in ('admin_day_closing_get','admin_day_closing_close','admin_day_closing_reopen','admin_day_closing_list','admin_management_report','svc_weekly_report_digest','_day_closing_live','_day_closing_row_json','_mgmt_block','_mgmt_report','_day_closing_guard')) = 11, 'A12 uudet funktiot (11 kpl, ei ylikuormituksia)');

  -- ===== B: oikeudet =====
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.admin_day_closing_get(date)', 'execute') and not has_function_privilege('anon', 'booking.admin_day_closing_close(date,numeric,text)', 'execute')
    and not has_function_privilege('anon', 'booking.admin_day_closing_reopen(date,text)', 'execute') and not has_function_privilege('anon', 'booking.admin_day_closing_list(date,date)', 'execute')
    and not has_function_privilege('anon', 'booking.admin_management_report(date,date)', 'execute'), 'B1 anon ei voi kutsua admin-funktioita');
  perform pg_temp.ck(has_function_privilege('authenticated', 'booking.admin_day_closing_get(date)', 'execute') and has_function_privilege('authenticated', 'booking.admin_day_closing_close(date,numeric,text)', 'execute')
    and has_function_privilege('authenticated', 'booking.admin_management_report(date,date)', 'execute'), 'B2 authenticated voi kutsua admin-funktioita');
  perform pg_temp.ck(not has_function_privilege('authenticated', 'booking._day_closing_live(date)', 'execute') and not has_function_privilege('authenticated', 'booking._mgmt_block(date,date)', 'execute')
    and not has_function_privilege('authenticated', 'booking._mgmt_report(date,date)', 'execute') and not has_function_privilege('anon', 'booking._day_closing_live(date)', 'execute'), 'B3 sisäiset funktiot eivät ole kutsuttavissa');
  perform pg_temp.ck(not has_function_privilege('authenticated', 'booking.svc_weekly_report_digest(date)', 'execute') and not has_function_privilege('anon', 'booking.svc_weekly_report_digest(date)', 'execute')
    and has_function_privilege('service_role', 'booking.svc_weekly_report_digest(date)', 'execute'), 'B4 viikkoraportin sisältö vain service_role');
  perform pg_temp.ck(not has_table_privilege('authenticated', 'booking.day_closings', 'select') and not has_table_privilege('anon', 'booking.day_closings', 'select') and not has_table_privilege('authenticated', 'booking.day_closings', 'insert'), 'B5 taulu day_closings ei ole suoraan luettavissa eikä kirjoitettavissa');
  perform pg_temp.ck((select relrowsecurity from pg_class where oid = 'booking.day_closings'::regclass), 'B6 RLS päällä');
  perform pg_temp.ck((select count(*) from pg_proc where pronamespace = 'booking'::regnamespace and proname in ('admin_day_closing_get','admin_day_closing_list','admin_management_report','_day_closing_live','_mgmt_block','_mgmt_report','svc_weekly_report_digest') and prosecdef and provolatile = 's') = 7, 'B7 lukufunktiot stable + security definer');
  perform pg_temp.ck((select count(*) from pg_proc where pronamespace = 'booking'::regnamespace and proname in ('admin_day_closing_close','admin_day_closing_reopen') and prosecdef and provolatile = 'v') = 2, 'B8 kirjoittavat funktiot volatile + security definer');

  -- ===== Aineisto =====
  select md5(string_agg(s.key || '=' || s.value::text, '|' order by s.key)) into fl0 from booking.settings s where s.key not like 'rl\_%';
  perform pg_temp.ck((select value from booking.settings where key = 'reports.weekly_email_enabled') = 'false'::jsonb and (select value from booking.settings where key = 'reports.weekly_email_recipients') = '[]'::jsonb, 'C0 uudet asetukset ovat pois päältä / tyhjät');
  insert into booking.customers(name, email) values ('T373 A', 't373-a@example.test') returning id into cA;
  insert into booking.customers(name, email) values ('T373 B', 't373-b@example.test') returning id into cB;
  insert into booking.customers(name, email) values ('T373 C', 't373-c@example.test') returning id into cC;
  insert into booking.customers(name, email, merged_into) values ('T373 D (yhdistetty A:han)', 't373-d@example.test', cA) returning id into cD;
  insert into booking.customers(name, email) values ('T373 E', 't373-e@example.test') returning id into cE;
  alter table booking.payments disable trigger user;
  -- B:n aiempi ostos (ennen jaksoa) ja C:n vanha Johku-tilaus (ennen jaksoa) → B ja C ovat palaavia
  p_old := pg_temp.mk(v_today - 60, 'cash', 'manual', 20, jsonb_build_array(pg_temp.line('Sauna 2h', 'sauna', 1, 20)), cB);
  insert into booking.orders(status, payment_status, total_gross, source_channel, locale, external_source, external_id, johku_order_no, external_meta, customer_id)
  values ('confirmed', 'paid', 50, 'johku_import', 'fi', 'johku', 'T373-J1', 990001, jsonb_build_object('johku', jsonb_build_object('paid_at', ((v_today - 200) || 'T10:00:00+02:00'), 'amount', 50, 'payment_method', 'cash')), cC);
  -- päivä d0: käteinen 100 (sauna 80 + lisäpalvelu 20), SumUp 60 (hyvitys 10), käyttämätön korttipääte 40, MobilePay 30
  p_cash := pg_temp.mk(d0, 'cash', 'manual', 100, jsonb_build_array(pg_temp.line('Sauna 2h', 'sauna', 1, 80), pg_temp.line('Pyyhe', 'addon', 2, 20)), cA);
  p_sumup := pg_temp.mk(d0, 'sumup', 'sumup', 60, jsonb_build_array(pg_temp.line('Sauna 2h', 'sauna', 1, 60)), cB);
  p_card := pg_temp.mk(d0, 'card_terminal', 'manual', 40, jsonb_build_array(pg_temp.line('Sauna 2h', 'sauna', 1, 40)), cC);
  p_mp := pg_temp.mk(d0, 'mobilepay', 'mobilepay', 30, jsonb_build_array(pg_temp.line('Sauna 2h', 'sauna', 1, 30)), cD);
  f1 := pg_temp.mkrefund(p_sumup, d0, 10, jsonb_build_array(pg_temp.line('Sauna 2h', 'sauna', 1, 10)));
  -- päivä d1: käteinen 10 ilman asiakasta; päivä d2: käteinen 5 (avoin päivä listassa)
  p_nocust := pg_temp.mk(d1, 'cash', 'manual', 10, jsonb_build_array(pg_temp.line('Sauna 2h', 'sauna', 1, 10)), null);
  perform pg_temp.mk(d2, 'cash', 'manual', 5, jsonb_build_array(pg_temp.line('Sauna 2h', 'sauna', 1, 5)), cE);
  -- edellinen vuosi: käteinen 40 (E) ja Johku-tilaus 50 samalla jaksolla
  p_prev := pg_temp.mk(d_prev, 'cash', 'manual', 40, jsonb_build_array(pg_temp.line('Sauna 2h', 'sauna', 1, 40)), cE);
  insert into booking.orders(status, payment_status, total_gross, source_channel, locale, external_source, external_id, johku_order_no, external_meta, customer_id)
  values ('confirmed', 'paid', 50, 'johku_import', 'fi', 'johku', 'T373-J2', 990002, jsonb_build_object('johku', jsonb_build_object('paid_at', (d_prev || 'T11:00:00+02:00'), 'amount', 50, 'payment_method', 'cash')), null);
  select count(*) into ob0 from booking.email_outbox; select count(*) into pay0 from booking.payments; select count(*) into rc0 from booking.receipts; select count(*) into ord0 from booking.orders;

  -- ===== D: oikeudet funktioissa =====
  perform test.anon();
  e := pg_temp.err(format('select booking.admin_day_closing_get(%L)', d0));
  perform test.logout();
  perform pg_temp.ck(e like '%permission denied%' or e like '%42501%', 'D1 anon: ei suoritusoikeutta ' || e);
  perform test.login(u_non);
  e := pg_temp.err(format('select booking.admin_day_closing_get(%L)', d0));
  perform pg_temp.ck(e like '%forbidden%', 'D2 kirjautunut ei-henkilökunta: forbidden ' || e);
  perform test.logout();
  perform test.login(u_stf);
  e := pg_temp.err(format('select booking.admin_management_report(%L, %L)', pf, pt));
  perform pg_temp.ck(e like '%forbidden%', 'D3 henkilökunta (ei reports.view) ei saa johdon raporttia ' || e);
  v := booking.admin_day_closing_get(d0);
  perform pg_temp.ck((v ->> 'ok')::boolean and (v ->> 'can_close')::boolean and not (v ->> 'can_reopen')::boolean and not (v ->> 'closed')::boolean, 'D4 henkilökunta: päivän luvut ja sulkemisoikeus, ei uudelleenavausta');
  perform test.logout();

  -- ===== E: luvut = raporttien luvut =====
  rep := booking._report_json(d0, d0, false, false);
  perform test.login(u_mgr);
  v := booking.admin_day_closing_get(d0);
  perform test.logout();
  perform pg_temp.ck((v #>> '{live,totals,net}')::numeric = 220 and (v #>> '{live,totals,gross}')::numeric = 230 and (v #>> '{live,totals,refunds}')::numeric = -10, 'E1 päivän brutto 230, hyvitykset −10, netto 220 ' || (v #> '{live,totals}')::text);
  perform pg_temp.ck((v #>> '{live,totals,net}')::numeric = (rep #>> '{totals,net_after_refunds}')::numeric and (v #>> '{live,totals,vat}')::numeric = (rep #>> '{totals,vat_after_refunds}')::numeric, 'E2 netto ja ALV = _report_json (sama kuin Raportit-välilehti)');
  perform pg_temp.ck((select count(*) from jsonb_array_elements(v #> '{live,by_method}')) = jsonb_array_length(rep -> 'by_method')
    and not exists (select 1 from jsonb_array_elements(v #> '{live,by_method}') a join jsonb_array_elements(rep -> 'by_method') b on a ->> 'method' = b ->> 'method'
                    where (a ->> 'gross')::numeric <> (b ->> 'gross')::numeric or (a ->> 'refunds')::numeric <> (b ->> 'refunds')::numeric), 'E3 maksutavat täsmäävät raportin by_method-riveihin');
  perform pg_temp.ck((select (x ->> 'net')::numeric from jsonb_array_elements(v #> '{live,by_method}') x where x ->> 'method' = 'sumup') = 50
    and (select (x ->> 'net')::numeric from jsonb_array_elements(v #> '{live,by_method}') x where x ->> 'method' = 'cash') = 100
    and (select sum((x ->> 'net')::numeric) from jsonb_array_elements(v #> '{live,by_method}') x) = 220, 'E4 SumUp 50 (60 − 10), käteinen 100, maksutapojen summa = netto');
  perform pg_temp.ck((v #>> '{live,card_system}')::numeric = 90, 'E5 korttimyynti järjestelmässä = sumup 50 + korttipääte 40 = 90');
  perform pg_temp.ck((v #>> '{live,money_received}')::numeric = (rep #>> '{reconciliation,money_received}')::numeric and (v #>> '{live,methods_difference}')::numeric = (rep #>> '{reconciliation,methods_difference}')::numeric, 'E6 money_received ja methods_difference = raportin täsmäytys');
  perform pg_temp.ck((v #>> '{live,sumup_suggestion,items}')::int = 0 and (v #>> '{live,sumup_suggestion,payments_without_settlement}')::int = 2, 'E7 ei tuotuja tilityksiä: ehdotus tyhjä, 2 maksua ilman tilitystä');
  -- tilityserä: SumUp-erä, rivit kohdistettu (maksu 60, hyvitys −10, maksu 40) + kohdistamaton rivi
  insert into booking.settlements(provider, batch_ref, settled_on, gross, fee, net, payment_count, refund_count, matched_count, unmatched_count, source_md5)
  values ('sumup', 'T373-1', d1, 90, 1.5, 88.5, 2, 1, 3, 1, 'x') returning id into s_id;
  insert into booking.settlement_items(settlement_id, line_no, kind, reference, payment_id, refund_id, gross, fee, net, match_status, raw) values
    (s_id, 1, 'payment', 'a', p_sumup, null, 60, 1, 59, 'matched', '{}'), (s_id, 2, 'refund', 'b', null, f1, -10, 0, -10, 'matched', '{}'),
    (s_id, 3, 'payment', 'c', p_card, null, 40, 0.5, 39.5, 'matched', '{}'), (s_id, 4, 'payment', 'd', null, null, 7, 0, 7, 'unmatched', '{}');
  insert into booking.settlements(provider, batch_ref, settled_on, gross, fee, net, source_md5) values ('montonio', 'T373-M', d1, 500, 0, 500, 'x');
  perform test.login(u_mgr);
  v := booking.admin_day_closing_get(d0);
  perform test.logout();
  perform pg_temp.ck((v #>> '{live,sumup_suggestion,gross}')::numeric = 90 and (v #>> '{live,sumup_suggestion,items}')::int = 3 and v #> '{live,sumup_suggestion,batches}' = '["T373-1"]'::jsonb, 'E8 SumUp-ehdotus 90 (3 kohdistettua riviä, erä T373-1; kohdistamaton ja Montonio-erä eivät mukana) ' || (v #> '{live,sumup_suggestion}')::text);
  perform pg_temp.ck((v #>> '{live,sumup_suggestion,payments_without_settlement}')::int = 0, 'E9 kaikilla kortti- ja SumUp-maksuilla on tilitysrivi');
  perform test.login(u_mgr);
  v := booking.admin_day_closing_get(d1);
  perform test.logout();
  perform pg_temp.ck((v #>> '{live,sumup_suggestion,items}')::int = 0 and (v #>> '{live,card_system}')::numeric = 0, 'E10 ehdotus kohdistuu maksupäivään, ei erän päivään (d1: 0 riviä, 0 € korttia)');

  -- ===== F: sulkeminen =====
  perform test.login(u_non);
  e := pg_temp.err(format('select booking.admin_day_closing_close(%L, 85, %L)', d0, 'x'));
  perform test.logout();
  perform pg_temp.ck(e like '%forbidden%', 'F1 ei-henkilökunta ei sulje ' || e);
  perform test.login(u_stf);
  e := pg_temp.err(format('select booking.admin_day_closing_close(%L, 90, null)', v_today + 1));
  perform pg_temp.ck(e like '%invalid_date%', 'F2 tulevaa päivää ei suljeta ' || e);
  e := pg_temp.err(format('select booking.admin_day_closing_close(%L, null, null)', d0));
  perform pg_temp.ck(e like '%explanation_required%', 'F3 erä puuttuu ja korttimyyntiä on: selitys vaaditaan ' || e);
  e := pg_temp.err(format('select booking.admin_day_closing_close(%L, 85, null)', d0));
  perform pg_temp.ck(e like '%explanation_required%', 'F4 erotus −5 ilman selitystä: selitys vaaditaan ' || e);
  e := pg_temp.err(format('select booking.admin_day_closing_close(%L, 85, %L)', d0, repeat('x', 1001)));
  perform pg_temp.ck(e like '%explanation_too_long%', 'F5 liian pitkä selitys ' || e);
  e := pg_temp.err(format('select booking.admin_day_closing_close(%L, 9999999, %L)', d0, 'x'));
  perform pg_temp.ck(e like '%invalid_amount%', 'F6 kelvoton summa ' || e);
  perform test.logout();
  perform pg_temp.ck((select count(*) from booking.day_closings) = 0, 'F7 epäonnistuneet yritykset eivät jättäneet rivejä');
  perform test.login(u_stf);
  v := booking.admin_day_closing_close(d0, 85, '  Yksi korttimaksu jäi SumUp-erästä pois  ');
  perform test.logout();
  perform pg_temp.ck((v ->> 'closed')::boolean and (v #>> '{closing,difference}')::numeric = -5 and (v #>> '{closing,sumup_batch}')::numeric = 85 and (v #>> '{closing,card_system}')::numeric = 90
                     and v #>> '{closing,explanation}' = 'Yksi korttimaksu jäi SumUp-erästä pois' and (v #>> '{closing,net_total}')::numeric = 220, 'F8 suljettu: erotus −5, selitys leikattu ' || (v -> 'closing')::text);
  perform pg_temp.ck(v #>> '{closing,closed_by_name}' = 'stf@t373.example' and (v #>> '{closing,snapshot,totals,net}')::numeric = 220 and not (v #>> '{closing,changed_since_close}')::boolean, 'F9 sulkija, kuva luvuista, ei muutosta');
  perform pg_temp.ck(not (v ->> 'can_close')::boolean, 'F10 suljetulla päivällä ei sulkemisoikeutta');
  perform pg_temp.ck(exists (select 1 from booking.audit_log where action = 'DAY_CLOSED' and table_name = 'day_closings' and new_data ->> 'date' = d0::text and (new_data ->> 'difference')::numeric = -5), 'F11 audit DAY_CLOSED');
  perform test.login(u_stf);
  e := pg_temp.err(format('select booking.admin_day_closing_close(%L, 90, null)', d0));
  perform pg_temp.ck(e like '%day_already_closed%', 'F12 sama päivä ei sulkeudu kahdesti ' || e);
  -- päivä ilman korttimyyntiä sulkeutuu ilman erää ja selitystä
  v := booking.admin_day_closing_close(d1, null, null);
  perform test.logout();
  perform pg_temp.ck((v ->> 'closed')::boolean and v #> '{closing,difference}' = 'null'::jsonb and (v #>> '{closing,net_total}')::numeric = 10, 'F13 päivä ilman korttimyyntiä sulkeutuu ilman erää (erotus null)');
  -- muuttumattomuus
  e := pg_temp.err(format('update booking.day_closings set explanation = %L where closing_date = %L', 'muokattu', d0));
  perform pg_temp.ck(e like '%day_closing_immutable%', 'F14 sulkemisriviä ei voi muokata ' || e);
  e := pg_temp.err(format('delete from booking.day_closings where closing_date = %L', d0));
  perform pg_temp.ck(e like '%day_closing_immutable%', 'F15 sulkemisriviä ei voi poistaa ' || e);
  e := pg_temp.err(format('insert into booking.day_closings(closing_date, net_total, card_system, snapshot) values (%L, 1, 1, %L::jsonb)', d0, '{}'));
  perform pg_temp.ck(e like '%duplicate%' or e like '%unique%', 'F16 toinen aktiivinen rivi samalle päivälle estetty ' || e);
  -- sulkemisen jälkeinen kuitti → muuttunut
  p_extra := pg_temp.mk(d0, 'cash', 'manual', 5, jsonb_build_array(pg_temp.line('Sauna 2h', 'sauna', 1, 5)), null);
  perform test.login(u_mgr);
  v := booking.admin_day_closing_get(d0);
  perform test.logout();
  perform pg_temp.ck((v #>> '{closing,changed_since_close}')::boolean and (v #>> '{live,totals,net}')::numeric = 225 and (v #>> '{closing,snapshot,totals,net}')::numeric = 220, 'F17 kuitti sulkemisen jälkeen: changed_since_close, kuva säilyy (220), elävä 225');
  -- uudelleenavaus
  perform test.login(u_stf);
  e := pg_temp.err(format('select booking.admin_day_closing_reopen(%L, %L)', d0, 'Virheellinen erä'));
  perform pg_temp.ck(e like '%forbidden%', 'F18 henkilökunta ei avaa uudelleen ' || e);
  perform test.logout();
  perform test.login(u_mgr);
  e := pg_temp.err(format('select booking.admin_day_closing_reopen(%L, %L)', d0, ' '));
  perform pg_temp.ck(e like '%reason_required%', 'F19 syy vaaditaan ' || e);
  e := pg_temp.err(format('select booking.admin_day_closing_reopen(%L, %L)', d2, 'Syy on tässä'));
  perform pg_temp.ck(e like '%not_closed%', 'F20 avoimen päivän uudelleenavaus ' || e);
  v := booking.admin_day_closing_get(d0);
  perform pg_temp.ck((v ->> 'can_reopen')::boolean and not (v ->> 'can_close')::boolean, 'F21 manageri voi avata, ei sulkea suljettua');
  v := booking.admin_day_closing_reopen(d0, 'Virheellinen erä, korjataan');
  perform test.logout();
  perform pg_temp.ck(not (v ->> 'closed')::boolean and jsonb_array_length(v -> 'history') = 1 and v #>> '{history,0,reopen_reason}' = 'Virheellinen erä, korjataan' and v #>> '{history,0,reopened_by_name}' = 'mgr@t373.example'
                     and (v #>> '{history,0,difference}')::numeric = -5, 'F22 uudelleenavattu: historiassa vanha sulkeminen syyn ja tekijän kanssa');
  perform pg_temp.ck(exists (select 1 from booking.audit_log where action = 'DAY_REOPENED' and new_data ->> 'date' = d0::text), 'F23 audit DAY_REOPENED');
  perform pg_temp.ck((select count(*) from booking.day_closings where closing_date = d0) = 1 and (select count(*) from booking.day_closings where closing_date = d0 and reopened_at is null) = 0, 'F24 rivi säilyy, aktiivista ei ole');
  e := pg_temp.err(format('update booking.day_closings set reopen_reason = %L where closing_date = %L', 'muokattu', d0));
  perform pg_temp.ck(e like '%day_closing_immutable%', 'F25 uudelleenavattua riviä ei voi enää muokata ' || e);
  perform test.login(u_adm);
  v := booking.admin_day_closing_close(d0, 90, null);
  perform test.logout();
  perform test.login(u_adm);
  e := pg_temp.err(format('select booking.admin_day_closing_close(%L, 90, null)', d0));
  perform test.logout();
  perform pg_temp.ck(e like '%day_already_closed%', 'F26 uusi sulkeminen onnistui uudelleenavauksen jälkeen (toinen yritys estetty) ' || e);
  perform pg_temp.ck((select difference from booking.day_closings where closing_date = d0 and reopened_at is null) = 0 and (select net_total from booking.day_closings where closing_date = d0 and reopened_at is null) = 225
                     and (select explanation is null from booking.day_closings where closing_date = d0 and reopened_at is null), 'F27 uusi sulkeminen: erotus 0 (90 − 90), ei selitystä, netto 225 ' || coalesce((select difference::text from booking.day_closings where closing_date = d0 and reopened_at is null), 'ei riviä'));
  perform pg_temp.ck((select count(*) from booking.audit_log where action = 'DAY_CLOSED' and table_name = 'day_closings') = 3, 'F28 audit: kolme sulkemista (d0, d1, d0 uudelleen)');

  -- ===== G: lista =====
  perform test.login(u_mgr);
  v := booking.admin_day_closing_list(pf, v_today);
  perform test.logout();
  perform pg_temp.ck(jsonb_array_length(v -> 'closed') = 2 and v #>> '{closed,0,date}' = d1::text and v #>> '{closed,1,date}' = d0::text, 'G1 suljetut päivät uusin ensin ' || (v -> 'closed')::text);
  perform pg_temp.ck(jsonb_array_length(v -> 'open_days') = 1 and v #>> '{open_days,0,date}' = d2::text and (v #>> '{open_days,0,receipts}')::int = 1, 'G2 päivä, jolla on kuitteja mutta ei sulkemista, näkyy avoimena ' || (v -> 'open_days')::text);
  perform test.login(u_stf);
  e := pg_temp.err(format('select booking.admin_day_closing_list(%L, %L)', v_today - 200, v_today));
  perform test.logout();
  perform pg_temp.ck(e like '%invalid_date%', 'G3 liian pitkä aikaväli ' || e);

  -- ===== H: johdon raportti =====
  perform test.login(u_mgr);
  w := booking.admin_management_report(pf, pt);
  perform test.logout();
  blk := w -> 'current';
  perform pg_temp.ck((blk #>> '{shop,net}')::numeric = 240 and (blk #>> '{shop,gross}')::numeric = 250 and (blk #>> '{shop,refunds}')::numeric = -10 and (blk #>> '{shop,receipts}')::int = 7, 'H1 jakson myynti: netto 240 (220+5+10+5), brutto 250, hyvitykset −10, kuitteja 7 ' || (blk -> 'shop')::text);
  rep := booking._report_json(pf, pt, false, false);
  perform pg_temp.ck((blk #>> '{shop,net}')::numeric = (rep #>> '{totals,net_after_refunds}')::numeric and (blk #>> '{shop,vat}')::numeric = (rep #>> '{totals,vat_after_refunds}')::numeric
                     and (blk #>> '{shop,gross}')::numeric = (rep #>> '{totals,gross}')::numeric, 'H2 jakson luvut = _report_json (sama kuin Raportit)');
  perform pg_temp.ck((blk ->> 'products_total_gross')::numeric = (rep #>> '{reconciliation,product_gross}')::numeric, 'H3 tuotemyynti yhteensä = raportin product_gross ' || (blk ->> 'products_total_gross'));
  perform pg_temp.ck((select (x ->> 'gross')::numeric from jsonb_array_elements(blk -> 'products') x where x ->> 'product' = 'Sauna 2h') = 220
                     and (select (x ->> 'quantity')::numeric from jsonb_array_elements(blk -> 'products') x where x ->> 'product' = 'Sauna 2h') = 6
                     and (select (x ->> 'gross')::numeric from jsonb_array_elements(blk -> 'products') x where x ->> 'product' = 'Pyyhe') = 20
                     and blk #>> '{products,0,product}' = 'Sauna 2h', 'H4 tuotteittain: Sauna 2h 220 (hyvitys vähennetty), 6 kpl; Pyyhe 20; suurin ensin ' || (blk -> 'products')::text);
  perform pg_temp.ck((blk #>> '{upsell,addon_gross}')::numeric = 20 and (blk #>> '{upsell,product_gross}')::numeric = 240 and (blk #>> '{upsell,share_pct}')::numeric = 8.3, 'H5 lisämyynnin osuus 20 / 240 = 8,3 % ' || (blk -> 'upsell')::text);
  perform pg_temp.ck((blk #>> '{customers,total}')::int = 4 and (blk #>> '{customers,new}')::int = 1 and (blk #>> '{customers,returning}')::int = 3 and (blk #>> '{customers,orders_without_customer}')::int = 2,
                     'H6 asiakkaat: 4 (A uusi; B, C ja E palaavia; yhdistetty D lasketaan A:han), 2 ilman asiakasta ' || (blk -> 'customers')::text);
  core := booking._capacity_range_core(pf, pt);
  perform pg_temp.ck((blk #>> '{occupancy,capacity}')::int = (select sum((x ->> 'capacity')::int) from jsonb_array_elements(core) x) and (blk #>> '{occupancy,booked}')::int = (select sum((x ->> 'booked')::int) from jsonb_array_elements(core) x), 'H7 täyttöaste = kalenterin kapasiteettilaskenta');
  perform pg_temp.ck((w #>> '{previous_period,from}')::date = (pf - interval '1 year')::date and (w #>> '{previous,period,to}')::date = (pt - interval '1 year')::date, 'H8 vertailujakso = sama jakso vuotta aiemmin');
  perform pg_temp.ck((w #>> '{previous,shop,net}')::numeric = 40 and (w #>> '{previous,johku,gross}')::numeric = 50 and (w #>> '{previous,combined_gross}')::numeric = 90, 'H9 edellinen vuosi: kauppa 40 + Johku 50 = 90 ' || (w #> '{previous}')::text) ;
  perform pg_temp.ck((w #>> '{comparison,shop_net,delta}')::numeric = 200 and (w #>> '{comparison,shop_net,delta_pct}')::numeric = 500.0 and (w #>> '{comparison,combined_gross,delta}')::numeric = 150, 'H10 vertailu: kauppa +200 (+500 %), yhteensä +150 ' || (w #> '{comparison,shop_net}')::text);
  perform pg_temp.ck((w #>> '{previous,customers,total}')::int = 1 and (w #>> '{previous,customers,new}')::int = 1 and (w #>> '{comparison,customers_new,delta}')::numeric = 0, 'H11 edellisen vuoden asiakkaat: 1 uusi (E)');
  perform pg_temp.ck(w #> '{comparison,fill_pct,delta_pct}' = 'null'::jsonb or (w #>> '{comparison,fill_pct,previous}')::numeric <> 0, 'H12 vertailun prosentti on null, kun edellinen on 0');
  perform pg_temp.ck(not (w #>> '{weekly_email,enabled}')::boolean and (w #>> '{weekly_email,recipients}')::int = 0, 'H13 raportti kertoo: viikkosähköposti pois päältä, 0 vastaanottajaa');
  perform test.login(u_mgr);
  e := pg_temp.err(format('select booking.admin_management_report(%L, %L)', pf, pf + 120));
  perform pg_temp.ck(e like '%invalid_date%', 'H14 yli 92 päivän jakso hylätään ' || e);
  e := pg_temp.err(format('select booking.admin_management_report(%L, %L)', pt, pf));
  perform pg_temp.ck(e like '%invalid_date%', 'H15 käänteinen jakso hylätään ' || e);
  -- täyttöaste: tulevan viikon varaus nostaa varattuja
  dd := test.next_dow(1, 5); rule := test.rule('Miesten sauna%');
  perform test.logout();
  update booking.settings set value = '1000'::jsonb where key in ('rl_change_per_10min', 'rl_ip_per_10min', 'rl_email_per_10min');
  perform test.login(u_mgr);
  blk := booking.admin_management_report(dd, dd + 6) -> 'current';
  perform test.logout();
  cap1 := (blk #>> '{occupancy,capacity}')::int; bk1 := (blk #>> '{occupancy,booked}')::int;
  perform pg_temp.ck((select count(*) from booking.email_outbox) = ob0 and (select count(*) from booking.payments) = pay0 + 1 and (select count(*) from booking.receipts) = rc0 + 1 and (select count(*) from booking.orders) = ord0 + 1,
                     'H16a tilitys, sulkeminen, uudelleenavaus, lista ja johdon raportti eivät lähettäneet viestejä eivätkä luoneet maksuja, kuitteja tai tilauksia (vain testin oma lisäkuitti)');
  w := test.pub_book(rule, dd, 2, 't373-book@example.test');
  select count(*) into ob0 from booking.email_outbox; select count(*) into pay0 from booking.payments; select count(*) into rc0 from booking.receipts; select count(*) into ord0 from booking.orders;
  perform test.login(u_mgr);
  blk := booking.admin_management_report(dd, dd + 6) -> 'current';
  perform test.logout();
  cap2 := (blk #>> '{occupancy,capacity}')::int; bk2 := (blk #>> '{occupancy,booked}')::int;
  perform pg_temp.ck(cap1 > 0 and bk2 > bk1 and (blk #>> '{occupancy,fill_pct}')::int = least(100, round(100.0 * bk2 / cap2))::int, 'H16 täyttöaste kasvaa varauksesta: ' || bk1 || ' → ' || bk2 || ' / ' || cap2);

  -- ===== I: viikkoraportin sisältö (ei lähetä) =====
  perform test.service();
  w := booking.svc_weekly_report_digest();
  perform test.logout();
  perform pg_temp.ck(w = '{"ok": true, "enabled": false, "reason": "disabled"}'::jsonb, 'I1 kytkin pois päältä: vain {enabled:false} ' || w::text);
  mon := (date_trunc('week', v_today::timestamp) - interval '14 days')::date;
  update booking.settings set value = 'true'::jsonb where key = 'reports.weekly_email_enabled';
  update booking.settings set value = '["omistaja@example.test"]'::jsonb where key = 'reports.weekly_email_recipients';
  perform test.service();
  w := booking.svc_weekly_report_digest(mon);
  e := pg_temp.err(format('select booking.svc_weekly_report_digest(%L)', mon + 1));
  perform test.logout();
  perform pg_temp.ck((w ->> 'enabled')::boolean and (w #>> '{week,from}')::date = mon and (w #>> '{week,to}')::date = mon + 6 and w -> 'recipients' = '["omistaja@example.test"]'::jsonb
                     and (w #>> '{report,current,period,from}')::date = mon and w #> '{report,comparison}' is not null, 'I2 kytkin päällä (vain testissä): viikko ma–su, vastaanottajat ja raportti ' || left(w::text, 200));
  perform pg_temp.ck(e like '%invalid_date%', 'I3 muu kuin maanantai hylätään ' || e);
  perform test.service();
  e := pg_temp.err(format('select booking.svc_weekly_report_digest(%L)', v_today - extract(isodow from v_today)::int + 1));
  perform test.logout();
  perform pg_temp.ck(e like '%invalid_date%', 'I4 kesken oleva viikko hylätään ' || e);
  update booking.settings set value = 'false'::jsonb where key = 'reports.weekly_email_enabled';
  update booking.settings set value = '[]'::jsonb where key = 'reports.weekly_email_recipients';

  -- ===== J: ei sivuvaikutuksia =====
  perform pg_temp.ck((select count(*) from booking.email_outbox) = ob0, 'J1 email_outbox ennallaan (ei lähetetty mitään)');
  perform pg_temp.ck((select count(*) from booking.payments) = pay0 and (select count(*) from booking.orders) = ord0, 'J2 maksut ja tilaukset ennallaan viikkoraportin kutsujen jälkeen');
  perform pg_temp.ck((select count(*) from booking.receipts) = rc0, 'J3 kuitit ennallaan viikkoraportin kutsujen jälkeen');
  select md5(string_agg(s.key || '=' || s.value::text, '|' order by s.key)) into fl1 from booking.settings s where s.key not like 'rl\_%';
  perform pg_temp.ck(fl1 = fl0 and (select value from booking.settings where key = 'reports.weekly_email_enabled') = 'false'::jsonb, 'J4 asetukset ennallaan testin lopussa (kytkin pois päältä; rl_*-rajat testin omaa säätöä)');
  perform pg_temp.ck(pg_get_functiondef('booking._day_closing_live(date)'::regprocedure) !~* '_enqueue_email|email_outbox|insert into|update booking|delete from', 'J5 _day_closing_live: ei kirjoituksia eikä sähköpostia');
  perform pg_temp.ck(pg_get_functiondef('booking.admin_day_closing_get(date)'::regprocedure) !~* '_enqueue_email|email_outbox|insert into|update booking|delete from', 'J6 admin_day_closing_get: vain luku');
  perform pg_temp.ck(pg_get_functiondef('booking.admin_day_closing_list(date,date)'::regprocedure) !~* '_enqueue_email|email_outbox|insert into|update booking|delete from', 'J7 admin_day_closing_list: vain luku');
  perform pg_temp.ck(pg_get_functiondef('booking._mgmt_block(date,date)'::regprocedure) !~* '_enqueue_email|email_outbox|insert into|update booking|delete from', 'J8 _mgmt_block: vain luku');
  perform pg_temp.ck(pg_get_functiondef('booking.svc_weekly_report_digest(date)'::regprocedure) !~* '_enqueue_email|email_outbox|insert into|update booking|delete from|net\.http|http_post', 'J9 svc_weekly_report_digest: ei lähetä, ei kirjoita');
  perform pg_temp.ck(pg_get_functiondef('booking.admin_day_closing_close(date,numeric,text)'::regprocedure) !~* '_enqueue_email|email_outbox|booking\.(payments|receipts|orders|refunds)|net\.http', 'J10 sulkeminen ei koske maksuihin, kuitteihin tai sähköpostiin');
  perform pg_temp.ck(pg_get_functiondef('booking.admin_day_closing_reopen(date,text)'::regprocedure) !~* '_enqueue_email|email_outbox|booking\.(payments|receipts|orders|refunds)|net\.http', 'J11 uudelleenavaus ei koske maksuihin, kuitteihin tai sähköpostiin');
  perform pg_temp.ck(true, 'DONE');
end $t$;
select case when ok then 'ok ' else 'ERROR ' end || label from t373_r order by ok, label;
select 'summary: ' || count(*) filter (where ok) || ' ok / ' || count(*) filter (where not ok) || ' errors' from t373_r;
rollback;
