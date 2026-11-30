-- t358: pikakassan kuitti sähköpostilla (booking_358). Rollback-transaktio: lopuksi tahallinen poikkeus TESTRESULT.
-- Kattaa: osoite ennen korttimaksua (ei asiakasriviä, pos_receipt-jono), tyhjä kenttä, osoite maksun jälkeen,
-- virheet, Talouden "Lähetä kuitti uudelleen" ei jää receipt_auto_send-ohitukseen.
-- Ei CI:ssä (Pages-työnkulussa ei ole Postgresia). Ajetaan paikallisessa testikannassa:
--   begin; \i t358_pos_receipt_email.sql  → poikkeus "TESTRESULT pass=N fail=0"
set local lock_timeout = '5s';
set local statement_timeout = '120s';

select set_config('t358.log', '', true), set_config('t358.pass', '0', true), set_config('t358.fail', '0', true);
create function pg_temp.t358_ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin
  if coalesce(p_ok, false) then
    perform set_config('t358.pass', (coalesce(nullif(current_setting('t358.pass', true), ''), '0')::int + 1)::text, true);
  else
    perform set_config('t358.fail', (coalesce(nullif(current_setting('t358.fail', true), ''), '0')::int + 1)::text, true);
    raise warning 'FAIL %', p_label;
  end if;
end $$;

do $t$
declare
  u_admin uuid; u_none uuid;
  v_biz bigint; p_prod bigint; items jsonb; res jsonb; o1 bigint; o2 bigint; o3 bigint; o_web bigint;
  n int; n_cust int; e record; s text; det text;
