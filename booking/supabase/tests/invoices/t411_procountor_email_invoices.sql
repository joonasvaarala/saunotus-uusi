-- t411: KOO-45 sähköpostilaskut Procountorin kautta + maksusynkronointi (booking_411). Lopuksi tahallinen poikkeus, data rullaa takaisin.
set local lock_timeout = '3s';
set local statement_timeout = '60s';
select set_config('t411.log', '', true);
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$
  select set_config('t411.log', coalesce(current_setting('t411.log', true), '') || case when coalesce(p_ok, false) then 'P ' else 'F ' end || coalesce(p_label, 'NULL-LABEL') || E'\n', true) $$;
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
declare d text; m text; s text;
begin execute p_sql; return 'ok';
exception when others then get stacked diagnostics d = pg_exception_detail, m = message_text; s := sqlstate; return case when s = 'BK001' then d else s || ':' || left(m, 180) end;
end $$;
create function pg_temp.login(p_uid uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); execute 'set local role authenticated'; end $$;
create function pg_temp.logout() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $$;

create function pg_temp.bid() returns text language plpgsql volatile as $$
declare d text; s int; r int;
begin
  loop
    d := '9' || lpad((floor(random() * 1000000))::int::text, 6, '0');
    s := substr(d,1,1)::int*7 + substr(d,2,1)::int*9 + substr(d,3,1)::int*10 + substr(d,4,1)::int*5 + substr(d,5,1)::int*8 + substr(d,6,1)::int*4 + substr(d,7,1)::int*2;
    r := s % 11;
    exit when r <> 1;
  end loop;
  return d || '-' || case when r = 0 then 0 else 11 - r end;
end $$;
create function pg_temp.company(p_bid text, p_method text, p_ovt boolean) returns jsonb language sql as $$
  select jsonb_build_object('company_name', 'T175 Testi Oy', 'business_id', p_bid, 'street', 'Testikatu 1', 'zip', '00100', 'city', 'Helsinki')
      || case when p_method is not null then jsonb_build_object('invoice_method', p_method) else '{}'::jsonb end
      || case when p_ovt then jsonb_build_object('einvoice_address', '0037' || replace(p_bid, '-', ''), 'einvoice_operator', '003723327487') else '{}'::jsonb end $$;
-- verkkokaupan yritystilaus suoraan (sama järjestys kuin public_create_booking: tilaus + billing → laskumaksu → payment_status unpaid)
create function pg_temp.web_order(p_bid text, p_method text, p_ovt boolean, p_channel text) returns bigint language plpgsql as $$
declare v_cu bigint; v_o bigint; v_cc jsonb := booking._clean_company(pg_temp.company(p_bid, p_method, p_ovt));
begin
  v_cu := booking._upsert_company_customer('company', 'T175 Yhteys', 't175-' || replace(p_bid, '-', '') || '@example.test', '0401234567', v_cc, false, 'web', 'fi');
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale, customer_kind)
  values (v_cu, 'confirmed', 'pending', 62, p_channel, 'fi', 'company') returning id into v_o;
  insert into booking.order_items(order_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate)
  values (v_o, 'T175 saunavuoro', 'product', 2, 31, 62, 25.5);
  perform booking._stamp_order_billing(v_o, v_cu, v_cc);
  insert into booking.payments(order_id, method, provider, status, amount) values (v_o, 'invoice', 'manual', 'pending', 62);
  update booking.orders set payment_status = 'unpaid' where id = v_o;
  return v_o;
end $$;


do $t$
declare
  o1 bigint; o2 bigint; o3 bigint; io booking.invoices;
  u_mgr uuid := gen_random_uuid();
  cust jsonb; inv jsonb; inv2 jsonb; cr jsonb; r jsonb; c2 jsonb;
  i1 bigint; i2 bigint; i3 bigint; i4 bigint; i5 bigint; ic bigint;
  npass int; nfail int; log text; v text; n int;
