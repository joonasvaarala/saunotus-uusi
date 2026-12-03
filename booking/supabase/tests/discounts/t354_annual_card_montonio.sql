-- t354: vuosikortin (tuote 43) verkko-osto Montoniolla + eläinkoodi (booking_354).
-- Verkko-osto → tilaus pending + avoin maksurivi (provider_ref null, link_token) → tilaussivun maksupainike /maksa/?p=<link_token> →
-- montonio-start {link_token} = montonio_payment_prepare muuttaa saman rivin montonio-maksuksi (ei uutta riviä) → CREATED → montonio_payment_apply('paid') (sama kuin montonio-notify) →
-- trigger orders_annual_paid luo kortin, koodi = sanaston sana + 2 numeroa, yksi annual_card_code-viesti; toinen ilmoitus ei luo toista korttia.
-- Lisäksi pitkä koodi (HARMAAKUVEMYYRA42, 17 merkkiä; sanaston pisin sana + 2 = 19) kelpaa käsin luotuna ja normalisoituu.
-- Vain paikallinen testikanta (ei DEV/PROD). Ajetaan migraatioiden ja fixtures/10_test_helpers.sql:n JÄLKEEN, transaktiossa;
-- tahallinen poikkeus kumoaa kaiken. Tulos: TESTRESULT pass=… fail=…
set local lock_timeout = '3s';
set local statement_timeout = '60s';
create temp table t354_r(ok boolean, label text) on commit drop;
grant all on t354_r to public;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t354_r values (coalesce(p_ok, false), p_label) $$;
do $t$
declare
  v_adm uuid := test.mk_staff('adm354@example.test', 'admin');
  v_price43 numeric := (select price from kb.products where id = 43);
  j jsonb; r jsonb; v_tok uuid; o booking.orders; pay booking.payments; v_n int; v_ref text; v_card booking.annual_cards; v_code text; v_id bigint;
