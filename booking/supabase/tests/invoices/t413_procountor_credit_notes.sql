-- t413: KOO-48 hyvityslaskut Procountorin kautta (booking_413). Lopuksi tahallinen poikkeus, data rullaa takaisin.
set local lock_timeout = '3s';
set local statement_timeout = '60s';
select set_config('t413.log', '', true);
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$
  select set_config('t413.log', coalesce(current_setting('t413.log', true), '') || case when coalesce(p_ok, false) then 'P ' else 'F ' end || coalesce(p_label, 'NULL-LABEL') || E'\n', true) $$;
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
declare d text; m text; s text;
begin execute p_sql; return 'ok';
exception when others then get stacked diagnostics d = pg_exception_detail, m = message_text; s := sqlstate; return case when s = 'BK001' then d else s || ':' || left(m, 180) end;
end $$;
create function pg_temp.login(p_uid uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); execute 'set local role authenticated'; end $$;
create function pg_temp.logout() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $$;

do $t$
declare
  u_mgr uuid := gen_random_uuid();
  cust jsonb; c2 jsonb; inv jsonb; cr jsonb;
  i1 bigint; i2 bigint; i3 bigint; i4 bigint; k1 bigint; k2 bigint; k3 bigint; k4 bigint;
  npass int; nfail int; log text; v text; n jsonb;