begin
  insert into auth.users(id, email) values (u_mgr, 't411-mgr-' || u_mgr::text || '@example.test');
  insert into booking.staff(user_id, email, name, role) values (u_mgr, 't411-mgr-' || u_mgr::text || '@example.test', 't411 manager', 'manager');
  update booking.integration_config set mode = 'live' where key = 'resend';
  perform pg_temp.logout();
  update booking.settings set value = '"dry_run"'::jsonb where key = 'invoice_dispatch_mode';
  perform pg_temp.logout();
  update booking.integration_config set mode = 'off' where key = 'procountor';

  cust := null;
  -- asetukset asetetaan ennen kirjautumista (alla)
  perform pg_temp.login(u_mgr);
  cust := booking.admin_save_invoice_customer(null, '{"company_name":"Posti Oy","business_id":"2345678-0","email":"lasku@example.test","street":"Katu 1","zip":"00100","city":"Helsinki","country":"FI"}'::jsonb);
  -- A) EI live (nykytila): sähköpostilähetys = oma PDF-sähköposti
  inv := booking.admin_save_invoice(null, jsonb_build_object('customer_id', (cust ->> 'id')::bigint, 'lines', jsonb_build_array(
    jsonb_build_object('description','Saunavuoro','quantity',1,'unit','kpl','unit_price_net',100,'vat_rate',25.5))));
  i1 := (inv ->> 'id')::bigint;
  r := booking.admin_send_invoice(i1, false, true);
  perform pg_temp.logout();
  perform pg_temp.ck((select status from booking.invoices where id = i1) = 'sent' and (select dispatch_status from booking.invoices where id = i1) = 'none', 'A1 ei-live: lasku lähetetty, ei Procountor-jonoa');
  perform pg_temp.ck((select count(*) from booking.email_outbox where kind = 'invoice_pdf' and payload ->> 'invoice_id' = i1::text and status = 'pending') = 1, 'A2 ei-live: oma PDF-sähköposti jonossa');

  -- B) vain invoice_dispatch_mode live, procountor off → edelleen PDF (ei muutosta)
  perform pg_temp.logout();
  update booking.settings set value = '"live"'::jsonb where key = 'invoice_dispatch_mode';
  perform pg_temp.login(u_mgr);
  inv := booking.admin_save_invoice(null, jsonb_build_object('customer_id', (cust ->> 'id')::bigint, 'lines', jsonb_build_array(
    jsonb_build_object('description','Saunavuoro','quantity',1,'unit','kpl','unit_price_net',100,'vat_rate',25.5))));
  i2 := (inv ->> 'id')::bigint;
  perform booking.admin_send_invoice(i2, false, true);
  perform pg_temp.logout();
  perform pg_temp.ck((select count(*) from booking.email_outbox where kind = 'invoice_pdf' and payload ->> 'invoice_id' = i2::text) = 1
    and (select dispatch_status from booking.invoices where id = i2) = 'none', 'B1 dispatch live mutta procountor off: PDF-sähköposti kuten ennen');

  -- C) Procountor-live: sähköpostilasku jonoon EMAIL-kanavalle, ei PDF-sähköpostia
  perform pg_temp.logout();
  update booking.integration_config set mode = 'live' where key = 'procountor';
  perform pg_temp.login(u_mgr);
  inv := booking.admin_save_invoice(null, jsonb_build_object('customer_id', (cust ->> 'id')::bigint, 'lines', jsonb_build_array(
    jsonb_build_object('description','Saunavuoro','quantity',1,'unit','kpl','unit_price_net',100,'vat_rate',25.5))));
  i3 := (inv ->> 'id')::bigint;
  r := booking.admin_send_invoice(i3, false, true);
  v := pg_temp.try(format('select booking.admin_send_invoice(%s, false, true)', i3));
  perform pg_temp.logout();
  perform pg_temp.ck((select status || '|' || dispatch_status || '|' || dispatch_channel from booking.invoices where id = i3) = 'sent|queued|email', 'C1 live: sähköpostilasku jonossa, kanava email');
  perform pg_temp.ck(not exists (select 1 from booking.email_outbox where kind = 'invoice_pdf' and payload ->> 'invoice_id' = i3::text), 'C2 live: omaa PDF-sähköpostia ei jonotettu');
  perform pg_temp.ck(v = 'already_sent', 'C3 live: toinen lähetys estetty (' || v || ')');
  perform pg_temp.ck(booking.invoice_normalized(i3) ->> 'dispatch_channel' = 'email', 'C4 normalized sisältää dispatch_channel');

  -- D) vanha lasku, joka on jo lähtenyt PDF-sähköpostina (i1) → ei Procountoriin
  perform pg_temp.login(u_mgr);
  v := pg_temp.try(format('select booking.admin_send_invoice(%s, false, true)', i1));
  perform pg_temp.logout();
  perform pg_temp.ck(v = 'already_sent_pdf' and (select dispatch_status from booking.invoices where id = i1) = 'none', 'D1 vanha PDF-lasku ei lähde Procountoriin (' || v || ')');

  -- E) verkkolasku livessä: kanava einvoice
  c2 := null;
  perform pg_temp.login(u_mgr);
  c2 := booking.admin_save_invoice_customer(null, '{"company_name":"Verkko Oy","business_id":"4567891-5","email":"v@example.test","street":"Katu 2","zip":"00100","city":"Helsinki","country":"FI","einvoice_address":"003745678915","einvoice_operator":"003723327487"}'::jsonb);
  inv := booking.admin_save_invoice(null, jsonb_build_object('customer_id', (c2 ->> 'id')::bigint, 'lines', jsonb_build_array(
    jsonb_build_object('description','Saunavuoro','quantity',1,'unit','kpl','unit_price_net',100,'vat_rate',25.5))));
  i4 := (inv ->> 'id')::bigint;
  perform booking.admin_send_invoice(i4, true, false);
  -- sähköpostinappi asiakkaalle jolla verkkolaskuosoite → silti EMAIL
  inv2 := booking.admin_save_invoice(null, jsonb_build_object('customer_id', (c2 ->> 'id')::bigint, 'lines', jsonb_build_array(
    jsonb_build_object('description','Saunavuoro','quantity',1,'unit','kpl','unit_price_net',100,'vat_rate',25.5))));
  i5 := (inv2 ->> 'id')::bigint;
  perform booking.admin_send_invoice(i5, false, true);
  perform pg_temp.logout();
  perform pg_temp.ck((select dispatch_status || '|' || dispatch_channel from booking.invoices where id = i4) = 'queued|einvoice', 'E1 verkkolasku jonossa, kanava einvoice');
  perform pg_temp.ck((select dispatch_status || '|' || dispatch_channel from booking.invoices where id = i5) = 'queued|email', 'E2 sähköpostinappi verkkolaskuasiakkaalle: kanava email');

  -- F) hyvityslasku livessä: PDF-sähköposti kuten ennen
  perform pg_temp.login(u_mgr);
  cr := booking.admin_credit_invoice(i3);
  ic := (cr ->> 'id')::bigint;
  perform booking.admin_send_invoice(ic, false, true);
  perform pg_temp.logout();
  perform pg_temp.ck((select count(*) from booking.email_outbox where kind = 'invoice_pdf' and payload ->> 'invoice_id' = ic::text and status = 'pending') = 1
    and (select dispatch_status from booking.invoices where id = ic) = 'none', 'F1 hyvityslasku lähtee PDF-sähköpostina myös livessä');

  -- G) eräpäivä tänään → estetty
  perform pg_temp.login(u_mgr);
  inv := booking.admin_save_invoice(null, jsonb_build_object('customer_id', (cust ->> 'id')::bigint, 'due_date', (now() at time zone 'Europe/Helsinki')::date, 'lines', jsonb_build_array(
    jsonb_build_object('description','Saunavuoro','quantity',1,'unit','kpl','unit_price_net',100,'vat_rate',25.5))));
  v := pg_temp.try(format('select booking.admin_send_invoice(%s, false, true)', (inv ->> 'id')::bigint));
  perform pg_temp.logout();
  perform pg_temp.ck(v in ('due_date_too_close', 'invalid_param') , 'G1 eräpäivä tänään: ' || v || ' / luonnos ' || coalesce((select status from booking.invoices where id = (inv ->> 'id')::bigint), '?'));

  -- H) turvaverkko: livessä jonossa olevaan laskuun lisätty PDF-sähköposti ohitetaan
  insert into booking.email_outbox(kind, locale, dedupe_key, payload) values ('invoice_pdf', 'fi', 't411:guard:' || i3, jsonb_build_object('to_email', 'lasku@example.test', 'invoice_id', i3));
  perform pg_temp.ck((select status from booking.email_outbox where dedupe_key = 't411:guard:' || i3) = 'skipped', 'H1 turvaverkko ohittaa PDF-sähköpostin Procountor-jonossa olevalle laskulle');
  insert into booking.email_outbox(kind, locale, dedupe_key, payload) values ('invoice_pdf', 'fi', 't411:guard:' || ic, jsonb_build_object('to_email', 'lasku@example.test', 'invoice_id', ic));
  perform pg_temp.ck((select status from booking.email_outbox where dedupe_key = 't411:guard:' || ic) = 'pending', 'H2 hyvityslaskun PDF-sähköpostia ei ohiteta');

  -- I) lähetys: claim → mark sent provider_ref
  r := booking.invoice_dispatch_claim(10);
  perform pg_temp.ck(exists (select 1 from jsonb_array_elements(r) e where (e ->> 'id')::bigint = i3 and e #>> '{invoice,dispatch_channel}' = 'email'), 'I1 claim palauttaa kanavan');
  perform booking.invoice_dispatch_mark(i3, 'sent', null, '555001');
  perform booking.invoice_dispatch_mark(i5, 'sent', null, '555002');

  -- J) maksusynkronointi
  r := booking.invoice_procountor_payment_candidates(100);
  perform pg_temp.ck(exists (select 1 from jsonb_array_elements(r) e where (e ->> 'id')::bigint = i5 and e ->> 'provider_ref' = '555002'), 'J1 kandidaatti löytyy');
  r := booking.invoice_procountor_mark_paid(i5, '999', current_date, 'PAID');
  perform pg_temp.ck(r ->> 'result' = 'provider_ref_mismatch' and (select status from booking.invoices where id = i5) = 'sent', 'J2 väärä provider_ref ei merkitse');
  begin
    r := booking.invoice_procountor_mark_paid(i5, '555002', (now() at time zone 'Europe/Helsinki')::date - 1, 'PAID');
  perform pg_temp.ck(r ->> 'result' = 'paid' and (select status from booking.invoices where id = i5) = 'paid', 'J3 merkitty maksetuksi');
  perform pg_temp.ck((select (paid_at at time zone 'Europe/Helsinki')::date from booking.invoices where id = i5) = (now() at time zone 'Europe/Helsinki')::date - 1, 'J4 maksupäivä Procountorista');
  r := booking.invoice_procountor_mark_paid(i5, '555002', current_date, 'PAID');
  perform pg_temp.ck(r ->> 'result' = 'already_paid', 'J5 toinen kerta: already_paid (idempotentti)');
  perform pg_temp.ck((select count(*) from booking.audit_log where action = 'INVOICE_MARK_PAID_PROCOUNTOR' and row_pk = i5::text) = 1, 'J6 yksi audit-rivi');
  r := booking.invoice_procountor_payment_candidates(100);
  perform pg_temp.ck(not exists (select 1 from jsonb_array_elements(r) e where (e ->> 'id')::bigint = i5), 'J7 maksettu ei ole enää kandidaatti');
  perform pg_temp.ck(not has_function_privilege('authenticated', 'booking.invoice_procountor_mark_paid(bigint,text,date,text)', 'execute')
    and not has_function_privilege('anon', 'booking.invoice_procountor_payment_candidates(integer)', 'execute'), 'J8 oikeudet vain palvelulle');

  -- K) tilauksen automaattilähetys (orders_invoice_draft_trg)
  perform pg_temp.logout();
  update booking.settings set value = '"dry_run"'::jsonb where key = 'invoice_dispatch_mode';
  update booking.integration_config set mode = 'off' where key = 'procountor';
  o1 := pg_temp.web_order(pg_temp.bid(), 'pdf', false, 'web');
  update booking.orders set payment_status = 'invoiced' where id = o1;
  select * into io from booking.invoices where order_id = o1 and kind = 'debit';
  perform pg_temp.ck(io.status = 'sent' and io.dispatch_status = 'none' and exists (select 1 from booking.email_outbox where kind = 'invoice_pdf' and payload ->> 'invoice_id' = io.id::text), 'K1 ei-live: verkkokaupan PDF-lasku lähtee omana sähköpostina kuten ennen');
  update booking.settings set value = '"live"'::jsonb where key = 'invoice_dispatch_mode';
  update booking.integration_config set mode = 'live' where key = 'procountor';
  o2 := pg_temp.web_order(pg_temp.bid(), 'pdf', false, 'web');
  update booking.orders set payment_status = 'invoiced' where id = o2;
  select * into io from booking.invoices where order_id = o2 and kind = 'debit';
  perform pg_temp.ck(io.status = 'sent' and io.dispatch_status = 'queued' and io.dispatch_channel = 'email'
    and not exists (select 1 from booking.email_outbox where kind = 'invoice_pdf' and payload ->> 'invoice_id' = io.id::text), 'K2 live: verkkokaupan PDF-lasku jonoon Procountorin EMAIL-kanavalle, ei omaa sähköpostia (' || coalesce(io.status,'-') || '|' || coalesce(io.dispatch_status,'-') || '|' || coalesce(io.dispatch_channel,'-') || ')');
  o3 := pg_temp.web_order(pg_temp.bid(), 'pdf', false, 'admin');
  update booking.orders set payment_status = 'invoiced' where id = o3;
  select * into io from booking.invoices where order_id = o3 and kind = 'debit';
  perform pg_temp.ck(io.status = 'sent' and io.dispatch_status = 'queued' and io.dispatch_channel = 'email'
    and not exists (select 1 from booking.email_outbox where kind = 'invoice_pdf' and payload ->> 'invoice_id' = io.id::text), 'K3 live: hallinnan laskutustilaus jonoon EMAIL-kanavalle (' || coalesce(io.status,'-') || '|' || coalesce(io.dispatch_status,'-') || '|' || coalesce(io.dispatch_channel,'-') || ')');
  -- L) tilauksen laskumaksu merkitään maksetuksi Procountorin tiedon perusteella
  perform booking.invoice_dispatch_claim(20);
  perform booking.invoice_dispatch_mark(io.id, 'sent', null, '555003');
  r := booking.invoice_procountor_mark_paid(io.id, '555003', null, 'PAID');
  perform pg_temp.ck(r ->> 'result' = 'paid' and (select status from booking.invoices where id = io.id) = 'paid', 'L1 lasku maksettu');
  perform pg_temp.ck((select status from booking.payments where order_id = o3 and method = 'invoice') = 'paid', 'L2 tilauksen laskumaksu maksettu');
  perform pg_temp.ck((select payment_status from booking.orders where id = o3) = 'paid', 'L3 tilauksen maksutila paid (' || coalesce((select payment_status from booking.orders where id = o3),'-') || ')');
  perform pg_temp.ck(not exists (select 1 from booking.email_outbox where order_id = o3 and kind = 'receipt'), 'L4 ei kuittisähköpostia');

  log := current_setting('t411.log', true);
  npass := (select count(*) from regexp_matches(log, '^P ', 'gn'));
  nfail := (select count(*) from regexp_matches(log, '^F ', 'gn'));
  raise exception 'TESTRESULT pass=% fail=% :: %', npass, nfail, log;
end $t$;
