-- booking_419 paikallinen SQL-testi (ajetaan vain paikallisessa testikannassa, EI DEV/PROD)
begin;

create or replace function pg_temp.ck(ok boolean, label text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'FAIL: %', label; end if;
  raise notice 'OK: %', label;
end $$;

create or replace function pg_temp.try_err(sql_text text) returns text language plpgsql as $$
begin
  execute sql_text;
  return 'OK';
exception when others then
  return coalesce(nullif(sqlerrm, ''), sqlstate);
end $$;

do $t$
declare
  u_admin uuid;
  u_pay uuid;
  u_pos uuid;
  u_none uuid;
  v_cust bigint;
  v_ord_admin bigint;
  v_ord_pos bigint;
  v_ord_inv bigint;
  v_ord_canc bigint;
  v_res jsonb;
  v_prep jsonb;
  v_apply jsonb;
  v_pay_id bigint;
  v_gc_ord bigint;
  v_gc_id bigint;
  v_gc_status text;
  v_gc_bal numeric;
  v_ord_status text;
  v_ord_pstatus text;
  v_vat numeric;
  v_email_cnt int;
  v_ledger_cnt int;
  v_paid_cnt int;
  v_err text;
begin
  -- 1. Funktiogrants
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.sumup_pos_prepare(bigint,text,uuid)', 'execute'), 'G1 anon ei 3-arg prepare');
  perform pg_temp.ck(not has_function_privilege('authenticated', 'booking.sumup_pos_prepare(bigint,text,uuid)', 'execute'), 'G2 auth ei 3-arg prepare');
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.sumup_pos_prepare(bigint,text,uuid,numeric)', 'execute'), 'G3 anon ei 4-arg prepare');
  perform pg_temp.ck(not has_function_privilege('authenticated', 'booking.sumup_pos_prepare(bigint,text,uuid,numeric)', 'execute'), 'G4 auth ei 4-arg prepare');
  perform pg_temp.ck(not has_function_privilege('authenticated', 'booking._sumup_pos_prepare(bigint,text,uuid,numeric)', 'execute'), 'G5 auth ei _sumup_pos_prepare');
  perform pg_temp.ck(has_function_privilege('service_role', 'booking.sumup_pos_prepare(bigint,text,uuid)', 'execute'), 'G6 service_role 3-arg prepare');
  perform pg_temp.ck(has_function_privilege('service_role', 'booking.sumup_pos_prepare(bigint,text,uuid,numeric)', 'execute'), 'G7 service_role 4-arg prepare');

  -- 2. Testikäyttäjät ja roolioikeudet
  u_admin := gen_random_uuid();
  u_pay   := gen_random_uuid();
  u_pos   := gen_random_uuid();
  u_none  := gen_random_uuid();

  insert into auth.users(id, email) values
    (u_admin, 't419-admin@example.test'),
    (u_pay, 't419-pay@example.test'),
    (u_pos, 't419-pos@example.test'),
    (u_none, 't419-none@example.test');

  insert into booking.roles(code, label, is_staff, active) values
    ('t419_pay_only', 'T419 Pay Only', true, true),
    ('t419_pos_only', 'T419 Pos Only', true, true),
    ('t419_none', 'T419 None', true, true)
  on conflict (code) do nothing;

  insert into booking.role_permissions(role_code, permission) values
    ('t419_pay_only', 'payments.manage'),
    ('t419_pay_only', 'giftcards.manage'),
    ('t419_pos_only', 'pos.use')
  on conflict do nothing;

  insert into booking.staff(user_id, email, name, role, active) values
    (u_admin, 't419-admin@example.test', 'T419 Admin', 'admin', true),
    (u_pay, 't419-pay@example.test', 'T419 Pay', 't419_pay_only', true),
    (u_pos, 't419-pos@example.test', 'T419 Pos', 't419_pos_only', true),
    (u_none, 't419-none@example.test', 'T419 None', 't419_none', true);

  -- Varmista sähköpostin outbox-tila
  update booking.integration_config set mode = 'dry_run' where key = 'resend';

  -- SumUp pois päältä aluksi: admin_create_gift_card(sumup) estettävä
  update booking.integration_config set mode = 'off' where key = 'sumup';
  perform set_config('request.jwt.claims', json_build_object('sub', u_pay::text, 'role', 'authenticated')::text, true);
  v_err := pg_temp.try_err($$select booking.admin_create_gift_card('open', 50, 1, '{"name":"Testi Ostaja","email":"ostaja@example.test"}'::jsonb, null, null, null, 'sumup')$$);
  perform pg_temp.ck(v_err like '%Korttipääte ei ole käytössä%', 'O1 sumup off estää lahjakortin SumUp-myynnin: ' || v_err);

  -- Kytke SumUp test-tilaan ja parita lukija
  update booking.integration_config
     set mode = 'test', settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('approved_by', 't419-test')
   where key = 'sumup';
  insert into booking.sumup_readers(reader_id, name, env, active, is_default)
  values ('rdr_t419', 'Testilukija 419', 'test', true, true)
  on conflict (reader_id) do update set active = true, is_default = true, env = 'test';

  -- 3. admin_get_sumup_status oikeustarkistus
  perform set_config('request.jwt.claims', json_build_object('sub', u_pay::text, 'role', 'authenticated')::text, true);
  v_res := booking.admin_get_sumup_status();
  perform pg_temp.ck((v_res ->> 'enabled')::boolean = true and (v_res ->> 'mode') = 'test', 'P1 payments.manage näkee admin_get_sumup_status');

  perform set_config('request.jwt.claims', json_build_object('sub', u_pos::text, 'role', 'authenticated')::text, true);
  v_res := booking.admin_get_sumup_status();
  perform pg_temp.ck((v_res ->> 'enabled')::boolean = true, 'P2 pos.use näkee admin_get_sumup_status');

  perform set_config('request.jwt.claims', json_build_object('sub', u_none::text, 'role', 'authenticated')::text, true);
  v_err := pg_temp.try_err('select booking.admin_get_sumup_status()');
  perform pg_temp.ck(v_err like '%Ei oikeutta%', 'P3 oikeudeton ei näe admin_get_sumup_status: ' || v_err);

  -- 4. Hallinnan vahvistettu pay_later-tilaus + osamaksu + loppumaksu SumUpilla
  insert into booking.customers(name, email) values ('T419 Asiakas', 't419-cust@example.test') returning id into v_cust;

  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'confirmed', 'unpaid', 100.00, 'admin', 'fi') returning id into v_ord_admin;
  insert into booking.order_items(order_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate)
  values (v_ord_admin, 'Saunavuoro', 'reservation', 1, 100.00, 100.00, 25.5);
  insert into booking.payments(order_id, method, provider, status, amount, note)
  values (v_ord_admin, 'pay_later', 'manual', 'pending', 100.00, 'Maksu paikan päällä');

  -- Osamaksu 40.00 €
  v_prep := booking.sumup_pos_prepare(v_ord_admin, 'rdr_t419', u_pay, 40.00);
  perform pg_temp.ck((v_prep ->> 'amount')::numeric = 40.00 and (v_prep ->> 'source_channel') = 'admin', 'S1 hallintatilauksen osamaksu 40€');
  v_pay_id := (v_prep ->> 'payment_id')::bigint;
  perform booking.sumup_pos_started(v_pay_id, 'ctx_t419_part1');
  v_apply := booking.sumup_pos_apply(v_pay_id, 'paid', 'txn_t419_part1', 'api', 40.00, '{"status":"SUCCESSFUL"}'::jsonb);
  perform pg_temp.ck((v_apply ->> 'status') = 'paid', 'S2 osamaksu merkitty maksetuksi');

  select payment_status into v_ord_pstatus from booking.orders where id = v_ord_admin;
  perform pg_temp.ck(v_ord_pstatus = 'partially_paid', 'S3 tilaus nyt partially_paid: ' || v_ord_pstatus);

  -- Ylisuuri summa torjutaan
  v_err := pg_temp.try_err(format('select booking.sumup_pos_prepare(%s, ''rdr_t419'', %L::uuid, 61.00)', v_ord_admin, u_pay));
  perform pg_temp.ck(v_err like '%ylittää maksamattoman%', 'S4 yli avoimen summan torjutaan: ' || v_err);

  -- Virheellinen summa (0 / 3 desimaalia) torjutaan
  v_err := pg_temp.try_err(format('select booking.sumup_pos_prepare(%s, ''rdr_t419'', %L::uuid, 0)', v_ord_admin, u_pay));
  perform pg_temp.ck(v_err like '%Virheellinen summa%', 'S5 nollasumma torjutaan');

  -- Loppuosa 60.00 € 3-arg kutsulla (oletus = koko maksamaton saldo)
  v_prep := booking.sumup_pos_prepare(v_ord_admin, 'rdr_t419', u_pay);
  perform pg_temp.ck((v_prep ->> 'amount')::numeric = 60.00, 'S6 3-arg prepare veloittaa jäljellä olevan 60€');
  v_pay_id := (v_prep ->> 'payment_id')::bigint;
  perform booking.sumup_pos_started(v_pay_id, 'ctx_t419_part2');
  perform booking.sumup_pos_apply(v_pay_id, 'paid', 'txn_t419_part2', 'api', 60.00, '{"status":"SUCCESSFUL"}'::jsonb);

  select payment_status into v_ord_pstatus from booking.orders where id = v_ord_admin;
  perform pg_temp.ck(v_ord_pstatus = 'paid', 'S7 tilaus nyt täysin maksettu');

  -- Jo maksettu tilaus torjutaan
  v_err := pg_temp.try_err(format('select booking.sumup_pos_prepare(%s, ''rdr_t419'', %L::uuid)', v_ord_admin, u_pay));
  perform pg_temp.ck(v_err like '%ei voi enää maksaa%', 'S8 maksettu tilaus torjutaan: ' || v_err);

  -- 5. Peruttu tilaus torjutaan
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'cancelled', 'unpaid', 50.00, 'admin', 'fi') returning id into v_ord_canc;
  v_err := pg_temp.try_err(format('select booking.sumup_pos_prepare(%s, ''rdr_t419'', %L::uuid)', v_ord_canc, u_pay));
  perform pg_temp.ck(v_err like '%ei voi enää maksaa%', 'S9 peruttu tilaus torjutaan');

  -- 6. Pikakassatilaus toimii edelleen ennallaan
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 12.50, 'pikakassa', 'fi') returning id into v_ord_pos;
  insert into booking.order_items(order_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate)
  values (v_ord_pos, 'Juoma', 'product', 1, 12.50, 12.50, 13.5);
  v_prep := booking.sumup_pos_prepare(v_ord_pos, 'rdr_t419', u_pos);
  perform pg_temp.ck((v_prep ->> 'amount')::numeric = 12.50 and (v_prep ->> 'source_channel') = 'pikakassa', 'S10 pikakassa ennallaan');

  -- 7. Hallinnan lahjakorttimyynti SumUp Sololla (ALV 0 %, aktivointi vasta maksusta)
  perform set_config('request.jwt.claims', json_build_object('sub', u_pay::text, 'role', 'authenticated')::text, true);
  v_res := booking.admin_create_gift_card(
    p_package := 'open',
    p_amount := 75.00,
    p_quantity := 1,
    p_buyer := '{"name":"Lahja Ostaja","email":"lahja.ostaja@example.test"}'::jsonb,
    p_recipient_name := 'Lahja Saaja',
    p_recipient_email := 'lahja.saaja@example.test',
    p_greeting := 'Hyvää joulua!',
    p_payment_method := 'sumup',
    p_note := 'T419 SumUp-lahjakortti',
    p_delivery_to := 'recipient'
  );
  perform pg_temp.ck((v_res ->> 'ok')::boolean = true and (v_res ->> 'paid')::boolean = false and (v_res ->> 'awaiting_sumup')::boolean = true, 'GC1 lahjakorttitilaus luotu awaiting_sumup');
  v_gc_ord := (v_res ->> 'order_id')::bigint;
  v_gc_id := ((v_res -> 'cards' -> 0) ->> 'id')::bigint;

  select status, payment_status into v_ord_status, v_ord_pstatus from booking.orders where id = v_gc_ord;
  select vat_rate into v_vat from booking.order_items where order_id = v_gc_ord limit 1;
  select status, balance into v_gc_status, v_gc_bal from booking.gift_cards where id = v_gc_id;
  select count(*) into v_email_cnt from booking.email_outbox where order_id = v_gc_ord or dedupe_key in ('gcbuyer:' || v_gc_ord, 'gcrecip:' || v_gc_id);
  select count(*) into v_ledger_cnt from booking.gift_card_ledger where gift_card_id = v_gc_id;

  perform pg_temp.ck(v_ord_status = 'pending' and v_ord_pstatus = 'unpaid', 'GC2 tilaus pending/unpaid ennen maksua');
  perform pg_temp.ck(v_vat = 0, 'GC3 lahjakorttirivin ALV on 0 %');
  perform pg_temp.ck(v_gc_status = 'pending_payment' and v_gc_bal = 0, 'GC4 kortti pending_payment ennen maksua');
  perform pg_temp.ck(v_email_cnt = 0 and v_ledger_cnt = 0, 'GC5 ei sähköpostia eikä ledgeriä ennen maksua');

  -- Peruutettu SumUp-yritys: kortti pysyy pending_payment, ei sähköpostia
  v_prep := booking.sumup_pos_prepare(v_gc_ord, 'rdr_t419', u_pay);
  v_pay_id := (v_prep ->> 'payment_id')::bigint;
  perform booking.sumup_pos_started(v_pay_id, 'ctx_t419_gc_cancel');
  perform booking.sumup_pos_apply(v_pay_id, 'cancelled', null, null, null, '{"by":"pos_cancel"}'::jsonb);

  select status into v_gc_status from booking.gift_cards where id = v_gc_id;
  select count(*) into v_email_cnt from booking.email_outbox where order_id = v_gc_ord or dedupe_key in ('gcbuyer:' || v_gc_ord, 'gcrecip:' || v_gc_id);
  perform pg_temp.ck(v_gc_status = 'pending_payment' and v_email_cnt = 0, 'GC6 peruttu SumUp ei aktivoi korttia eikä lähetä sähköpostia');

  -- Uusi SumUp-yritys samalle tilaukselle → maksu onnistuu → kortti aktivoituu ja sähköpostit lähtevät jonoon
  v_prep := booking.sumup_pos_prepare(v_gc_ord, 'rdr_t419', u_pay);
  perform pg_temp.ck((v_prep ->> 'amount')::numeric = 75.00, 'GC7 uudelleenyritys veloittaa 75€');
  v_pay_id := (v_prep ->> 'payment_id')::bigint;
  perform booking.sumup_pos_started(v_pay_id, 'ctx_t419_gc_ok');
  perform booking.sumup_pos_apply(v_pay_id, 'paid', 'txn_t419_gc_ok', 'api', 75.00, '{"status":"SUCCESSFUL"}'::jsonb);

  select status, payment_status into v_ord_status, v_ord_pstatus from booking.orders where id = v_gc_ord;
  select status, balance into v_gc_status, v_gc_bal from booking.gift_cards where id = v_gc_id;
  select count(*) into v_email_cnt from booking.email_outbox where dedupe_key in ('gcbuyer:' || v_gc_ord, 'gcrecip:' || v_gc_id);
  select count(*) into v_ledger_cnt from booking.gift_card_ledger where gift_card_id = v_gc_id and reason = 'purchase';
  select count(*) into v_paid_cnt from booking.payments where order_id = v_gc_ord and status = 'paid' and provider = 'sumup';

  perform pg_temp.ck(v_ord_status = 'confirmed' and v_ord_pstatus = 'paid', 'GC8 tilaus vahvistettu ja maksettu');
  perform pg_temp.ck(v_gc_status = 'active' and v_gc_bal = 75.00, 'GC9 lahjakortti aktiivinen 75€ saldolla');
  perform pg_temp.ck(v_email_cnt = 2, 'GC10 ostajan ja saajan lahjakorttisähköpostit jonossa: ' || v_email_cnt);
  perform pg_temp.ck(v_ledger_cnt = 1 and v_paid_cnt = 1, 'GC11 tasan 1 purchase-ledger ja 1 paid sumup-maksu');

  -- 8. Käsin kirjattu card_terminal-lahjakorttimyynti toimii edelleen ennallaan
  v_res := booking.admin_create_gift_card(
    p_package := 'open',
    p_amount := 30.00,
    p_quantity := 1,
    p_buyer := '{"name":"Muu Pääte","email":"muu.paate@example.test"}'::jsonb,
    p_payment_method := 'card_terminal',
    p_note := 'Erillinen maksupääte'
  );
  perform pg_temp.ck((v_res ->> 'ok')::boolean = true and (v_res ->> 'paid')::boolean = true, 'GC12 manuaalinen card_terminal toimii ennallaan');
end $t$;

rollback;