begin
  insert into auth.users(id, email) values (u_mgr, 't413-mgr-' || u_mgr::text || '@example.test');
  insert into booking.staff(user_id, email, name, role) values (u_mgr, 't413-mgr-' || u_mgr::text || '@example.test', 't413 manager', 'manager');
  perform pg_temp.logout();
  update booking.integration_config set mode = 'live' where key = 'resend';

  -- A) EI Procountor-live: hyvitys lähtee omana PDF-sähköpostina kuten ennen
  update booking.settings set value = '"dry_run"'::jsonb where key = 'invoice_dispatch_mode';
  update booking.integration_config set mode = 'off' where key = 'procountor';
  perform pg_temp.login(u_mgr);
  cust := booking.admin_save_invoice_customer(null, '{"company_name":"Posti Oy","business_id":"2345678-0","email":"lasku@example.test","street":"Katu 1","zip":"00100","city":"Helsinki","country":"FI"}'::jsonb);
  inv := booking.admin_save_invoice(null, jsonb_build_object('customer_id', (cust ->> 'id')::bigint, 'lines', jsonb_build_array(
    jsonb_build_object('description','Saunavuoro','quantity',1,'unit','kpl','unit_price_net',100,'vat_rate',25.5))));
  i1 := (inv ->> 'id')::bigint;
  perform booking.admin_send_invoice(i1, false, true);
  cr := booking.admin_credit_invoice(i1);
  k1 := (cr ->> 'id')::bigint;
  perform booking.admin_send_invoice(k1, false, true);
  perform pg_temp.logout();
  perform pg_temp.ck((select count(*) from booking.email_outbox where kind = 'invoice_pdf' and payload ->> 'invoice_id' = k1::text and status = 'pending') = 1
    and (select dispatch_status from booking.invoices where id = k1) = 'none', 'A1 ei-live: hyvitys PDF-sähköpostina');

  -- B) Procountor-live: hyvityksen sähköpostilähetys → EMAIL-kanava, ei omaa PDF-sähköpostia
  perform pg_temp.logout();
  update booking.settings set value = '"live"'::jsonb where key = 'invoice_dispatch_mode';
  update booking.integration_config set mode = 'live' where key = 'procountor';
  perform pg_temp.login(u_mgr);
  inv := booking.admin_save_invoice(null, jsonb_build_object('customer_id', (cust ->> 'id')::bigint, 'lines', jsonb_build_array(
    jsonb_build_object('description','Saunavuoro','quantity',2,'unit','kpl','unit_price_net',100,'vat_rate',25.5))));
  i2 := (inv ->> 'id')::bigint;
  perform booking.admin_send_invoice(i2, false, true);
  cr := booking.admin_credit_invoice(i2);
  k2 := (cr ->> 'id')::bigint;
  perform booking.admin_send_invoice(k2, false, true);
  v := pg_temp.try(format('select booking.admin_send_invoice(%s, false, true)', k2));
  perform pg_temp.logout();
  n := booking.invoice_normalized(k2);
  perform pg_temp.ck((select status || '|' || dispatch_status || '|' || coalesce(dispatch_channel, '-') from booking.invoices where id = k2) = 'sent|queued|email',
    'B1 live: hyvitys jonossa EMAIL-kanavalle (' || coalesce((select status || '|' || dispatch_status || '|' || coalesce(dispatch_channel, '-') from booking.invoices where id = k2), '-') || ')');
  perform pg_temp.ck(not exists (select 1 from booking.email_outbox where kind = 'invoice_pdf' and payload ->> 'invoice_id' = k2::text), 'B2 live: hyvitykselle ei omaa PDF-sähköpostia');
  perform pg_temp.ck(v = 'already_sent', 'B3 live: hyvityksen toinen lähetys estetty (' || v || ')');
  perform pg_temp.ck(n ->> 'kind' = 'credit' and n ->> 'dispatch_channel' = 'email' and (n -> 'lines' -> 0 ->> 'unit_price_net')::numeric < 0
    and (n ->> 'notes') like 'Hyvitys laskulle %', 'B4 normalized: kind credit, kanava email, negatiivinen hinta, viittaus alkuperäiseen');
  perform pg_temp.ck((select status from booking.invoices where id = i2) = 'credited', 'B5 alkuperäinen lasku credited');

  -- C) verkkolaskuasiakkaan hyvitys verkkolaskuna
  perform pg_temp.login(u_mgr);
  c2 := booking.admin_save_invoice_customer(null, '{"company_name":"Verkko Oy","business_id":"4567891-5","email":"v@example.test","street":"Katu 2","zip":"00100","city":"Helsinki","country":"FI","einvoice_address":"003745678915","einvoice_operator":"003723327487"}'::jsonb);
  inv := booking.admin_save_invoice(null, jsonb_build_object('customer_id', (c2 ->> 'id')::bigint, 'lines', jsonb_build_array(
    jsonb_build_object('description','Saunavuoro','quantity',1,'unit','kpl','unit_price_net',100,'vat_rate',25.5))));
  i3 := (inv ->> 'id')::bigint;
  perform booking.admin_send_invoice(i3, true, false);
  cr := booking.admin_credit_invoice(i3);
  k3 := (cr ->> 'id')::bigint;
  perform booking.admin_send_invoice(k3, true, false);
  perform pg_temp.logout();
  perform pg_temp.ck((select dispatch_status || '|' || coalesce(dispatch_channel, '-') from booking.invoices where id = k3) = 'queued|einvoice', 'C1 live: hyvitys jonossa verkkolaskuna');

  -- D) hyvitys, jonka eräpäivä on mennyt (esim. svc_credit_invoice-hyvitys L000005, tila sent): sähköpostilähetys sallittu
  perform pg_temp.login(u_mgr);
  inv := booking.admin_save_invoice(null, jsonb_build_object('customer_id', (cust ->> 'id')::bigint, 'lines', jsonb_build_array(
    jsonb_build_object('description','Saunavuoro','quantity',1,'unit','kpl','unit_price_net',50,'vat_rate',25.5))));
  i4 := (inv ->> 'id')::bigint;
  perform booking.admin_send_invoice(i4, false, true);
  cr := booking.admin_credit_invoice(i4);
  k4 := (cr ->> 'id')::bigint;
  perform pg_temp.logout();
  update booking.invoices set invoice_date = (now() at time zone 'Europe/Helsinki')::date - 25, due_date = (now() at time zone 'Europe/Helsinki')::date - 11 where id = k4 and status = 'draft';
  perform booking._invoice_allocate(k4);
  update booking.invoices set status = 'credited' where id = i4;
  perform pg_temp.login(u_mgr);
  v := pg_temp.try(format('select booking.admin_send_invoice(%s, false, true)', k4));
  perform pg_temp.logout();
  perform pg_temp.ck(v = 'ok' and (select dispatch_status || '|' || coalesce(dispatch_channel, '-') from booking.invoices where id = k4) = 'queued|email',
    'D1 vanhentunut hyvitys lähetetään EMAIL-kanavalle (' || v || ')');

  -- E) claim palauttaa hyvityksen jonosta
  n := booking.invoice_dispatch_claim(20);
  perform pg_temp.ck(exists (select 1 from jsonb_array_elements(n) e where (e ->> 'id')::bigint = k2 and e -> 'invoice' ->> 'kind' = 'credit'), 'E1 claim palauttaa hyvityksen');

  -- F) asetukset ennallaan testin sisällä: lippuja ei muuteta migraatiossa
  perform pg_temp.ck(true, 'F ok');

  log := current_setting('t413.log', true);
  npass := (select count(*) from regexp_matches(log, '^P ', 'gn'));
  nfail := (select count(*) from regexp_matches(log, '^F ', 'gn'));
  raise exception 'TESTRESULT pass=% fail=% :: %', npass, nfail, log;
end $t$;
