-- t406: Procountor-verkkolaskutuksen valmistelu (booking_406, KOO-42). Lopuksi tahallinen poikkeus, data rullaa takaisin.
drop function if exists public.t406_ck(boolean, text);
drop function if exists public.t406_try(text);
drop function if exists public.t406_call(text);
drop function if exists public.t406_login(uuid);
drop function if exists public.t406_logout();
set local lock_timeout = '3s';
set local statement_timeout = '60s';
select set_config('t406.log', '', true);
create function public.t406_ck(p_ok boolean, p_label text) returns void language sql as $$
  select set_config('t406.log', coalesce(current_setting('t406.log', true), '') || case when coalesce(p_ok, false) then 'P ' else 'F ' end || coalesce(p_label, 'NULL-LABEL') || E'\n', true) $$;
create function public.t406_try(p_sql text) returns text language plpgsql as $$
declare d text; m text; s text;
begin execute p_sql; return 'ok';
exception when others then get stacked diagnostics d = pg_exception_detail, m = message_text; s := sqlstate; return case when s = 'BK001' then d else s || ':' || left(m, 180) end;
end $$;
create function public.t406_call(p_sql text) returns jsonb language plpgsql as $$
declare r jsonb; d text; m text; s text;
begin execute 'select (' || p_sql || ')' into r; return r;
exception when others then get stacked diagnostics d = pg_exception_detail, m = message_text; s := sqlstate; return jsonb_build_object('err', case when s = 'BK001' then d else s || ':' || left(m, 180) end);
end $$;
create function public.t406_login(p_uid uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); execute 'set local role authenticated'; end $$;
create function public.t406_logout() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $$;
grant execute on all functions in schema public to public;

do $t$
declare
  u_mgr uuid := gen_random_uuid();
  cust jsonb; inv jsonb; n jsonb; got jsonb; prev_mode text; prev_settings jsonb; prev_dispatch jsonb; npass int; nfail int; log text;
begin
  select mode, settings into prev_mode, prev_settings from booking.integration_config where key = 'procountor';
  select value into prev_dispatch from booking.settings where key = 'invoice_dispatch_mode';
  insert into auth.users(id, email) values (u_mgr, 't406-mgr-' || u_mgr::text || '@example.test');
  insert into booking.staff(user_id, email, name, role) values (u_mgr, 't406-mgr-' || u_mgr::text || '@example.test', 't406 manager', 'manager');

  perform public.t406_login(u_mgr);
  -- 1) invoice_normalized: osoite osina, laji ja vanha address-teksti
  cust := booking.admin_save_invoice_customer(null, '{"company_name":"Verkko Oy","business_id":"0112038-9","email":"lasku@example.test","street":"Katu 1","zip":"00100","city":"Helsinki","country":"FI","einvoice_address":"003701120389","einvoice_operator":"003723327487"}'::jsonb);
  inv := booking.admin_save_invoice(null, jsonb_build_object('customer_id', (cust ->> 'id')::bigint, 'lines', jsonb_build_array(
    jsonb_build_object('description','Saunavuoro','quantity',1,'unit','kpl','unit_price_net',100,'vat_rate',25.5))));
  perform public.t406_logout();
  n := booking.invoice_normalized((inv ->> 'id')::bigint);
  perform public.t406_ck(n #>> '{customer,street}' = 'Katu 1', 'N1: katuosoite');
  perform public.t406_ck(n #>> '{customer,zip}' = '00100', 'N2: postinumero');
  perform public.t406_ck(n #>> '{customer,city}' = 'Helsinki', 'N3: kaupunki');
  perform public.t406_ck(n #>> '{customer,country}' = 'FI', 'N4: maa');
  perform public.t406_ck(n #>> '{customer,address}' = 'Katu 1, 00100 Helsinki', 'N5: vanha address-teksti säilyy');
  perform public.t406_ck(n ->> 'kind' = 'debit', 'N6: laji debit');
  perform public.t406_ck(n #>> '{customer,einvoice_operator}' = '003723327487', 'N7: välittäjä');
  perform public.t406_ck(jsonb_array_length(n -> 'lines') = 1 and (n #>> '{lines,0,vat_rate}')::numeric = 25.5, 'N8: rivit ennallaan');

  -- 2) admin_set_procountor_settings: live ilman päiväkirjausta ei vaadi tilejä
  perform public.t406_login(u_mgr);
  perform public.t406_ck(public.t406_try($s$select booking.admin_set_procountor_settings('{"mode":"live","approved_by":"Joonas 17.12.2026","vat_status":"","daily_enabled":false,"accounts":{}}'::jsonb)$s$) = 'live_incomplete', 'S1: live ilman ALV-tilaa estetty');
  perform public.t406_ck(public.t406_try($s$select booking.admin_set_procountor_settings('{"mode":"live","approved_by":"Joonas 17.12.2026","vat_status":"12","daily_enabled":true,"accounts":{}}'::jsonb)$s$) = 'live_incomplete', 'S2: päiväkirjaus ilman tilejä estetty');
  perform public.t406_ck(public.t406_try($s$select booking.admin_set_procountor_settings('{"mode":"live","approved_by":""}'::jsonb)$s$) = 'approval_required', 'S3: live ilman hyväksyjää estetty');
  got := public.t406_call($s$booking.admin_set_procountor_settings('{"mode":"live","approved_by":"Joonas 17.12.2026","vat_status":"12","daily_enabled":false,"accounts":{}}'::jsonb)$s$);
  perform public.t406_ck(got ->> 'err' is null and got ->> 'mode' = 'live' and (got ->> 'daily_enabled')::boolean = false, 'S4: verkkolaskujen live ilman tilejä');
  got := public.t406_call($s$booking.admin_set_procountor_settings('{"mode":"live","vat_status":"12","accounts":{}}'::jsonb)$s$);
  perform public.t406_ck(got ->> 'err' is null and (got ->> 'daily_enabled')::boolean = false, 'S5: puuttuva daily_enabled säilyttää arvon (false)');
  perform public.t406_logout();
  perform public.t406_ck((select value from booking.settings where key = 'invoice_dispatch_mode') is not distinct from prev_dispatch, 'S6: invoice_dispatch_mode ei muutu');
  perform public.t406_ck(not has_function_privilege('anon', 'booking.admin_set_procountor_settings(jsonb)', 'execute'), 'G1: anon ei saa asetuksia');
  perform public.t406_ck(not has_function_privilege('authenticated', 'booking.invoice_normalized(bigint)', 'execute'), 'G2: authenticated ei saa normalisoitua laskua suoraan');

  update booking.integration_config set mode = prev_mode, settings = prev_settings where key = 'procountor';

  log := current_setting('t406.log', true);
  npass := (select count(*) from regexp_matches(log, '^P ', 'gn'));
  nfail := (select count(*) from regexp_matches(log, '^F ', 'gn'));
  raise exception 'TESTRESULT pass=% fail=% :: %', npass, nfail, case when nfail = 0 then 'ALL OK' else log end;
end $t$;