begin
  select id into v_biz from kb.businesses where id = 1;
  insert into kb.products(business_id, name, category, price, vat_rate, active)
    values (v_biz, 't358 Vichy', 'other', 3.50, 13.5, true) returning id into p_prod;
  insert into booking.product_config(product_id, sale_kind, bookable, pos_enabled, pos_sort, fridge_sale)
    values (p_prod, 'other', false, true, 10, false);
  items := jsonb_build_array(jsonb_build_object('product_id', p_prod, 'quantity', 2));
  u_admin := test.mk_staff('t358-admin@example.test', 'admin');
  u_none := test.mk_user('t358-none@example.test');
  perform test.login(u_admin);

  -- G: oikeudet
  perform pg_temp.t358_ck(has_function_privilege('authenticated','booking.admin_pos_set_receipt_email(bigint,text)','execute'), 'G1 set grant authenticated');
  perform pg_temp.t358_ck(has_function_privilege('authenticated','booking.admin_pos_receipt_status(bigint)','execute'), 'G2 status grant authenticated');
  perform pg_temp.t358_ck(not has_function_privilege('authenticated','booking._pos_enqueue_receipt(bigint,bigint)','execute'), 'G3 enqueue not granted to authenticated');
  perform pg_temp.t358_ck(not has_function_privilege('anon','booking.admin_pos_set_receipt_email(bigint,text)','execute'), 'G4 set not granted to anon');

  -- A: checkout ilman p_emailia, sitten set_receipt_email, sitten korttimaksu
  res := booking.admin_pos_checkout(items, 'fi', null); o1 := (res->>'order_id')::bigint;
  res := booking.admin_pos_set_receipt_email(o1, '  Testi.Asiakas@Example.com ');
  perform pg_temp.t358_ck(res->>'ok' = 'true', 'A1 set ok');
  perform pg_temp.t358_ck((res->>'receipt_email_set')::boolean is true, 'A1 receipt_email_set');
  perform pg_temp.t358_ck(res->>'masked_to' = 't***@e***.com', 'A1 masked_to');
  perform pg_temp.t358_ck((res->>'queued_now')::int = 0, 'A1 not queued before payment');
  perform booking.admin_record_payment(o1, 'card_terminal', 7.00, 't358');
  select count(*) into n from booking.receipts where order_id = o1 and kind = 'receipt';
  perform pg_temp.t358_ck(n = 1, 'A2 one receipt');
  select count(*) into n from booking.email_outbox where order_id = o1 and kind = 'receipt' and dedupe_key like 'pos_receipt:%';
  perform pg_temp.t358_ck(n = 1, 'A3 one pos_receipt outbox');
  select * into e from booking.email_outbox where order_id = o1 and kind = 'receipt' and dedupe_key like 'pos_receipt:%';
  perform pg_temp.t358_ck(e.dedupe_key ~ '^pos_receipt:[0-9]+$', 'A3 dedupe form');
  perform pg_temp.t358_ck(e.status in ('pending', 'dry_run'), 'A3 status pending/dry_run (not skipped by receipt_auto_send)');
  perform pg_temp.t358_ck(e.last_error is null, 'A3 no last_error');
  perform pg_temp.t358_ck(e.payload->>'to_email' = 'testi.asiakas@example.com', 'A3 payload to_email normalized');
  perform pg_temp.t358_ck(e.payload->>'source' = 'pikakassa', 'A3 payload source');
  select customer_id into n_cust from booking.orders where id = o1;
  perform pg_temp.t358_ck(n_cust is null, 'A4 no customer row');
  res := booking.admin_pos_set_receipt_email(o1, 'testi.asiakas@example.com');
  perform pg_temp.t358_ck((res->>'queued_now')::int = 0, 'A5 dedupe no second queue');
  select count(*) into n from booking.email_outbox where order_id = o1 and kind = 'receipt';
  perform pg_temp.t358_ck(n = 1, 'A5 still one outbox');
  res := booking.admin_pos_receipt_status(o1);
  perform pg_temp.t358_ck((res->>'ok')::boolean is true and (res->>'receipt_email_set')::boolean is true, 'A6 status set');
  perform pg_temp.t358_ck(res->>'masked_to' = 't***@e***.com', 'A6 status masked');
  perform pg_temp.t358_ck(res->>'status' in ('pending', 'dry_run'), 'A6 status value');
  perform pg_temp.t358_ck(res->>'receipt_no' is not null, 'A6 receipt_no');

  -- B: tyhjä kenttä → ei sähköpostia
  res := booking.admin_pos_checkout(items, 'fi', null); o2 := (res->>'order_id')::bigint;
  res := booking.admin_pos_set_receipt_email(o2, '   ');
  perform pg_temp.t358_ck((res->>'receipt_email_set')::boolean is not true, 'B1 empty not set');
  perform booking.admin_record_payment(o2, 'card_terminal', 7.00, 't358');
  select count(*) into n from booking.receipts where order_id = o2 and kind = 'receipt';
  perform pg_temp.t358_ck(n = 1, 'B2 receipt still issued');
  select count(*) into n from booking.email_outbox where order_id = o2 and dedupe_key like 'pos_receipt:%';
  perform pg_temp.t358_ck(n = 0, 'B3 no pos_receipt outbox');

  -- C: osoite vasta maksun jälkeen → jonotetaan heti
  res := booking.admin_pos_set_receipt_email(o2, 'myohemmin@example.com');
  perform pg_temp.t358_ck((res->>'queued_now')::int = 1, 'C1 queued_now=1');
  select count(*) into n from booking.email_outbox where order_id = o2 and dedupe_key like 'pos_receipt:%' and payload->>'to_email' = 'myohemmin@example.com';
  perform pg_temp.t358_ck(n = 1, 'C1 outbox to later address');

  -- D: virheet
  s := 'ok'; det := 'ok';
  begin
    perform booking.admin_pos_set_receipt_email(o2, 'ei-osoite');
  exception when others then
    get stacked diagnostics det = pg_exception_detail; s := sqlerrm;
  end;
  perform pg_temp.t358_ck(det = 'invalid_email' or s ilike '%kelvollinen%' or s ilike '%invalid%', 'D1 invalid_email');

  res := booking.admin_pos_checkout(items, 'fi', null); o3 := (res->>'order_id')::bigint;
  perform booking.admin_pos_void(o3);
  s := 'ok'; det := 'ok';
  begin
    perform booking.admin_pos_set_receipt_email(o3, 'a@example.com');
  exception when others then
    get stacked diagnostics det = pg_exception_detail; s := sqlerrm;
  end;
  perform pg_temp.t358_ck(det = 'order_not_editable' or s ilike '%peruttu%', 'D2 cancelled not editable');

  perform test.logout();
  insert into booking.orders(source_channel, status, payment_status, total_gross, locale)
    values ('web', 'confirmed', 'paid', 10, 'fi') returning id into o_web;
  perform test.login(u_admin);
  s := 'ok'; det := 'ok';
  begin
    perform booking.admin_pos_set_receipt_email(o_web, 'a@example.com');
  exception when others then
    get stacked diagnostics det = pg_exception_detail; s := sqlerrm;
  end;
  perform pg_temp.t358_ck(det = 'not_found' or s ilike '%ei löydy%', 'D3 non-pos not found');

  perform test.login(u_none);
  s := 'ok'; det := 'ok';
  begin
    perform booking.admin_pos_set_receipt_email(o1, 'a@example.com');
  exception when others then
    get stacked diagnostics det = pg_exception_detail; s := sqlerrm;
  end;
  perform pg_temp.t358_ck(det in ('forbidden', 'permission_denied') or s ilike '%oikeutta%' or s ilike '%forbidden%', 'D4 no permission');
  perform test.login(u_admin);

  -- E: uudelleenlähetyksen korjaus (asiakas jolla sähköposti) ja automaattikuitti yhä ohitetaan
  res := booking.admin_pos_checkout(items, 'fi', 'resend-t358@example.com'); o3 := (res->>'order_id')::bigint;
  perform booking.admin_record_payment(o3, 'card_terminal', 7.00, 't358');
  select count(*) into n from booking.email_outbox where order_id = o3 and kind='receipt' and dedupe_key like 'receipt:%' and dedupe_key not like 'receipt:%:resend:%';
  perform pg_temp.t358_ck(n >= 1, 'E1 auto receipt row exists');
  select count(*) into n from booking.email_outbox
    where order_id = o3 and kind='receipt' and dedupe_key like 'receipt:%' and dedupe_key not like 'receipt:%:resend:%'
      and status = 'skipped' and last_error = 'receipt_auto_send disabled';
  perform pg_temp.t358_ck(n >= 1, 'E1 auto still skipped by receipt_auto_send');
  res := booking.admin_resend_receipt((select id from booking.receipts where order_id = o3 and kind='receipt' limit 1));
  perform pg_temp.t358_ck(coalesce((res->>'ok')::boolean, (res->>'email_queued')::boolean, false) or res is not null, 'E2 resend returned');
  select count(*) into n from booking.email_outbox where order_id = o3 and dedupe_key like 'receipt:%:resend:%';
  perform pg_temp.t358_ck(n >= 1, 'E2 resend row exists');
  select count(*) into n from booking.email_outbox
    where order_id = o3 and dedupe_key like 'receipt:%:resend:%'
      and status is distinct from 'skipped'
      and coalesce(last_error, '') is distinct from 'receipt_auto_send disabled';
  perform pg_temp.t358_ck(n >= 1, 'E2 resend not blocked by receipt_auto_send');

  raise exception 'TESTRESULT pass=% fail=%', coalesce(nullif(current_setting('t358.pass', true), ''), '0'), coalesce(nullif(current_setting('t358.fail', true), ''), '0');
end $t$;