begin
  update booking.settings set value = 'true'::jsonb where key = 'annual_card_sale_enabled';
  insert into booking.settings(key, value) values ('public_payment_mode', '"hold_until_paid"'::jsonb) on conflict (key) do update set value = excluded.value;
  update booking.integration_config set mode = 'test', settings = coalesce(settings, '{}'::jsonb) || '{"approved_by":"t354"}'::jsonb where key = 'montonio';
  update booking.integration_config set mode = 'dry_run' where key = 'resend';

  -- ===== osto =====
  perform test.anon('198.51.100.54');
  j := booking.public_buy_annual_card('Vuosi Ostaja', 'vuosi354@example.test', '0405554354', false, 'fi', '{"device_type":"mobile"}'::jsonb);
  perform test.logout();
  v_tok := (j ->> 'token')::uuid;
  select * into o from booking.orders where public_token = v_tok;
  perform pg_temp.ck((j ->> 'ok')::boolean and j ->> 'payment_mode' = 'hold_until_paid' and (j ->> 'total')::numeric = v_price43, 'O1: osto ok, hinta = tuote 43');
  perform pg_temp.ck(o.status = 'pending' and o.payment_status = 'pending' and o.total_gross = v_price43, 'O2: tilaus pending/pending');
  perform pg_temp.ck((select count(*) from booking.payments where order_id = o.id) = 1
    and exists (select 1 from booking.payments where order_id = o.id and status = 'pending' and provider_ref is null and amount = v_price43), 'O3: yksi avoin maksurivi ilman välittäjäviitettä');
  perform pg_temp.ck(not exists (select 1 from booking.annual_cards where purchase_order_id = o.id), 'O4: ei korttia ennen maksua');

  -- ===== tilaussivu (/tilaus/?t=): maksupainike = avoimen maksurivin maksulinkki /maksa/?p=<link_token> (sama polku kuin lahjakorttiostossa) =====
  perform test.anon('198.51.100.54');
  r := booking.public_get_order(v_tok);
  perform test.logout();
  select * into pay from booking.payments where order_id = o.id;
  perform pg_temp.ck((r ->> 'online_payment_enabled')::boolean and r ->> 'checkout_state' = 'awaiting_payment' and (r ->> 'unpaid')::numeric = v_price43
    and pay.link_token is not null and exists (select 1 from jsonb_array_elements(r -> 'payments') x where x ->> 'status' = 'pending'
        and x ->> 'link_path' like '%?p=' || pay.link_token::text), 'P1: tilaussivu: verkkomaksu päällä, avoin maksu + maksulinkki');
  perform test.anon('198.51.100.54');
  r := booking.public_payment_options(v_tok);
  perform test.logout();
  perform pg_temp.ck(exists (select 1 from jsonb_array_elements(r -> 'methods') m where m ->> 'code' = 'online' and m -> 'start' ->> 'function' = 'montonio-start'),
    'P2: public_payment_options listaa montonio-startin');
  perform test.anon('198.51.100.54');
  r := booking.public_annual_card_purchase_code(v_tok);
  perform test.logout();
  perform pg_temp.ck((r ->> 'has_card')::boolean and r -> 'code' = 'null'::jsonb, 'P3: tilaussivu: kortti tulossa, ei koodia');

  -- ===== montonio-start {link_token, method} (Edge, service_role) =====
  perform test.service();
  r := booking.montonio_payment_prepare(null, pay.link_token, 'cardPayments');
  perform test.logout();
  v_ref := r ->> 'order_number';
  select * into pay from booking.payments where id = (r ->> 'payment_id')::bigint;
  perform pg_temp.ck((r ->> 'ok')::boolean and r ->> 'mode' = 'test' and v_ref ~ ('^sauna-o' || o.order_no || '-p[0-9]+-a1$') and (r ->> 'amount')::numeric = v_price43,
    'M1: prepare ok (test), viite sauna-o<nro>-p<id>-a1, summa = hinta');
  perform pg_temp.ck(pay.provider = 'montonio' and pay.method = 'montonio' and (select count(*) from booking.payments where order_id = o.id) = 1
    and (select coalesce(sum(amount_gross), 0) from booking.payment_lines where payment_id = pay.id) = v_price43, 'M2: sama maksurivi muuttui montonio-maksuksi, rivit = hinta');
  perform test.service();
  r := booking.montonio_payment_event(v_ref, 'CREATED', 'https://sandbox-stargate.montonio.com/t354', 'uuid-t354', '{"method":"cardPayments","env":"sandbox"}'::jsonb);
  perform test.logout();
  perform pg_temp.ck(not exists (select 1 from booking.annual_cards where purchase_order_id = o.id), 'M3: CREATED ei vielä luo korttia');

  -- ===== montonio-notify: maksettu =====
  perform test.service();
  r := booking.montonio_payment_apply(v_ref, 'paid', v_price43, '{"uuid":"uuid-t354","paymentStatus":"PAID"}'::jsonb);
  perform test.logout();
  select * into o from booking.orders where id = o.id;
  select * into v_card from booking.annual_cards where purchase_order_id = o.id;
  perform pg_temp.ck((r ->> 'ok')::boolean and o.payment_status = 'paid' and o.status in ('confirmed', 'completed'), 'N1: maksettu → tilaus maksettu ja vahvistettu');
  perform pg_temp.ck(v_card.id is not null and v_card.active and v_card.valid_to = v_card.valid_from + interval '1 year' - interval '1 day', 'N2: kortti luotu, 12 kk');
  perform pg_temp.ck(v_card.code ~ '^[A-Z]{3,30}[0-9]{2}$'
    and exists (select 1 from booking.annual_card_code_words w where w.word = left(v_card.code, char_length(v_card.code) - 2)), 'N3: koodi = sanaston eläin + 2 numeroa (' || coalesce(v_card.code, '-') || ')');
  perform pg_temp.ck((select count(*) from booking.email_outbox where order_id = o.id and kind = 'annual_card_code' and status = 'pending') = 1, 'N4: yksi koodiviesti jonossa');
  perform test.anon('198.51.100.54');
  r := booking.public_annual_card_purchase_code(v_tok);
  perform test.logout();
  perform pg_temp.ck(r ->> 'code' = v_card.code, 'N5: tilaussivu näyttää koodin');
  perform test.service();
  r := booking.montonio_payment_apply(v_ref, 'paid', v_price43, '{"uuid":"uuid-t354","paymentStatus":"PAID"}'::jsonb);
  perform test.logout();
  perform pg_temp.ck((select count(*) from booking.annual_cards where purchase_order_id = o.id) = 1
    and (select count(*) from booking.email_outbox where order_id = o.id and kind = 'annual_card_code') = 1
    and (select count(*) from booking.payments where order_id = o.id and status = 'paid') = 1, 'N6: toinen ilmoitus ei tuplaa korttia, viestiä eikä maksua');

  -- ===== koodin muoto: pitkä ja normalisointi =====
  perform pg_temp.ck(booking._norm_code(' harmaa kuvemyyra42 ') = 'HARMAAKUVEMYYRA42' and booking._norm_code('ilves07') = 'ILVES07', 'F1: normalisointi: isot kirjaimet, välilyönnit pois');
  perform pg_temp.ck((select max(char_length(word)) + 2 from booking.annual_card_code_words) = 19, 'F2: pisin mahdollinen koodi 19 merkkiä');
  v_id := booking._upsert_customer('Pitka Koodi', 'pitka354@example.test', '0405554355', false, 'web_annual_card', 'fi', 'v1');
  perform test.login(v_adm);
  j := booking.admin_create_annual_card(v_id, current_date, current_date + 30, 'vaivaispaastainen99', 't354', false);
  perform test.logout();
  select * into v_card from booking.annual_cards where code = 'VAIVAISPAASTAINEN99';
  perform pg_temp.ck(v_card.id is not null and char_length(v_card.code) = 19, 'F3: 19 merkin koodi tallentuu isoilla kirjaimilla');
  for v_n in 1..30 loop
    v_code := booking._generate_annual_card_code();
    if v_code !~ '^[A-Z]{3,30}[0-9]{2}$' or char_length(v_code) > 19 then raise exception 'huono koodi %', v_code; end if;
  end loop;
  perform pg_temp.ck(true, 'F4: 30 generoitua koodia: eläin + 2 numeroa, ≤ 19 merkkiä');
  perform pg_temp.ck(v_price43 = (select price from kb.products where id = 43) and (select vat_rate from kb.products where id = 43) = 25.5, 'F5: hinta ja ALV ennallaan');

  raise exception 'TESTRESULT pass=% fail=% :: %', (select count(*) from t354_r where ok), (select count(*) from t354_r where not ok),
    coalesce((select string_agg(label, ' | ') from t354_r where not ok), 'ALL OK');
end $t$;
