-- t430: pakettilahjakorttien lunastus ilman erotusta + puuttuvien paketin lisäpalveluiden automaattinen lisäys (booking_430).
-- Ajetaan migraatioiden ja fixtures/10_test_helpers.sql:n jälkeen. TESTRESULT pass=N fail=M.
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create temp table t430_r(ok boolean, label text) on commit drop;
grant all on t430_r to public;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$
  insert into t430_r values (coalesce(p_ok, false), p_label)
$$;

do $t$
declare
  v_cust bigint;
  v_space bigint;
  v_o bigint;
  v_tok uuid;
  v_oi bigint;
  v_res_id bigint;
  v_card_id bigint;
  v_code text;
  v_out jsonb;
  v_bal jsonb;
  v_gc booking.gift_cards;
  v_ord booking.orders;
  v_addon_qty int;
  v_start timestamptz := ((current_date + 10)::text || ' 16:00:00 Europe/Helsinki')::timestamptz;
  v_end   timestamptz := ((current_date + 10)::text || ' 18:00:00 Europe/Helsinki')::timestamptz;
  v_seq int := 0;
  v_o2 bigint;
  v_tok2 uuid;
begin
  -- Varmistetaan että lahjakorttien lunastus on päällä testissä
  insert into booking.settings(key, value) values ('gift_cards.redeem_enabled', 'true'::jsonb)
  on conflict (key) do update set value = 'true'::jsonb;

  insert into booking.customers(name, email, phone)
  values ('T430 Asiakas', 't430@example.test', '0401234567')
  returning id into v_cust;
  select id into v_space from booking.resources order by id limit 1;

  -- Apu: luo pending-tilaus + varaus (+ valinnainen lisäpalvelu)
  -- =========================================================================
  -- 1) Tilaus 16130 -skenaario: xmas26_peat_mask_2 (2 hlö, 79 €),
  --    joulun yleinen vuoro 2 × 35 € + turvenaamio 2 × 15 € = 100 €.
  --    Odotus: alennus 9 € (2 × (29 - 24,50)), kortti 79 €, maksettavaa 12 € = 2 × (35 - 29).
  -- =========================================================================
  v_seq := v_seq + 1;
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 70.00, 'web', 'fi') returning id, public_token into v_o, v_tok;
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (v_o, 1, 'Yleinen vuoro', 'reservation', 1, 70.00, 70.00, 25.50,
          jsonb_build_object('mode', 'per_person', 'persons', 2, 'unit_price', 35))
  returning id into v_oi;
  insert into booking.reservations(order_id, order_item_id, product_id, space_id, starts_at, ends_at, persons, mode, status, hold_expires_at)
  values (v_o, v_oi, 1, v_space, v_start, v_end, 2, 'shared', 'pending', now() + interval '15 minutes')
  returning id into v_res_id;
  perform booking._attach_addons(v_res_id, '[{"code":"turvenaamio_jalkakylpy","quantity":2}]'::jsonb);

  v_code := 'HHT430000001';
  insert into booking.gift_cards(code, issuer, kind, package_code, persons, initial_amount, balance, status, source, accounting_origin, vat_treatment, sale_vat_rate, balance_verified, valid_from, valid_to)
  values (v_code, 'own', 'product', 'xmas26_peat_mask_2', 2, 79.00, 79.00, 'active', 'native', 'native', 'at_sale', 25.50, true, current_date, current_date + 180)
  returning id into v_card_id;

  v_out := booking.public_apply_gift_card(v_tok, v_code, null);
  select * into v_gc from booking.gift_cards where id = v_card_id;
  select * into v_ord from booking.orders where id = v_o;
  perform pg_temp.ck((v_out ->> 'ok')::boolean = true, '16130-A: lunastus ok');
  perform pg_temp.ck((v_out ->> 'amount')::numeric = 79.00, '16130-B: kortista veloitettu 79 €');
  perform pg_temp.ck(v_ord.total_gross = 91.00, '16130-C: tilauksen loppusumma 100 - 9 = 91 €');
  perform pg_temp.ck((v_out ->> 'remaining')::numeric = 12.00, '16130-D: maksettavaksi jää 12 € = 2 × (35 - 29)');
  perform pg_temp.ck(v_gc.balance = 0.00 and v_gc.status = 'used', '16130-E: kortin saldo 0 € ja status used');
  perform pg_temp.ck(jsonb_array_length(coalesce(v_out -> 'added_addons', '[]'::jsonb)) = 0, '16130-F: ei duplikaattilisäpalvelua');

  -- =========================================================================
  -- 2) Normaalihintainen vuoro (2 × 29 € + 2 × 15 € = 88 €): ei erotusta!
  -- =========================================================================
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 58.00, 'web', 'fi') returning id, public_token into v_o, v_tok;
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (v_o, 1, 'Yleinen vuoro', 'reservation', 1, 58.00, 58.00, 25.50,
          jsonb_build_object('mode', 'per_person', 'persons', 2, 'unit_price', 29))
  returning id into v_oi;
  insert into booking.reservations(order_id, order_item_id, product_id, space_id, starts_at, ends_at, persons, mode, status, hold_expires_at)
  values (v_o, v_oi, 1, v_space, v_start, v_end, 2, 'shared', 'pending', now() + interval '15 minutes')
  returning id into v_res_id;
  perform booking._attach_addons(v_res_id, '[{"code":"turvenaamio_jalkakylpy","quantity":2}]'::jsonb);

  v_code := 'HHT430000002';
  insert into booking.gift_cards(code, issuer, kind, package_code, persons, initial_amount, balance, status, source, accounting_origin, vat_treatment, sale_vat_rate, balance_verified, valid_from, valid_to)
  values (v_code, 'own', 'product', 'xmas26_peat_mask_2', 2, 79.00, 79.00, 'active', 'native', 'native', 'at_sale', 25.50, true, current_date, current_date + 180)
  returning id into v_card_id;

  v_out := booking.public_apply_gift_card(v_tok, v_code, null);
  select * into v_ord from booking.orders where id = v_o;
  perform pg_temp.ck((v_out ->> 'ok')::boolean = true and (v_out ->> 'remaining')::numeric = 0.00, 'NORM-A: normaali vuoro 0 € erotus');
  perform pg_temp.ck((v_out ->> 'order_confirmed')::boolean = true and v_ord.status = 'confirmed', 'NORM-B: tilaus vahvistuu heti');
  perform pg_temp.ck(v_ord.total_gross = 79.00, 'NORM-C: tilauksen loppusumma 88 - 9 = 79 €');

  -- =========================================================================
  -- 3) Tilaus 16144 -skenaario: pending jouluvuoro 2 × 35 € = 70 €, lisäpalvelut puuttuvat!
  --    Odotus: 2 × turvenaamio lisätään automaattisesti (+30 € → 100 €), alennus 9 € (→ 91 €),
  --    kortti 79 €, maksettavaa 12 €, added_addons sisältää turvenaamion × 2.
  -- =========================================================================
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 70.00, 'web', 'fi') returning id, public_token into v_o, v_tok;
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (v_o, 1, 'Yleinen vuoro', 'reservation', 1, 70.00, 70.00, 25.50,
          jsonb_build_object('mode', 'per_person', 'persons', 2, 'unit_price', 35))
  returning id into v_oi;
  insert into booking.reservations(order_id, order_item_id, product_id, space_id, starts_at, ends_at, persons, mode, status, hold_expires_at)
  values (v_o, v_oi, 1, v_space, v_start, v_end, 2, 'shared', 'pending', now() + interval '15 minutes')
  returning id into v_res_id;

  v_code := 'HHT430000003';
  insert into booking.gift_cards(code, issuer, kind, package_code, persons, initial_amount, balance, status, source, accounting_origin, vat_treatment, sale_vat_rate, balance_verified, valid_from, valid_to)
  values (v_code, 'own', 'product', 'xmas26_peat_mask_2', 2, 79.00, 79.00, 'active', 'native', 'native', 'at_sale', 25.50, true, current_date, current_date + 180)
  returning id into v_card_id;

  v_out := booking.public_apply_gift_card(v_tok, v_code, null);
  select * into v_gc from booking.gift_cards where id = v_card_id;
  select coalesce(sum(quantity), 0) into v_addon_qty from booking.order_items where order_id = v_o and kind = 'addon';
  perform pg_temp.ck((v_out ->> 'ok')::boolean = true, '16144-A: lunastus ok');
  perform pg_temp.ck(v_addon_qty = 2, '16144-B: 2 × turvenaamio lisättiin tilaukselle');
  perform pg_temp.ck((v_out -> 'added_addons' -> 0 ->> 'code') = 'turvenaamio_jalkakylpy' and (v_out -> 'added_addons' -> 0 ->> 'quantity')::int = 2, '16144-C: added_addons palautetaan');
  perform pg_temp.ck((v_out ->> 'amount')::numeric = 79.00 and (v_out ->> 'remaining')::numeric = 12.00, '16144-D: kortti 79 €, maksettavaa 12 €');
  perform pg_temp.ck(v_gc.balance = 0.00, '16144-E: kortille ei jää 9 € hukkasaldoa');

  -- =========================================================================
  -- 4) Normaali vuoro ilman lisäpalvelua (xmas26_peat_mask_2): auto-attach + 0 € erotus + vahvistus
  -- =========================================================================
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 58.00, 'web', 'fi') returning id, public_token into v_o, v_tok;
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (v_o, 1, 'Yleinen vuoro', 'reservation', 1, 58.00, 58.00, 25.50,
          jsonb_build_object('mode', 'per_person', 'persons', 2, 'unit_price', 29))
  returning id into v_oi;
  insert into booking.reservations(order_id, order_item_id, product_id, space_id, starts_at, ends_at, persons, mode, status, hold_expires_at)
  values (v_o, v_oi, 1, v_space, v_start, v_end, 2, 'shared', 'pending', now() + interval '15 minutes');

  v_code := 'HHT430000004';
  insert into booking.gift_cards(code, issuer, kind, package_code, persons, initial_amount, balance, status, source, accounting_origin, vat_treatment, sale_vat_rate, balance_verified, valid_from, valid_to)
  values (v_code, 'own', 'product', 'xmas26_peat_mask_2', 2, 79.00, 79.00, 'active', 'native', 'native', 'at_sale', 25.50, true, current_date, current_date + 180);

  v_out := booking.public_apply_gift_card(v_tok, v_code, null);
  select coalesce(sum(quantity), 0) into v_addon_qty from booking.order_items where order_id = v_o and kind = 'addon';
  perform pg_temp.ck(v_addon_qty = 2 and (v_out ->> 'remaining')::numeric = 0.00 and (v_out ->> 'order_confirmed')::boolean = true, 'NORM-AUTO: auto-attach + 0 € + vahvistus');

  -- =========================================================================
  -- 5) Normaalihintainen peat_mask_2 (88 €) ilman lisäpalvelua: auto-attach + 0 € erotus
  -- =========================================================================
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 58.00, 'web', 'fi') returning id, public_token into v_o, v_tok;
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (v_o, 1, 'Yleinen vuoro', 'reservation', 1, 58.00, 58.00, 25.50,
          jsonb_build_object('mode', 'per_person', 'persons', 2, 'unit_price', 29))
  returning id into v_oi;
  insert into booking.reservations(order_id, order_item_id, product_id, space_id, starts_at, ends_at, persons, mode, status, hold_expires_at)
  values (v_o, v_oi, 1, v_space, v_start, v_end, 2, 'shared', 'pending', now() + interval '15 minutes');

  v_code := 'HHT430000005';
  insert into booking.gift_cards(code, issuer, kind, package_code, persons, initial_amount, balance, status, source, accounting_origin, vat_treatment, sale_vat_rate, balance_verified, valid_from, valid_to)
  values (v_code, 'own', 'product', 'peat_mask_2', 2, 88.00, 88.00, 'active', 'native', 'native', 'at_sale', 25.50, true, current_date, current_date + 180);

  v_out := booking.public_apply_gift_card(v_tok, v_code, null);
  select coalesce(sum(quantity), 0) into v_addon_qty from booking.order_items where order_id = v_o and kind = 'addon';
  perform pg_temp.ck(v_addon_qty = 2 and (v_out ->> 'amount')::numeric = 88.00 and (v_out ->> 'remaining')::numeric = 0.00, 'PEAT88: auto-attach + 88 € + 0 € erotus');

  -- =========================================================================
  -- 6) Vähemmän henkilöitä kuin paketissa: 2 hlö kortti (79 €) käytetty kahdessa 1 hlö varauksessa
  -- =========================================================================
  v_code := 'HHT430000006';
  insert into booking.gift_cards(code, issuer, kind, package_code, persons, initial_amount, balance, status, source, accounting_origin, vat_treatment, sale_vat_rate, balance_verified, valid_from, valid_to)
  values (v_code, 'own', 'product', 'xmas26_peat_mask_2', 2, 79.00, 79.00, 'active', 'native', 'native', 'at_sale', 25.50, true, current_date, current_date + 180)
  returning id into v_card_id;

  -- Varaus 1 (1 hlö × 29 €)
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 29.00, 'web', 'fi') returning id, public_token into v_o, v_tok;
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (v_o, 1, 'Yleinen vuoro', 'reservation', 1, 29.00, 29.00, 25.50,
          jsonb_build_object('mode', 'per_person', 'persons', 1, 'unit_price', 29))
  returning id into v_oi;
  insert into booking.reservations(order_id, order_item_id, product_id, space_id, starts_at, ends_at, persons, mode, status, hold_expires_at)
  values (v_o, v_oi, 1, v_space, v_start, v_end, 1, 'shared', 'pending', now() + interval '15 minutes');

  v_out := booking.public_apply_gift_card(v_tok, v_code, null);
  select * into v_gc from booking.gift_cards where id = v_card_id;
  perform pg_temp.ck((v_out ->> 'amount')::numeric = 39.50 and (v_out ->> 'remaining')::numeric = 0.00 and v_gc.balance = 39.50, 'SPLIT-1: 1 hlö → 39,50 €, saldoa jää 39,50 €');

  -- Varaus 2 (1 hlö × 29 €)
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 29.00, 'web', 'fi') returning id, public_token into v_o2, v_tok2;
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (v_o2, 1, 'Yleinen vuoro', 'reservation', 1, 29.00, 29.00, 25.50,
          jsonb_build_object('mode', 'per_person', 'persons', 1, 'unit_price', 29))
  returning id into v_oi;
  insert into booking.reservations(order_id, order_item_id, product_id, space_id, starts_at, ends_at, persons, mode, status, hold_expires_at)
  values (v_o2, v_oi, 1, v_space, v_start + interval '1 day', v_end + interval '1 day', 1, 'shared', 'pending', now() + interval '15 minutes');

  v_out := booking.public_apply_gift_card(v_tok2, v_code, null);
  select * into v_gc from booking.gift_cards where id = v_card_id;
  perform pg_temp.ck((v_out ->> 'amount')::numeric = 39.50 and (v_out ->> 'remaining')::numeric = 0.00 and v_gc.balance = 0.00 and v_gc.status = 'used', 'SPLIT-2: 2. hlö → 39,50 €, saldo 0 €, ei erotusta');

  -- =========================================================================
  -- 7) 4 hengen xmas26_peat_mask_2 -kortti (158 €, kuten tilaus 16116)
  -- =========================================================================
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 116.00, 'web', 'fi') returning id, public_token into v_o, v_tok;
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (v_o, 1, 'Yleinen vuoro', 'reservation', 1, 116.00, 116.00, 25.50,
          jsonb_build_object('mode', 'per_person', 'persons', 4, 'unit_price', 29))
  returning id into v_oi;
  insert into booking.reservations(order_id, order_item_id, product_id, space_id, starts_at, ends_at, persons, mode, status, hold_expires_at)
  values (v_o, v_oi, 1, v_space, v_start, v_end, 4, 'shared', 'pending', now() + interval '15 minutes')
  returning id into v_res_id;
  perform booking._attach_addons(v_res_id, '[{"code":"turvenaamio_jalkakylpy","quantity":4}]'::jsonb);

  v_code := 'HHT430000007';
  insert into booking.gift_cards(code, issuer, kind, package_code, persons, initial_amount, balance, status, source, accounting_origin, vat_treatment, sale_vat_rate, balance_verified, valid_from, valid_to)
  values (v_code, 'own', 'product', 'xmas26_peat_mask_2', 4, 158.00, 158.00, 'active', 'native', 'native', 'at_sale', 25.50, true, current_date, current_date + 180);

  v_out := booking.public_apply_gift_card(v_tok, v_code, null);
  perform pg_temp.ck((v_out ->> 'amount')::numeric = 158.00 and (v_out ->> 'remaining')::numeric = 0.00, '16116: 4 hlö kortti 158 € → 18 € alennus, 0 € erotus');

  -- =========================================================================
  -- 8) Täysihintainen 1 hlö kortti (44 €, kuten kortti 3078): ei ylimääräistä alennusta
  -- =========================================================================
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 29.00, 'web', 'fi') returning id, public_token into v_o, v_tok;
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (v_o, 1, 'Yleinen vuoro', 'reservation', 1, 29.00, 29.00, 25.50,
          jsonb_build_object('mode', 'per_person', 'persons', 1, 'unit_price', 29))
  returning id into v_oi;
  insert into booking.reservations(order_id, order_item_id, product_id, space_id, starts_at, ends_at, persons, mode, status, hold_expires_at)
  values (v_o, v_oi, 1, v_space, v_start, v_end, 1, 'shared', 'pending', now() + interval '15 minutes')
  returning id into v_res_id;
  perform booking._attach_addons(v_res_id, '[{"code":"turvenaamio_jalkakylpy","quantity":1}]'::jsonb);

  v_code := 'HHT430000008';
  insert into booking.gift_cards(code, issuer, kind, package_code, persons, initial_amount, balance, status, source, accounting_origin, vat_treatment, sale_vat_rate, balance_verified, valid_from, valid_to)
  values (v_code, 'own', 'product', 'xmas26_peat_mask_2', 1, 44.00, 44.00, 'active', 'native', 'native', 'at_sale', 25.50, true, current_date, current_date + 180)
  returning id into v_card_id;

  v_out := booking.public_apply_gift_card(v_tok, v_code, null);
  select * into v_gc from booking.gift_cards where id = v_card_id;
  perform pg_temp.ck((v_out ->> 'amount')::numeric = 44.00 and v_gc.balance = 0.00 and (v_out ->> 'remaining')::numeric = 0.00, 'CARD3078: täysihintaiselle 44 € kortille ei tupla-alennusta');

  -- =========================================================================
  -- 9) Enemmän henkilöitä kuin paketissa (3 hlö × 29 € = 87 €, ei lisäpalvelua, kuten tilaus 16140)
  --    Odotus: ei auto-attachia (3 > 2), alennus vain 2 hlölle (9 € → 78 €), kortti 78 €, 1 € jää kortille.
  -- =========================================================================
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 87.00, 'web', 'fi') returning id, public_token into v_o, v_tok;
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (v_o, 1, 'Yleinen vuoro', 'reservation', 1, 87.00, 87.00, 25.50,
          jsonb_build_object('mode', 'per_person', 'persons', 3, 'unit_price', 29))
  returning id into v_oi;
  insert into booking.reservations(order_id, order_item_id, product_id, space_id, starts_at, ends_at, persons, mode, status, hold_expires_at)
  values (v_o, v_oi, 1, v_space, v_start, v_end, 3, 'shared', 'pending', now() + interval '15 minutes');

  v_code := 'HHT430000009';
  insert into booking.gift_cards(code, issuer, kind, package_code, persons, initial_amount, balance, status, source, accounting_origin, vat_treatment, sale_vat_rate, balance_verified, valid_from, valid_to)
  values (v_code, 'own', 'product', 'xmas26_peat_mask_2', 2, 79.00, 79.00, 'active', 'native', 'native', 'at_sale', 25.50, true, current_date, current_date + 180)
  returning id into v_card_id;

  v_out := booking.public_apply_gift_card(v_tok, v_code, null);
  select * into v_gc from booking.gift_cards where id = v_card_id;
  select coalesce(sum(quantity), 0) into v_addon_qty from booking.order_items where order_id = v_o and kind = 'addon';
  perform pg_temp.ck(v_addon_qty = 0 and (v_out ->> 'amount')::numeric = 78.00 and v_gc.balance = 1.00 and (v_out ->> 'remaining')::numeric = 0.00, '16140: 3 hlö / 2 hlö kortti → ei auto-attachia, alennus 2 hlölle (9 €)');

  -- =========================================================================
  -- 10) xmas26_saunarituaali_2 (2 hlö, 88 € vs 2 × 49 € = 98 €): 10 € alennus, 0 € erotus
  -- =========================================================================
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 98.00, 'web', 'fi') returning id, public_token into v_o, v_tok;
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (v_o, 7, 'Saunarituaali ja savusaunavuoro', 'reservation', 1, 98.00, 98.00, 25.50,
          jsonb_build_object('mode', 'shared', 'persons', 2, 'unit_price', 49))
  returning id into v_oi;
  insert into booking.reservations(order_id, order_item_id, product_id, space_id, starts_at, ends_at, persons, mode, status, hold_expires_at)
  values (v_o, v_oi, 7, v_space, v_start, v_end, 2, 'shared', 'pending', now() + interval '15 minutes');

  v_code := 'HHT430000010';
  insert into booking.gift_cards(code, issuer, kind, package_code, persons, initial_amount, balance, status, source, accounting_origin, vat_treatment, sale_vat_rate, balance_verified, valid_from, valid_to)
  values (v_code, 'own', 'product', 'xmas26_saunarituaali_2', 2, 88.00, 88.00, 'active', 'native', 'native', 'at_sale', 25.50, true, current_date, current_date + 180);

  v_out := booking.public_apply_gift_card(v_tok, v_code, null);
  perform pg_temp.ck((v_out ->> 'amount')::numeric = 88.00 and (v_out ->> 'remaining')::numeric = 0.00, 'RITUAL88: xmas26_saunarituaali_2 → 10 € alennus, 0 € erotus');

  -- =========================================================================
  -- 11) Vanhentunut pito vapauttaa kortin oikeuden: kortti toimii uudessa varauksessa täydellä alennuksella
  -- =========================================================================
  v_code := 'HHT430000011';
  insert into booking.gift_cards(code, issuer, kind, package_code, persons, initial_amount, balance, status, source, accounting_origin, vat_treatment, sale_vat_rate, balance_verified, valid_from, valid_to)
  values (v_code, 'own', 'product', 'xmas26_peat_mask_2', 2, 79.00, 79.00, 'active', 'native', 'native', 'at_sale', 25.50, true, current_date, current_date + 180)
  returning id into v_card_id;

  -- Vanhentuva joulutilaus (jää 12 € maksamatta → pito vanhenee ja vapautetaan)
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 70.00, 'web', 'fi') returning id, public_token into v_o, v_tok;
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (v_o, 1, 'Yleinen vuoro', 'reservation', 1, 70.00, 70.00, 25.50,
          jsonb_build_object('mode', 'per_person', 'persons', 2, 'unit_price', 35))
  returning id into v_oi;
  insert into booking.reservations(order_id, order_item_id, product_id, space_id, starts_at, ends_at, persons, mode, status, hold_expires_at)
  values (v_o, v_oi, 1, v_space, v_start, v_end, 2, 'shared', 'pending', now() + interval '15 minutes');

  v_out := booking.public_apply_gift_card(v_tok, v_code, null);
  perform booking._checkout_release_gift_cards(array[v_o]);
  update booking.orders set status = 'expired' where id = v_o;

  -- Uusi normaalivuoro samalla kortilla
  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
  values (v_cust, 'pending', 'unpaid', 58.00, 'web', 'fi') returning id, public_token into v_o2, v_tok2;
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (v_o2, 1, 'Yleinen vuoro', 'reservation', 1, 58.00, 58.00, 25.50,
          jsonb_build_object('mode', 'per_person', 'persons', 2, 'unit_price', 29))
  returning id into v_oi;
  insert into booking.reservations(order_id, order_item_id, product_id, space_id, starts_at, ends_at, persons, mode, status, hold_expires_at)
  values (v_o2, v_oi, 1, v_space, v_start, v_end, 2, 'shared', 'pending', now() + interval '15 minutes');

  v_out := booking.public_apply_gift_card(v_tok2, v_code, null);
  perform pg_temp.ck((v_out ->> 'amount')::numeric = 79.00 and (v_out ->> 'remaining')::numeric = 0.00 and (v_out ->> 'order_confirmed')::boolean = true, 'EXPIRED-RETRY: vapautettu kortti saa täyden 9 € alennuksen uudessa varauksessa');

  raise exception 'TESTRESULT pass=% fail=% :: %',
    (select count(*) from t430_r where ok),
    (select count(*) from t430_r where not ok),
    coalesce((select string_agg(label, ' | ') from t430_r where not ok), 'ALL OK');
end
$t$;
